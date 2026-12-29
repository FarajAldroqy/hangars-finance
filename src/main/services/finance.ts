import { all, get, run, scalar, tx, nowStamp, today } from '../db'
import { AppError, requirePerm } from './session'
import { pageArgs, periodRange, REPORT_MAX_ROWS } from './period'
import { dayNameOf } from '@shared/format'
import type { DailyFilter, DailyRow, DailyTx, DateFilter, MonthlyRow, Paged, TreasuryEntry, TreasuryFilter, TreasurySummary } from '@shared/types'

// ---------------------------------------------------------------- Treasury
export function balance(): number {
  return (
    Number(scalar('SELECT COALESCE(SUM(amount),0) FROM incomes')) -
    Number(scalar('SELECT COALESCE(SUM(amount),0) FROM expenses'))
  )
}

export type { DateFilter, DailyFilter, TreasuryFilter }

type Kind = 'income' | 'expense'
const ENTRY_SQL: Record<Kind, { table: string; manual: string; regionJoin: string; regionCol: string }> = {
  income: {
    table: 'incomes',
    manual: '(x.payment_id IS NULL AND x.daily_id IS NULL)',
    regionJoin:
      'LEFT JOIN payments pay ON pay.id = x.payment_id LEFT JOIN stores st ON st.id = pay.store_id LEFT JOIN daily_transactions d ON d.id = x.daily_id',
    regionCol: 'COALESCE(st.region_id, d.region_id)'
  },
  expense: {
    table: 'expenses',
    manual: '(x.salary_id IS NULL AND x.daily_id IS NULL)',
    regionJoin: 'LEFT JOIN daily_transactions d ON d.id = x.daily_id',
    regionCol: 'd.region_id'
  }
}

function entryKind(kind: Kind): (typeof ENTRY_SQL)[Kind] {
  const k = ENTRY_SQL[kind]
  if (!k) throw new AppError('نوع القيد غير صحيح')
  return k
}

/** YYYY-MM-DD صالح أو null */
function dayOf(v: unknown): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? '').trim())
  if (!m) return null
  const d = new Date(+m[1], +m[2] - 1, +m[3])
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? [+m[1], +m[2], +m[3]] : null
}

/**
 * جملة FROM و WHERE لقيود الخزينة (الجدول باسم x).
 * الفترة نطاق على created_at (>= و <) فيستخدم الفهرس، بخلاف substr الذي يمسح الجدول كاملاً.
 * الربط بجداول القاطع يُضاف فقط عند اختيار قاطع.
 */
function entryScope(kind: Kind, f: TreasuryFilter): { from: string; where: string; params: (string | number)[] } {
  const k = entryKind(kind)
  const where: string[] = []
  const params: (string | number)[] = []
  const a = dayOf(f?.from)
  const b = dayOf(f?.to)
  if (a || b) {
    if (a) {
      where.push('x.created_at >= ?')
      params.push(periodRange(a[0], a[1], a[2])[0])
    }
    if (b) {
      where.push('x.created_at < ?')
      params.push(periodRange(b[0], b[1], b[2])[1]) // اليوم التالي: الطرف «إلى» داخل في الفترة
    }
  } else if (f?.year) {
    const [from, to] = periodRange(f.year, f.month, f.month ? f.day : null)
    where.push('x.created_at >= ? AND x.created_at < ?')
    params.push(from, to)
  }
  const region = Math.floor(Number(f?.region_id)) || 0
  if (region > 0) {
    where.push(`${k.regionCol} = ?`)
    params.push(region)
  }
  return {
    from: `${k.table} x${region > 0 ? ' ' + k.regionJoin : ''}`,
    where: where.length ? 'WHERE ' + where.join(' AND ') : '',
    params
  }
}

/** الرصيد ومجاميع الفترة وأعداد القيود — دون تحميل القيود نفسها */
export function treasury(f: TreasuryFilter = {}): TreasurySummary {
  requirePerm('treasury')
  const sum = (kind: Kind): { n: number; total: number } | undefined => {
    const w = entryScope(kind, f || {})
    return get<{ n: number; total: number }>(`SELECT COUNT(*) AS n, COALESCE(SUM(x.amount), 0) AS total FROM ${w.from} ${w.where}`, w.params)
  }
  const inc = sum('income')
  const exp = sum('expense')
  return {
    balance: balance(),
    income_total: Number(inc?.total) || 0,
    expense_total: Number(exp?.total) || 0,
    income_count: Number(inc?.n) || 0,
    expense_count: Number(exp?.n) || 0
  }
}

/** صفحة واحدة من قيود الإيرادات أو المصروفات (الأحدث أولاً) */
export function treasuryEntries(kind: Kind, f: TreasuryFilter = {}, page = 1, pageSize?: number): Paged<TreasuryEntry> {
  requirePerm('treasury')
  const k = entryKind(kind)
  const w = entryScope(kind, f || {})
  const total = Number(scalar(`SELECT COUNT(*) FROM ${w.from} ${w.where}`, w.params)) || 0
  const pg = pageArgs(page, pageSize, total)
  const rows = all<TreasuryEntry>(
    `SELECT x.id, x.amount, x.reason, x.created_at, ${k.manual} AS manual
     FROM ${w.from} ${w.where} ORDER BY x.created_at DESC, x.id DESC LIMIT ? OFFSET ?`,
    [...w.params, pg.size, pg.offset]
  )
  return { rows, total, page: pg.page }
}

/** بيانات تقرير الطباعة لقيود فترة: الصفوف حتى حدّ أقصى، والمجموع دائماً عن الكل */
export function treasuryReport(kind: Kind, f: TreasuryFilter = {}): { rows: TreasuryEntry[]; total: number; count: number; truncated: boolean } {
  requirePerm('treasury')
  const k = entryKind(kind)
  const w = entryScope(kind, f || {})
  const agg = get<{ n: number; total: number }>(`SELECT COUNT(*) AS n, COALESCE(SUM(x.amount), 0) AS total FROM ${w.from} ${w.where}`, w.params)
  const rows = all<TreasuryEntry>(
    `SELECT x.id, x.amount, x.reason, x.created_at, ${k.manual} AS manual
     FROM ${w.from} ${w.where} ORDER BY x.created_at DESC, x.id DESC LIMIT ?`,
    [...w.params, REPORT_MAX_ROWS]
  )
  const count = Number(agg?.n) || 0
  return { rows, total: Number(agg?.total) || 0, count, truncated: count > rows.length }
}

export function addIncome(amount: number, reason: string): void {
  requirePerm('treasury', 'add')
  if (!(amount > 0)) throw new AppError('أدخل مبلغاً أكبر من الصفر')
  if (!reason.trim()) throw new AppError('السبب مطلوب')
  run('INSERT INTO incomes (amount, reason, created_at) VALUES (?,?,?)', [amount, reason.trim(), nowStamp()])
}

export function addExpense(amount: number, reason: string): void {
  requirePerm('treasury', 'add')
  if (!(amount > 0)) throw new AppError('أدخل مبلغاً أكبر من الصفر')
  if (!reason.trim()) throw new AppError('السبب مطلوب')
  if (amount > balance()) throw new AppError('لا يوجد رصيد كافٍ في الخزينة')
  run('INSERT INTO expenses (amount, reason, created_at) VALUES (?,?,?)', [amount, reason.trim(), nowStamp()])
}

/** حذف قيد يدوي فقط (القيود المرتبطة بدفعات أو رواتب أو جباية تُحذف من مصدرها) */
export function deleteTreasuryEntry(kind: 'income' | 'expense', id: number): void {
  requirePerm('treasury', 'delete')
  const table = kind === 'income' ? 'incomes' : 'expenses'
  const link = kind === 'income' ? 'payment_id' : 'salary_id'
  const row = get<{ l: number | null; d: number | null }>(`SELECT ${link} AS l, daily_id AS d FROM ${table} WHERE id = ?`, [id])
  if (!row) throw new AppError('القيد غير موجود')
  if (row.l != null || row.d != null) throw new AppError('هذا القيد مرتبط بعملية أخرى. احذفه من مصدره (الدفعات/الرواتب/الجباية).')
  run(`DELETE FROM ${table} WHERE id = ?`, [id])
}

// ---------------------------------------------------------------- Daily collection
function dailyWhere(f: DailyFilter, col = ''): { where: string[]; params: (string | number)[] } {
  const where: string[] = []
  const params: (string | number)[] = []
  if (f?.year) {
    const [from, to] = periodRange(f.year, f.month)
    where.push(`${col}date >= ? AND ${col}date < ?`)
    params.push(from, to)
  }
  if (f?.region_id) {
    where.push(`${col}region_id = ?`)
    params.push(f.region_id)
  }
  if (f?.type && f.type !== 'all') {
    where.push(`${col}type = ?`)
    params.push(f.type)
  }
  return { where, params }
}

export function dailyRows(f: DailyFilter = {}): DailyRow[] {
  requirePerm('daily')
  const { where, params } = dailyWhere(f || {})
  const rows = all<{ date: string; income: number; expense: number; count: number }>(
    `SELECT date,
            SUM(CASE WHEN type='income' THEN amount ELSE 0 END) AS income,
            SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) AS expense,
            COUNT(*) AS count
     FROM daily_transactions ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     GROUP BY date ORDER BY date DESC`,
    params
  )
  return rows.map((r) => ({ ...r, net: r.income - r.expense, day_name: dayNameOf(r.date) }))
}

/** كل عمليات الفترة باستعلام واحد (للتقرير التفصيلي) — كان يُستعلم عن كل يوم على حدة */
export function dailyDetailsRange(f: DailyFilter = {}): { rows: DailyTx[]; truncated: boolean } {
  requirePerm('daily')
  const { where, params } = dailyWhere(f || {}, 'd.')
  const rows = all<DailyTx>(
    `SELECT d.*, r.name AS region_name FROM daily_transactions d
     LEFT JOIN regions r ON r.id = d.region_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.date, d.id LIMIT ?`,
    [...params, REPORT_MAX_ROWS + 1]
  )
  const truncated = rows.length > REPORT_MAX_ROWS
  return { rows: truncated ? rows.slice(0, REPORT_MAX_ROWS) : rows, truncated }
}

export function dailyDetails(date: string, regionId: number | null, type: 'all' | 'income' | 'expense' = 'all'): DailyTx[] {
  requirePerm('daily')
  const where = ['d.date = ?']
  const params: (string | number)[] = [date]
  if (regionId) {
    where.push('d.region_id = ?')
    params.push(regionId)
  }
  if (type !== 'all') {
    where.push('d.type = ?')
    params.push(type)
  }
  return all<DailyTx>(
    `SELECT d.*, r.name AS region_name FROM daily_transactions d
     LEFT JOIN regions r ON r.id = d.region_id
     WHERE ${where.join(' AND ')} ORDER BY d.id`,
    params
  )
}

/** إضافة إيراد/مصروف للجباية اليومية مع تسجيله في الخزينة */
export function addDaily(type: 'income' | 'expense', amount: number, regionId: number | null, note: string): void {
  const user = requirePerm('daily', 'add')
  if (!(amount > 0)) throw new AppError('أدخل مبلغاً أكبر من الصفر')
  if (type === 'expense' && amount > balance()) throw new AppError('لا يوجد رصيد كافٍ في الخزينة لهذا المصروف')
  tx(() => {
    const now = nowStamp()
    const id = run(
      `INSERT INTO daily_transactions (date, region_id, type, amount, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)`,
      [today(), regionId, type, amount, note.trim() || null, user.full_name, now]
    ).lastId
    const regionName = regionId ? get<{ name: string }>('SELECT name FROM regions WHERE id = ?', [regionId])?.name : null
    const reason =
      (type === 'income' ? 'إيراد من الجباية اليومية' : 'مصروف من الجباية اليومية') +
      (regionName ? ` - ${regionName}` : '') +
      (note.trim() ? ` - ${note.trim()}` : '')
    run(`INSERT INTO ${type === 'income' ? 'incomes' : 'expenses'} (amount, reason, daily_id, created_at) VALUES (?,?,?,?)`, [
      amount,
      reason,
      id,
      now
    ])
  })
}

export function deleteDaily(id: number): void {
  requirePerm('daily', 'delete')
  tx(() => {
    run('DELETE FROM incomes WHERE daily_id = ?', [id])
    run('DELETE FROM expenses WHERE daily_id = ?', [id])
    run('DELETE FROM daily_transactions WHERE id = ?', [id])
  })
}

// ---------------------------------------------------------------- Monthly collection
export function monthlyRows(year: number, month: number, regionId: number | null): MonthlyRow[] {
  requirePerm('monthly')
  const params: (string | number)[] = periodRange(year, month)
  let regionSql = ''
  if (regionId) {
    regionSql = 'AND s.region_id = ?'
    params.push(regionId)
  }
  const rows = all<{ date: string; total: number; count: number; first_receipt: string; last_receipt: string }>(
    `SELECT SUBSTR(p.created_at, 1, 10) AS date, SUM(p.amount) AS total,
            COUNT(DISTINCT p.receipt_number) AS count,
            MIN(p.receipt_number) AS first_receipt, MAX(p.receipt_number) AS last_receipt
     FROM payments p JOIN stores s ON s.id = p.store_id
     WHERE p.created_at >= ? AND p.created_at < ? ${regionSql}
     GROUP BY SUBSTR(p.created_at, 1, 10) ORDER BY date`,
    params
  )
  return rows.map((r) => ({ ...r, day_name: dayNameOf(r.date) }))
}
