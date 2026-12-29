import { loadSettings } from '../settings'
import type { DueMonth, StoreStatus } from '@shared/types'

/** فهرس شهري: سنة*12 + (شهر-1) */
export const ym = (year: number, month: number): number => year * 12 + (month - 1)
export const ymYear = (i: number): number => Math.floor(i / 12)
export const ymMonth = (i: number): number => (i % 12) + 1

/** يقبل "2026-6-01" و"2026-06-01 10:00:00" */
export function parseDate(s: string | null | undefined): { y: number; m: number; d: number } | null {
  if (!s) return null
  const m = String(s).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (!m) return null
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
}

export function normalizeDate(s: string | null | undefined): string | null {
  const p = parseDate(s)
  if (!p) return null
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
}

export function nowYm(): number {
  const d = new Date()
  return ym(d.getFullYear(), d.getMonth() + 1)
}

/**
 * هل الشهر متأخر (تجاوز موعد الاستحقاق)؟
 * الاستحقاق = يوم الاستحقاق (10 افتراضياً) من نفس الشهر.
 * الشهر الأول من العقد يُمهل حتى يوم الاستحقاق من الشهر التالي
 * (في النظام القديم كان الشهر الأول "لا يتأخر أبداً" حتى لو مرّت عليه سنة).
 */
export function isOverdue(monthIdx: number, startIdx: number, now = new Date()): boolean {
  const dueDay = loadSettings().due_day
  const dueIdx = monthIdx === startIdx ? monthIdx + 1 : monthIdx
  const due = new Date(ymYear(dueIdx), ymMonth(dueIdx) - 1, dueDay, 23, 59, 59)
  return now > due
}

export interface StatusInput {
  hasTenant: boolean
  startIdx: number | null
  paid: Set<number>
}

export function computeStatus(target: number, s: StatusInput, now = new Date()): StoreStatus {
  if (!s.hasTenant || s.startIdx === null) return 'vacant'
  if (target < s.startIdx) return 'future'
  if (s.paid.has(target)) {
    for (let i = s.startIdx; i < target; i++) if (!s.paid.has(i)) return 'partial'
    return 'paid'
  }
  return isOverdue(target, s.startIdx, now) ? 'late' : 'unpaid'
}

/** عدد الشهور غير المدفوعة من بداية العقد حتى الشهر الحالي */
export function countDebts(s: StatusInput, current = nowYm()): number {
  if (!s.hasTenant || s.startIdx === null) return 0
  let n = 0
  for (let i = s.startIdx; i <= current; i++) if (!s.paid.has(i)) n++
  return n
}

/**
 * نفس computeStatus لكن من أعداد مجمّعة تحسبها قاعدة البيانات، بدل تحميل كل الدفعات للذاكرة:
 *  paidTarget = هل الشهر المطلوب مدفوع، paidBefore = عدد الشهور المدفوعة في [بداية العقد، الشهر المطلوب)
 */
export function statusFromCounts(
  target: number,
  hasTenant: boolean,
  startIdx: number | null,
  paidTarget: boolean,
  paidBefore: number,
  now = new Date()
): StoreStatus {
  if (!hasTenant || startIdx === null) return 'vacant'
  if (target < startIdx) return 'future'
  if (paidTarget) return paidBefore >= target - startIdx ? 'paid' : 'partial'
  return isOverdue(target, startIdx, now) ? 'late' : 'unpaid'
}

/** نفس countDebts من عدد الشهور المدفوعة في [بداية العقد، الشهر الحالي] */
export function debtsFromCounts(hasTenant: boolean, startIdx: number | null, paidUntilNow: number, current = nowYm()): number {
  if (!hasTenant || startIdx === null || current < startIdx) return 0
  return Math.max(0, current - startIdx + 1 - paidUntilNow)
}

/** الشهور المستحقة غير المدفوعة + عدد من الشهور القادمة للسداد المسبق */
export function dueMonths(rent: number, s: StatusInput, aheadMonths = 12, now = new Date()): DueMonth[] {
  if (!s.hasTenant || s.startIdx === null) return []
  const rate = loadSettings().penalty_rate / 100
  const cur = ym(now.getFullYear(), now.getMonth() + 1)
  const out: DueMonth[] = []
  const end = Math.max(cur, s.startIdx) + aheadMonths
  for (let i = s.startIdx; i <= end; i++) {
    if (s.paid.has(i)) continue
    const late = isOverdue(i, s.startIdx, now)
    const penalty = late ? Math.round(rent * rate * 100) / 100 : 0
    out.push({
      year: ymYear(i),
      month: ymMonth(i),
      rent,
      penalty,
      total: Math.round((rent + penalty) * 100) / 100,
      is_current: i === cur,
      is_future: i > cur,
      late
    })
  }
  return out
}
