import { all, get, run, scalar, tx, nowStamp } from '../db'
import { AppError, requirePerm } from './session'
import { debtsFromCounts, normalizeDate, nowYm, parseDate, statusFromCounts, ym, type StatusInput } from './rules'
import type { Region, StoreRow, StoreStatus, Tenant } from '@shared/types'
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
  if (!name) throw new AppError('اسم القاطع مطلوب')
  if (get('SELECT 1 FROM regions WHERE name = ?', [name])) throw new AppError('يوجد قاطع بنفس الاسم')
  return run('INSERT INTO regions (name) VALUES (?)', [name]).lastId
}

export function updateRegion(id: number, name: string): void {
  requirePerm('regions', 'edit')
  name = name.trim()
  if (!name) throw new AppError('اسم القاطع مطلوب')
  if (get('SELECT 1 FROM regions WHERE name = ? AND id <> ?', [name, id])) throw new AppError('يوجد قاطع بنفس الاسم')
  run('UPDATE regions SET name = ? WHERE id = ?', [name, id])
}

export function deleteRegion(id: number): void {
  requirePerm('regions', 'delete')
  // حذف جماعي بعبارات قليلة (بدل خمس عبارات لكل متجر) مع كل ما يتبع متاجر المنطقة
  const inRegion = '(SELECT id FROM stores WHERE region_id = ?)'
  tx(() => {
    run(`DELETE FROM incomes WHERE payment_id IN (SELECT id FROM payments WHERE store_id IN ${inRegion})`, [id])
    run(`DELETE FROM payments WHERE store_id IN ${inRegion}`, [id])
    run(`DELETE FROM receipts WHERE store_id IN ${inRegion}`, [id])
    run(`DELETE FROM tenants WHERE store_id IN ${inRegion}`, [id])
    run('DELETE FROM stores WHERE region_id = ?', [id])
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

/** أعداد مجمّعة لكل متجر عن دفعات مستأجره الحالي — تحسبها قاعدة البيانات */
interface PaidAgg {
  /** فهرس شهر بداية العقد كما حسبته SQL (للتحقق من تطابقه مع parseDate) */
  sidx: number
  paid_target: number
  paid_before: number
  paid_now: number
}

/**
 * بدل تحميل كل دفعات المنطقة إلى الذاكرة (عشرات الآلاف من الصفوف في كل فتح للصفحة)،
 * تحسب SQLite لكل متجر: هل الشهر المطلوب مدفوع، وكم شهراً مدفوعاً قبله، وكم حتى الشهر الحالي.
 */
function paidAgg(target: number, cur: number, scope: { regionId?: number | null; storeId?: number | null }): Map<number, PaidAgg> {
  const params: number[] = [target, cur]
  let where = ''
  if (scope.storeId) {
    where = 'WHERE t.store_id = ?3'
    params.push(scope.storeId)
  } else if (scope.regionId) {
    where = 'WHERE t.store_id IN (SELECT id FROM stores WHERE region_id = ?3)'
    params.push(scope.regionId)
  }
  const rows = all<PaidAgg & { store_id: number }>(
    `SELECT store_id, sidx,
            SUM(pidx = ?1) AS paid_target,
            SUM(pidx >= sidx AND pidx < ?1) AS paid_before,
            SUM(pidx >= sidx AND pidx <= ?2) AS paid_now
     FROM (
       SELECT t.store_id AS store_id,
              CAST(SUBSTR(t.created_at, 1, 4) AS INTEGER) * 12 + CAST(SUBSTR(t.created_at, 6) AS INTEGER) - 1 AS sidx,
              p.year * 12 + p.month - 1 AS pidx
       FROM tenants t
       JOIN payments p ON p.store_id = t.store_id AND p.tenant_id = t.id
       ${where}
     )
     GROUP BY store_id`,
    params
  )
  const m = new Map<number, PaidAgg>()
  for (const r of rows) m.set(r.store_id, r)
  return m
}

/** حساب دقيق لمتجر واحد عندما يكون تاريخ بداية العقد بصيغة غير معتادة */
function exactAgg(storeId: number, tenantId: number, startIdx: number, target: number, cur: number): PaidAgg {
  const r = get<Omit<PaidAgg, 'sidx'>>(
    `SELECT COALESCE(SUM(year * 12 + month - 1 = ?3), 0) AS paid_target,
            COALESCE(SUM(year * 12 + month - 1 >= ?4 AND year * 12 + month - 1 < ?3), 0) AS paid_before,
            COALESCE(SUM(year * 12 + month - 1 >= ?4 AND year * 12 + month - 1 <= ?5), 0) AS paid_now
     FROM payments WHERE store_id = ?1 AND tenant_id = ?2`,
    [storeId, tenantId, target, startIdx, cur]
  )
  return { sidx: startIdx, paid_target: r?.paid_target || 0, paid_before: r?.paid_before || 0, paid_now: r?.paid_now || 0 }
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

type StatusRow = { id: number; tenant_id: number | null; contract_start: string | null }

function statusOf(r: StatusRow, agg: Map<number, PaidAgg>, target: number, cur: number, now: Date): { status: StoreStatus; debt_months: number } {
  const hasTenant = r.tenant_id != null
  const p = parseDate(r.contract_start)
  const startIdx = p ? ym(p.y, p.m) : null
  let a = agg.get(r.id)
  if (a && hasTenant && startIdx !== null && a.sidx !== startIdx) a = exactAgg(r.id, r.tenant_id!, startIdx, target, cur)
  return {
    status: statusFromCounts(target, hasTenant, startIdx, !!a?.paid_target, a?.paid_before ?? 0, now),
    debt_months: debtsFromCounts(hasTenant, startIdx, a?.paid_now ?? 0, cur)
  }
}

function decorate(rows: RawStore[], agg: Map<number, PaidAgg>, target: number, cur: number): StoreRow[] {
  const now = new Date()
  return rows.map((r) => ({ ...r, ...statusOf(r, agg, target, cur, now) }))
}

/** أعداد المتاجر حسب حالتها في شهر معيّن — للوحة التحكم (استخدام داخلي: الصلاحية تُفحص عند المستدعي) */
export function statusCounts(target: number): { status: Record<StoreStatus, number>; stores: number; rented: number } {
  const cur = nowYm()
  const now = new Date()
  const rows = all<StatusRow>(
    `SELECT s.id, t.id AS tenant_id, t.created_at AS contract_start FROM stores s LEFT JOIN tenants t ON t.store_id = s.id`
  )
  const agg = paidAgg(target, cur, {})
  const status: Record<StoreStatus, number> = { paid: 0, partial: 0, unpaid: 0, late: 0, vacant: 0, future: 0 }
  let rented = 0
  for (const r of rows) {
    if (r.tenant_id != null) rented++
    status[statusOf(r, agg, target, cur, now).status]++
  }
  return { status, stores: rows.length, rented }
}

// Collator واحد يُعاد استخدامه: localeCompare مع خيارات ينشئ كائناً جديداً في كل مقارنة
const AR_NUMERIC = new Intl.Collator('ar', { numeric: true })
const AR = new Intl.Collator('ar')

function codeSort(a: StoreRow, b: StoreRow): number {
  const na = parseInt(a.code, 10)
  const nb = parseInt(b.code, 10)
  if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb
  return AR_NUMERIC.compare(a.code, b.code)
}

export function listStores(regionId: number | null, year?: number, month?: number): StoreRow[] {
  requirePerm('stores')
  const cur = nowYm()
  const target = year && month ? ym(year, month) : cur
  const rows = regionId
    ? all<RawStore>(`${STORE_SELECT} WHERE s.region_id = ?`, [regionId])
    : all<RawStore>(STORE_SELECT)
  return decorate(rows, paidAgg(target, cur, { regionId }), target, cur).sort(codeSort)
}

export function getStore(id: number): StoreRow | undefined {
  requirePerm('stores')
  const r = get<RawStore>(`${STORE_SELECT} WHERE s.id = ?`, [id])
  if (!r) return undefined
  const cur = nowYm()
  return decorate([r], paidAgg(cur, cur, { storeId: id }), cur, cur)[0]
}

export function createStore(regionId: number, code: string, rent: number): number {
  requirePerm('stores', 'add')
  code = toLatinDigits(code).trim()
  if (!code) throw new AppError('رقم المظلة مطلوب')
  if (!(rent >= 0)) throw new AppError('قيمة الإيجار غير صحيحة')
  if (get('SELECT 1 FROM stores WHERE code = ? AND region_id = ?', [code, regionId]))
    throw new AppError(`المظلة رقم ${code} موجودة مسبقاً في هذا القاطع`)
  return run('INSERT INTO stores (code, rent_amount, region_id) VALUES (?,?,?)', [code, rent, regionId]).lastId
}

export function updateStore(id: number, code: string, rent: number): void {
  requirePerm('stores', 'edit')
  code = toLatinDigits(code).trim()
  if (!code) throw new AppError('رقم المظلة مطلوب')
  if (!(rent >= 0)) throw new AppError('قيمة الإيجار غير صحيحة')
  const s = get<{ region_id: number }>('SELECT region_id FROM stores WHERE id = ?', [id])
  if (!s) throw new AppError('المظلة غير موجودة')
  if (get('SELECT 1 FROM stores WHERE code = ? AND region_id = ? AND id <> ?', [code, s.region_id, id]))
    throw new AppError(`المظلة رقم ${code} موجودة مسبقاً في هذا القاطع`)
  run('UPDATE stores SET code = ?, rent_amount = ? WHERE id = ?', [code, rent, id])
}

/** حذف مظلة مع مدفوعاتها وإيصالاتها وإيراداتها في الخزينة */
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

export function getTenant(id: number): Tenant | undefined {
  requirePerm('tenants')
  return get<Tenant>(`${TENANT_SELECT} WHERE t.id = ?`, [id])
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
  if (!get('SELECT 1 FROM stores WHERE id = ?', [storeId])) throw new AppError('المظلة غير موجودة')
  if (get('SELECT 1 FROM tenants WHERE store_id = ?', [storeId]))
    throw new AppError('هذه المظلة مؤجّرة حالياً. احذف المستأجر الحالي أولاً.')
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

/** حذف المستأجر ومدفوعاته وإيراداتها (تصبح المظلة شاغرة) */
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
  return rows.sort((a, b) => AR.compare(a.region_name, b.region_name) || AR_NUMERIC.compare(a.code, b.code))
}
