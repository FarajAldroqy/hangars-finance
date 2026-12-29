import fs from 'fs'
import path from 'path'
import { app, dialog, ipcMain, BrowserWindow, type OpenDialogOptions, type OpenDialogReturnValue } from 'electron'
import * as property from './services/property'
import * as payments from './services/payments'
import * as finance from './services/finance'
import * as people from './services/people'
import { dashboard } from './services/dashboard'
import { importLegacy, importExcel, dataStats } from './services/importer'
import { AppError, getUser, requirePerm } from './services/session'
import {
  captureBackup,
  writeBackup,
  createBackup,
  getKey,
  listBackups,
  readBackupFile,
  safetyBackup,
  backupStatus,
  mirrorSettled
} from './backup'
import { writeFileDurableSync } from './durable'
import { loadSettings, saveSettings, backupDir, userDir, logoDataUrl } from './settings'
import { checkDatabaseBytes, flush, getDbPath, isDirty, reloadFromDisk, replaceDatabase, writeVersion } from './db'
import { checkForUpdates, getUpdateState, installUpdate } from './updater'
import { openPrintWindow, receiptHtml, tableHtml, type TableReport } from './print'
import { logError } from './log'
import { AR_MONTHS, money } from '@shared/format'
import type { DailyFilter, PaymentFilter, Settings, TreasuryFilter } from '@shared/types'

type Handler = (...args: any[]) => unknown

// ---------------------------------------------------------------- طابور قاعدة البيانات
// كل ما يمسّ البيانات يمرّ من طابور واحد: طلب واحد في كل مرة، وكل تعديل يُحفظ على القرص
// قبل الرد على الواجهة. بهذا لا تتداخل عمليتان، ولا تُعلَن عملية ناجحة قبل أن تصبح دائمة.
let tail: Promise<void> = Promise.resolve()

/** ينفّذ المهمة بعد انتهاء كل ما سبقها في الطابور */
export function exclusive<T>(job: () => T | Promise<T>): Promise<T> {
  const p = tail.then(job)
  tail = p.then(
    () => undefined,
    () => undefined
  )
  return p
}

const SAVE_FAILED =
  'تعذّر حفظ البيانات على القرص فأُلغيت العملية. تأكد من وجود مساحة كافية على القرص ومن أن برنامج الحماية لا يمنع البرنامج من الكتابة، ثم أعد المحاولة.'
const ROLLBACK_FAILED =
  'تعذّر حفظ البيانات على القرص وتعذّر التراجع عن العملية. أغلق البرنامج وأعد تشغيله ثم راجع آخر العمليات.'

/**
 * يحفظ ما تغيّر. strict: فشل الحفظ يُلغي العملية (تُعاد القاعدة إلى آخر حالة محفوظة) ويُبلَّغ المستخدم.
 * غير strict (سجل الدخول): فشل الحفظ لا يمنع العمل، ويُعاد مع الحفظ التالي.
 */
async function commit(strict: boolean): Promise<void> {
  if (!isDirty()) return
  try {
    await flush()
  } catch (e) {
    logError(e, 'db: save')
    if (!strict) return
    try {
      await reloadFromDisk()
    } catch (e2) {
      logError(e2, 'db: rollback')
      throw new AppError(ROLLBACK_FAILED)
    }
    throw new AppError(SAVE_FAILED)
  }
}

/** ينفّذ عملية على قاعدة البيانات داخل الطابور ثم يحفظها على القرص */
export function dbJob<T>(fn: () => T | Promise<T>, lazy = false): Promise<T> {
  return exclusive(async () => {
    const before = writeVersion()
    let result: T
    try {
      result = await fn()
    } catch (e) {
      // عملية فشلت بعد أن كتبت شيئاً خارج معاملة (مثل تسجيل محاولة دخول فاشلة): يُحفظ بهدوء
      await commit(false)
      throw e
    }
    await commit(!lazy && writeVersion() !== before)
    return result
  })
}

/**
 * نسخة احتياطية لا توقف العمل: لقطة البيانات تؤخذ داخل الطابور (من الذاكرة، في لحظة)،
 * والتشفير والكتابة والتحقق تجري خارجه، فلا تنتظرها عمليات المستخدم حتى مع قرص خارجي بطيء.
 * لا تُستدعى من داخل الطابور (تنتظر نفسها): هناك يُستعمل createBackup.
 */
export async function backupNow(opts: { force?: boolean } = {}): Promise<string> {
  const cap = await exclusive(() => captureBackup())
  return writeBackup(cap, opts)
}

function friendly(err: unknown): string {
  const m = String((err as Error)?.message || err)
  if (m.includes('UNIQUE')) return 'هذا السجل موجود مسبقاً'
  if (m.includes('FOREIGN KEY')) return 'لا يمكن تنفيذ العملية لارتباط السجل ببيانات أخرى'
  return 'حدث خطأ غير متوقع: ' + m
}

export type Reply = { ok: true; data: unknown } | { ok: false; error: string }

/**
 * يغلّف نتيجة العملية في الردّ الذي تنتظره الواجهة: {ok, data}، أو {ok:false, error} برسالة عربية.
 * العملية التي لا تُرجع قيمة (تعديل/حذف/حفظ) تُرد بـ null لا undefined: الواجهة تعدّ undefined فشلاً،
 * فكانت العملية تنجح دون أن تُغلق النافذة أو يتحدّث الجدول، فيكرّر المستخدم الإدخال ويتكرر القيد.
 */
export async function reply(channel: string, run: () => unknown): Promise<Reply> {
  try {
    return { ok: true, data: (await run()) ?? null }
  } catch (err) {
    if (err instanceof AppError) return { ok: false, error: err.message }
    logError(err, `[${channel}]`)
    return { ok: false, error: friendly(err) }
  }
}

function respond(channel: string, run: (...args: any[]) => Promise<unknown>): void {
  ipcMain.handle(channel, (_e, ...args) => reply(channel, () => run(...args)))
}

/** عملية بيانات: تُنفَّذ في الطابور وتُحفظ قبل الرد. lazy: لا يفشل الطلب إن تعذّر الحفظ (سجل الدخول) */
function handle(channel: string, fn: Handler, lazy = false): void {
  respond(channel, (...args) => dbJob(() => fn(...args), lazy))
}

/**
 * عملية تفتح حواراً أو نافذة: تعمل خارج الطابور (حتى لا يتوقف كل شيء بانتظار المستخدم)
 * وتستخدم dbJob للجزء الخاص بالبيانات فقط.
 */
function handleUi(channel: string, fn: Handler): void {
  respond(channel, async (...args) => fn(...args))
}

/** قبل عمليات الحذف الكبيرة: نسخة احتياطية من الحالة الحالية (مرة في الدقيقة على الأكثر، ولا تمنع العملية إن فشلت) */
function guarded(fn: Handler): Handler {
  return async (...args) => {
    await safetyBackup()
    return fn(...args)
  }
}

function periodLabel(year?: number | null, month?: number | null, day?: number | null): string {
  if (!year) return 'كل الفترات'
  if (!month) return `سنة ${year}`
  return day ? `${day}/${month}/${year}` : `${AR_MONTHS[month]} ${year}`
}

/** وصف فترة الخزينة: «من–إلى» إن حُدِّدت، وإلا السنة/الشهر/اليوم؛ ثم القاطع إن اختير */
function treasuryPeriod(f: TreasuryFilter | undefined, region?: string): string {
  const day = (v: unknown): string | null => {
    const s = String(v ?? '').trim()
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
  }
  const from = day(f?.from)
  const to = day(f?.to)
  const date =
    from || to
      ? from && to
        ? `من ${from} إلى ${to}`
        : from
          ? `من ${from}`
          : `حتى ${to}`
      : periodLabel(f?.year, f?.year ? f.month : null, f?.year && f?.month ? f.day : null)
  return region ? `${date} — ${region}` : date
}

const truncatedNote = (shown: number, total: number): string =>
  `يعرض هذا التقرير أحدث ${shown.toLocaleString('en-US')} سجل من أصل ${total.toLocaleString('en-US')} — المجاميع تشمل كل السجلات. اختر فترة أقصر لطباعة جميع السجلات.`

/** ينتظر وعداً مدة محدودة ثم يمضي (العمل يستمر في الخلفية) */
function settleWithin(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    const done = (): void => {
      clearTimeout(t)
      resolve()
    }
    p.then(done, done)
  })
}

export function registerIpc(getWindow: () => BrowserWindow | null): void {
  const openDialog = (opts: OpenDialogOptions): Promise<OpenDialogReturnValue> => {
    const w = getWindow()
    return w && !w.isDestroyed() ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts)
  }
  const regionName = (id?: number | null): string | undefined =>
    id ? property.regionOptions().find((r) => r.id === id)?.name : undefined

  // ---- auth
  handle('auth:login', people.login, true)
  handle('auth:logout', people.logout, true)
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
  handle('stores:yearly', payments.yearlyGrid)
  handle('tenants:list', property.listTenants)
  handle('tenants:get', property.getTenant)
  handle('tenants:assign', property.assignTenant)
  handle('tenants:update', property.updateTenant)
  handle('tenants:delete', guarded(property.deleteTenant))

  // ---- payments
  handle('payments:due', payments.getDueMonths)
  handle('payments:months', payments.getMonthStatuses)
  handle('payments:pay', payments.pay)
  handle('payments:list', payments.listPayments)
  handle('payments:summary', payments.paymentsSummary)
  handle('payments:deleteReceipt', guarded(payments.deleteReceipt))
  handle('payments:update', payments.updatePayment)

  // ---- finance
  handle('treasury:get', finance.treasury)
  handle('treasury:entries', finance.treasuryEntries)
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
  handle('employees:report', people.employeesReport)
  handle('audit:list', people.auditLog)

  // ---- updates (خارج الطابور: لا تمسّ البيانات)
  handleUi('update:state', getUpdateState)
  handleUi('update:check', checkForUpdates)
  handleUi('update:install', installUpdate)

  // ---- printing (البيانات تُقرأ داخل الطابور، ونافذة المعاينة تُفتح خارجه)
  handleUi('print:receipt', async (rn: string) => {
    const d = await dbJob(() => payments.receiptDetails(rn))
    await openPrintWindow(receiptHtml(d), `إيصال ${rn}`, true, { pageSize: 'A5', landscape: true })
  })
  handleUi('print:table', async (r: TableReport) => {
    requirePerm('dashboard')
    await openPrintWindow(tableHtml(r), r.title)
  })
  handleUi('print:storeArchive', async (storeId: number) => {
    const { store, payments: pays, debts } = await dbJob(() => {
      requirePerm('stores')
      return payments.storePaymentsForReport(storeId)
    })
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
  // تقارير القوائم الطويلة تُبنى هنا من قاعدة البيانات مباشرة (الواجهة تعرض صفحة واحدة فقط)
  handleUi('print:payments', async (f: PaymentFilter = {}) => {
    const d = await dbJob(() => ({ ...payments.paymentsReport(f), region: regionName(f?.region_id) }))
    const q = (f?.q || '').trim()
    await openPrintWindow(
      tableHtml({
        title: 'تقرير المدفوعات',
        subtitle:
          `${f?.by === 'paid' ? 'حسب تاريخ الدفع' : 'حسب شهر الإيجار'} — ${periodLabel(f?.year, f?.month)}` +
          (d.region ? ` — ${d.region}` : '') +
          (q ? ` — بحث: ${q}` : ''),
        headers: ['رقم الإيصال', 'عن شهر', 'القاطع', 'المظلة', 'المستأجر', 'المبلغ', 'تاريخ الدفع', 'الملاحظات'],
        rows: d.rows.map((p) => [
          p.receipt_number || '',
          `${p.month}/${p.year}`,
          p.region_name || '',
          p.store_code || '',
          p.tenant_name || '',
          money(p.amount),
          p.created_at.slice(0, 16),
          p.note || ''
        ]),
        footer: ['المجموع', '', '', '', '', money(d.summary.sum), '', ''],
        landscape: true,
        count: d.summary.total,
        note: d.truncated ? truncatedNote(d.rows.length, d.summary.total) : undefined
      }),
      'تقرير المدفوعات'
    )
  })
  handleUi('print:treasury', async (kind: 'income' | 'expense', f: TreasuryFilter = {}) => {
    const d = await dbJob(() => ({ ...finance.treasuryReport(kind, f), region: regionName(f?.region_id) }))
    const title = kind === 'income' ? 'جرد الإيرادات' : 'جرد المصروفات'
    await openPrintWindow(
      tableHtml({
        title,
        subtitle: treasuryPeriod(f, d.region),
        headers: ['#', 'المبلغ', 'البيان', 'التاريخ'],
        rows: d.rows.map((r, i) => [i + 1, money(r.amount), r.reason, r.created_at.slice(0, 16)]),
        footer: ['المجموع', money(d.total), '', ''],
        count: d.count,
        note: d.truncated ? truncatedNote(d.rows.length, d.count) : undefined
      }),
      title
    )
  })
  handleUi('print:dailyDetails', async (f: DailyFilter = {}) => {
    const d = await dbJob(() => {
      const tot = finance.dailyRows(f).reduce(
        (a, r) => ({ income: a.income + r.income, expense: a.expense + r.expense, net: a.net + r.net, count: a.count + r.count }),
        { income: 0, expense: 0, net: 0, count: 0 }
      )
      return { tot, ...finance.dailyDetailsRange(f), region: regionName(f?.region_id) }
    })
    await openPrintWindow(
      tableHtml({
        title: 'تقرير الجباية اليومية التفصيلي',
        subtitle: `${d.region || 'جميع القواطع'} — ${periodLabel(f?.year, f?.year ? f.month : null)}`,
        headers: ['التاريخ', 'الوقت', 'القاطع', 'النوع', 'المبلغ', 'البيان', 'بواسطة'],
        rows: d.rows.map((t) => [
          t.date,
          t.created_at.slice(11, 16),
          t.region_name || 'عام',
          t.type === 'income' ? 'إيراد' : 'مصروف',
          money(t.amount),
          t.note || '',
          t.created_by || ''
        ]),
        rowClasses: d.rows.map((t) => ['', '', '', t.type === 'income' ? 'paid' : 'unpaid', '', '', '']),
        footer: ['الصافي', '', '', '', money(d.tot.net), `إيرادات ${money(d.tot.income)} — مصروفات ${money(d.tot.expense)}`, ''],
        landscape: true,
        count: d.tot.count,
        note: d.truncated ? truncatedNote(d.rows.length, d.tot.count) : undefined
      }),
      'تقرير الجباية اليومية التفصيلي'
    )
  })

  // ---- settings / data
  handleUi('settings:get', () => loadSettings())
  handleUi('settings:save', async (patch: Partial<Settings>) => {
    // تغيير المظهر مسموح للجميع؛ باقي الإعدادات للمدير
    const keys = Object.keys(patch)
    if (!(keys.length === 1 && keys[0] === 'theme')) requirePerm('settings', 'edit')
    const saved = saveSettings(patch)
    if ('backup_path' in patch || 'backup_path2' in patch) {
      // تغيّر مكان النسخ: ننسخ فوراً ليظهر للمستخدم إن كان المجلد يعمل (ننتظر قليلاً ثم يستمر النسخ في الخلفية)
      const job = backupNow()
        .then(() => mirrorSettled())
        .catch((e) => logError(e, 'backup after settings'))
      await settleWithin(job, 8000)
    }
    return saved
  })
  handle('settings:info', () => {
    requirePerm('settings', 'edit')
    return { db: getDbPath(), backups: backupDir(), userDir: userDir(), version: app.getVersion(), stats: dataStats() }
  })
  handleUi('settings:logo', () => logoDataUrl())
  handleUi('settings:pickLogo', async () => {
    requirePerm('settings', 'edit')
    const r = await openDialog({ filters: [{ name: 'صور', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    requirePerm('settings', 'edit')
    const src = r.filePaths[0]
    // ننسخ الصورة الجديدة أولاً ثم نحذف القديمة، فلا يضيع الشعار إن فشل النسخ
    const ext = path.extname(src).toLowerCase() === '.png' ? '.png' : '.jpg'
    const dest = path.join(userDir(), 'receipt_logo' + ext)
    await fs.promises.copyFile(src, dest + '.tmp')
    for (const e of ['.png', '.jpg', '.jpeg']) fs.rmSync(path.join(userDir(), 'receipt_logo' + e), { force: true })
    fs.renameSync(dest + '.tmp', dest)
    return logoDataUrl()
  })
  handleUi('settings:pickFolder', async () => {
    requirePerm('settings', 'edit')
    const r = await openDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handleUi('backup:create', async () => {
    requirePerm('settings', 'edit')
    // طلب صريح من المستخدم: نسخة جديدة حتى لو لم تتغيّر البيانات
    const out = await backupNow({ force: true })
    // النسخ إلى المجلد الإضافي يُنتظر قليلاً لتظهر حالته للمستخدم، ثم يستمر في الخلفية إن طال
    await settleWithin(mirrorSettled(), 8000)
    return out
  })
  handleUi('backup:status', async () => {
    requirePerm('settings')
    return backupStatus()
  })
  handleUi('backup:list', async () => {
    requirePerm('settings', 'edit')
    return listBackups()
  })
  handleUi('backup:restore', async (file: string) => {
    await dbJob(async () => {
      requirePerm('settings', 'edit')
      const buf = await readBackupFile(file)
      // تُفحص النسخة كاملة قبل أي تغيير: نسخة أُخذت من قاعدة تالفة، أو ملف من النظام السابق، لا تحلّ محل البيانات الحالية
      const problem = await checkDatabaseBytes(buf)
      if (problem)
        throw new AppError(
          problem.includes('ليس قاعدة بيانات هذا البرنامج')
            ? 'هذا الملف ليس نسخة من بيانات هذا البرنامج. لملفات النظام السابق استعمل «استيراد من النظام السابق».'
            : `هذه النسخة تالفة ولا يمكن استرجاعها (${problem}). البيانات الحالية لم تتغيّر؛ اختر نسخة أخرى.`
        )
      await createBackup() // نسخة أمان من البيانات الحالية قبل الاستبدال
      await replaceDatabase(buf) // تُكتب على القرص ذرّياً ثم تُفعَّل
    })
    // تسجيل الخروج عملية مستقلة: تعذّر حفظ سجلّها لا يُفشل استرجاعاً اكتمل فعلاً
    await dbJob(() => people.logout(), true)
    return true
  })
  // نسخة من مفتاح التشفير يحفظها المستخدم خارج الجهاز: بدونه لا تُفتح النسخ الاحتياطية إن تلف قرص هذا الجهاز
  handleUi('backup:exportKey', async () => {
    requirePerm('settings', 'edit')
    const opts = {
      title: 'حفظ نسخة من مفتاح النسخ الاحتياطية',
      defaultPath: path.join(app.getPath('documents'), 'backup.key'),
      filters: [{ name: 'مفتاح النسخ الاحتياطية', extensions: ['key'] }]
    }
    const w = getWindow()
    const r = w && !w.isDestroyed() ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    const key = getKey()
    writeFileDurableSync(r.filePath, key)
    if (fs.readFileSync(r.filePath, 'utf-8').trim() !== key) throw new AppError('تعذّر التحقق من ملف المفتاح بعد كتابته. اختر مكاناً آخر.')
    return r.filePath
  })
  handleUi('backup:pickFile', async () => {
    requirePerm('settings', 'edit')
    const r = await openDialog({
      filters: [{ name: 'قاعدة بيانات أو نسخة احتياطية', extensions: ['db', 'enc', 'sqlite'] }],
      properties: ['openFile']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handleUi('import:legacy', async (file: string) => {
    const res = await dbJob(async () => {
      requirePerm('settings', 'edit')
      await createBackup()
      return importLegacy(file)
    })
    await dbJob(() => people.logout(), true)
    return res
  })
  handleUi('import:excel', async () => {
    requirePerm('settings', 'edit')
    const r = await openDialog({ filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }], properties: ['openFile'] })
    if (r.canceled || !r.filePaths[0]) return null
    return dbJob(async () => {
      requirePerm('settings', 'edit')
      await createBackup()
      return importExcel(r.filePaths[0])
    })
  })
}
