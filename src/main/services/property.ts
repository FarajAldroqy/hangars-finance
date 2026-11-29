import { all, get, run, scalar, tx, nowStamp } from '../db'
import { AppError, requirePerm } from './session'
import { computeStatus, countDebts, normalizeDate, nowYm, parseDate, ym, type StatusInput } from './rules'
import type { Region, StoreRow, Tenant } from '@shared/types'
import { toLatinDigits } from '@shared/format'

// ---------------------------------------------------------------- Regions
export function listRegions(): Region[] {
  requirePerm('regions')
  return all<Region>(
    `SELECT r.id, r.name,
            (SELECT COUNT(*) FROM stores s WHERE s.region_id = r.id) AS stores_count,
            (SELECT COUNT(*) FROM stores s JOIN tenants t ON t.store_id = s.id WHERE s.region_id = r.id) AS rented_count
     FROM regions r ORDER BY r.name`
  )
}

/** قائمة مختصرة لاستخدامها في القوائم المنسدلة لأي مستخدم مسجّل */
export function regionOptions(): { id: number; name: string }[] {
  requirePerm('dashboard')
  return all(`SELECT id, name FROM regions ORDER BY name`)
}

export function createRegion(name: string): number {
  requirePerm('regions', 'add')
  name = name.trim()
  if (!name) throw new AppError('اسم المنطقة مطلوب')
  if (get('SELECT 1 FROM regions WHERE name = ?', [name])) throw new AppError('توجد منطقة بنفس الاسم')
  return run('INSERT INTO regions (name) VALUES (?)', [name]).lastId
}

export function updateRegion(id: number, name: string): void {
  requirePerm('regions', 'edit')
  name = name.trim()
  if (!name) throw new AppError('اسم المنطقة مطلوب')
  if (get('SELECT 1 FROM regions WHERE name = ? AND id <> ?', [name, id])) throw new AppError('توجد منطقة بنفس الاسم')
  run('UPDATE regions SET name = ? WHERE id = ?', [name, id])
}

export function deleteRegion(id: number): void {
  requirePerm('regions', 'delete')
  tx(() => {
    const storeIds = all<{ id: number }>('SELECT id FROM stores WHERE region_id = ?', [id]).map((r) => r.id)
    for (const sid of storeIds) purgeStore(sid)
    run('DELETE FROM regions WHERE id = ?', [id])
  })
}

export function getRegion(id: number): Region | undefined {
  requirePerm('stores')
  return get<Region>('SELECT id, name FROM regions WHERE id = ?', [id])
}

// ---------------------------------------------------------------- Stores
interface RawStore {
  id: number
  code: string
  rent_amount: number
  region_id: number
  region_name: string
  tenant_id: number | null
  tenant_name: string | null
  tenant_phone: string | null
  contract_start: string | null
}

/** خريطة: store_id -> مجموعة فهارس الشهور المدفوعة للمستأجر الحالي */
function paidMap(where: string, params: (number | string)[]): Map<number, Set<number>> {
  const rows = all<{ store_id: number; year: number; month: number }>(
    `SELECT p.store_id, p.year, p.month
     FROM payments p
     JOIN stores s ON s.id = p.store_id
     JOIN tenants t ON t.store_id = s.id AND t.id = p.tenant_id
     WHERE ${where}`,
    params
  )
  const m = new Map<number, Set<number>>()
  for (const r of rows) {
    if (!m.has(r.store_id)) m.set(r.store_id, new Set())
    m.get(r.store_id)!.add(ym(r.year, r.month))
  }
  return m
}

export function statusInput(raw: { tenant_id: number | null; contract_start: string | null }, paid?: Set<number>): StatusInput {
  const p = parseDate(raw.contract_start)
  return {
    hasTenant: raw.tenant_id != null,
    startIdx: p ? ym(p.y, p.m) : null,
    paid: paid ?? new Set()
  }
}

const STORE_SELECT = `
  SELECT s.id, s.code, s.rent_amount, s.region_id, r.name AS region_name,
         t.id AS tenant_id, t.full_name AS tenant_name, t.phone AS tenant_phone, t.created_at AS contract_start
  FROM stores s
  JOIN regions r ON r.id = s.region_id
  LEFT JOIN tenants t ON t.store_id = s.id`

function decorate(rows: RawStore[], paid: Map<number, Set<number>>, year?: number, month?: number): StoreRow[] {
  const target = year && month ? ym(year, month) : nowYm()
  const now = new Date()
  return rows.map((r) => {
    const input = statusInput(r, paid.get(r.id))
    return {
      ...r,
      status: computeStatus(target, input, now),
      debt_months: countDebts(input)
    }
  })
}

function codeSort(a: StoreRow, b: StoreRow): number {
  const na = parseInt(a.code, 10)
  const nb = parseInt(b.code, 10)
  if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb
  return a.code.localeCompare(b.code, 'ar', { numeric: true })
}

export function listStores(regionId: number | null, year?: number, month?: number): StoreRow[] {
  requirePerm('stores')
  const rows = regionId
    ? all<RawStore>(`${STORE_SELECT} WHERE s.region_id = ?`, [regionId])
    : all<RawStore>(STORE_SELECT)
  const paid = regionId ? paidMap('s.region_id = ?', [regionId]) : paidMap('1=1', [])
  return decorate(rows, paid, year, month).sort(codeSort)
}

export function getStore(id: number): StoreRow | undefined {
  requirePerm('stores')
  const r = get<RawStore>(`${STORE_SELECT} WHERE s.id = ?`, [id])
  if (!r) return undefined
  return decorate([r], paidMap('s.id = ?', [id]))[0]
}

export function createStore(regionId: number, code: string, rent: number): number {
  requirePerm('stores', 'add')
  code = toLatinDigits(code).trim()
  if (!code) throw new AppError('رقم/كود المتجر مطلوب')
  if (!(rent >= 0)) throw new AppError('قيمة الإيجار غير صحيحة')
  if (get('SELECT 1 FROM stores WHERE code = ? AND region_id = ?', [code, regionId]))
    throw new AppError(`المتجر رقم ${code} موجود مسبقاً في هذه المنطقة`)
  return run('INSERT INTO stores (code, rent_amount, region_id) VALUES (?,?,?)', [code, rent, regionId]).lastId
}

export function updateStore(id: number, code: string, rent: number): void {
  requirePerm('stores', 'edit')
  code = toLatinDigits(code).trim()
  if (!code) throw new AppError('رقم/كود المتجر مطلوب')
  if (!(rent >= 0)) throw new AppError('قيمة الإيجار غير صحيحة')
  const s = get<{ region_id: number }>('SELECT region_id FROM stores WHERE id = ?', [id])
  if (!s) throw new AppError('المتجر غير موجود')
  if (get('SELECT 1 FROM stores WHERE code = ? AND region_id = ? AND id <> ?', [code, s.region_id, id]))
    throw new AppError(`المتجر رقم ${code} موجود مسبقاً في هذه المنطقة`)
  run('UPDATE stores SET code = ?, rent_amount = ? WHERE id = ?', [code, rent, id])
}

/** حذف متجر مع مدفوعاته وإيصالاته وإيراداتها في الخزينة */
function purgeStore(id: number): void {
  run('DELETE FROM incomes WHERE payment_id IN (SELECT id FROM payments WHERE store_id = ?)', [id])
  run('DELETE FROM payments WHERE store_id = ?', [id])
  run('DELETE FROM receipts WHERE store_id = ?', [id])
  run('DELETE FROM tenants WHERE store_id = ?', [id])
  run('DELETE FROM stores WHERE id = ?', [id])
}

export function deleteStore(id: number): void {
  requirePerm('stores', 'delete')
  tx(() => purgeStore(id))
}

// ---------------------------------------------------------------- Tenants
const TENANT_SELECT = `
  SELECT t.id, t.full_name, t.phone, t.email, t.store_id, t.type, t.created_at,
         s.code AS store_code, s.region_id, r.name AS region_name
  FROM tenants t
  LEFT JOIN stores s ON s.id = t.store_id
  LEFT JOIN regions r ON r.id = s.region_id`

export function listTenants(regionId: number | null): Tenant[] {
  requirePerm('tenants')
  return regionId
    ? all<Tenant>(`${TENANT_SELECT} WHERE s.region_id = ? ORDER BY t.full_name`, [regionId])
    : all<Tenant>(`${TENANT_SELECT} ORDER BY t.full_name`)
}

export interface TenantInput {
  full_name: string
  phone?: string
  email?: string
  type?: string
  start_date: string // YYYY-MM-DD
}

function cleanTenant(t: TenantInput): TenantInput {
  const full_name = toLatinDigits(t.full_name || '').trim()
  if (!full_name) throw new AppError('اسم المستأجر مطلوب')
  const start = normalizeDate(toLatinDigits(t.start_date || ''))
  if (!start) throw new AppError('تاريخ بداية العقد غير صحيح')
  const type = t.type === 'مستفيد' ? 'مستفيد' : 'صاحب عقد'
  return {
    full_name,
    phone: toLatinDigits(t.phone || '').trim(),
    email: (t.email || '').trim(),
    type,
    start_date: start
  }
}

export function assignTenant(storeId: number, input: TenantInput): number {
  requirePerm('tenants', 'add')
  const t = cleanTenant(input)
  if (!get('SELECT 1 FROM stores WHERE id = ?', [storeId])) throw new AppError('المتجر غير موجود')
  if (get('SELECT 1 FROM tenants WHERE store_id = ?', [storeId]))
    throw new AppError('هذا المتجر مؤجّر حالياً. احذف المستأجر الحالي أولاً.')
  return run(
    `INSERT INTO tenants (full_name, phone, email, store_id, type, created_at, registered_at) VALUES (?,?,?,?,?,?,?)`,
    [t.full_name, t.phone || null, t.email || null, storeId, t.type!, t.start_date, nowStamp()]
  ).lastId
}

export function updateTenant(id: number, input: TenantInput): void {
  requirePerm('tenants', 'edit')
  const t = cleanTenant(input)
  run(`UPDATE tenants SET full_name = ?, phone = ?, email = ?, type = ?, created_at = ? WHERE id = ?`, [
    t.full_name,
    t.phone || null,
    t.email || null,
    t.type!,
    t.start_date,
    id
  ])
}

/** حذف المستأجر ومدفوعاته وإيراداتها (يصبح المتجر شاغراً) */
export function deleteTenant(id: number): void {
  requirePerm('tenants', 'delete')
  tx(() => {
    run('DELETE FROM incomes WHERE payment_id IN (SELECT id FROM payments WHERE tenant_id = ?)', [id])
    const receipts = all<{ receipt_number: string }>(
      'SELECT DISTINCT receipt_number FROM payments WHERE tenant_id = ? AND receipt_number IS NOT NULL',
      [id]
    )
    run('DELETE FROM payments WHERE tenant_id = ?', [id])
    for (const r of receipts) {
      if (!scalar<number>('SELECT COUNT(*) FROM payments WHERE receipt_number = ?', [r.receipt_number]))
        run('DELETE FROM receipts WHERE receipt_number = ?', [r.receipt_number])
    }
    run('DELETE FROM tenants WHERE id = ?', [id])
  })
}

export function vacantStores(regionId: number | null): { id: number; code: string; region_name: string; rent_amount: number }[] {
  requirePerm('tenants')
  const where = regionId ? 'AND s.region_id = ?' : ''
  const rows = all<{ id: number; code: string; region_name: string; rent_amount: number }>(
    `SELECT s.id, s.code, r.name AS region_name, s.rent_amount
     FROM stores s JOIN regions r ON r.id = s.region_id
     LEFT JOIN tenants t ON t.store_id = s.id
     WHERE t.id IS NULL ${where}`,
    regionId ? [regionId] : []
  )
  return rows.sort((a, b) => a.region_name.localeCompare(b.region_name, 'ar') || a.code.localeCompare(b.code, 'ar', { numeric: true }))
}
