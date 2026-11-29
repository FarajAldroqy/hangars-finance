import { all, scalar } from '../db'
import { requirePerm } from './session'
import { balance } from './finance'
import { computeStatus, ym } from './rules'
import { statusInput } from './property'
import { AR_MONTHS } from '@shared/format'
import type { DashboardData, Payment } from '@shared/types'

export function dashboard(year: number, month: number): DashboardData {
  requirePerm('dashboard')
  const stores = all<{ id: number; tenant_id: number | null; contract_start: string | null }>(
    `SELECT s.id, t.id AS tenant_id, t.created_at AS contract_start FROM stores s LEFT JOIN tenants t ON t.store_id = s.id`
  )
  const pays = all<{ store_id: number; year: number; month: number }>(
    `SELECT p.store_id, p.year, p.month FROM payments p JOIN tenants t ON t.store_id = p.store_id AND t.id = p.tenant_id`
  )
  const paid = new Map<number, Set<number>>()
  for (const p of pays) {
    if (!paid.has(p.store_id)) paid.set(p.store_id, new Set())
    paid.get(p.store_id)!.add(ym(p.year, p.month))
  }
  const status: Record<string, number> = { paid: 0, partial: 0, unpaid: 0, late: 0, vacant: 0, future: 0 }
  const target = ym(year, month)
  for (const s of stores) status[computeStatus(target, statusInput(s, paid.get(s.id)))]++

  // الإيرادات المحصّلة فعلياً خلال آخر 12 شهراً (حسب تاريخ الدفع)
  const monthly: DashboardData['monthly'] = []
  const end = new Date(year, month - 1, 1)
  for (let i = 11; i >= 0; i--) {
    const d = new Date(end.getFullYear(), end.getMonth() - i, 1)
    const y = d.getFullYear()
    const m = d.getMonth() + 1
    const total = Number(
      scalar('SELECT COALESCE(SUM(amount),0) FROM payments WHERE created_at LIKE ?', [`${y}-${String(m).padStart(2, '0')}%`])
    )
    monthly.push({ label: AR_MONTHS[m], year: y, month: m, total })
  }

  const rented = stores.filter((s) => s.tenant_id != null).length
  return {
    regions: Number(scalar('SELECT COUNT(*) FROM regions')),
    stores: stores.length,
    rented,
    vacant: stores.length - rented,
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
