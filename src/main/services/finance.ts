import { all, get, run, scalar, tx, nowStamp, today } from '../db'
import { AppError, requirePerm } from './session'
import { dayNameOf } from '@shared/format'
import type { DailyRow, DailyTx, MoneyEntry, MonthlyRow } from '@shared/types'

// ---------------------------------------------------------------- Treasury
export function balance(): number {
  return (
    Number(scalar('SELECT COALESCE(SUM(amount),0) FROM incomes')) -
    Number(scalar('SELECT COALESCE(SUM(amount),0) FROM expenses'))
  )
}

export interface DateFilter {
  year?: number | null
  month?: number | null
  day?: number | null
}

function dateWhere(col: string, f: DateFilter): { sql: string; params: string[] } {
  if (!f.year) return { sql: '', params: [] }
  let prefix = String(f.year)
  if (f.month) {
    prefix += '-' + String(f.month).padStart(2, '0')
    if (f.day) prefix += '-' + String(f.day).padStart(2, '0')
  }
  return { sql: `WHERE ${col} LIKE ?`, params: [prefix + '%'] }
}

export interface TreasuryFilter extends DateFilter {
  /** فترة مخصصة YYYY-MM-DD (تتقدّم على السنة/الشهر/اليوم) */
  from?: string | null
  to?: string | null
  region_id?: number | null
}

export function treasury(f: TreasuryFilter) {
  requirePerm('treasury')
  const where: string[] = []
  const params: (string | number)[] = []
  if (f.from || f.to) {
    if (f.from) { where.push('substr(x.created_at, 1, 10) >= ?'); params.push(f.from) }
    if (f.to) { where.push('substr(x.created_at, 1, 10) <= ?'); params.push(f.to) }
  } else {
    const w = dateWhere('x.created_at', f)
    if (w.sql) { where.push(w.sql.replace(/^WHERE /, '')); params.push(...w.params) }
  }
  // القاطع: من المظلة المرتبطة بالدفعة أو من قيد الجباية. القيود اليدوية والرواتب لا تتبع قاطعاً
  const region = f.region_id ? Number(f.region_id) : null
  const sql = (extra: string) => {
    const all = [...where, ...(region ? [extra] : [])]
    return all.length ? 'WHERE ' + all.join(' AND ') : ''
  }
  const p = region ? [...params, region] : params
  const incomes = all<MoneyEntry & { manual: number }>(
    `SELECT x.id, x.amount, x.reason, x.created_at, (x.payment_id IS NULL AND x.daily_id IS NULL) AS manual
     FROM incomes x
     LEFT JOIN payments pay ON pay.id = x.payment_id
     LEFT JOIN stores st ON st.id = pay.store_id
     LEFT JOIN daily_transactions d ON d.id = x.daily_id
     ${sql('COALESCE(st.region_id, d.region_id) = ?')}
     ORDER BY x.created_at DESC, x.id DESC`,
    p
  )
  const expenses = all<MoneyEntry & { manual: number }>(
    `SELECT x.id, x.amount, x.reason, x.created_at, (x.salary_id IS NULL AND x.daily_id IS NULL) AS manual
     FROM expenses x
     LEFT JOIN daily_transactions d ON d.id = x.daily_id
     ${sql('d.region_id = ?')}
     ORDER BY x.created_at DESC, x.id DESC`,
    p
  )
  return {
    balance: balance(),
    incomes,
    expenses,
    income_total: incomes.reduce((s, r) => s + r.amount, 0),
    expense_total: expenses.reduce((s, r) => s + r.amount, 0)
  }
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
export interface DailyFilter {
  year?: number | null
  month?: number | null
  region_id?: number | null
  type?: 'all' | 'income' | 'expense'
}

export function dailyRows(f: DailyFilter): DailyRow[] {
  requirePerm('daily')
  const where: string[] = []
  const params: (string | number)[] = []
  if (f.year) {
    where.push('date LIKE ?')
    params.push(f.month ? `${f.year}-${String(f.month).padStart(2, '0')}%` : `${f.year}%`)
  }
  if (f.region_id) {
    where.push('region_id = ?')
    params.push(f.region_id)
  }
  if (f.type && f.type !== 'all') {
    where.push('type = ?')
    params.push(f.type)
  }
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
  const params: (string | number)[] = [`${year}-${String(month).padStart(2, '0')}%`]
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
     WHERE p.created_at LIKE ? ${regionSql}
     GROUP BY SUBSTR(p.created_at, 1, 10) ORDER BY date`,
    params
  )
  return rows.map((r) => ({ ...r, day_name: dayNameOf(r.date) }))
}
