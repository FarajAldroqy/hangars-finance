// اختبار شامل لمنطق العمل — يُشغَّل عبر Electron: npm run test:logic
import { app, BrowserWindow } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import type { TreasuryFilter } from '../src/shared/types'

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
  const trInc = finance.treasuryEntries('income', { region_id: r1 }, 1, 500).rows
  const trExp = finance.treasuryEntries('expense', { region_id: r1 }, 1, 500).rows
  const trSum = finance.treasury({ region_id: r1 })
  ok(trInc.some((i) => i.amount === 120) && !trInc.some((i) => i.amount === 80) && trExp.length === 1 && trExp[0].amount === 50, 'treasury region filter')
  ok(trSum.income_count === trInc.length && trSum.expense_count === 1 && trSum.expense_total === 50 && trSum.income_total === trInc.reduce((a, i) => a + i.amount, 0), 'treasury region summary matches its entries')
  const nd = new Date(), todayStr = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-${String(nd.getDate()).padStart(2, '0')}`
  ok(finance.treasury({ from: todayStr, to: todayStr }).income_count === finance.treasury({}).income_count && finance.treasury({}).income_count > 0, 'treasury date range includes today')
  ok(finance.treasury({ from: '2000-01-01', to: '2000-12-31' }).income_count === 0 && finance.treasuryEntries('income', { from: '2000-01-01', to: '2000-12-31' }).rows.length === 0, 'treasury date range excludes other dates')
  const det = finance.dailyDetails(rows[0].date, null)
  finance.deleteDaily(det.find((x) => x.type === 'expense')!.id)
  ok(finance.balance() === 700 + 200, 'delete daily removes treasury entry')
  await throws(() => finance.deleteTreasuryEntry('income', finance.treasuryEntries('income', {}, 1, 500).rows.find((i) => !i.manual)!.id), 'cannot delete linked entry', 'مرتبط')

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
  ok(property.listStores(r1).length === 2 && finance.treasuryEntries('income', {}, 1, 500).rows.every((i) => !i.reason.includes(rn2)), 'store delete cascades incomes')

  console.log('— التفقيط')
  ok(fmt.intToArabicWords(1250) === 'ألف ومائتان وخمسون', `words 1250: ${fmt.intToArabicWords(1250)}`)
  ok(fmt.intToArabicWords(23000) === 'ثلاثة وعشرون ألف', `words 23000: ${fmt.intToArabicWords(23000)}`)
  ok(fmt.amountToArabicWords(350.5) === 'ثلاثمائة وخمسون دينار وخمسمائة درهم', fmt.amountToArabicWords(350.5))

  console.log('— النسخ الاحتياطي')
  saveSettings({ backup_path: path.join(tmp, 'bk') })
  const bk = await backup.createBackup()
  ok(fs.existsSync(bk) && bk.endsWith('.enc'), 'backup created')
  const buf = await backup.readBackupFile(bk)
  ok(await db.isValidSqlite(buf), 'backup decrypts')
  ok(buf.equals(db.exportBuffer()), 'backup content equals the database')
  ok((await backup.createBackup()) === bk && (await backup.listBackups()).length === 1, 'unchanged data does not create a duplicate backup')
  for (let i = 0; i < 7; i++) await backup.createBackup({ force: true })
  const kept = (await backup.listBackups()).length
  ok(kept === 5 || (kept === 6 && new Date().getHours() === 0), `backups pruned to the 5 most recent (${kept})`)
  ok(!fs.readdirSync(path.join(tmp, 'bk')).some((f) => f.endsWith('.part')), 'no partial backup files left')

  await extraTests({ db, property, payments, finance, people, dashboard, backup, tmp, Y, M, shift, ok, throws })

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
  await db.closeDatabase()
  ok(!fs.existsSync(path.join(tmp, 'rental.db.running')), 'clean close removes the running marker')
  fs.rmSync(tmp, { recursive: true, force: true })
  app.exit(failed ? 1 : 0)
})

// ============================================================================
// اختبارات الأداء والاعتمادية: مطابقة المنطق الأصلي، الصفحات، الحفظ الذرّي، الاسترجاع بعد العطل
// ============================================================================
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function extraTests(c: any): Promise<void> {
  const { db, property, payments, finance, people, dashboard, backup, tmp, Y, M, ok, throws } = c
  const rules = await import('../src/main/services/rules')
  const period = await import('../src/main/services/period')
  const importer = await import('../src/main/services/importer')
  const ipc = await import('../src/main/ipc')
  const fernet = await import('../src/main/fernet')
  const fmt = await import('../src/shared/format')
  const { tableHtml } = await import('../src/main/print')
  const XLSX = await import('xlsx')
  const bcrypt = (await import('bcryptjs')).default
  const file = path.join(tmp, 'rental.db')
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6
  let seed = 20260101
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const cur = rules.nowYm()
  const ymd = (idx: number): string => `${rules.ymYear(idx)}-${String(rules.ymMonth(idx)).padStart(2, '0')}-01`
  const STATUS_KEYS = ['paid', 'partial', 'unpaid', 'late', 'vacant', 'future']

  /** المنطق الأصلي (قبل التحسين): تُحمَّل دفعات كل متجر وتُحسب حالته بـ computeStatus/countDebts */
  const oracle = (targetIdx: number): Map<number, { status: string; debt: number }> => {
    const m = new Map<number, { status: string; debt: number }>()
    const now = new Date()
    const stores = db.all(
      'SELECT s.id, t.id AS tenant_id, t.created_at AS contract_start FROM stores s LEFT JOIN tenants t ON t.store_id = s.id'
    ) as { id: number; tenant_id: number | null; contract_start: string | null }[]
    for (const s of stores) {
      const paid = new Set<number>(
        s.tenant_id == null
          ? []
          : (db.all('SELECT year, month FROM payments WHERE store_id = ? AND tenant_id = ?', [s.id, s.tenant_id]) as { year: number; month: number }[]).map((p) =>
              rules.ym(p.year, p.month)
            )
      )
      const inp = property.statusInput(s, paid)
      m.set(s.id, { status: rules.computeStatus(targetIdx, inp, now), debt: rules.countDebts(inp, cur) })
    }
    return m
  }
  const statusMismatches = (from: number, to: number, regionId: number | null, seen?: Set<string>): number => {
    let bad = 0
    for (let t = from; t <= to; t++) {
      const exp = oracle(t)
      const y = rules.ymYear(t)
      const mo = rules.ymMonth(t)
      const lists = [property.listStores(null, y, mo)]
      if (regionId) lists.push(property.listStores(regionId, y, mo))
      for (const list of lists)
        for (const s of list) {
          const e = exp.get(s.id)!
          seen?.add(e.status)
          if (e.status !== s.status || e.debt !== s.debt_months) bad++
        }
      const tally: Record<string, number> = Object.fromEntries(STATUS_KEYS.map((k) => [k, 0]))
      for (const e of exp.values()) tally[e.status]++
      const d = dashboard(y, mo)
      if (STATUS_KEYS.some((k) => tally[k] !== d.status[k]) || d.stores !== exp.size) bad++
    }
    return bad
  }

  // -------------------------------------------------------------- الفهارس وخطط الاستعلام
  console.log('— الفهارس وخطط الاستعلام')
  const idx = new Set((db.all("SELECT name FROM sqlite_master WHERE type = 'index'") as { name: string }[]).map((r) => r.name))
  const wanted = ['idx_stores_region', 'idx_payments_tenant', 'idx_payments_period', 'idx_receipts_store', 'idx_receipts_tenant', 'idx_incomes_payment', 'idx_incomes_daily', 'idx_incomes_created', 'idx_expenses_salary', 'idx_expenses_daily', 'idx_expenses_created']
  ok(wanted.every((n) => idx.has(n)), `performance indexes exist (missing: ${wanted.filter((n) => !idx.has(n)).join(',') || 'none'})`)
  const plan = (sql: string, params: unknown[] = []): string =>
    (db.all('EXPLAIN QUERY PLAN ' + sql, params) as { detail: string }[]).map((r) => r.detail).join(' | ')
  ok(/idx_incomes_payment/.test(plan('DELETE FROM incomes WHERE payment_id IN (SELECT id FROM payments WHERE store_id = ?)', [1])), 'income cleanup uses the payment index')
  ok(/idx_incomes_created/.test(plan('SELECT COUNT(*), SUM(amount) FROM incomes WHERE created_at >= ? AND created_at < ?', ['2026-01-01', '2027-01-01'])), 'treasury period uses the date index')
  ok(/USING (COVERING )?INDEX/.test(plan('SELECT MAX(CAST(SUBSTR(receipt_number, 9) AS INTEGER)) FROM receipts WHERE receipt_number >= ? AND receipt_number < ?', ['2026/01/', '2026/010'])), 'receipt counter uses the unique index')
  ok(/idx_payments_created/.test(plan('SELECT SUM(amount) FROM payments WHERE created_at >= ? AND created_at < ?', ['2026-01-01', '2026-02-01'])), 'payments by paid date use the date index')
  ok(Number(db.scalar('PRAGMA foreign_keys')) === 1, 'foreign keys enforced')

  // -------------------------------------------------------------- مطابقة حالات المتاجر
  console.log('— حالات المتاجر: الحساب المجمّع = المنطق الأصلي')
  const rEq = property.createRegion('مطابقة الحالات')
  const names = ['أحمد إبراهيم', 'إسراء عبدالله', 'مؤمن الهادي', 'فاطمة الزهراء', 'عُمَر علي']
  const eqStores: number[] = []
  const payAll = (sid: number, months: number[], amount: number): void => {
    const items = months.map((m) => ({ year: rules.ymYear(m), month: rules.ymMonth(m), amount, penalty: 0 }))
    while (items.length) payments.pay({ store_id: sid, note: '', items: items.splice(0, 1 + Math.floor(rnd() * 3)) })
  }
  for (let i = 1; i <= 45; i++) {
    const sid = property.createStore(rEq, String(i), 100 + i)
    eqStores.push(sid)
    if (i % 9 === 0) continue // شاغر
    const startIdx = cur - Math.floor(rnd() * 30) + (i % 11 === 0 ? 33 : 0)
    property.assignTenant(sid, { full_name: `${names[i % names.length]} ${i}`, start_date: ymd(startIdx) })
    const months: number[] = []
    for (let m = startIdx - 3; m <= cur + 4; m++) if (rnd() < (i % 4 === 0 ? 0.97 : 0.55)) months.push(m)
    payAll(sid, months, 100 + i)
  }
  // حالات مضمونة: مدفوع بالكامل، مدفوع مع متأخرات، غير مدفوع، عقد مستقبلي
  const mk = (code: string, startOffset: number, paidOffsets: number[]): number => {
    const sid = property.createStore(rEq, code, 250)
    property.assignTenant(sid, { full_name: `مستأجر ${code}`, start_date: ymd(cur + startOffset) })
    payAll(sid, paidOffsets.map((o) => cur + o), 250)
    eqStores.push(sid)
    return sid
  }
  mk('P1', -5, [-5, -4, -3, -2, -1, 0])
  mk('P2', -5, [0])
  mk('P3', -5, [])
  mk('P4', 2, [])
  mk('P5', 0, [0, 1, 2])
  // صيغ تواريخ قديمة/غير معتادة (تُكتب مباشرة كما قد توجد في قاعدة قديمة)
  const tOf = (sid: number): number => (db.get('SELECT id FROM tenants WHERE store_id = ?', [sid]) as { id: number }).id
  db.run('UPDATE tenants SET created_at = ? WHERE id = ?', [' ' + ymd(cur - 7), tOf(eqStores[0])])
  db.run('UPDATE tenants SET created_at = ? WHERE id = ?', [`${rules.ymYear(cur - 9)}-${rules.ymMonth(cur - 9)}-01`, tOf(eqStores[1])])
  db.run('UPDATE tenants SET created_at = ? WHERE id = ?', [ymd(cur - 4).replace(/-/g, '/'), tOf(eqStores[2])])
  db.run('UPDATE tenants SET created_at = ? WHERE id = ?', ['غير معروف', tOf(eqStores[3])])
  // لكل صيغة: دفعات قبل بداية العقد وبعدها (التي قبلها لا تُحتسب) — يختبر مسار الحساب الدقيق للصيغ غير المعتادة
  const S0 = cur - 6
  const dateFormats = [' ' + ymd(S0), `${rules.ymYear(S0)}-${rules.ymMonth(S0)}-01`, ymd(S0).replace(/-/g, '/'), `${ymd(S0)} 08:30:00`, `\t${ymd(S0)}`]
  dateFormats.forEach((f, i) => {
    const sid = property.createStore(rEq, `F${i + 1}`, 180)
    property.assignTenant(sid, { full_name: `صيغة تاريخ ${i + 1}`, start_date: ymd(S0) })
    payAll(sid, [S0 - 3, S0 - 2, S0, S0 + 1, cur], 180)
    db.run('UPDATE tenants SET created_at = ? WHERE id = ?', [f, tOf(sid)])
    eqStores.push(sid)
  })
  const seenStatus = new Set<string>()
  const bad = statusMismatches(cur - 14, cur + 3, rEq, seenStatus)
  ok(bad === 0, `store statuses and debts equal the original algorithm for 18 target months (${bad} mismatches)`)
  ok(seenStatus.size === 6, `all six statuses covered (${[...seenStatus].join(',')})`)
  const expNow = oracle(cur)
  ok(eqStores.every((id) => { const s = property.getStore(id)!; const e = expNow.get(id)!; return s.status === e.status && s.debt_months === e.debt }), 'getStore matches too')
  ok(eqStores.slice(-5).every((id) => property.getStore(id)!.debt_months === 4 && property.getStore(id)!.status === 'partial'), 'unusual date formats: payments before the contract start are not counted')

  // -------------------------------------------------------------- الصفحات والمجاميع والبحث
  console.log('— المدفوعات: الصفحات والمجاميع والبحث')
  const stamps = [`${Y - 1}-12-31 23:59:59`, `${Y}-01-01 00:00:00`, `${Y}-01-31 23:59:59`, `${Y}-02-01 00:00:00`, `${Y - 1}-02-28 12:00:00`, `${Y + 1}-01-01 00:00:00`]
  ;(db.all('SELECT id FROM payments ORDER BY id') as { id: number }[]).forEach((r, i) => {
    if (i % 5 === 0) db.run('UPDATE payments SET created_at = ? WHERE id = ?', [stamps[(i / 5) % stamps.length], r.id])
  })
  type P = { id: number; year: number; month: number; amount: number; created_at: string; receipt_number: string | null; store_id: number; region_id: number; store_code: string; tenant_name: string | null }
  const allP = db.all(
    `SELECT p.id, p.year, p.month, p.amount, p.created_at, p.receipt_number, p.store_id, s.region_id, s.code AS store_code, t.full_name AS tenant_name
     FROM payments p JOIN stores s ON s.id = p.store_id LEFT JOIN tenants t ON t.id = p.tenant_id`
  ) as P[]
  ok(allP.length > 400, `enough payments for paging tests (${allP.length})`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const expectPays = (f: any): P[] =>
    allP
      .filter((p) => {
        if (f.store_id && p.store_id !== f.store_id) return false
        if (f.region_id && p.region_id !== f.region_id) return false
        if (f.year) {
          if (f.by === 'paid') {
            // دلالة النسخة الأصلية: SUBSTR(created_at,1,4) و SUBSTR(created_at,6,2)
            if (p.created_at.slice(0, 4) !== String(f.year)) return false
            if (f.month && p.created_at.slice(5, 7) !== String(f.month).padStart(2, '0')) return false
          } else {
            if (p.year !== f.year) return false
            if (f.month && p.month !== f.month) return false
          }
        }
        const q = (f.q || '').trim()
        const nq = fmt.normalizeArabic(q)
        if (q && nq)
          return (
            fmt.normalizeArabic(p.tenant_name || '').includes(nq) ||
            fmt.normalizeArabic(p.store_code || '').includes(nq) ||
            (p.receipt_number || '').toLowerCase().includes(fmt.toLatinDigits(q).toLowerCase())
          )
        return true
      })
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
  const r1id = (db.get("SELECT id FROM regions WHERE name = 'الفندق'") as { id: number }).id
  const filters = [
    {},
    { region_id: rEq },
    { region_id: r1id },
    { store_id: eqStores[4] },
    { year: Y },
    { year: Y, month: M },
    { year: Y - 1 },
    { by: 'paid', year: Y },
    { by: 'paid', year: Y, month: 1 },
    { by: 'paid', year: Y, month: 2 },
    { by: 'paid', year: Y, month: M },
    { by: 'paid', year: Y - 1 },
    { by: 'paid', year: Y - 1, month: 12 },
    { by: 'paid', year: Y + 1 },
    { by: 'paid', year: Y, month: M, region_id: rEq },
    { q: 'احمد ابراهيم' },
    { q: 'أَحمد' },
    { q: 'اسراء' },
    { q: 'مئمن' },
    { q: 'فاطمه', year: Y, month: M },
    { q: '٤' },
    { q: 'P1' },
    { q: 'p1' },
    { q: '/0003' },
    { q: `${Y}/` },
    { q: '%' },
    { q: '_' },
    { q: ' ً ' },
    { q: 'لا يوجد مستأجر بهذا الاسم' }
  ]
  let pageBad = 0
  const pageBadNames: string[] = []
  for (const f of filters) {
    const exp = expectPays(f)
    const sum = payments.paymentsSummary(f)
    const receipts = new Set(exp.map((p) => p.receipt_number).filter(Boolean)).size
    let good = sum.total === exp.length && near(sum.sum, exp.reduce((s, p) => s + p.amount, 0)) && sum.receipts === receipts
    const size = exp.length > 200 ? 100 : 7
    const got: number[] = []
    for (let pg = 1; ; pg++) {
      const r = payments.listPayments(f, pg, size)
      if (r.total !== exp.length || r.page !== pg || r.rows.length > size) good = false
      got.push(...r.rows.map((p: { id: number }) => p.id))
      if (pg * size >= r.total) break
    }
    if (got.length !== exp.length || got.some((id, i) => id !== exp[i].id)) good = false
    const rep = payments.paymentsReport(f)
    if (rep.rows.length !== exp.length || rep.truncated || rep.summary.total !== exp.length) good = false
    if (!good) {
      pageBad++
      pageBadNames.push(JSON.stringify(f))
    }
  }
  ok(pageBad === 0, `payments paging/summary/search equal the original filter semantics for ${filters.length} filters (bad: ${pageBadNames.join(' ; ') || 'none'})`)
  ok(expectPays({ q: 'احمد ابراهيم' }).length > 0 && expectPays({ q: 'مئمن' }).length > 0 && expectPays({ q: '%' }).length === 0, 'search samples are meaningful')
  const total = allP.length
  const lastPage = payments.listPayments({}, 99999, 25)
  ok(lastPage.page === Math.ceil(total / 25) && lastPage.rows.length === (total % 25 || 25), 'page beyond the end is clamped to the last page')
  ok(payments.listPayments({}, 1, 100000).rows.length === Math.min(total, period.MAX_PAGE_SIZE), 'page size is capped')
  ok(payments.listPayments({}, 0, 0).rows.length === Math.min(total, period.DEFAULT_PAGE_SIZE) && payments.listPayments().page === 1, 'defaults for missing page arguments')
  ok(JSON.stringify(period.periodRange(2026, 12)) === '["2026-12-01","2027-01-01"]' && JSON.stringify(period.periodRange(2026, 2, 28)) === '["2026-02-28","2026-03-01"]' && JSON.stringify(period.periodRange(2026)) === '["2026-01-01","2027-01-01"]', 'period ranges')
  const pa = period.pageArgs(99, 25, 60)
  ok(pa.page === 3 && pa.offset === 50 && pa.size === 25 && period.pageArgs(0, 0, 0).page === 1 && period.pageArgs(2, 1e6, 1e9).size === 500, 'pageArgs clamps')

  // -------------------------------------------------------------- الخزينة
  console.log('— الخزينة: الصفحات والمجاميع')
  finance.addIncome(1000, 'إيراد يدوي للاختبار')
  finance.addExpense(10, 'مصروف يدوي للاختبار')
  for (const table of ['incomes', 'expenses'])
    (db.all(`SELECT id FROM ${table} ORDER BY id`) as { id: number }[]).forEach((r, i) => {
      if (i % 4 === 0) db.run(`UPDATE ${table} SET created_at = ? WHERE id = ?`, [stamps[(i / 4) % stamps.length], r.id])
    })
  const D = new Date().getDate()
  const p2 = (n: number): string => String(n).padStart(2, '0')
  const dateFilters: TreasuryFilter[] = [{}, { year: Y }, { year: Y, month: M }, { year: Y, month: M, day: D }, { year: Y - 1 }, { year: Y - 1, month: 12, day: 31 }, { year: Y, month: 1, day: 1 }, { year: Y, month: 1, day: 31 }, { year: Y, month: 2 }, { year: Y + 1 }, { year: Y, day: 5 }]
  // فترات «من–إلى» (الطرفان داخلان) كما في منظومة الهناجر، ومنها حدود تطابق طوابع زمنية على حافة اليوم
  const rangeFilters: TreasuryFilter[] = [
    { from: `${Y}-${p2(M)}-01`, to: `${Y}-${p2(M)}-${p2(D)}` },
    { from: `${Y}-${p2(M)}-${p2(D)}`, to: `${Y}-${p2(M)}-${p2(D)}` },
    { from: `${Y - 1}-12-31`, to: `${Y}-01-01` },
    { from: `${Y}-01-01`, to: `${Y}-01-31` },
    { from: `${Y}-01-31`, to: `${Y}-02-01` },
    { from: `${Y}-02-01` },
    { to: `${Y - 1}-12-31` },
    { to: `${Y}-01-01` },
    { from: `${Y + 1}-01-01`, to: `${Y + 1}-01-01` },
    { from: `${Y}-06-01`, to: `${Y}-01-01` }, // من بعد إلى: لا شيء
    { from: '2000-01-01', to: '2000-12-31' },
    { from: `${Y - 1}-02-28`, to: `${Y - 1}-02-28`, year: Y, month: M } // الفترة المخصصة تتقدّم على السنة/الشهر
  ]
  const regionIds = [null, ...(db.all('SELECT id FROM regions ORDER BY id') as { id: number }[]).map((r) => r.id), 999999]
  /** الاستعلام الأصلي لمنظومة الهناجر (الإصدار 1.0.x) حرفياً: القيود كلها محمّلة ومرتّبة */
  const origTreasury = (kind: 'income' | 'expense', f: TreasuryFilter): { id: number; amount: number; manual: number }[] => {
    const where: string[] = []
    const params: (string | number)[] = []
    if (f.from || f.to) {
      if (f.from) { where.push('substr(x.created_at, 1, 10) >= ?'); params.push(f.from) }
      if (f.to) { where.push('substr(x.created_at, 1, 10) <= ?'); params.push(f.to) }
    } else if (f.year) {
      let prefix = String(f.year)
      if (f.month) {
        prefix += '-' + String(f.month).padStart(2, '0')
        if (f.day) prefix += '-' + String(f.day).padStart(2, '0')
      }
      where.push('x.created_at LIKE ?')
      params.push(prefix + '%')
    }
    const region = f.region_id ? Number(f.region_id) : null
    const sql = (extra: string): string => {
      const all = [...where, ...(region ? [extra] : [])]
      return all.length ? 'WHERE ' + all.join(' AND ') : ''
    }
    const p = region ? [...params, region] : params
    return kind === 'income'
      ? (db.all(
          `SELECT x.id, x.amount, x.reason, x.created_at, (x.payment_id IS NULL AND x.daily_id IS NULL) AS manual
           FROM incomes x
           LEFT JOIN payments pay ON pay.id = x.payment_id
           LEFT JOIN stores st ON st.id = pay.store_id
           LEFT JOIN daily_transactions d ON d.id = x.daily_id
           ${sql('COALESCE(st.region_id, d.region_id) = ?')}
           ORDER BY x.created_at DESC, x.id DESC`,
          p
        ) as { id: number; amount: number; manual: number }[])
      : (db.all(
          `SELECT x.id, x.amount, x.reason, x.created_at, (x.salary_id IS NULL AND x.daily_id IS NULL) AS manual
           FROM expenses x
           LEFT JOIN daily_transactions d ON d.id = x.daily_id
           ${sql('d.region_id = ?')}
           ORDER BY x.created_at DESC, x.id DESC`,
          p
        ) as { id: number; amount: number; manual: number }[])
  }
  let trBad = 0
  let trCases = 0
  let trNonEmpty = 0
  for (const kind of ['income', 'expense'] as const) {
    for (const base of [...dateFilters, ...rangeFilters]) {
      for (const region_id of regionIds) {
        const f: TreasuryFilter = region_id == null ? base : { ...base, region_id }
        const exp = origTreasury(kind, f)
        const expSum = exp.reduce((a, e) => a + e.amount, 0)
        trCases++
        if (exp.length) trNonEmpty++
        const sum = finance.treasury(f)
        let good = kind === 'income' ? sum.income_count === exp.length && near(sum.income_total, expSum) : sum.expense_count === exp.length && near(sum.expense_total, expSum)
        const got: { id: number; manual: number }[] = []
        for (let pg = 1; ; pg++) {
          const r = finance.treasuryEntries(kind, f, pg, 20)
          if (r.total !== exp.length || r.page !== pg) good = false
          got.push(...r.rows)
          if (pg * 20 >= r.total) break
        }
        if (got.length !== exp.length || got.some((g, i) => g.id !== exp[i].id || !!g.manual !== !!exp[i].manual)) good = false
        const rep = finance.treasuryReport(kind, f)
        if (rep.count !== exp.length || !near(rep.total, expSum) || rep.rows.length !== exp.length || rep.truncated) good = false
        if (!good) trBad++
      }
    }
  }
  ok(trCases >= 150 && trNonEmpty >= 40, `treasury comparison covers enough cases (${trCases} filters, ${trNonEmpty} with entries)`)
  ok(trBad === 0, `treasury paging/summary equal the original filter semantics (${trBad} mismatches)`)
  ok(near(finance.treasury({}).balance, finance.balance()), 'treasury balance')
  await throws(() => finance.treasuryEntries('other', {}), 'invalid entry kind rejected', 'نوع القيد')

  // -------------------------------------------------------------- الجباية اليومية
  console.log('— الجباية اليومية: التقرير التفصيلي')
  for (let i = 0; i < 24; i++) finance.addDaily(i % 3 === 0 ? 'expense' : 'income', 5 + i, i % 2 ? r1id : null, i % 4 ? `بند ${i}` : '')
  ;(db.all('SELECT id FROM daily_transactions ORDER BY id') as { id: number }[]).forEach((r, i) => {
    const dts = [`${Y - 1}-12-31`, `${Y}-01-01`, `${Y}-01-15`, `${Y}-02-01`]
    if (i % 3 === 0) db.run('UPDATE daily_transactions SET date = ? WHERE id = ?', [dts[(i / 3) % dts.length], r.id])
  })
  const allD = db.all('SELECT id, date, region_id, type, amount FROM daily_transactions') as { id: number; date: string; region_id: number | null; type: string; amount: number }[]
  let dBad = 0
  for (const f of [{}, { year: Y }, { year: Y, month: 1 }, { year: Y - 1 }, { year: Y - 1, month: 12 }, { region_id: r1id }, { type: 'income' }, { year: Y, type: 'expense', region_id: r1id }] as { year?: number; month?: number; region_id?: number; type?: 'income' | 'expense' }[]) {
    const prefix = f.year ? (f.month ? `${f.year}-${String(f.month).padStart(2, '0')}` : `${f.year}`) : ''
    const exp = allD.filter((t) => t.date.startsWith(prefix) && (!f.region_id || t.region_id === f.region_id) && (!f.type || t.type === f.type))
    const days = finance.dailyRows(f)
    const byDay = new Map<string, { income: number; expense: number; count: number }>()
    for (const t of exp) {
      const a = byDay.get(t.date) || { income: 0, expense: 0, count: 0 }
      a[t.type as 'income' | 'expense'] += t.amount
      a.count++
      byDay.set(t.date, a)
    }
    let good = days.length === byDay.size && days.every((r: { date: string; income: number; expense: number; count: number }) => { const a = byDay.get(r.date); return !!a && near(a.income, r.income) && near(a.expense, r.expense) && a.count === r.count })
    // التقرير التفصيلي الأصلي: استعلام لكل يوم بترتيب تصاعدي
    const old: unknown[] = []
    for (const r of [...days].reverse()) old.push(...finance.dailyDetails(r.date, f.region_id ?? null, f.type ?? 'all'))
    const now = finance.dailyDetailsRange(f)
    if (now.truncated || JSON.stringify(now.rows) !== JSON.stringify(old) || now.rows.length !== exp.length) good = false
    if (!good) dBad++
  }
  ok(dBad === 0, `daily rows and the detailed report equal the original per-day queries (${dBad} mismatches)`)

  // -------------------------------------------------------------- التقارير
  const html = tableHtml({ title: 'تقرير', headers: ['أ'], rows: [['1']], note: 'تنبيه التقرير المقتطع', count: 12345 })
  ok(html.includes('تنبيه التقرير المقتطع') && html.includes('عدد السجلات: 12345'), 'report shows the truncation note and the real count')
  const rep = people.employeesReport()
  const sal = db.all('SELECT employee_id, year, month FROM employee_salaries ORDER BY year, month') as { employee_id: number; year: number; month: number }[]
  ok(rep.length === people.listEmployees().length && rep.every((e: { id: number; months: string }) => e.months === sal.filter((s) => s.employee_id === e.id).map((s) => `${s.month}/${s.year}`).join('، ')) && rep.some((e: { months: string }) => e.months), 'employees report')

  // -------------------------------------------------------------- الحذف الجماعي
  console.log('— حذف منطقة كاملة')
  const count = (sql: string, params: unknown[] = []): number => Number(db.scalar(sql, params))
  const regionIncome = count('SELECT COALESCE(SUM(i.amount),0) FROM incomes i JOIN payments p ON p.id = i.payment_id JOIN stores s ON s.id = p.store_id WHERE s.region_id = ?', [rEq])
  const balBefore = finance.balance()
  const others = (): string => JSON.stringify([count('SELECT COUNT(*) FROM stores WHERE region_id <> ?', [rEq]), count('SELECT COUNT(*) FROM tenants t JOIN stores s ON s.id = t.store_id WHERE s.region_id <> ?', [rEq]), count('SELECT COUNT(*) FROM payments p JOIN stores s ON s.id = p.store_id WHERE s.region_id <> ?', [rEq]), count('SELECT COUNT(*) FROM incomes WHERE payment_id IS NULL'), count('SELECT COUNT(*) FROM expenses'), count('SELECT COUNT(*) FROM daily_transactions')])
  const othersBefore = others()
  const inList = eqStores.join(',')
  ok(regionIncome > 0 && count(`SELECT COUNT(*) FROM payments WHERE store_id IN (${inList})`) > 400, 'region has data to delete')
  property.deleteRegion(rEq)
  ok(
    count(`SELECT COUNT(*) FROM stores WHERE id IN (${inList})`) === 0 &&
      count(`SELECT COUNT(*) FROM tenants WHERE store_id IN (${inList})`) === 0 &&
      count(`SELECT COUNT(*) FROM payments WHERE store_id IN (${inList})`) === 0 &&
      count(`SELECT COUNT(*) FROM receipts WHERE store_id IN (${inList})`) === 0 &&
      count('SELECT COUNT(*) FROM incomes WHERE payment_id IS NOT NULL AND payment_id NOT IN (SELECT id FROM payments)') === 0 &&
      count('SELECT COUNT(*) FROM regions WHERE id = ?', [rEq]) === 0,
    'region delete removes stores, tenants, payments, receipts and their incomes'
  )
  ok(near(finance.balance(), balBefore - regionIncome), 'treasury reduced by exactly the deleted payments')
  ok(others() === othersBefore, 'other regions and manual entries untouched')
  ok((db.all('PRAGMA foreign_key_check') as unknown[]).length === 0, 'no orphan rows after the delete')

  // -------------------------------------------------------------- الحفظ على القرص
  console.log('— الحفظ الذرّي وطابور العمليات')
  const onDisk = (f: string, sql: string): number => {
    const t = db.openTemp(fs.readFileSync(f))
    try {
      return Number(t.exec(sql)[0].values[0][0])
    } finally {
      t.close()
    }
  }
  const order: number[] = []
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const jobs = await Promise.all([
    ipc.exclusive(async () => { await wait(30); order.push(1) }),
    ipc.exclusive(async () => { order.push(2); throw new Error('x') }).catch(() => 'failed'),
    ipc.exclusive(() => { order.push(3); return 3 })
  ])
  ok(order.join() === '1,2,3' && jobs[1] === 'failed' && jobs[2] === 3, 'queue runs one job at a time, in order, and survives a failing job')

  const v0 = db.writeVersion()
  await ipc.dbJob(() => finance.addIncome(11, 'علامة الحفظ'))
  ok(db.writeVersion() > v0 && !db.isDirty(), 'write tracked and flushed')
  ok(onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason = 'علامة الحفظ'") === 1, 'a write is on disk before the request is answered')
  ok(!fs.existsSync(file + '.tmp') && !fs.existsSync(file + '.new') && !fs.existsSync(file + '.tmp-sync'), 'no temporary files left after a save')
  ok(Number(db.scalar('PRAGMA foreign_keys')) === 1, 'foreign keys still enforced after a save')
  await throws(() => db.run('INSERT INTO payments (store_id, tenant_id, year, month, amount, created_at) VALUES (987654, NULL, 2026, 1, 1, ?)', ['2026-01-01 00:00:00']), 'orphan insert rejected', 'FOREIGN KEY')
  const ino = fs.statSync(file).ino
  const v1 = db.writeVersion()
  await ipc.dbJob(() => finance.treasury({}))
  await throws(() => ipc.dbJob(() => finance.addIncome(-1, 'x')), 'validation error passes through the queue', 'أكبر من الصفر')
  ok(fs.statSync(file).ino === ino && db.writeVersion() === v1, 'read-only and rejected requests do not rewrite the database file')
  // الردّ على الواجهة: عملية ناجحة لا تُرجع قيمة تُرد بـ null. الواجهة تعدّ undefined فشلاً،
  // فكانت نافذة الإدخال تبقى مفتوحة بعد حفظٍ ناجح (فيتكرر القيد) ولا يتحدّث الجدول بعد الحذف
  {
    const before = Number(db.scalar("SELECT COUNT(*) FROM incomes WHERE reason = 'ردّ بلا قيمة'"))
    const r1 = await ipc.reply('test', () => ipc.dbJob(() => finance.addIncome(7, 'ردّ بلا قيمة')))
    ok(r1.ok && r1.data === null && Number(db.scalar("SELECT COUNT(*) FROM incomes WHERE reason = 'ردّ بلا قيمة'")) === before + 1, 'a successful operation that returns nothing answers data: null, never undefined')
    const r2 = await ipc.reply('test', async () => 0)
    const r3 = await ipc.reply('test', () => '')
    const r4 = await ipc.reply('test', () => null)
    const r5 = await ipc.reply('test', async () => ({ id: 5 }))
    ok(r2.ok && r2.data === 0 && r3.ok && r3.data === '' && r4.ok && r4.data === null && r5.ok && (r5.data as { id: number }).id === 5, 'returned values (including 0 and empty text) reach the interface unchanged')
    const r6 = await ipc.reply('test', () => ipc.dbJob(() => finance.addIncome(-1, 'x')))
    ok(!r6.ok && r6.error.includes('أكبر من الصفر'), 'a validation error answers ok: false with its Arabic message')
    const r7 = await ipc.reply('test', async () => {
      throw new Error('UNIQUE constraint failed: t.c')
    })
    ok(!r7.ok && r7.error === 'هذا السجل موجود مسبقاً', 'an unexpected error answers ok: false with a readable message')
  }

  // تعذّر الحفظ (قرص ممتلئ/ملف مقفول دائماً): تُلغى العملية وتعود القاعدة لآخر حالة محفوظة
  fs.mkdirSync(file + '.tmp')
  const bal0 = finance.balance()
  await throws(() => ipc.dbJob(() => finance.addIncome(4321, 'لن يُحفظ')), 'failed save cancels the operation with a clear message', 'تعذّر حفظ')
  ok(near(finance.balance(), bal0) && !db.isDirty() && count("SELECT COUNT(*) FROM incomes WHERE reason = 'لن يُحفظ'") === 0, 'memory rolled back to the last saved state')
  ok(property.listRegions().length > 0 && Number(db.scalar('PRAGMA foreign_keys')) === 1, 'session and database still usable after the rollback')
  await ipc.dbJob(() => people.logout(), true)
  const u = await ipc.dbJob(() => people.login('admin', 'admin123'), true)
  ok(u.role === 'admin' && db.isDirty(), 'login still works while the disk is unavailable (audit row kept for the next save)')
  fs.rmdirSync(file + '.tmp')
  await ipc.dbJob(() => finance.addIncome(12, 'بعد زوال العطل'))
  ok(!db.isDirty() && onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason = 'بعد زوال العطل'") === 1 && onDisk(file, "SELECT COUNT(*) FROM login_audit WHERE status = 'success'") === count("SELECT COUNT(*) FROM login_audit WHERE status = 'success'"), 'saving resumes once the disk is available again')

  // أقفال مؤقتة على الملف (برامج الحماية على ويندوز): إعادة المحاولة
  const realRename = fs.renameSync
  const eperm = (): never => {
    const e = new Error('EPERM: operation not permitted, rename') as NodeJS.ErrnoException
    e.code = 'EPERM'
    throw e
  }
  let failures = 3
  let blockPromote = false
  fs.renameSync = ((a: fs.PathLike, b: fs.PathLike): void => {
    if (String(b).startsWith(file)) {
      if (failures > 0) {
        failures--
        eperm()
      }
      if (blockPromote && String(a).endsWith('.new')) eperm()
    }
    return realRename(a, b)
  }) as typeof fs.renameSync
  try {
    await ipc.dbJob(() => finance.addIncome(13, 'قفل مؤقت'))
    ok(failures === 0 && onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason = 'قفل مؤقت'") === 1, 'transient file locks are retried until the save succeeds')
    failures = 2
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('sync-test', '1')")
    db.flushSync()
    ok(failures === 0 && !db.isDirty() && onDisk(file, "SELECT COUNT(*) FROM meta WHERE key = 'sync-test'") === 1, 'emergency (synchronous) save retries too')
    // حفظ طارئ أثناء حفظ عادي لم يكتمل: اللقطة تُكتب فوراً ولا يضيع شيء
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('inflight', '1')")
    const pending = db.flush()
    await Promise.resolve()
    await Promise.resolve()
    const wasInFlight = !db.isDirty() && onDisk(file, "SELECT COUNT(*) FROM meta WHERE key = 'inflight'") === 0
    db.flushSync()
    const savedNow = onDisk(file, "SELECT COUNT(*) FROM meta WHERE key = 'inflight'") === 1
    await pending
    ok(wasInFlight && savedNow && !db.isDirty() && !fs.existsSync(file + '.tmp') && !fs.existsSync(file + '.tmp-sync') && !fs.existsSync(file + '.new'), 'emergency save completes a save that was still in flight')
    ok(onDisk(file, "SELECT COUNT(*) FROM meta WHERE key = 'inflight'") === 1, 'the slower in-flight write did not overwrite the newer snapshot')
    // الملف الرئيسي مقفول طوال المحاولات: اللقطة تبقى دائمة باسم .new وتُستكمل لاحقاً
    blockPromote = true
    await ipc.dbJob(() => finance.addIncome(14, 'ترقية معلّقة'))
    ok(fs.existsSync(file + '.new') && onDisk(file + '.new', "SELECT COUNT(*) FROM incomes WHERE reason = 'ترقية معلّقة'") === 1 && onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason = 'ترقية معلّقة'") === 0, 'when the main file stays locked the snapshot is kept durable as .new')
    // إعادة التحميل والملف الرئيسي ما زال مقفولاً: تُقرأ اللقطة المعلّقة (الأحدث) لا الملف الرئيسي القديم
    await db.reloadFromDisk()
    ok(count("SELECT COUNT(*) FROM incomes WHERE reason = 'ترقية معلّقة'") === 1 && fs.existsSync(file + '.new'), 'a pending snapshot is used even while the main file is still locked')
    blockPromote = false
    await ipc.dbJob(() => finance.addIncome(15, 'بعد زوال القفل'))
    ok(!fs.existsSync(file + '.new') && onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason IN ('ترقية معلّقة', 'بعد زوال القفل')") === 2, 'the next save promotes everything once the lock is gone')
  } finally {
    fs.renameSync = realRename
  }
  ok(Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5) === 'timed-out', 'blocking wait is available on the main thread')

  // -------------------------------------------------------------- الاسترجاع
  console.log('— النسخ والاسترجاع')
  await ipc.dbJob(() => undefined)
  const bk = await backup.createBackup()
  const balAtBackup = finance.balance()
  await ipc.dbJob(() => finance.addIncome(999, 'بعد النسخة'))
  await db.replaceDatabase(await backup.readBackupFile(bk))
  ok(near(finance.balance(), balAtBackup) && count("SELECT COUNT(*) FROM incomes WHERE reason = 'بعد النسخة'") === 0, 'restore brings back the backup state in memory')
  ok(onDisk(file, "SELECT COUNT(*) FROM incomes WHERE reason = 'بعد النسخة'") === 0 && !db.isDirty(), 'restore is written to disk')
  ok(Number(db.scalar('PRAGMA foreign_keys')) === 1 && property.listRegions().length > 0, 'database usable after restore')
  await throws(() => db.replaceDatabase(Buffer.from('this is not a database '.repeat(200))), 'restore rejects a file that is not a database')
  ok(near(finance.balance(), balAtBackup), 'failed restore leaves the data intact')
  const key = fernet.generateKey()
  let fernetOk = true
  let lastTok = Buffer.alloc(0)
  for (const n of [0, 1, 2, 3, 15, 16, 17, 1048575, 1048576, 1048577, 3 * 1048576 + 5]) {
    const data = crypto.randomBytes(n)
    const f = path.join(tmp, `f${n}.enc`)
    await fernet.fernetEncryptToFile(data, key, f)
    lastTok = fs.readFileSync(f)
    const text = lastTok.toString('ascii')
    if (!fernet.fernetDecrypt(lastTok, key).equals(data) || !/^[A-Za-z0-9_-]+=*$/.test(text) || text.length % 4 !== 0 || text.length !== fernet.fernetEncrypt(data, key).length) fernetOk = false
    fs.rmSync(f)
  }
  ok(fernetOk, 'streaming encryption produces valid Fernet tokens at every chunk boundary')
  await throws(() => fernet.fernetDecrypt(lastTok, fernet.generateKey()), 'backup with another key is rejected', 'لا يطابق')
  const tampered = Buffer.from(lastTok)
  tampered[100] = tampered[100] === 65 ? 66 : 65
  await throws(() => fernet.fernetDecrypt(tampered, key), 'tampered backup is rejected')

  // -------------------------------------------------------------- ملفات تالفة
  console.log('— القاعدة التالفة والاسترجاع بعد العطل')
  await db.flush()
  const good = fs.readFileSync(file)
  const cdir = path.join(tmp, 'corrupt')
  fs.mkdirSync(cdir)
  const corrupt = async (name: string, bytes: Buffer): Promise<boolean> => {
    const f = path.join(cdir, name)
    fs.writeFileSync(f, bytes)
    try {
      await db.openDatabase(f)
      return false
    } catch (e) {
      return e instanceof db.DatabaseCorruptError
    }
  }
  ok(await corrupt('truncated.db', good.subarray(0, Math.floor(good.length * 0.6))), 'truncated database is reported as corrupt (not opened as empty)')
  ok(await corrupt('empty.db', Buffer.alloc(0)), 'empty database file is reported as corrupt')
  ok(await corrupt('text.db', Buffer.from('hello world '.repeat(500))), 'non-database file is reported as corrupt')
  const garbled = Buffer.from(good)
  const pageSize = good.readUInt16BE(16) === 1 ? 65536 : good.readUInt16BE(16)
  crypto.randomFillSync(garbled, pageSize * 2)
  ok(await corrupt('garbled.db', garbled), 'database with damaged pages is detected at startup')
  // تلف في صفحة بيانات واحدة لا يقرؤها تجهيز المخطط: يكشفه فحص السلامة عند الفتح
  const dataPage = Number(db.scalar("SELECT rootpage FROM sqlite_master WHERE name = 'daily_transactions'"))
  const onePage = Buffer.from(good)
  crypto.randomFillSync(onePage, (dataPage - 1) * pageSize, pageSize)
  ok(dataPage > 2 && (await corrupt('one-page.db', onePage)), 'a single damaged data page is detected by the integrity check at startup')
  ok(db.getDbPath() === file && near(finance.balance(), balAtBackup) && property.listRegions().length > 0, 'the open database is untouched by failed opens')

  const rdir = path.join(tmp, 'recover')
  fs.mkdirSync(rdir)
  const rfile = path.join(rdir, 'rental.db')
  fs.copyFileSync(file, rfile)
  await db.openDatabase(rfile)
  ok(fs.existsSync(rfile + '.running'), 'running marker written while the database is open')
  finance.addIncome(777, 'علامة اللقطة المعلّقة')
  await db.flush()
  // محاكاة انقطاع الكهرباء بعد اكتمال اللقطة وقبل استبدال الملف الرئيسي
  fs.copyFileSync(rfile, rfile + '.new')
  fs.copyFileSync(file, rfile)
  fs.writeFileSync(rfile + '.tmp', 'partial write')
  await db.openDatabase(rfile)
  ok(count("SELECT COUNT(*) FROM incomes WHERE reason = 'علامة اللقطة المعلّقة'") === 1, 'after a crash the completed snapshot (.new) wins over the older main file')
  ok(!fs.existsSync(rfile + '.new') && !fs.existsSync(rfile + '.tmp') && onDisk(rfile, "SELECT COUNT(*) FROM incomes WHERE reason = 'علامة اللقطة المعلّقة'") === 1, 'the snapshot is promoted and leftovers removed')
  fs.writeFileSync(rfile + '.new', 'garbage that is not a database')
  await db.openDatabase(rfile)
  ok(count("SELECT COUNT(*) FROM incomes WHERE reason = 'علامة اللقطة المعلّقة'") === 1 && fs.existsSync(rfile + '.new.bad') && !fs.existsSync(rfile + '.new'), 'an invalid pending snapshot is set aside and the main file is used')

  // -------------------------------------------------------------- الاستيراد من النظام القديم
  console.log('— استيراد النظام القديم: ربط الإيرادات كالخوارزمية الأصلية')
  const idir = path.join(tmp, 'import')
  fs.mkdirSync(idir)
  await db.openDatabase(path.join(idir, 'rental.db'))
  people.logout()
  people.login('admin', 'admin123')
  const legacy = db.openTemp(new Uint8Array(0))
  legacy.exec(`
    CREATE TABLE regions (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE stores (id INTEGER PRIMARY KEY, code TEXT, rent_amount REAL, region_id INTEGER);
    CREATE TABLE tenants (id INTEGER PRIMARY KEY, full_name TEXT, phone TEXT, email TEXT, store_id INTEGER, type TEXT, contract_start_date TEXT, created_at TEXT);
    CREATE TABLE receipts (id INTEGER PRIMARY KEY, receipt_number TEXT, store_id INTEGER, tenant_id INTEGER, total_amount REAL, note TEXT, created_at TEXT);
    CREATE TABLE payments (id INTEGER PRIMARY KEY, store_id INTEGER, tenant_id INTEGER, year INTEGER, month INTEGER, amount REAL, note TEXT, receipt_number TEXT, created_at TEXT);
    CREATE TABLE incomes (id INTEGER PRIMARY KEY, amount REAL, reason TEXT, created_at TEXT);
    CREATE TABLE expenses (id INTEGER PRIMARY KEY, amount REAL, reason TEXT, created_at TEXT);
    CREATE TABLE employees (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, full_name TEXT, salary REAL, role TEXT, is_active INTEGER);
    CREATE TABLE employee_salaries (id INTEGER PRIMARY KEY, employee_id INTEGER, year INTEGER, month INTEGER, amount REAL, source TEXT, paid_at TEXT);
    CREATE TABLE daily_collections (id INTEGER PRIMARY KEY, date TEXT, income REAL, expense REAL);
    CREATE TABLE region_daily_collections (id INTEGER PRIMARY KEY, region_id INTEGER, date TEXT, income REAL, expense REAL);
  `)
  const LY = Y - 1
  const lRegions = ['السوق القديم', 'المجمع', 'الواجهة']
  lRegions.forEach((n, i) => legacy.run('INSERT INTO regions (id, name) VALUES (?,?)', [i + 1, n]))
  type LS = { id: number; code: string; rent: number; region: number }
  const lStores: LS[] = []
  for (let r = 1; r <= 3; r++)
    for (let k = 1; k <= 20; k++) {
      const s = { id: lStores.length + 1, code: String(k), rent: [300, 350.5, 400][k % 3], region: r }
      lStores.push(s)
      legacy.run('INSERT INTO stores (id, code, rent_amount, region_id) VALUES (?,?,?,?)', [s.id, s.code, s.rent, s.region])
    }
  const legacyDates = [`${LY}-6-01`, `${LY}-06-01 10:11:12`, `${LY}/6/1`, `${LY}-12-31`]
  lStores.forEach((s, i) => {
    if (i % 10 === 9) return
    legacy.run('INSERT INTO tenants (id, full_name, phone, store_id, type, contract_start_date, created_at) VALUES (?,?,?,?,?,?,?)', [s.id, `مستأجر قديم ${s.id}`, '0911', s.id, 'صاحب عقد', i % 2 ? legacyDates[i % 4] : null, legacyDates[(i + 1) % 4]])
  })
  legacy.run("INSERT INTO tenants (id, full_name, store_id, created_at) VALUES (900, 'بلا متجر', NULL, ?)", [`${LY}-01-01`])
  type LP = { id: number; store_id: number; tenant_id: number | null; year: number; month: number; amount: number }
  type LI = { id: number; amount: number; reason: string }
  const lPays: LP[] = []
  const lIncs: LI[] = []
  const incQueue: { amount: number; reason: string }[] = []
  for (const s of lStores) {
    if (s.id % 10 === 0) continue
    for (let m = 1; m <= 12; m++) {
      if (rnd() < 0.45) continue
      const p = { id: lPays.length + 1, store_id: s.id, tenant_id: s.id, year: LY, month: m, amount: s.rent }
      lPays.push(p)
      const reason = `دفعة إيجار للمتجر رقم ${s.code} - منطقة ${lRegions[s.region - 1]} عن شهر ${m}/${LY}`
      const dice = rnd()
      if (dice < 0.08) continue // دفعة بلا قيد إيراد
      if (dice < 0.14) incQueue.push({ amount: s.rent, reason: reason.replace(`عن شهر ${m}/`, `عن شهر 0${m}/`) }) // صيغة شهر مختلفة: لا تطابق
      else if (dice < 0.2) incQueue.push({ amount: s.rent + 1, reason }) // مبلغ مختلف: لا يطابق
      else if (dice < 0.26) incQueue.push({ amount: s.rent, reason: `${reason} و عن شهر ${(m % 12) + 1}/${LY}` }) // شهران في بيان واحد
      else incQueue.push({ amount: s.rent, reason })
    }
  }
  // دفعة يتيمة (متجر محذوف) ودفعة لمستأجر آخر لنفس المتجر والشهر
  lPays.push({ id: lPays.length + 1, store_id: 9999, tenant_id: null, year: LY, month: 3, amount: 300 })
  lPays.push({ id: lPays.length + 1, store_id: 1, tenant_id: 900, year: LY, month: 1, amount: 300 })
  incQueue.push({ amount: 300, reason: `دفعة إيجار للمتجر رقم 1 - منطقة ${lRegions[0]} عن شهر 1/${LY}` }, { amount: 55, reason: 'إيراد متنوع' }, { amount: 300, reason: `عن شهر 3/${LY}5 للمتجر رقم 2` })
  // بيان سنته تتبعها خانة زائدة: الخوارزمية الأصلية تطابق بالاحتواء النصي، وهذه الدفعة لا يطابقها غير هذا القيد
  const oddPay = lPays.length + 1
  lPays.push({ id: oddPay, store_id: 6, tenant_id: 900, year: LY, month: 7, amount: 777.25 })
  incQueue.push({ amount: 777.25, reason: `دفعة إيجار للمتجر رقم 6 - منطقة ${lRegions[0]} عن شهر 7/${LY}7` })
  // ترتيب قيود الإيراد يختلف عن ترتيب الدفعات (كما في القواعد القديمة الفعلية)
  for (let i = incQueue.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[incQueue[i], incQueue[j]] = [incQueue[j], incQueue[i]]
  }
  incQueue.forEach((q, i) => lIncs.push({ id: i + 1, amount: q.amount, reason: `${q.reason} [قيد ${i + 1}]` }))
  for (const p of lPays) legacy.run('INSERT INTO payments (id, store_id, tenant_id, year, month, amount, note, receipt_number, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [p.id, p.store_id, p.tenant_id, p.year, p.month, p.amount, null, `R${p.id}`, `${p.year}-${p.month}-05 09:30:00`])
  for (const i of lIncs) legacy.run('INSERT INTO incomes (id, amount, reason, created_at) VALUES (?,?,?,?)', [i.id, i.amount, i.reason, `${LY}-3-07 08:00:00`])
  legacy.run("INSERT INTO expenses (amount, reason, created_at) VALUES (40, 'صيانة قديمة', ?)", [`${LY}-02-02`])
  legacy.run('INSERT INTO employees (id, username, password_hash, full_name, salary, role, is_active) VALUES (1, ?, ?, ?, 900, ?, 1)', ['admin', bcrypt.hashSync('legacy123', 4), 'مدير قديم', 'admin'])
  legacy.run('INSERT INTO employees (id, username, password_hash, full_name, salary, role, is_active) VALUES (2, ?, ?, ?, 500, ?, 1)', ['Admin', bcrypt.hashSync('x', 4), 'مكرر', 'manager'])
  legacy.run("INSERT INTO employee_salaries (employee_id, year, month, amount, source, paid_at) VALUES (1, ?, 1, 900, 'الخزينة', ?)", [LY, `${LY}-01-30`])
  legacy.run('INSERT INTO daily_collections (date, income, expense) VALUES (?, 120, 20)', [`${LY}-4-09`])
  legacy.run('INSERT INTO region_daily_collections (region_id, date, income, expense) VALUES (2, ?, 80, 0)', [`${LY}-04-10`])
  const legacyFile = path.join(idir, 'legacy.db')
  fs.writeFileSync(legacyFile, Buffer.from(legacy.export()))
  legacy.close()
  // الخوارزمية الأصلية (مسح كل القيود لكل دفعة)
  const codeOf = new Map(lStores.map((s) => [s.id, s.code]))
  const usedO = new Set<number>()
  const linkO = new Map<number, string>()
  for (const p of lPays) {
    const m = lIncs.find((i) => !usedO.has(i.id) && i.amount === p.amount && i.reason.includes(`للمتجر رقم ${codeOf.get(p.store_id)}`) && i.reason.includes(`عن شهر ${p.month}/${p.year}`))
    if (m) {
      usedO.add(m.id)
      linkO.set(p.id, m.reason)
    }
  }
  const res = await importer.importLegacy(legacyFile)
  ok(res.regions === 3 && res.stores === 60 && res.payments === lPays.length && res.employees === 2, `legacy summary ${JSON.stringify(res)}`)
  const linked = new Map((db.all('SELECT payment_id, reason FROM incomes WHERE payment_id IS NOT NULL') as { payment_id: number; reason: string }[]).map((r) => [r.payment_id, r.reason]))
  ok(linkO.size > 150 && linkO.size < lPays.length && linked.size === linkO.size && [...linkO].every(([pid, reason]) => linked.get(pid) === reason), `income-to-payment links identical to the original matching (${linked.size} links of ${lPays.length} payments)`)
  ok((linkO.get(oddPay) || '').includes(`7/${LY}7`) && linked.get(oddPay) === linkO.get(oddPay), 'textual (prefix) year match kept as in the original')
  ok(count('SELECT COUNT(*) FROM incomes WHERE payment_id IS NULL') === lIncs.length - linkO.size && count('SELECT COUNT(*) FROM incomes') === lIncs.length, 'unmatched incomes imported as manual entries')
  ok(count('SELECT COUNT(*) FROM payments WHERE store_id = 9999') === 1 && Number(db.scalar('PRAGMA foreign_keys')) === 1, 'legacy orphan rows imported and foreign keys re-enabled afterwards')
  ok((db.all('SELECT created_at FROM tenants') as { created_at: string }[]).every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.created_at)) && (db.all('SELECT created_at FROM payments') as { created_at: string }[]).every((t) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t.created_at)), 'legacy dates normalised')
  ok(count('SELECT COUNT(*) FROM daily_transactions') === 3 && count('SELECT COUNT(*) FROM employees') === 1, 'daily collections and employees imported')
  people.logout()
  ok(people.login('admin', 'legacy123').role === 'admin', 'login with the imported administrator')
  ok(statusMismatches(cur - 2, cur + 1, null) === 0, 'statuses on imported data equal the original algorithm')
  await throws(() => importer.importLegacy(path.join(cdir, 'text.db')), 'importing a non-database fails')
  ok(count('SELECT COUNT(*) FROM stores') === 60, 'failed import leaves the data intact')

  console.log('— استيراد Excel')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ name: 'منطقة إكسل' }]), 'regions')
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { region: 'منطقة إكسل', code: '١', rent_amount: 100 },
      { region_id: 99999, code: '2', rent_amount: 50 },
      { region: 'منطقة إكسل', code: '1', rent_amount: 70 },
      { region: 'منطقة جديدة', code: '5', rent_amount: 10 }
    ]),
    'stores'
  )
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { full_name: 'مستأجر إكسل', code: '1', region: 'منطقة إكسل', created_at: `${Y}-3-01` },
      { full_name: 'يتيم', store_id: 987654 }
    ]),
    'tenants'
  )
  const xfile = path.join(idir, 'data.xlsx')
  fs.writeFileSync(xfile, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  const xr = await importer.importExcel(xfile)
  ok(xr.stores === 2 && xr.tenants === 1 && xr.skipped === 3 && xr.regions === 2, `excel import counts ${JSON.stringify(xr)}`)
  ok(count("SELECT COUNT(*) FROM tenants WHERE full_name = 'مستأجر إكسل' AND created_at = ?", [`${Y}-03-01`]) === 1 && (db.all('PRAGMA foreign_key_check') as unknown[]).filter((r) => (r as { table: string }).table !== 'payments').length === 0, 'excel rows with unknown references are skipped, not stored as orphans')

  // العودة للقاعدة الأساسية
  await db.openDatabase(file)
  people.logout()
  people.login('admin', 'admin123')
  ok(db.getDbPath() === file && near(finance.balance(), balAtBackup), 'back on the main database')

  // مجلد البيانات البديل (HANGARS_DATA_DIR، في وضع التطوير) معزول تماماً: نسخه الاحتياطية الافتراضية داخله لا في «المستندات»
  console.log('— عزل مجلد البيانات البديل')
  const settingsMod = await import('../src/main/settings')
  const normalDir = settingsMod.defaultBackupDir()
  const altDir = path.join(idir, 'alt-data')
  process.env['HANGARS_DATA_DIR'] = altDir
  try {
    ok(settingsMod.defaultBackupDir() === path.join(altDir, 'Backups') && normalDir !== settingsMod.defaultBackupDir(), 'alternate data dir keeps its backups inside itself')
  } finally {
    delete process.env['HANGARS_DATA_DIR']
  }
  ok(settingsMod.defaultBackupDir() === normalDir && normalDir.startsWith(app.getPath('documents')), 'default backup dir is under Documents when no alternate dir is set')

  await hardeningTests(c)
}

// ============================================================================
// مقاومة التلف وانقطاع الكهرباء: قاعدة تالفة لا تُنسخ ولا تُزيح نسخاً سليمة، نسخ الأمان المحلية،
// اختيار أحدث حالة سليمة عند الاسترجاع، النسخ الاحتياطي المتحقَّق منه، وسلامة ملفَّي المفتاح والإعدادات
// ============================================================================
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function hardeningTests(c: any): Promise<void> {
  const { db, finance, people, backup, tmp, ok, throws } = c
  const ipc = await import('../src/main/ipc')
  const recovery = await import('../src/main/recovery')
  const settings = await import('../src/main/settings')
  const fernet = await import('../src/main/fernet')
  const mainFile = path.join(tmp, 'rental.db')
  const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex')
  const count = (sql: string, params: unknown[] = []): number => Number(db.scalar(sql, params))
  const has = (label: string): number => count('SELECT COUNT(*) FROM incomes WHERE reason = ?', [label])
  const hasIn = (bytes: Uint8Array, label: string): number => {
    const t = db.openTemp(bytes)
    try {
      return Number(t.exec(`SELECT COUNT(*) FROM incomes WHERE reason = '${label}'`)[0].values[0][0])
    } finally {
      t.close()
    }
  }
  const mark = (label: string): Promise<unknown> => ipc.dbJob(() => finance.addIncome(1, label))
  const tree = (dir: string): string => {
    const out: string[] = []
    const walk = (d: string): void => {
      for (const f of fs.readdirSync(d).sort()) {
        const p = path.join(d, f)
        if (fs.statSync(p).isDirectory()) walk(p)
        else out.push(`${path.relative(dir, p)}:${sha(fs.readFileSync(p))}`)
      }
    }
    walk(dir)
    return out.join('\n')
  }
  const isCorrupt = async (f: string, opts?: { create?: boolean }): Promise<string> => {
    try {
      await db.openDatabase(f, opts)
      return 'opened'
    } catch (e) {
      return e instanceof db.DatabaseMissingError ? 'missing' : e instanceof db.DatabaseCorruptError ? 'corrupt' : `other: ${(e as Error).message}`
    }
  }
  const relogin = (): void => {
    people.logout()
    people.login('admin', 'admin123')
  }
  const originalBackupPath = settings.loadSettings().backup_path

  // -------------------------------------------------------------- نسخ الأمان المحلية
  console.log('— نسخ الأمان المحلية (الحالة السابقة لكل حفظ)')
  await db.flush()
  const hdir = path.join(tmp, 'hard')
  const hfile = path.join(hdir, 'rental.db')
  const bkdir = path.join(hdir, 'bk')
  fs.mkdirSync(hdir)
  fs.copyFileSync(mainFile, hfile)
  settings.saveSettings({ backup_path: bkdir })
  const rep = await db.openDatabase(hfile)
  ok(!rep.created && !rep.unclean && !rep.discardedPending && !rep.reindexed, `clean open is reported as clean ${JSON.stringify(rep)}`)
  relogin()
  const b0 = await backup.createBackup({ force: true })
  await mark('H-1')
  await mark('H-2')
  const b1 = await backup.createBackup()
  ok(b1 !== b0 && fs.existsSync(b0) && fs.existsSync(b1), 'changed data produces a new backup next to the previous one')
  await mark('H-3')
  await mark('H-4')
  let snaps = db.listSafetySnapshots(hfile)
  const snapBytes = (i: number): Buffer => fs.readFileSync(snaps[i].path)
  ok(snaps.length >= 3 && snaps.every((s: { seq: number }, i: number) => i === 0 || s.seq < snaps[i - 1].seq), `every save keeps the previous state as a safety snapshot (${snaps.length})`)
  ok(hasIn(snapBytes(0), 'H-3') === 1 && hasIn(snapBytes(0), 'H-4') === 0 && hasIn(snapBytes(1), 'H-2') === 1 && hasIn(snapBytes(1), 'H-3') === 0, 'the newest snapshots are the states just before the last saves')
  let allValid = true
  for (const s of snaps) if (await db.checkDatabaseBytes(fs.readFileSync(s.path))) allValid = false
  ok(allValid, 'safety snapshots are complete, healthy databases')
  const frozen = sha(snapBytes(0))
  const frozenPath = snaps[0].path
  for (let i = 0; i < 12; i++) await mark(`H-fill-${i}`)
  snaps = db.listSafetySnapshots(hfile)
  const P = db.SNAPSHOT_POLICY
  ok(snaps.length >= 2 && snaps.length <= P.last + P.spaced + P.days, `old snapshots are pruned (${snaps.length} kept)`)
  ok(!fs.existsSync(frozenPath) || sha(fs.readFileSync(frozenPath)) === frozen, 'a snapshot is never modified after it is taken')
  ok(!fs.readdirSync(db.snapshotDir(hfile)).some((f) => f.endsWith('.part')), 'no partial snapshot files left')
  for (let i = 0; i < 12; i++) await db.flush()
  ok(db.listSafetySnapshots(hfile).length === snaps.length, 'saving without changes takes no snapshots')

  // سياسة الاحتفاظ (دالة صرفة): محاكاة أيام من العمل
  {
    let kept: { seq: number; time: Date }[] = []
    let t = new Date(2026, 0, 10, 8, 0, 0).getTime()
    let bounded = true
    let lastTwo = true
    let spaced = 0
    let seed = 7
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
    for (let seq = 1; seq <= 2500; seq++) {
      t += 5000 + Math.floor(rnd() * 170_000)
      if (seq % 400 === 0) t += 14 * 3600_000 // ليلة
      if (seq === 1700) t -= 3 * 24 * 3600_000 // ساعة الجهاز رجعت للوراء
      kept.push({ seq, time: new Date(t) })
      const keep = db.planSnapshots(kept)
      kept = kept.filter((g) => keep.has(g))
      if (kept.length > P.last + P.spaced + P.days) bounded = false
      if (!kept.some((g) => g.seq === seq) || (seq > 1 && !kept.some((g) => g.seq === seq - 1))) lastTwo = false
      if (seq === 2500) spaced = kept.filter((g) => t - g.time.getTime() >= P.spacingMs).length
    }
    const days = new Set(kept.map((g) => g.time.toDateString())).size
    ok(bounded && lastTwo, 'snapshot retention is bounded and always keeps the last two states')
    ok(spaced >= 3 && days >= 2, `retention keeps older, time-spaced states and previous days (${spaced} older, ${days} days)`)
  }

  // -------------------------------------------------------------- لقطة آخر حفظ لم تكتمل على القرص
  console.log('— انقطاع الكهرباء أثناء الحفظ')
  await db.closeDatabase()
  const good = fs.readFileSync(hfile)
  const pageSize = good.readUInt16BE(16) === 1 ? 65536 : good.readUInt16BE(16)
  const garble = (b: Buffer, fromPage = 2): Buffer => {
    const g = Buffer.from(b)
    crypto.randomFillSync(g, pageSize * fromPage)
    return g
  }
  // قرص لم يثبّت الكتابة: ملف .new بترويسة وحجم صحيحين ومحتوى تالف
  const torn = garble(good, 3)
  fs.writeFileSync(hfile + '.new', torn)
  fs.writeFileSync(hfile + '.tmp', 'partial')
  fs.writeFileSync(hfile + '.running', '1')
  const rep2 = await db.openDatabase(hfile)
  ok(db.looksLikeSqlite(torn) && rep2.discardedPending && rep2.unclean, 'a torn last snapshot (valid header, damaged pages) is detected and reported')
  ok(sha(fs.readFileSync(hfile)) === sha(good) && has('H-4') === 1 && has('H-fill-11') === 1, 'the healthy main file is NOT replaced by the torn snapshot')
  ok(fs.existsSync(hfile + '.new.bad') && !fs.existsSync(hfile + '.new') && !fs.existsSync(hfile + '.tmp'), 'the torn snapshot is set aside and leftovers removed')
  await db.closeDatabase()
  fs.writeFileSync(hfile + '.new', Buffer.alloc(good.length)) // ملف بالحجم الصحيح كله أصفار (NTFS بعد انقطاع)
  const rep3 = await db.openDatabase(hfile)
  ok(rep3.discardedPending && !rep3.unclean && sha(fs.readFileSync(hfile)) === sha(good), 'a zero-filled last snapshot is discarded too')
  relogin()
  await mark('H-last')
  await db.closeDatabase()

  // -------------------------------------------------------------- الخلل المبلَّغ عنه
  console.log('— قاعدة تالفة: لا تُنسخ ولا تُزيح النسخ السليمة')
  const healthy = fs.readFileSync(hfile)
  fs.writeFileSync(hfile, garble(healthy))
  const damagedSha = sha(fs.readFileSync(hfile))
  const before = tree(hdir)
  let refusals = 0
  for (let i = 0; i < 6; i++) {
    if ((await isCorrupt(hfile)) === 'corrupt') refusals++
    // ما كان يفعله الإصدار السابق عند الخروج بعد فشل الفتح: نسخة احتياطية ثم حفظ
    try {
      await backup.createBackup()
    } catch (e) {
      if (String((e as Error).message).includes('لم تُنشأ نسخة احتياطية')) refusals++
    }
    await db.closeDatabase()
  }
  ok(refusals === 12, 'a damaged database is refused on every attempt and never backed up')
  ok(tree(hdir) === before, 'six attempts to open a damaged database change no file: backups, snapshots and the damaged file are untouched')

  // اختيار أحدث حالة سليمة
  const cand = await recovery.findRecoveryCandidate(hfile)
  ok(cand?.kind === 'snapshot' && hasIn(cand.bytes, 'H-fill-11') === 1 && hasIn(cand.bytes, 'H-last') === 0, 'recovery offers the newest healthy state: the snapshot taken just before the last save')

  // نسخة مستقلة من المجلد لاختبار التراجع إلى مصادر أقدم
  const ddir = path.join(tmp, 'hard-deep')
  fs.cpSync(hdir, ddir, { recursive: true })
  const dfile = path.join(ddir, 'rental.db')
  const dbk = path.join(ddir, 'bk')
  settings.saveSettings({ backup_path: dbk })
  // نسخة «مسمومة» كالتي كان ينتجها الإصدار السابق: مشفّرة بشكل صحيح لكن محتواها قاعدة تالفة — وهي الأحدث
  await fernet.fernetEncryptToFile(garble(healthy), backup.getKey(), path.join(dbk, 'backup_20991231_235959.enc'))
  // ملف SQLite سليم لكنه ليس قاعدة هذا البرنامج
  const foreign = db.openTemp(new Uint8Array(0))
  foreign.exec('CREATE TABLE stores (id INTEGER PRIMARY KEY); CREATE TABLE payments (id INTEGER PRIMARY KEY); CREATE TABLE employees (id INTEGER PRIMARY KEY);')
  fs.writeFileSync(path.join(dbk, 'old-system.db'), Buffer.from(foreign.export()))
  foreign.close()
  fs.utimesSync(path.join(dbk, 'old-system.db'), new Date(2099, 0, 1), new Date(2099, 0, 1))
  const c1 = await recovery.findRecoveryCandidate(dfile)
  ok(c1?.kind === 'snapshot' && hasIn(c1.bytes, 'H-fill-11') === 1 && hasIn(c1.bytes, 'H-last') === 0, 'a backup taken from a damaged database (even the newest file) and a foreign database are skipped')
  const dsnaps = db.listSafetySnapshots(dfile)
  fs.writeFileSync(dsnaps[0].path, garble(fs.readFileSync(dsnaps[0].path)))
  const c2 = await recovery.findRecoveryCandidate(dfile)
  ok(c2?.kind === 'snapshot' && c2.path === dsnaps[1].path && hasIn(c2.bytes, 'H-fill-10') === 1 && hasIn(c2.bytes, 'H-fill-11') === 0, 'when the newest snapshot is damaged the one before it is offered')
  for (const s of dsnaps) fs.writeFileSync(s.path, Buffer.alloc(fs.statSync(s.path).size))
  const c3 = await recovery.findRecoveryCandidate(dfile)
  ok(c3?.kind === 'backup' && c3.name === path.basename(b1) && hasIn(c3.bytes, 'H-2') === 1 && hasIn(c3.bytes, 'H-3') === 0, `with no healthy snapshot the newest healthy backup is offered (${c3?.kind} ${c3?.name} vs ${path.basename(b1)})`)
  const tok = fs.readFileSync(path.join(dbk, path.basename(b1)))
  tok[Math.floor(tok.length / 2)] ^= 1
  fs.writeFileSync(path.join(dbk, path.basename(b1)), tok)
  const c4 = await recovery.findRecoveryCandidate(dfile)
  ok(c4?.kind === 'backup' && c4.name === path.basename(b0) && hasIn(c4.bytes, 'H-1') === 0, 'a backup file damaged on disk is skipped in favour of an older one')
  ok((await recovery.findRecoveryCandidate(dfile, new Set([c4!.path]))) === null, 'no candidate is offered when nothing healthy is left')
  // ملف القاعدة مفقود مع وجود بيانات سابقة: لا تُنشأ قاعدة فارغة بصمت
  fs.rmSync(dfile)
  ok((await recovery.hasPriorData(dfile)) && (await isCorrupt(dfile, { create: false })) === 'missing' && !fs.existsSync(dfile), 'a missing database file with earlier data is reported, not silently replaced by an empty one')
  const fresh = path.join(tmp, 'hard-fresh', 'rental.db')
  settings.saveSettings({ backup_path: path.join(tmp, 'hard-fresh', 'bk') })
  ok(!(await recovery.hasPriorData(fresh)), 'a first run has no earlier data')
  const repNew = await db.openDatabase(fresh, { create: !(await recovery.hasPriorData(fresh)) })
  ok(repNew.created && count('SELECT COUNT(*) FROM employees') === 1, 'a first run creates the database')
  await db.closeDatabase()

  // الاسترجاع الفعلي: الملف التالف يُحفظ جانباً والحالة السليمة تأخذ مكانه
  settings.saveSettings({ backup_path: bkdir })
  recovery.restoreCandidate(hfile, cand!.bytes)
  const aside = fs.readdirSync(hdir).filter((f) => f.startsWith('rental.db.corrupt-'))
  ok(aside.length === 1 && sha(fs.readFileSync(path.join(hdir, aside[0]))) === damagedSha && !fs.existsSync(hfile + '.restore'), 'the damaged file is kept aside, byte for byte, under a corrupt-* name')
  const rep4 = await db.openDatabase(hfile)
  relogin()
  ok(!rep4.created && has('H-fill-11') === 1 && has('H-last') === 0 && db.integrityProblem() === null, 'the restored state opens and holds everything up to the last healthy save')
  await mark('H-after-restore')
  ok(has('H-after-restore') === 1 && db.listSafetySnapshots(hfile).length >= 2, 'work continues normally after recovery')

  // استرجاع نسخة تالفة يدوياً يُرفض والبيانات الحالية لا تتغير
  await throws(() => db.replaceDatabase(garble(healthy)), 'restoring a damaged database is rejected', 'ليس قاعدة بيانات صالحة')
  ok(has('H-after-restore') === 1 && db.integrityProblem() === null, 'a rejected restore leaves the current data intact')
  ok((await db.checkDatabaseBytes(garble(healthy))) !== null && (await db.checkDatabaseBytes(healthy)) === null && (await db.checkDatabaseBytes(Buffer.alloc(0))) !== null, 'candidate check accepts a healthy database and rejects damaged or empty ones')

  // -------------------------------------------------------------- النسخ الاحتياطي
  console.log('— النسخ الاحتياطي: التحقق وعدم إزاحة النسخ السليمة')
  const vdir = path.join(tmp, 'hard-bk')
  settings.saveSettings({ backup_path: vdir, max_backups: 3 })
  const encs = (): string[] => fs.readdirSync(vdir).filter((f) => f.endsWith('.enc')).sort()
  const v1 = await backup.createBackup()
  ok(encs().length === 1 && (await fernet.fernetFileDigest(v1, backup.getKey())) === sha(db.exportBuffer()) && !backup.backupIsStale(), 'a backup is verified against the data after it is written')
  for (let i = 0; i < 5; i++) await backup.createBackup()
  ok(encs().length === 1, 'opening and closing without changes never piles up backups')
  fs.rmSync(v1)
  const v2 = await backup.createBackup()
  ok(v2 !== v1 || fs.existsSync(v2), 'a deleted backup is recreated')
  ok(encs().length === 1 && fs.existsSync(v2), 'a missing last backup is replaced even when the data did not change')
  const v2tok = fs.readFileSync(v2)
  v2tok[Math.floor(v2tok.length / 3)] ^= 4
  fs.writeFileSync(v2, v2tok)
  await new Promise((r) => setTimeout(r, 1100))
  const v3 = await backup.createBackup()
  ok(v3 !== v2 && (await fernet.fernetFileDigest(v3, backup.getKey())) === sha(db.exportBuffer()), 'a last backup damaged on disk is detected and a fresh one is made')
  await throws(() => fernet.fernetFileDigest(v2, backup.getKey()), 'the damaged backup fails verification')
  fs.writeFileSync(path.join(vdir, 'backup_20200101_000000.enc.part'), 'half written')
  fs.writeFileSync(path.join(vdir, 'backup_20200101_000000.enc'), 'truncated')
  await mark('H-bk-1')
  ok(backup.backupIsStale(), 'changes after a backup are noticed')
  await backup.createBackup()
  ok(!fs.existsSync(path.join(vdir, 'backup_20200101_000000.enc.part')) && fs.existsSync(path.join(vdir, 'backup_20200101_000000.enc')), 'a half-written leftover is removed; a truncated old file is neither counted nor deleted')
  for (let i = 0; i < 6; i++) {
    await mark(`H-bk-loop-${i}`)
    await backup.createBackup()
  }
  const real = encs().filter((f) => f !== 'backup_20200101_000000.enc')
  ok(real.length === 3 || (real.length === 4 && new Date().getHours() === 0), `recent backups are limited to the configured number (${real.join(' ')})`)
  // قرص لا يحفظ ما كُتب عليه (ذاكرة خارجية معطوبة): النسخة لا تأخذ اسماً نهائياً ولا تزيح شيئاً
  {
    await mark('H-bk-faulty')
    const before = encs().join(' ')
    const realOpenBk = fs.promises.open
    fs.promises.open = (async (...a: unknown[]) => {
      const fh = await (realOpenBk as (...x: unknown[]) => Promise<fs.promises.FileHandle>).apply(fs.promises, a)
      if (String(a[0]).endsWith('.enc.part') && a[1] === 'w') {
        const realClose = fh.close.bind(fh)
        fh.close = async (): Promise<void> => {
          await realClose()
          const b = fs.readFileSync(String(a[0]))
          b[Math.floor(b.length / 2)] ^= 1 // بايت واحد تغيّر على القرص
          fs.writeFileSync(String(a[0]), b)
        }
      }
      return fh
    }) as typeof fs.promises.open
    try {
      await throws(() => backup.createBackup({ force: true }), 'a backup that does not read back identical to the data is rejected', 'لا تطابق')
    } finally {
      fs.promises.open = realOpenBk
    }
    ok(encs().join(' ') === before && !fs.readdirSync(vdir).some((f) => f.endsWith('.part')) && backup.backupIsStale(), 'the rejected backup leaves no file behind and removes none of the existing backups')
    const again = await backup.createBackup()
    ok((await fernet.fernetFileDigest(again, backup.getKey())) === sha(db.exportBuffer()) && !backup.backupIsStale(), 'the next backup on a working disk succeeds')
  }

  // سياسة الاحتفاظ بالنسخ: آخر N نسخة + لكل يوم من آخر 30 يوماً أحدثُ نسخة وأكبرُ نسخة + أحدث نسخة لكل شهر من آخر 12 شهراً
  {
    type Ent = { name: string; time: number; size: number }
    const E = (name: string, size: number): Ent => ({ name, time: backup.backupTime(name, 0), size })
    const pad = (n: number): string => String(n).padStart(2, '0')
    const nm = (y: number, m: number, d: number, h: number): string => `backup_${y}${pad(m)}${pad(d)}_${pad(h)}0000.enc`
    const names = (xs: string[]): string => [...xs].sort().join(',')
    const removedOf = (items: Ent[], keep: number): Set<string> => new Set(backup.backupsToRemove(items, keep).map((x: { name: string }) => x.name))
    // 42 يوماً متتالية (20 نوفمبر – 31 ديسمبر 2026)، 3 نسخ يومياً؛ في الأيام الفردية نسخة الظهر هي الأكبر
    const all: Ent[] = []
    const dayList: [number, number][] = []
    for (let d = 20; d <= 30; d++) dayList.push([11, d])
    for (let d = 1; d <= 31; d++) dayList.push([12, d])
    for (const [m, d] of dayList) {
      const odd = d % 2 === 1
      all.push(E(nm(2026, m, d, 9), 5_000_000), E(nm(2026, m, d, 13), odd ? 5_200_000 : 5_000_000), E(nm(2026, m, d, 18), odd ? 5_100_000 : 5_000_000))
    }
    // نسخة في منتصف كل شهر من أكتوبر 2026 رجوعاً إلى أغسطس 2025 (15 شهراً)
    const monthly: string[] = []
    for (let k = 0; k < 15; k++) {
      const x = new Date(2026, 9 - k, 15)
      monthly.push(nm(x.getFullYear(), x.getMonth() + 1, 15, 12))
    }
    for (const n of monthly) all.push(E(n, 4_000_000))
    const removed = removedOf(all, 5)
    const keptNames = all.filter((x) => !removed.has(x.name)).map((x) => x.name)
    const expected: string[] = [nm(2026, 12, 31, 9), nm(2026, 12, 30, 13)] // باقيتان لأنهما ضمن آخر 5 فقط
    for (let d = 2; d <= 31; d++) {
      expected.push(nm(2026, 12, d, 18)) // أحدث نسخة في اليوم (30 يوماً: 2–31 ديسمبر)
      if (d % 2 === 1) expected.push(nm(2026, 12, d, 13)) // وأكبر نسخة فيه إن كانت غير الأحدث
    }
    expected.push(nm(2026, 11, 30, 18)) // أحدث نسخة في نوفمبر (خارج نافذة الأيام)
    expected.push(...monthly.slice(0, 10)) // أكتوبر ← يناير 2026: مع ديسمبر ونوفمبر = 12 شهراً
    ok(names(keptNames) === names(expected) && keptNames.length === 58 && all.length === 141, `retention keeps the recent ones, the newest and the largest of each of 30 days, and the newest of each of 12 months (${keptNames.length})`)
    ok(removed.has(nm(2026, 12, 1, 18)) && removed.has(nm(2026, 12, 1, 13)) && removed.has(monthly[10]) && removed.has(monthly[14]), 'days beyond the 30-day window and months beyond the 12-month window are pruned')
    // بعد بدء قاعدة جديدة فارغة: آخر نسخة من البيانات الكاملة لا تُزاح حتى بعد خروجها من نافذة الأيام
    const afterReset: Ent[] = [E(nm(2026, 11, 1, 10), 9_000_000), E(nm(2026, 11, 2, 10), 9_000_000), E(nm(2026, 11, 3, 10), 9_100_000)]
    for (let k = 0; k < 35; k++) {
      const x = new Date(2026, 10, 4 + k) // 4 نوفمبر ← 8 ديسمبر: نسخ صغيرة من القاعدة الجديدة
      afterReset.push(E(nm(x.getFullYear(), x.getMonth() + 1, x.getDate(), 10), 200_000))
    }
    const rm2 = removedOf(afterReset, 5)
    ok(!rm2.has(nm(2026, 11, 3, 10)) && rm2.has(nm(2026, 11, 2, 10)) && rm2.has(nm(2026, 11, 1, 10)), 'after the data shrinks drastically the last full backup is never rotated out')
    // في اليوم نفسه: نسخة البيانات الكبيرة ثم نسخ صغيرة كثيرة (قاعدة فارغة) — تبقى الكبيرة
    const sameDay: Ent[] = [E(nm(2026, 11, 20, 8), 9_000_000)]
    for (let h = 9; h <= 16; h++) sameDay.push(E(nm(2026, 11, 20, h), 200_000))
    const rm3 = removedOf(sameDay, 5)
    ok(!rm3.has(nm(2026, 11, 20, 8)) && names([...rm3]) === names([nm(2026, 11, 20, 9), nm(2026, 11, 20, 10), nm(2026, 11, 20, 11)]), 'a larger same-day backup is not evicted by smaller (emptier) ones')
    const junk = [E(nm(2026, 12, 1, 10), 10), E(nm(2026, 12, 2, 10), 5_000_000), E(nm(2026, 12, 3, 10), 0)]
    ok(backup.backupsToRemove(junk, 1).length === 0, 'truncated files are ignored by retention')
    ok(backup.backupTime('backup_20261229_174305_2.enc', 5) === new Date(2026, 11, 29, 17, 43, 5).getTime() && backup.backupTime('manual.enc', 5) === 5, 'backup time comes from the file name, else from the file date')
  }

  // قاعدة مفتوحة تلفت في الذاكرة: لا تُنسخ ولا تُزيح شيئاً
  const idir = path.join(tmp, 'hard-live')
  fs.mkdirSync(idir)
  fs.copyFileSync(hfile, path.join(idir, 'rental.db'))
  await db.openDatabase(path.join(idir, 'rental.db'))
  relogin()
  const metaRoot = count("SELECT rootpage FROM sqlite_master WHERE name = 'meta'")
  db.run('PRAGMA writable_schema = ON')
  db.run(`UPDATE sqlite_master SET rootpage = ${metaRoot} WHERE name = 'login_audit'`)
  db.run('PRAGMA writable_schema = OFF')
  db.run(`PRAGMA schema_version = ${count('PRAGMA schema_version') + 1}`)
  const filesBefore = encs().join()
  ok(db.integrityProblem() !== null, 'damage to the open database is detected')
  await throws(() => backup.createBackup({ force: true }), 'a database that fails the health check is not backed up', 'فحص سلامة')
  ok(encs().join() === filesBefore, 'the existing backups are untouched')

  // -------------------------------------------------------------- فهرس لا يطابق جدوله
  console.log('— إصلاح الفهارس تلقائياً')
  const xdir = path.join(tmp, 'hard-index')
  const xfile = path.join(xdir, 'rental.db')
  await db.openDatabase(xfile)
  relogin()
  for (let i = 0; i < 5; i++) await mark(`X-${i}`)
  const imgA = fs.readFileSync(xfile)
  await mark('X-lost')
  const imgB = fs.readFileSync(xfile)
  const idxRoot = count("SELECT rootpage FROM sqlite_master WHERE name = 'idx_incomes_created'")
  await db.closeDatabase()
  // صفحة الفهرس عادت لحالتها السابقة (كتابة ضائعة): الجدول فيه 6 صفوف والفهرس 5
  const xps = imgB.readUInt16BE(16) === 1 ? 65536 : imgB.readUInt16BE(16)
  const spliced = Buffer.from(imgB)
  imgA.copy(spliced, (idxRoot - 1) * xps, (idxRoot - 1) * xps, idxRoot * xps)
  const viaIndex = (bytes: Uint8Array): number => {
    const t = db.openTemp(bytes)
    try {
      return Number(t.exec("SELECT COUNT(*) FROM incomes INDEXED BY idx_incomes_created WHERE created_at >= ''")[0].values[0][0])
    } finally {
      t.close()
    }
  }
  ok(imgA.length === imgB.length && viaIndex(spliced) === 5 && viaIndex(imgB) === 6, 'a lost index-page write silently hides a row from queries')
  fs.writeFileSync(xfile, spliced)
  const repX = await db.openDatabase(xfile)
  ok(repX.reindexed && String(db.scalar('PRAGMA integrity_check(1)')) === 'ok' && viaIndex(fs.readFileSync(xfile)) === 6, 'indexes that do not match their tables are rebuilt at startup and saved')
  await db.closeDatabase()

  // -------------------------------------------------------------- القرص ممتلئ
  console.log('— امتلاء القرص')
  await db.openDatabase(hfile)
  relogin()
  for (let i = 0; i < 3; i++) await mark(`H-space-${i}`)
  const realOpen = fs.promises.open
  let full = 1
  fs.promises.open = (async (...a: unknown[]) => {
    if (String(a[0]).endsWith('rental.db.tmp') && full > 0) {
      full--
      const e = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException
      e.code = 'ENOSPC'
      throw e
    }
    return (realOpen as (...x: unknown[]) => unknown).apply(fs.promises, a)
  }) as typeof fs.promises.open
  try {
    const n0 = db.listSafetySnapshots(hfile).length
    await mark('H-disk-full')
    const n1 = db.listSafetySnapshots(hfile).length
    ok(n0 >= 2 && full === 0 && has('H-disk-full') === 1 && !db.isDirty() && n1 <= 2, `when the disk is full, old safety snapshots are dropped and the save succeeds (${n0} → ${n1}, pending ${full})`)
  } finally {
    fs.promises.open = realOpen
  }

  // -------------------------------------------------------------- السلسلة لا تنقطع
  console.log('— سلسلة نسخ الأمان لا تنقطع عند إكمال حفظ قاطعه انقطاع الكهرباء')
  {
    const cdir = path.join(tmp, 'hard-chain')
    const cfile = path.join(cdir, 'rental.db')
    fs.mkdirSync(cdir)
    await db.flush()
    fs.copyFileSync(hfile, cfile)
    await db.openDatabase(cfile)
    relogin()
    for (const l of ['C-1', 'C-2', 'C-3']) await mark(l)
    await db.closeDatabase()
    // انقطاع بعد اكتمال لقطة C-3 وقبل الاحتفاظ بالملف السابق وقبل الاستبدال:
    // الملف الرئيسي = C-2، اللقطة المعلّقة = C-3، أحدث نسخة أمان = C-1
    let cs = db.listSafetySnapshots(cfile)
    const prev = fs.readFileSync(cs[0].path)
    const staged = hasIn(prev, 'C-2') === 1 && hasIn(prev, 'C-3') === 0 && hasIn(fs.readFileSync(cfile), 'C-3') === 1
    fs.renameSync(cfile, cfile + '.new')
    fs.renameSync(cs[0].path, cfile)
    const crep = await db.openDatabase(cfile)
    cs = db.listSafetySnapshots(cfile)
    const top = fs.readFileSync(cs[0].path)
    ok(
      staged && !crep.discardedPending && has('C-3') === 1 && hasIn(top, 'C-2') === 1 && hasIn(top, 'C-3') === 0 && !fs.existsSync(cfile + '.new'),
      `completing an interrupted save at startup keeps the file it replaces as a safety snapshot (staged ${staged}, C-2 in newest ${hasIn(top, 'C-2')})`
    )
    relogin()
    await mark('C-4')
    finance.addIncome(1, 'C-5') // تغيير لم يُحفظ بعد
    db.flushSync() // حفظ الطوارئ (خطأ غير متوقع / إغلاق قسري)
    cs = db.listSafetySnapshots(cfile)
    const top2 = fs.readFileSync(cs[0].path)
    ok(
      hasIn(fs.readFileSync(cfile), 'C-5') === 1 && hasIn(top2, 'C-4') === 1 && hasIn(top2, 'C-5') === 0,
      `an emergency save also keeps the state it replaces (C-4 in newest ${hasIn(top2, 'C-4')}, C-5 ${hasIn(top2, 'C-5')})`
    )
    await db.openDatabase(hfile)
    relogin()
  }

  // -------------------------------------------------------------- مفتاح النسخ والإعدادات
  console.log('— سلامة ملف المفتاح وملف الإعدادات')
  const keyFile = path.join(tmp, 'backup.key')
  const key = backup.getKey()
  ok(fs.readFileSync(keyFile + '.bak', 'utf-8').trim() === key && !fs.existsSync(keyFile + '.tmp'), 'the backup key has a spare copy')
  fs.writeFileSync(keyFile, Buffer.alloc(44)) // ملف مفتاح أصفار بعد انقطاع الكهرباء
  ok(backup.getKey() === key && fs.readFileSync(keyFile, 'utf-8').trim() === key, 'a damaged key file is restored from the spare copy (old backups stay readable)')
  fs.rmSync(keyFile)
  ok(backup.getKey() === key && fs.existsSync(keyFile), 'a missing key file is restored from the spare copy')
  fs.rmSync(keyFile + '.bak')
  ok(backup.getKey() === key && fs.readFileSync(keyFile + '.bak', 'utf-8').trim() === key, 'a missing spare copy is recreated')
  // النسختان المحليتان غير مقروءتين: المفتاح محفوظ أيضاً بجانب النسخ الاحتياطية فيُستعاد منها
  const bkPathAtKeyTest = settings.loadSettings().backup_path
  const keyBeside = path.join(settings.backupDir(), 'backup.key')
  fs.writeFileSync(keyFile, 'garbage')
  fs.writeFileSync(keyFile + '.bak', '')
  ok(fs.existsSync(keyBeside) && fs.readFileSync(keyBeside, 'utf-8').trim() === key, 'the key is also kept beside the backups')
  ok(backup.getKey() === key && fs.readFileSync(keyFile, 'utf-8').trim() === key && fs.readFileSync(keyFile + '.bak', 'utf-8').trim() === key && fs.readdirSync(tmp).some((f) => f.startsWith('backup.key.invalid-')), 'with both local copies unreadable the key is recovered from the copy beside the backups, and the unreadable file is kept')
  for (const f of fs.readdirSync(tmp)) if (f.startsWith('backup.key.invalid-')) fs.rmSync(path.join(tmp, f))
  // لا نسخة مقروءة في أي مكان: عندها فقط يُولَّد مفتاح جديد
  fs.writeFileSync(keyFile, 'garbage')
  fs.writeFileSync(keyFile + '.bak', '')
  settings.saveSettings({ backup_path: path.join(tmp, 'no-key-here'), backup_path2: '' })
  const key2 = backup.getKey()
  ok(key2 !== key && fernet.isValidKey(key2) && fs.readdirSync(tmp).some((f) => f.startsWith('backup.key.invalid-')) && backup.getKey() === key2, 'only when no copy is readable anywhere is a new key generated, and the unreadable file is kept')
  settings.saveSettings({ backup_path: bkPathAtKeyTest })
  for (const f of fs.readdirSync(tmp)) if (f.startsWith('backup.key.invalid-')) fs.rmSync(path.join(tmp, f))
  fs.writeFileSync(keyFile, key)
  fs.writeFileSync(keyFile + '.bak', key2)
  ok(backup.getKey() === key && fs.readFileSync(keyFile + '.bak', 'utf-8').trim() === key, 'a key file put in place by hand (exported from another machine) wins and the spare copy follows it')
  ok(backup.getKey() === key, 'key restored for the remaining tests')

  const sfile = path.join(tmp, 'settings.json')
  settings.saveSettings({ office_name: 'مكتب الاختبار', penalty_rate: 7, max_backups: 5 })
  ok(JSON.parse(fs.readFileSync(sfile + '.bak', 'utf-8')).penalty_rate === 7 && !fs.existsSync(sfile + '.tmp'), 'settings have a spare copy')
  fs.writeFileSync(sfile, Buffer.alloc(300)) // ملف أصفار
  settings.resetSettingsCache()
  ok(settings.loadSettings().penalty_rate === 7 && settings.loadSettings().office_name === 'مكتب الاختبار' && settings.settingsProblem() === null && JSON.parse(fs.readFileSync(sfile, 'utf-8')).penalty_rate === 7, 'a damaged settings file is restored from the spare copy (penalty rate does not silently reset)')
  fs.rmSync(sfile)
  settings.resetSettingsCache()
  ok(settings.loadSettings().penalty_rate === 7, 'a missing settings file falls back to the spare copy')
  fs.writeFileSync(sfile, '{"penalty_rate": 7, "office')
  fs.writeFileSync(sfile + '.bak', '')
  settings.resetSettingsCache()
  ok(settings.loadSettings().penalty_rate === 10 && settings.settingsProblem() !== null && fs.existsSync(sfile + '.corrupt'), 'when both copies are unreadable the defaults are used and the user is told')
  settings.saveSettings({ backup_path: originalBackupPath, max_backups: 5 })
  settings.resetSettingsCache()
  ok(settings.settingsProblem() === null && settings.loadSettings().backup_path === originalBackupPath, 'saving settings clears the warning')

  // العودة للقاعدة الأساسية
  await db.openDatabase(mainFile)
  relogin()
  ok(db.getDbPath() === mainFile && db.integrityProblem() === null, 'back on the main database after the hardening tests')
}
