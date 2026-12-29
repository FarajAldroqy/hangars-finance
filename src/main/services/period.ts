// أدوات مشتركة: حدود الفترات الزمنية والتقسيم إلى صفحات

const p2 = (n: number): string => String(n).padStart(2, '0')
const fmt = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`

/**
 * حدّا الفترة [من، إلى) كنصّي تاريخ بصيغة YYYY-MM-DD لسنة أو شهر أو يوم.
 * المقارنة بالنطاق (>= و <) تستخدم الفهارس، بخلاف LIKE و SUBSTR اللذين يمسحان الجدول كاملاً.
 */
export function periodRange(year: number, month?: number | null, day?: number | null): [string, string] {
  if (!month) return [`${year}-01-01`, `${year + 1}-01-01`]
  if (!day) return [fmt(new Date(year, month - 1, 1)), fmt(new Date(year, month, 1))]
  return [fmt(new Date(year, month - 1, day)), fmt(new Date(year, month - 1, day + 1))]
}

export const DEFAULT_PAGE_SIZE = 50
export const MAX_PAGE_SIZE = 500
/** أقصى عدد صفوف في تقرير مطبوع واحد (تقرير بمئة ألف صف يجمّد نافذة الطباعة) */
export const REPORT_MAX_ROWS = 10000

export function pageArgs(page?: number, pageSize?: number, total = Infinity): { page: number; size: number; offset: number } {
  const size = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(Number(pageSize)) || DEFAULT_PAGE_SIZE))
  const pages = Number.isFinite(total) ? Math.max(1, Math.ceil(total / size)) : Infinity
  const pg = Math.max(1, Math.min(pages, Math.floor(Number(page)) || 1))
  return { page: pg, size, offset: (pg - 1) * size }
}

/** يهرّب محارف LIKE الخاصة (يُستخدم مع ESCAPE '\\') */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c)
}
