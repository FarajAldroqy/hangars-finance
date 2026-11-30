// اختبار شامل لمنطق العمل — يُشغَّل عبر Electron: npm run test:logic
import { app } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-test-'))
app.setPath('userData', tmp)
app.setPath('documents', tmp)

let passed = 0
let failed = 0
function ok(cond: unknown, name: string) {
  if (cond) passed++
  else {
    failed++
    console.log('  ✗ FAIL:', name)
  }
}
async function throws(fn: () => unknown, name: string, contains?: string) {
  try {
    await fn()
    failed++
    console.log('  ✗ FAIL (no throw):', name)
  } catch (e) {
    if (contains && !String((e as Error).message).includes(contains)) {
      failed++
      console.log('  ✗ FAIL (wrong msg):', name, (e as Error).message)
    } else passed++
  }
}

process.on('unhandledRejection', (e) => { console.error(e); app.exit(1) })
app.whenReady().then(async () => {
  const db = await import('../src/main/db')
  const property = await import('../src/main/services/property')
  const payments = await import('../src/main/services/payments')
  const finance = await import('../src/main/services/finance')
  const people = await import('../src/main/services/people')
  const { dashboard } = await import('../src/main/services/dashboard')
  const importer = await import('../src/main/services/importer')
  const backup = await import('../src/main/backup')
  const { receiptHtml } = await import('../src/main/print')
  const fmt = await import('../src/shared/format')
  const { saveSettings } = await import('../src/main/settings')

  await db.openDatabase(path.join(tmp, 'rental.db'))
  const d = new Date()
  const Y = d.getFullYear()
  const M = d.getMonth() + 1
  const shift = (k: number) => {
    const x = new Date(Y, M - 1 + k, 1)
    return { y: x.getFullYear(), m: x.getMonth() + 1, s: `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-01` }
  }

  console.log('— المصادقة والصلاحيات')
  await throws(() => property.listRegions(), 'requires login', 'تسجيل الدخول')
  await throws(() => people.login('admin', 'wrong'), 'wrong password')
  const admin = people.login('admin', 'admin123')
  ok(admin.role === 'admin', 'admin login')
  ok(people.usingDefaultPassword(), 'default password detected')

  console.log('— المناطق والمتاجر')
  const r1 = property.createRegion('الفندق')
  await throws(() => property.createRegion('الفندق'), 'duplicate region', 'نفس الاسم')
  const s1 = property.createStore(r1, '١٠', 350) // أرقام عربية
  const s2 = property.createStore(r1, '2', 400)
  const s3 = property.createStore(r1, '3', 500)
  await throws(() => property.createStore(r1, '10', 1), 'duplicate store code', 'موجودة مسبقاً')
  let list = property.listStores(r1)
  ok(list.length === 3 && list[0].code === '2' && list[2].code === '10', 'numeric code sort + arabic digits')
  ok(list.every((s) => s.status === 'vacant'), 'all vacant')

  console.log('— المستأجرون والحالات')
  const start3 = shift(-3)
  const t1 = property.assignTenant(s1, { full_name: 'محمد علي', phone: '٠٩١٢٣', start_date: start3.s })
  await throws(() => property.assignTenant(s1, { full_name: 'x', start_date: start3.s }), 'store already rented', 'مؤجّر')
  property.assignTenant(s2, { full_name: 'أحمد', start_date: shift(0).s })
  property.assignTenant(s3, { full_name: 'سالم', start_date: shift(2).s }) // عقد مستقبلي
  list = property.listStores(r1)
  const st1 = list.find((s) => s.id === s1)!
  const st2 = list.find((s) => s.id === s2)!
  const st3 = list.find((s) => s.id === s3)!
  ok(st1.tenant_phone === '09123', 'phone digits normalized')
  ok(st1.debt_months === 4, `debts = 4 (got ${st1.debt_months})`)
  ok(st3.status === 'future', 'future contract')
  ok(st2.status === 'unpaid', `first month never late (got ${st2.status})`)
  const expectedCur = d.getDate() > 10 ? 'late' : 'unpaid'
  ok(st1.status === expectedCur, `current month status ${expectedCur} (got ${st1.status})`)

  const due = payments.getDueMonths(s1)
  const past = due.filter((x) => !x.is_future && !x.is_current)
  ok(past.length === 3, 'three overdue months')
  // الشهر الأول من العقد مُمهل حتى العاشر من الشهر التالي — وقد مضى، فهو متأخر
  ok(past.every((x) => x.late && x.penalty === 35 && x.total === 385), 'penalty 10% on overdue months')
  ok(due.some((x) => x.is_future), 'future months available for prepayment')

  console.log('— السداد والإيصالات والخزينة')
  const rn = payments.pay({
    store_id: s1,
    note: 'دفعة أولى',
    items: past.slice(0, 2).map((x) => ({ year: x.year, month: x.month, amount: x.total, penalty: x.penalty }))
  })
  ok(new RegExp(`^${Y}/${String(M).padStart(2, '0')}/0001$`).test(rn), `receipt format ${rn}`)
  await throws(() => payments.pay({ store_id: s1, note: '', items: [{ year: past[0].year, month: past[0].month, amount: 1, penalty: 0 }] }), 'double payment', 'مدفوع مسبقاً')
  const rn2 = payments.pay({ store_id: s2, note: '', items: [{ year: Y, month: M, amount: 400, penalty: 0 }] })
  ok(rn2.endsWith('/0002'), 'receipt counter increments')
  ok(finance.balance() === 385 * 2 + 400, `balance after payments (${finance.balance()})`)
  list = property.listStores(r1)
  ok(list.find((s) => s.id === s2)!.status === 'paid', 'store 2 paid')
  // دفع الشهر الحالي للمتجر 1 مع بقاء متأخرات → partial
  const rn3 = payments.pay({ store_id: s1, note: '', items: [{ year: Y, month: M, amount: 350, penalty: 0 }] })
  ok(property.listStores(r1).find((s) => s.id === s1)!.status === 'partial', 'partial status (paid but older debts)')
  const rd = payments.receiptDetails(rn)
  ok(rd.payments.length === 2 && rd.total === 770 && rd.region_name === 'الفندق', 'receipt details')
  const html = receiptHtml(rd)
  ok(html.includes('سبعمائة وسبعون دينار ليبي') && html.includes(rn), 'receipt html + amount words')
  ok((html.match(/class="receipt"/g) || []).length === 1 && html.includes('size:A5'), 'single A5 receipt')
  ok(payments.getMonthStatuses(s1).filter((m) => m.paid).length === 3, 'month statuses')

  console.log('— تعديل وحذف الدفعات')
  const pid = payments.getMonthStatuses(s1).find((m) => m.receipt_number === rn3)!.payment_id!
  payments.updatePayment(pid, 300, 'خصم')
  ok(finance.balance() === 385 * 2 + 400 + 300, 'edit payment syncs treasury')
  ok(payments.deleteReceipt(rn) === 2, 'delete receipt count')
  ok(finance.balance() === 400 + 300, 'delete receipt removes incomes')

  console.log('— الجباية اليومية')
  finance.addDaily('income', 120, r1, 'رسوم')
  finance.addDaily('income', 80, null, '')
  await throws(() => finance.addDaily('expense', 999999, r1, ''), 'expense over balance', 'رصيد')
  finance.addDaily('expense', 50, r1, 'صيانة')
  const rows = finance.dailyRows({ year: Y, month: M })
  ok(rows.length === 1 && rows[0].income === 200 && rows[0].expense === 50 && rows[0].net === 150, 'daily aggregate')
  ok(finance.dailyRows({ year: Y, month: M, region_id: r1 })[0].income === 120, 'daily region filter')
  ok(finance.balance() === 700 + 150, 'daily feeds treasury')
  const tr = finance.treasury({ region_id: r1 })
  ok(tr.incomes.some((i) => i.amount === 120) && !tr.incomes.some((i) => i.amount === 80) && tr.expenses.length === 1 && tr.expenses[0].amount === 50, 'treasury region filter')
  const nd = new Date(), todayStr = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-${String(nd.getDate()).padStart(2, '0')}`
  ok(finance.treasury({ from: todayStr, to: todayStr }).incomes.length === finance.treasury({}).incomes.length, 'treasury date range includes today')
  ok(finance.treasury({ from: '2000-01-01', to: '2000-12-31' }).incomes.length === 0, 'treasury date range excludes other dates')
  const det = finance.dailyDetails(rows[0].date, null)
  finance.deleteDaily(det.find((x) => x.type === 'expense')!.id)
  ok(finance.balance() === 700 + 200, 'delete daily removes treasury entry')
  await throws(() => finance.deleteTreasuryEntry('income', finance.treasury({}).incomes.find((i) => !i.manual)!.id), 'cannot delete linked entry', 'مرتبط')

  console.log('— الجباية الشهرية ولوحة التحكم')
  const mrows = finance.monthlyRows(Y, M, null)
  ok(mrows.length === 1 && mrows[0].total === 700 && mrows[0].first_receipt === rn2, 'monthly rows (no duplicated year)')
  const dash = dashboard(Y, M)
  ok(dash.stores === 3 && dash.rented === 3 && dash.regions === 1 && dash.monthly.length === 12, 'dashboard counts')

  console.log('— الموظفون والرواتب')
  people.addEmployee({ full_name: 'موظف', username: 'staff1', password: '1234', role: 'staff', salary: 500 })
  await throws(() => people.addEmployee({ full_name: 'x', username: 'STAFF1', password: '1234', role: 'staff', salary: 0 }), 'duplicate username', 'مستخدم مسبقاً')
  const emp = people.listEmployees().find((e) => e.username === 'staff1')!
  people.paySalary(emp.id, Y, M)
  ok(finance.balance() === 900 - 500, 'salary deducted from treasury')
  await throws(() => people.paySalary(emp.id, Y, M), 'salary twice', 'مسبقاً')
  await throws(() => people.deleteEmployee(emp.id), 'delete employee with salaries blocked', 'أوقف')
  await throws(() => people.updateEmployee(admin.id, { full_name: 'a', username: 'admin', role: 'staff', salary: 0 }), 'last admin protected', 'آخر مدير')

  console.log('— صلاحيات الموظف')
  people.logout()
  people.login('staff1', '1234')
  ok(property.listStores(r1).length === 3, 'staff can view stores')
  await throws(() => property.createRegion('x'), 'staff cannot add region', 'صلاحية')
  await throws(() => finance.treasury({}), 'staff cannot view treasury', 'صلاحية')
  await throws(() => payments.deleteReceipt(rn2), 'staff cannot delete receipt', 'صلاحية')
  people.logout()
  people.login('admin', 'admin123')

  console.log('— حذف مستأجر ومتجر')
  property.deleteTenant(t1)
  ok(property.listStores(r1).find((s) => s.id === s1)!.status === 'vacant', 'tenant delete -> vacant')
  property.deleteStore(s2)
  ok(property.listStores(r1).length === 2 && finance.treasury({}).incomes.every((i) => !i.reason.includes(rn2)), 'store delete cascades incomes')

  console.log('— التفقيط')
  ok(fmt.intToArabicWords(1250) === 'ألف ومائتان وخمسون', `words 1250: ${fmt.intToArabicWords(1250)}`)
  ok(fmt.intToArabicWords(23000) === 'ثلاثة وعشرون ألف', `words 23000: ${fmt.intToArabicWords(23000)}`)
  ok(fmt.amountToArabicWords(350.5) === 'ثلاثمائة وخمسون دينار وخمسمائة درهم', fmt.amountToArabicWords(350.5))

  console.log('— النسخ الاحتياطي')
  saveSettings({ backup_path: path.join(tmp, 'bk') })
  const bk = backup.createBackup()
  ok(fs.existsSync(bk) && bk.endsWith('.enc'), 'backup created')
  const buf = await backup.readBackupFile(bk)
  ok(await db.isValidSqlite(buf), 'backup decrypts')
  for (let i = 0; i < 7; i++) backup.createBackup()
  ok(backup.listBackups().length <= 5, 'backups pruned to 5')

  console.log('— الاستيراد من النظام القديم (.enc بالمفتاح القديم)')
  const legacy = process.env.LEGACY_ENC
  if (legacy) {
  const res = await importer.importLegacy(legacy)
  ok(res.regions === 7 && res.stores === 527 && res.tenants === 512, `legacy counts ${JSON.stringify(res)}`)
  people.logout()
  people.login('admin', 'admin123')
  const ten = property.listTenants(null)
  ok(ten.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.created_at)), 'legacy dates normalized (2026-6-01 -> 2026-06-01)')
  const allStores = property.listStores(null)
  ok(allStores.length === 527, 'all stores listed after import')
  const t0 = performance.now()
  property.listStores(null)
  dashboard(Y, M)
  ok(performance.now() - t0 < 1500, `performance ok (${Math.round(performance.now() - t0)}ms for 527 stores + dashboard)`)
  } else console.log('  (تخطّي: عيّن LEGACY_ENC لمسار نسخة قديمة)')

  console.log(`\nالنتيجة: ${passed} ناجح، ${failed} فاشل`)
  db.closeDatabase()
  fs.rmSync(tmp, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
})
