import fs from 'fs'
import path from 'path'
import { app, dialog, ipcMain, BrowserWindow } from 'electron'
import * as property from './services/property'
import * as payments from './services/payments'
import * as finance from './services/finance'
import * as people from './services/people'
import { dashboard } from './services/dashboard'
import { importLegacy, importExcel, dataStats } from './services/importer'
import { AppError, getUser, requirePerm } from './services/session'
import { createBackup, listBackups, readBackupFile, autoBackup, safetyBackup, backupStatus } from './backup'
import { loadSettings, saveSettings, backupDir, userDir, logoDataUrl } from './settings'
import { installDatabase, isAppDatabase, getDbPath } from './db'
import { checkForUpdates, getUpdateState, installUpdate } from './updater'
import { openPrintWindow, receiptHtml, tableHtml, type TableReport } from './print'
import { AR_MONTHS, money } from '@shared/format'
import type { Settings } from '@shared/types'

type Handler = (...args: any[]) => unknown

/** كل استدعاء يعيد {ok, data} أو {ok:false, error} حتى تظهر رسائل الخطأ بالعربية في الواجهة */
function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      // null بدل undefined: الواجهة تعتبر undefined فشلاً، فالعمليات التي لا تُرجع قيمة
      // (تعديل/حذف/حفظ) كانت تنجح دون أن تُغلق النافذة أو يتحدّث الجدول
      return { ok: true, data: (await fn(...args)) ?? null }
    } catch (err) {
      const msg = err instanceof AppError ? err.message : friendly(err)
      if (!(err instanceof AppError)) console.error(`[${channel}]`, err)
      return { ok: false, error: msg }
    }
  })
}

function friendly(err: unknown): string {
  const m = String((err as Error)?.message || err)
  if (m.includes('UNIQUE')) return 'هذا السجل موجود مسبقاً'
  if (m.includes('FOREIGN KEY')) return 'لا يمكن تنفيذ العملية لارتباط السجل ببيانات أخرى'
  return 'حدث خطأ غير متوقع: ' + m
}

/** قبل عمليات الحذف الكبيرة: نسخة احتياطية من الحالة الحالية (لا تمنع العملية إن فشلت) */
function guarded<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args: A) => {
    safetyBackup((e) => console.error('[safety backup]', e))
    return fn(...args)
  }
}

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  // ---- auth
  handle('auth:login', people.login)
  handle('auth:logout', people.logout)
  handle('auth:me', getUser)
  handle('auth:changePassword', people.changeOwnPassword)
  handle('auth:defaultPassword', people.usingDefaultPassword)

  // ---- regions / stores / tenants
  handle('regions:list', property.listRegions)
  handle('regions:options', property.regionOptions)
  handle('regions:get', property.getRegion)
  handle('regions:create', property.createRegion)
  handle('regions:update', property.updateRegion)
  handle('regions:delete', guarded(property.deleteRegion))
  handle('stores:list', property.listStores)
  handle('stores:get', property.getStore)
  handle('stores:create', property.createStore)
  handle('stores:update', property.updateStore)
  handle('stores:delete', guarded(property.deleteStore))
  handle('stores:vacant', property.vacantStores)
  handle('tenants:list', property.listTenants)
  handle('tenants:assign', property.assignTenant)
  handle('tenants:update', property.updateTenant)
  handle('tenants:delete', guarded(property.deleteTenant))

  // ---- payments
  handle('payments:due', payments.getDueMonths)
  handle('payments:months', payments.getMonthStatuses)
  handle('payments:pay', payments.pay)
  handle('payments:list', payments.listPayments)
  handle('payments:deleteReceipt', guarded(payments.deleteReceipt))
  handle('payments:update', payments.updatePayment)

  // ---- finance
  handle('treasury:get', finance.treasury)
  handle('treasury:addIncome', finance.addIncome)
  handle('treasury:addExpense', finance.addExpense)
  handle('treasury:delete', finance.deleteTreasuryEntry)
  handle('daily:rows', finance.dailyRows)
  handle('daily:details', finance.dailyDetails)
  handle('daily:add', finance.addDaily)
  handle('daily:delete', finance.deleteDaily)
  handle('monthly:rows', finance.monthlyRows)
  handle('dashboard:get', dashboard)

  // ---- employees
  handle('employees:list', people.listEmployees)
  handle('employees:add', people.addEmployee)
  handle('employees:update', people.updateEmployee)
  handle('employees:delete', people.deleteEmployee)
  handle('employees:paySalary', people.paySalary)
  handle('employees:salaries', people.salaryRecords)
  handle('employees:deleteSalary', people.deleteSalary)
  handle('employees:report', () => {
    requirePerm('employees')
    const emps = people.listEmployees()
    const sal = people.allSalariesForReport()
    return emps.map((e) => ({
      ...e,
      months: sal.filter((s) => s.employee_id === e.id).map((s) => `${s.month}/${s.year}`).join('، ')
    }))
  })
  handle('audit:list', people.auditLog)

  // ---- updates
  handle('update:state', getUpdateState)
  handle('update:check', checkForUpdates)
  handle('update:install', installUpdate)

  // ---- printing
  handle('print:receipt', async (rn: string) => {
    const d = payments.receiptDetails(rn)
    await openPrintWindow(receiptHtml(d), `إيصال ${rn}`, true, { pageSize: 'A5', landscape: true })
  })
  handle('print:table', async (r: TableReport) => {
    requirePerm('dashboard')
    await openPrintWindow(tableHtml(r), r.title)
  })
  handle('print:storeArchive', async (storeId: number) => {
    requirePerm('stores')
    const { store, payments: pays, debts } = payments.storePaymentsForReport(storeId)
    const totalDue = debts.reduce((s, d) => s + d.total, 0)
    const rows = [
      ...pays.map((p) => [`${AR_MONTHS[p.month]} ${p.year}`, money(p.amount), p.receipt_number || '—', p.note || '', 'مدفوع']),
      ...debts.map((d) => [`${AR_MONTHS[d.month]} ${d.year}`, money(d.total), '—', d.penalty ? `شامل غرامة ${money(d.penalty)}` : '', 'غير مدفوع'])
    ]
    await openPrintWindow(
      tableHtml({
        title: `تقرير أرشيفي — المظلة ${store.code}`,
        subtitle: `${store.region_name} — المستأجر: ${store.tenant_name || '—'} — الإيجار: ${money(store.rent_amount)} — إجمالي الديون: ${money(totalDue)}`,
        headers: ['الشهر', 'المبلغ', 'رقم الإيصال', 'ملاحظات', 'الحالة'],
        rows,
        rowClasses: rows.map((r) => ['', '', '', '', r[4] === 'مدفوع' ? 'paid' : 'unpaid'])
      }),
      'تقرير أرشيفي'
    )
  })
  handle('stores:yearly', payments.yearlyGrid)

  // ---- settings / data
  handle('settings:get', () => loadSettings())
  handle('settings:save', (patch: Partial<Settings>) => {
    // تغيير المظهر مسموح للجميع؛ باقي الإعدادات للمدير
    const keys = Object.keys(patch)
    if (!(keys.length === 1 && keys[0] === 'theme')) requirePerm('settings', 'edit')
    const saved = saveSettings(patch)
    if ('backup_path' in patch || 'backup_path2' in patch) {
      // تغيّر مكان النسخ: ننسخ فوراً ليظهر للمستخدم إن كان المجلد يعمل
      try {
        autoBackup()
      } catch (e) {
        console.error('[backup after settings]', e)
      }
    }
    return saved
  })
  handle('settings:info', () => {
    requirePerm('settings', 'edit')
    return { db: getDbPath(), backups: backupDir(), userDir: userDir(), version: app.getVersion(), stats: dataStats() }
  })
  handle('settings:logo', () => logoDataUrl())
  handle('settings:pickLogo', async () => {
    requirePerm('settings', 'edit')
    const r = await dialog.showOpenDialog(getWindow()!, { filters: [{ name: 'صور', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    const src = r.filePaths[0]
    for (const ext of ['.png', '.jpg', '.jpeg']) fs.rmSync(path.join(userDir(), 'receipt_logo' + ext), { force: true })
    fs.copyFileSync(src, path.join(userDir(), 'receipt_logo' + (path.extname(src).toLowerCase() === '.png' ? '.png' : '.jpg')))
    return logoDataUrl()
  })
  handle('settings:pickFolder', async () => {
    requirePerm('settings', 'edit')
    const r = await dialog.showOpenDialog(getWindow()!, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('backup:create', () => {
    requirePerm('settings', 'edit')
    return createBackup()
  })
  handle('backup:status', () => {
    requirePerm('settings')
    return backupStatus()
  })
  handle('backup:list', () => {
    requirePerm('settings', 'edit')
    return listBackups()
  })
  handle('backup:restore', async (file: string) => {
    requirePerm('settings', 'edit')
    const buf = await readBackupFile(file)
    if (!(await isAppDatabase(buf))) throw new AppError('هذا الملف ليس نسخة احتياطية صالحة لهذه المنظومة')
    createBackup() // نسخة أمان قبل الاستبدال
    await installDatabase(getDbPath(), buf)
    people.logout()
    return true
  })
  handle('backup:pickFile', async () => {
    requirePerm('settings', 'edit')
    const r = await dialog.showOpenDialog(getWindow()!, {
      filters: [{ name: 'قاعدة بيانات أو نسخة احتياطية', extensions: ['db', 'enc', 'sqlite'] }],
      properties: ['openFile']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('import:legacy', async (file: string) => {
    createBackup()
    const res = await importLegacy(file)
    people.logout()
    return res
  })
  handle('import:excel', async () => {
    requirePerm('settings', 'edit')
    const r = await dialog.showOpenDialog(getWindow()!, { filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    createBackup()
    return importExcel(r.filePaths[0])
  })
}
