import { all, scalar } from '../db'
import { requirePerm } from './session'
import { balance } from './finance'
import { ym } from './rules'
import { statusCounts } from './property'
import { periodRange } from './period'
import { AR_MONTHS } from '@shared/format'
import type { DashboardData, Payment } from '@shared/types'

export function dashboard(year: number, month: number): DashboardData {
  requirePerm('dashboard')
  // حالات المتاجر تُحسب بأعداد مجمّعة في قاعدة البيانات (كان: تحميل كل الدفعات إلى الذاكرة عند كل فتح)
  const { status, stores, rented } = statusCounts(ym(year, month))

  // الإيرادات المحصّلة فعلياً خلال آخر 12 شهراً (حسب تاريخ الدفع) — استعلام واحد على فهرس التاريخ
  // بدل 12 استعلاماً يمسح كل منها جدول المدفوعات كاملاً
  const first = new Date(year, month - 12, 1)
  const [from] = periodRange(first.getFullYear(), first.getMonth() + 1)
  const [, to] = periodRange(year, month)
  const sums = new Map(
    all<{ k: string; total: number }>(
      `SELECT SUBSTR(created_at, 1, 7) AS k, SUM(amount) AS total FROM payments
       WHERE created_at >= ? AND created_at < ? GROUP BY SUBSTR(created_at, 1, 7)`,
      [from, to]
    ).map((r) => [r.k, Number(r.total) || 0])
  )
  const monthly: DashboardData['monthly'] = []
  for (let i = 11; i >= 0; i--) {
    const d = new Date(year, month - 1 - i, 1)
    const y = d.getFullYear()
    const m = d.getMonth() + 1
    monthly.push({ label: AR_MONTHS[m], year: y, month: m, total: sums.get(`${y}-${String(m).padStart(2, '0')}`) || 0 })
  }

  return {
    regions: Number(scalar('SELECT COUNT(*) FROM regions')),
    stores,
    rented,
    vacant: stores - rented,
    tenants: Number(scalar('SELECT COUNT(*) FROM tenants')),
    month_total: Number(scalar('SELECT COALESCE(SUM(amount),0) FROM payments WHERE year = ? AND month = ?', [year, month])),
    all_total: Number(scalar('SELECT COALESCE(SUM(amount),0) FROM payments')),
    balance: balance(),
    status,
    monthly,
    recent: all<Payment>(
      `SELECT p.id, p.store_id, p.tenant_id, p.year, p.month, p.amount, p.note, p.created_at, p.receipt_number,
              s.code AS store_code, t.full_name AS tenant_name, r.name AS region_name
       FROM payments p JOIN stores s ON s.id = p.store_id
       LEFT JOIN tenants t ON t.id = p.tenant_id LEFT JOIN regions r ON r.id = s.region_id
       ORDER BY p.created_at DESC, p.id DESC LIMIT 8`
    )
  }
}
