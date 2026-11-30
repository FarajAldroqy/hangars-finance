import { all, get, run, scalar, tx, nowStamp } from '../db'
import { AppError, requirePerm } from './session'
import { dueMonths, nowYm, parseDate, ym, ymMonth, ymYear } from './rules'
import { statusInput } from './property'
import type { DueMonth, MonthStatus, Payment, PayRequest } from '@shared/types'

interface StoreTenant {
  store_id: number
  code: string
  rent_amount: number
  region_id: number
  region_name: string
  tenant_id: number | null
  tenant_name: string | null
  contract_start: string | null
}

function storeTenant(storeId: number): StoreTenant {
  const r = get<StoreTenant>(
    `SELECT s.id AS store_id, s.code, s.rent_amount, s.region_id, r.name AS region_name,
            t.id AS tenant_id, t.full_name AS tenant_name, t.created_at AS contract_start
     FROM stores s JOIN regions r ON r.id = s.region_id
     LEFT JOIN tenants t ON t.store_id = s.id
     WHERE s.id = ?`,
    [storeId]
  )
  if (!r) throw new AppError('المظلة غير موجودة')
  return r
}

function paidSet(storeId: number, tenantId: number | null): Set<number> {
  if (tenantId == null) return new Set()
  return new Set(
    all<{ year: number; month: number }>('SELECT year, month FROM payments WHERE store_id = ? AND tenant_id = ?', [
      storeId,
      tenantId
    ]).map((p) => ym(p.year, p.month))
  )
}

export function getDueMonths(storeId: number): DueMonth[] {
  requirePerm('payments')
  const st = storeTenant(storeId)
  return dueMonths(st.rent_amount, statusInput(st, paidSet(storeId, st.tenant_id)))
}

/** كل الشهور من بداية العقد حتى الشهر الحالي (وأي شهور مدفوعة مسبقاً بعده) */
export function getMonthStatuses(storeId: number): MonthStatus[] {
  requirePerm('payments')
  const st = storeTenant(storeId)
  if (st.tenant_id == null) return []
  const start = parseDate(st.contract_start)
  if (!start) return []
  const payments = all<Payment>(
    `SELECT id, year, month, amount, note, created_at, receipt_number
     FROM payments WHERE store_id = ? AND tenant_id = ?`,
    [storeId, st.tenant_id]
  )
  const byIdx = new Map(payments.map((p) => [ym(p.year, p.month), p]))
  const startIdx = ym(start.y, start.m)
  const lastPaid = Math.max(startIdx, ...Array.from(byIdx.keys()))
  const end = Math.max(nowYm(), lastPaid)
  const out: MonthStatus[] = []
  for (let i = startIdx; i <= end; i++) {
    const p = byIdx.get(i)
    out.push({
      year: ymYear(i),
      month: ymMonth(i),
      paid: !!p,
      payment_id: p?.id ?? null,
      amount: p?.amount ?? 0,
      note: p?.note ?? null,
      paid_at: p?.created_at ?? null,
      receipt_number: p?.receipt_number ?? null
    })
  }
  return out.reverse()
}

/** رقم إيصال جديد بالتنسيق YYYY/MM/NNNN يبدأ من 1 كل شهر */
function nextReceiptNumber(): string {
  const d = new Date()
  const prefix = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/`
  const last = scalar<number | null>(
    `SELECT MAX(CAST(SUBSTR(receipt_number, 9) AS INTEGER)) FROM receipts WHERE receipt_number LIKE ?`,
    [prefix + '%']
  )
  return prefix + String((last || 0) + 1).padStart(4, '0')
}

/** سداد شهر أو عدة شهور تحت إيصال واحد. يعيد رقم الإيصال */
export function pay(req: PayRequest): string {
  const user = requirePerm('payments', 'add')
  if (!req.items?.length) throw new AppError('اختر شهراً واحداً على الأقل للسداد')
  const st = storeTenant(req.store_id)
  if (st.tenant_id == null) throw new AppError('لا يمكن تسجيل دفعة لمظلة بدون مستأجر')
  const paid = paidSet(req.store_id, st.tenant_id)
  const items = [...req.items].sort((a, b) => ym(a.year, a.month) - ym(b.year, b.month))
  for (const it of items) {
    if (!(it.month >= 1 && it.month <= 12) || !(it.year >= 2000 && it.year <= 2100))
      throw new AppError('شهر أو سنة غير صحيحة')
    if (!(it.amount >= 0)) throw new AppError('المبلغ غير صحيح')
    if (paid.has(ym(it.year, it.month))) throw new AppError(`شهر ${it.month}/${it.year} مدفوع مسبقاً`)
  }
  const note = (req.note || '').trim()
  return tx(() => {
    const rn = nextReceiptNumber()
    const now = nowStamp()
    const total = items.reduce((s, i) => s + Number(i.amount), 0)
    run(
      `INSERT INTO receipts (receipt_number, store_id, tenant_id, total_amount, note, created_by, created_at)
       VALUES (?,?,?,?,?,?,?)`,
      [rn, st.store_id, st.tenant_id, total, note || null, user.full_name, now]
    )
    for (const it of items) {
      const parts: string[] = []
      if (it.penalty > 0) parts.push(`شامل غرامة تأخير ${it.penalty.toFixed(2)}`)
      if (note) parts.push(note)
      const pid = run(
        `INSERT INTO payments (store_id, tenant_id, year, month, amount, penalty, note, receipt_number, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [st.store_id, st.tenant_id, it.year, it.month, it.amount, it.penalty || 0, parts.join(' — ') || null, rn, now]
      ).lastId
      run(`INSERT INTO incomes (amount, reason, payment_id, created_at) VALUES (?,?,?,?)`, [
        it.amount,
        `دفعة إيجار للمظلة رقم ${st.code} - قاطع ${st.region_name} عن شهر ${it.month}/${it.year} (إيصال ${rn})`,
        pid,
        now
      ])
    }
    return rn
  })
}

const PAYMENT_SELECT = `
  SELECT p.id, p.store_id, p.tenant_id, p.year, p.month, p.amount, p.penalty, p.note, p.created_at, p.receipt_number,
         s.code AS store_code, t.full_name AS tenant_name, r.name AS region_name
  FROM payments p
  JOIN stores s ON s.id = p.store_id
  LEFT JOIN tenants t ON t.id = p.tenant_id
  LEFT JOIN regions r ON r.id = s.region_id`

export interface PaymentFilter {
  year?: number | null
  month?: number | null
  region_id?: number | null
  store_id?: number | null
  by?: 'rent' | 'paid' // عن شهر الإيجار أو حسب تاريخ الدفع
}

export function listPayments(f: PaymentFilter): Payment[] {
  requirePerm('payments')
  const where: string[] = []
  const params: (string | number)[] = []
  if (f.store_id) {
    where.push('p.store_id = ?')
    params.push(f.store_id)
  }
  if (f.region_id) {
    where.push('s.region_id = ?')
    params.push(f.region_id)
  }
  if (f.year) {
    if (f.by === 'paid') {
      where.push(`SUBSTR(p.created_at, 1, 4) = ?`)
      params.push(String(f.year))
      if (f.month) {
        where.push(`SUBSTR(p.created_at, 6, 2) = ?`)
        params.push(String(f.month).padStart(2, '0'))
      }
    } else {
      where.push('p.year = ?')
      params.push(f.year)
      if (f.month) {
        where.push('p.month = ?')
        params.push(f.month)
      }
    }
  }
  const sql = `${PAYMENT_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT 5000`
  return all<Payment>(sql, params)
}

export function receiptDetails(receiptNumber: string) {
  requirePerm('payments')
  const receipt = get<{
    receipt_number: string
    store_id: number
    tenant_id: number | null
    total_amount: number
    note: string | null
    created_by: string | null
    created_at: string
  }>('SELECT * FROM receipts WHERE receipt_number = ?', [receiptNumber])
  const payments = all<Payment & { penalty: number }>(
    `${PAYMENT_SELECT} WHERE p.receipt_number = ? ORDER BY p.year, p.month`,
    [receiptNumber]
  )
  if (!payments.length) throw new AppError('لا توجد دفعات مرتبطة بهذا الإيصال')
  const store = get<{ code: string; rent_amount: number; region_name: string }>(
    `SELECT s.code, s.rent_amount, r.name AS region_name FROM stores s JOIN regions r ON r.id = s.region_id WHERE s.id = ?`,
    [payments[0].store_id]
  )
  return {
    receipt_number: receiptNumber,
    created_at: receipt?.created_at || payments[0].created_at,
    created_by: receipt?.created_by || null,
    note: receipt?.note || null,
    tenant_name: payments[0].tenant_name || '—',
    store_code: store?.code || payments[0].store_code || '—',
    rent_amount: store?.rent_amount || 0,
    region_name: store?.region_name || payments[0].region_name || '—',
    payments,
    total: payments.reduce((s, p) => s + p.amount, 0)
  }
}

/** حذف إيصال كامل: دفعاته + إيراداتها في الخزينة + سجل الإيصال */
export function deleteReceipt(receiptNumber: string): number {
  requirePerm('payments', 'delete')
  return tx(() => {
    const n = scalar<number>('SELECT COUNT(*) FROM payments WHERE receipt_number = ?', [receiptNumber])
    if (!n) throw new AppError('الإيصال غير موجود')
    run('DELETE FROM incomes WHERE payment_id IN (SELECT id FROM payments WHERE receipt_number = ?)', [receiptNumber])
    run('DELETE FROM payments WHERE receipt_number = ?', [receiptNumber])
    run('DELETE FROM receipts WHERE receipt_number = ?', [receiptNumber])
    return n
  })
}

/** تعديل مبلغ/ملاحظة دفعة مع مزامنة الخزينة وإجمالي الإيصال */
export function updatePayment(id: number, amount: number, note: string): void {
  requirePerm('payments', 'edit')
  if (!(amount >= 0)) throw new AppError('المبلغ غير صحيح')
  tx(() => {
    const p = get<{ receipt_number: string | null }>('SELECT receipt_number FROM payments WHERE id = ?', [id])
    if (!p) throw new AppError('الدفعة غير موجودة')
    run('UPDATE payments SET amount = ?, note = ? WHERE id = ?', [amount, note.trim() || null, id])
    run('UPDATE incomes SET amount = ? WHERE payment_id = ?', [amount, id])
    if (p.receipt_number)
      run(
        'UPDATE receipts SET total_amount = (SELECT COALESCE(SUM(amount),0) FROM payments WHERE receipt_number = ?) WHERE receipt_number = ?',
        [p.receipt_number, p.receipt_number]
      )
  })
}

export function storePaymentsForReport(storeId: number) {
  const payments = all<Payment>(`${PAYMENT_SELECT} WHERE p.store_id = ? ORDER BY p.year, p.month`, [storeId])
  const st = storeTenant(storeId)
  const debts = dueMonths(st.rent_amount, statusInput(st, paidSet(storeId, st.tenant_id)), 0).filter((d) => !d.is_future)
  return { store: st, payments, debts }
}

/** جرد سنوي: حالة كل مظلة في كل شهر من شهور السنة */
export function yearlyGrid(regionId: number, year: number) {
  requirePerm('stores')
  const stores = all<StoreTenant & { id: number }>(
    `SELECT s.id, s.id AS store_id, s.code, s.rent_amount, s.region_id, r.name AS region_name,
            t.id AS tenant_id, t.full_name AS tenant_name, t.created_at AS contract_start
     FROM stores s JOIN regions r ON r.id = s.region_id
     LEFT JOIN tenants t ON t.store_id = s.id
     WHERE s.region_id = ?`,
    [regionId]
  )
  const pays = all<{ store_id: number; tenant_id: number; month: number }>(
    `SELECT store_id, tenant_id, month FROM payments WHERE year = ? AND store_id IN (SELECT id FROM stores WHERE region_id = ?)`,
    [year, regionId]
  )
  return stores
    .map((s) => {
      const start = parseDate(s.contract_start)
      const startIdx = start ? ym(start.y, start.m) : null
      const months = Array.from({ length: 12 }, (_, i) => {
        const idx = ym(year, i + 1)
        if (s.tenant_id == null || startIdx == null || idx < startIdx) return 'none'
        return pays.some((p) => p.store_id === s.id && p.tenant_id === s.tenant_id && p.month === i + 1) ? 'paid' : 'unpaid'
      })
      return { code: s.code, tenant_name: s.tenant_name, rent_amount: s.rent_amount, months }
    })
    .sort((a, b) => a.code.localeCompare(b.code, 'ar', { numeric: true }))
}
