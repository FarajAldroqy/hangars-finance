import fs from 'fs'
import * as XLSX from 'xlsx'
import type { Database } from 'sql.js'
import { all, get, run, tx, txUnchecked, nowStamp, openTemp } from '../db'
import { AppError, requirePerm } from './session'
import { normalizeDate } from './rules'
import { readBackupFile } from '../backup'
import { toLatinDigits } from '@shared/format'

type Row = Record<string, unknown>

function rows(t: Database, sql: string): Row[] {
  try {
    const res = t.exec(sql)
    if (!res.length) return []
    const { columns, values } = res[0]
    return values.map((v) => Object.fromEntries(columns.map((c, i) => [c, v[i]])))
  } catch {
    return [] // الجدول غير موجود في القاعدة القديمة
  }
}

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v))
const num = (v: unknown): number => Number(v) || 0
const stamp = (v: unknown): string => {
  const s = str(v)
  if (!s) return nowStamp()
  const d = normalizeDate(s)
  if (!d) return nowStamp()
  const time = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  return time ? `${d} ${time[1].padStart(2, '0')}:${time[2]}:${time[3] || '00'}` : `${d} 00:00:00`
}

export interface ImportSummary {
  regions: number
  stores: number
  tenants: number
  payments: number
  employees: number
}

/**
 * استيراد قاعدة بيانات النظام القديم (rental.db أو نسخة .enc) إلى القاعدة الحالية.
 * تُمسح البيانات الحالية وتُستبدل بالبيانات المستوردة.
 */
export async function importLegacy(file: string): Promise<ImportSummary> {
  requirePerm('settings', 'edit')
  const buf = await readBackupFile(file)
  const old = openTemp(buf)
  try {
    if (!rows(old, "SELECT name FROM sqlite_master WHERE type='table' AND name='stores'").length)
      throw new AppError('الملف لا يحتوي على بيانات صالحة من المنظومة')

    // النظام القديم كان يقبل مراجع يتيمة (دفعة لمتجر محذوف مثلاً)، فتُستورد كما هي دون فحص المفاتيح الأجنبية
    return txUnchecked(() => {
      for (const t of [
        'incomes',
        'expenses',
        'daily_transactions',
        'payments',
        'receipts',
        'employee_salaries',
        'login_audit',
        'tenants',
        'stores',
        'regions'
      ])
        run(`DELETE FROM ${t}`)

      const regions = rows(old, 'SELECT id, name FROM regions')
      for (const r of regions) run('INSERT OR IGNORE INTO regions (id, name) VALUES (?,?)', [num(r.id), String(r.name)])

      const stores = rows(old, 'SELECT id, code, rent_amount, region_id FROM stores')
      for (const s of stores)
        run('INSERT OR IGNORE INTO stores (id, code, rent_amount, region_id) VALUES (?,?,?,?)', [
          num(s.id),
          toLatinDigits(String(s.code)),
          num(s.rent_amount),
          num(s.region_id)
        ])

      const tenants = rows(old, 'SELECT * FROM tenants')
      for (const t of tenants) {
        const start = normalizeDate(str(t.contract_start_date) || str(t.created_at)) || nowStamp().slice(0, 10)
        run(
          `INSERT OR IGNORE INTO tenants (id, full_name, phone, email, store_id, type, created_at, registered_at)
           VALUES (?,?,?,?,?,?,?,?)`,
          [num(t.id), String(t.full_name), str(t.phone), str(t.email), t.store_id == null ? null : num(t.store_id), str(t.type) || 'صاحب عقد', start, stamp(t.created_at)]
        )
      }

      for (const r of rows(old, 'SELECT * FROM receipts'))
        run(
          `INSERT OR IGNORE INTO receipts (receipt_number, store_id, tenant_id, total_amount, note, created_at) VALUES (?,?,?,?,?,?)`,
          [String(r.receipt_number), r.store_id == null ? null : num(r.store_id), r.tenant_id == null ? null : num(r.tenant_id), num(r.total_amount), str(r.note), stamp(r.created_at || r.issued_at)]
        )

      // المدفوعات وربط كل دفعة بقيد الإيراد المقابل في الخزينة (كان الربط في النظام القديم بنص السبب فقط)
      const oldIncomes = rows(old, 'SELECT * FROM incomes')
      const usedIncome = new Set<number>()
      const storeCode = new Map(stores.map((s) => [num(s.id), String(s.code)]))
      // فهرسة قيود الإيراد حسب (المبلغ، الشهر/السنة المذكورين في السبب) بترتيبها الأصلي،
      // فيُبحث عن قيد كل دفعة في مجموعة صغيرة بدل مسح كل القيود لكل دفعة (كان: دفعات × قيود).
      const incomeIndex = new Map<string, Row[]>()
      for (const i of oldIncomes) {
        const reason = String(i.reason || '')
        const keys = new Set<string>()
        for (const m of reason.matchAll(/عن شهر (\d+)\/(\d+)/g))
          for (let n = 1; n <= m[2].length; n++) keys.add(`${num(i.amount)}|${m[1]}/${m[2].slice(0, n)}`)
        for (const k of keys) {
          const list = incomeIndex.get(k)
          if (list) list.push(i)
          else incomeIndex.set(k, [i])
        }
      }
      const payments = rows(old, 'SELECT * FROM payments')
      for (const p of payments) {
        const pid = run(
          `INSERT OR IGNORE INTO payments (id, store_id, tenant_id, year, month, amount, penalty, note, receipt_number, created_at)
           VALUES (?,?,?,?,?,?,0,?,?,?)`,
          [num(p.id), num(p.store_id), p.tenant_id == null ? null : num(p.tenant_id), num(p.year), num(p.month), num(p.amount), str(p.note), str(p.receipt_number), stamp(p.created_at)]
        ).lastId
        const code = storeCode.get(num(p.store_id))
        const needle = `للمتجر رقم ${code}`
        const match = (incomeIndex.get(`${num(p.amount)}|${num(p.month)}/${num(p.year)}`) || []).find(
          (i) => !usedIncome.has(num(i.id)) && String(i.reason || '').includes(needle)
        )
        if (match) {
          usedIncome.add(num(match.id))
          run('INSERT INTO incomes (amount, reason, payment_id, created_at) VALUES (?,?,?,?)', [num(match.amount), String(match.reason), pid, stamp(match.created_at)])
        }
      }
      for (const i of oldIncomes)
        if (!usedIncome.has(num(i.id)))
          run('INSERT INTO incomes (amount, reason, created_at) VALUES (?,?,?)', [num(i.amount), String(i.reason || 'إيراد'), stamp(i.created_at)])

      for (const e of rows(old, 'SELECT * FROM expenses'))
        run('INSERT INTO expenses (amount, reason, created_at) VALUES (?,?,?)', [num(e.amount), String(e.reason || 'مصروف'), stamp(e.created_at)])

      // الموظفون: نُبقي حساب المدير الحالي إن لم يوجد مدير في القاعدة القديمة
      const emps = rows(old, 'SELECT * FROM employees')
      if (emps.length) {
        run('DELETE FROM employees')
        const seen = new Set<string>()
        for (const e of emps) {
          const u = String(e.username).trim()
          if (seen.has(u.toLowerCase())) continue
          seen.add(u.toLowerCase())
          run('INSERT INTO employees (id, username, password_hash, full_name, salary, role, is_active) VALUES (?,?,?,?,?,?,?)', [
            num(e.id),
            u,
            String(e.password_hash),
            String(e.full_name),
            num(e.salary),
            ['admin', 'supervisor', 'staff', 'auditor'].includes(String(e.role)) ? String(e.role) : 'staff',
            e.is_active == null ? 1 : num(e.is_active)
          ])
        }
      }
      for (const s of rows(old, 'SELECT * FROM employee_salaries'))
        run('INSERT OR IGNORE INTO employee_salaries (employee_id, year, month, amount, source, paid_at) VALUES (?,?,?,?,?,?)', [
          num(s.employee_id),
          num(s.year),
          num(s.month),
          num(s.amount),
          str(s.source) || 'الخزينة',
          stamp(s.paid_at || s.created_at)
        ])

      // الجباية اليومية القديمة كانت مجمّعة يومياً — نحوّل كل يوم إلى حركتين (إيراد/مصروف)
      const daily = [
        ...rows(old, 'SELECT NULL AS region_id, date, income, expense FROM daily_collections'),
        ...rows(old, 'SELECT region_id, date, income, expense FROM region_daily_collections')
      ]
      for (const d of daily) {
        const date = normalizeDate(str(d.date))
        if (!date) continue
        const rid = d.region_id == null ? null : num(d.region_id)
        if (num(d.income) > 0)
          run(`INSERT INTO daily_transactions (date, region_id, type, amount, note, created_at) VALUES (?,?,?,?,?,?)`, [date, rid, 'income', num(d.income), 'مستورد من النظام السابق', `${date} 00:00:00`])
        if (num(d.expense) > 0)
          run(`INSERT INTO daily_transactions (date, region_id, type, amount, note, created_at) VALUES (?,?,?,?,?,?)`, [date, rid, 'expense', num(d.expense), 'مستورد من النظام السابق', `${date} 00:00:00`])
      }

      if (!get("SELECT 1 FROM employees WHERE role = 'admin' AND is_active = 1"))
        throw new AppError('القاعدة المستوردة لا تحتوي على حساب مدير نشط')

      return {
        regions: regions.length,
        stores: stores.length,
        tenants: tenants.length,
        payments: payments.length,
        employees: emps.length
      }
    })
  } finally {
    old.close()
  }
}

// ---------------------------------------------------------------- Excel
const SHEET_ALIASES: Record<string, string> = {
  regions: 'regions',
  'المناطق': 'regions',
  'القواطع': 'regions',
  stores: 'stores',
  'المتاجر': 'stores',
  'الهناجر': 'stores',
  'المظلات': 'stores',
  tenants: 'tenants',
  'المستأجرين': 'tenants',
  'المستاجرين': 'tenants'
}

const COL_ALIASES: Record<string, string> = {
  'الاسم': 'name',
  'المنطقة': 'region',
  'اسم المنطقة': 'region',
  'القاطع': 'region',
  'اسم القاطع': 'region',
  'رقم المتجر': 'code',
  'كود المتجر': 'code',
  'رقم الهنجر': 'code',
  'كود الهنجر': 'code',
  'رقم المظلة': 'code',
  'كود المظلة': 'code',
  'الإيجار': 'rent_amount',
  'قيمة الإيجار': 'rent_amount',
  'اسم المستأجر': 'full_name',
  'الهاتف': 'phone',
  'البريد': 'email',
  'تاريخ العقد': 'created_at',
  'بداية العقد': 'created_at',
  'النوع': 'type'
}

/**
 * استيراد من Excel: ورقة لكل جدول (regions / stores / tenants أو أسماؤها بالعربية).
 * يقبل إما المعرّفات (region_id, store_id) أو الأسماء (المنطقة، رقم المتجر).
 */
export async function importExcel(file: string): Promise<{ regions: number; stores: number; tenants: number; skipped: number }> {
  requirePerm('settings', 'edit')
  const wb = XLSX.read(await fs.promises.readFile(file), { type: 'buffer', cellDates: true })
  const counts = { regions: 0, stores: 0, tenants: 0, skipped: 0 }
  const sheets: Record<string, Row[]> = {}
  for (const name of wb.SheetNames) {
    const table = SHEET_ALIASES[name.trim().toLowerCase()] || SHEET_ALIASES[name.trim()]
    if (!table) continue
    sheets[table] = XLSX.utils.sheet_to_json<Row>(wb.Sheets[name], { defval: null }).map((r) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [COL_ALIASES[k.trim()] || k.trim().toLowerCase(), v instanceof Date ? v.toISOString().slice(0, 10) : v]))
    )
  }
  if (!Object.keys(sheets).length) throw new AppError('لم يتم العثور على أوراق باسم regions أو stores أو tenants (أو القواطع/المظلات/المستأجرين)')

  // معرّف منطقة غير موجود ⇒ -1 (لا يطابق شيئاً) فيُترك الصف، بدل إفشال الاستيراد كله أو إدخال سجل يتيم
  const regionId = (r: Row): number | null => {
    if (r.region_id != null) return get('SELECT 1 FROM regions WHERE id = ?', [num(r.region_id)]) ? num(r.region_id) : -1
    const name = str(r.region)?.trim()
    if (!name) return null
    const ex = get<{ id: number }>('SELECT id FROM regions WHERE name = ?', [name])
    if (ex) return ex.id
    counts.regions++
    return run('INSERT INTO regions (name) VALUES (?)', [name]).lastId
  }

  tx(() => {
    for (const r of sheets.regions || []) {
      const name = str(r.name)?.trim()
      if (!name) continue
      if (r.id != null) run('INSERT OR IGNORE INTO regions (id, name) VALUES (?,?)', [num(r.id), name])
      else run('INSERT OR IGNORE INTO regions (name) VALUES (?)', [name])
      counts.regions++
    }
    for (const s of sheets.stores || []) {
      const rid = regionId(s)
      const code = str(s.code) ? toLatinDigits(String(s.code)).trim() : null
      if (!rid || rid < 0 || !code) {
        counts.skipped++
        continue
      }
      const res = s.id != null
        ? run('INSERT OR IGNORE INTO stores (id, code, rent_amount, region_id) VALUES (?,?,?,?)', [num(s.id), code, num(s.rent_amount), rid])
        : run('INSERT OR IGNORE INTO stores (code, rent_amount, region_id) VALUES (?,?,?)', [code, num(s.rent_amount), rid])
      if (res.changes) counts.stores++
      else counts.skipped++
    }
    for (const t of sheets.tenants || []) {
      const name = str(t.full_name)?.trim()
      let sid: number | null = t.store_id != null ? num(t.store_id) : null
      if (sid == null && str(t.code)) {
        const rid = regionId(t)
        const st = get<{ id: number }>('SELECT id FROM stores WHERE code = ? AND (? IS NULL OR region_id = ?)', [toLatinDigits(String(t.code)).trim(), rid, rid])
        sid = st?.id ?? null
      }
      if (!name || sid == null || !get('SELECT 1 FROM stores WHERE id = ?', [sid]) || get('SELECT 1 FROM tenants WHERE store_id = ?', [sid])) {
        counts.skipped++
        continue
      }
      const start = normalizeDate(str(t.created_at) || str(t.contract_start_date)) || nowStamp().slice(0, 10)
      run('INSERT INTO tenants (full_name, phone, email, store_id, type, created_at, registered_at) VALUES (?,?,?,?,?,?,?)', [
        name,
        str(t.phone),
        str(t.email),
        sid,
        str(t.type) === 'مستفيد' ? 'مستفيد' : 'صاحب عقد',
        start,
        nowStamp()
      ])
      counts.tenants++
    }
  })
  return counts
}

export function dataStats() {
  return all<{ name: string; n: number }>(
    `SELECT 'regions' AS name, COUNT(*) AS n FROM regions UNION ALL SELECT 'stores', COUNT(*) FROM stores
     UNION ALL SELECT 'tenants', COUNT(*) FROM tenants UNION ALL SELECT 'payments', COUNT(*) FROM payments`
  )
}
