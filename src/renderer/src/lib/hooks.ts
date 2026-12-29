import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api'
import { toast } from 'sonner'
import type { Paged } from '@shared/types'

/** تحميل بيانات من العملية الرئيسية مع إعادة التحميل عند تغيّر المعطيات */
export function useApi<T>(channel: string, args: unknown[], enabled = true) {
  const [data, setData] = useState<T | undefined>(undefined)
  /** المعطيات (كنص) التي حُمّلت بها البيانات المعروضة حالياً — لتمييز بيانات طلب سابق عن الطلب الحالي */
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [loading, setLoading] = useState(enabled)
  const key = JSON.stringify(args)
  const seq = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    if (!enabled) return
    const id = ++seq.current
    setLoading(true)
    try {
      const d = await api<T>(channel, ...(JSON.parse(key) as unknown[]))
      if (alive.current && id === seq.current) {
        setData(d)
        setLoadedKey(key)
      }
    } catch (e) {
      if (alive.current && id === seq.current) toast.error((e as Error).message)
    } finally {
      if (alive.current && id === seq.current) setLoading(false)
    }
  }, [channel, key, enabled])

  useEffect(() => {
    if (enabled) {
      void reload()
    } else {
      // أُغلقت نافذة التفاصيل: لا تبقَ بيانات عنصر سابق لتظهر لحظةً عند فتح عنصر آخر
      seq.current++
      setData(undefined)
      setLoadedKey(null)
      setLoading(false)
    }
  }, [reload, enabled])

  return { data, loading, reload, loadedKey }
}

export function useDebounced<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function currentYm() {
  const d = new Date()
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }
}

// ---------------------------------------------------------------- تقسيم القوائم إلى صفحات
export const PAGE_SIZES = [25, 50, 100, 200]
const DEFAULT_PAGE_SIZE = 50
const PAGE_SIZE_KEY = 'rental.pageSize'
const sizeListeners = new Set<(n: number) => void>()

function readPageSize(): number {
  try {
    const n = Number(localStorage.getItem(PAGE_SIZE_KEY))
    return PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE
  } catch {
    return DEFAULT_PAGE_SIZE
  }
}

/** عدد صفوف الصفحة: اختيار واحد يُحفظ ويسري على كل الجداول */
export function usePageSize(): [number, (n: number) => void] {
  const [size, setState] = useState(readPageSize)
  useEffect(() => {
    sizeListeners.add(setState)
    return () => {
      sizeListeners.delete(setState)
    }
  }, [])
  const setSize = useCallback((n: number) => {
    const v = PAGE_SIZES.includes(n) ? n : DEFAULT_PAGE_SIZE
    try {
      localStorage.setItem(PAGE_SIZE_KEY, String(v))
    } catch {
      /* ignore */
    }
    sizeListeners.forEach((l) => l(v))
  }, [])
  return [size, setSize]
}

/**
 * تقسيم قائمة محمّلة في الذاكرة إلى صفحات (تُرسم صفحة واحدة فقط).
 * resetKey: نص يتغيّر مع الفلتر/البحث فيعود العرض للصفحة الأولى؛ إعادة تحميل البيانات نفسها تُبقي الصفحة.
 */
export function usePagination<T>(list: T[], resetKey: string) {
  const [size, setSize] = usePageSize()
  const [state, setState] = useState({ key: resetKey, page: 1 })
  const pages = Math.max(1, Math.ceil(list.length / size))
  const page = Math.min(pages, state.key === resetKey ? state.page : 1)
  const setPage = useCallback((p: number) => setState({ key: resetKey, page: p }), [resetKey])
  const rows = useMemo(() => list.slice((page - 1) * size, page * size), [list, page, size])
  return { rows, page, pages, total: list.length, size, setPage, setSize }
}

/**
 * قائمة مقسّمة في قاعدة البيانات: تُطلب صفحة واحدة فقط مع العدد الكلي.
 * القناة تستقبل (...args, page, pageSize) وتعيد {rows, total, page}.
 */
export function usePagedApi<T>(channel: string, args: unknown[], enabled = true) {
  const [size, setSize] = usePageSize()
  const key = JSON.stringify(args)
  const [state, setState] = useState({ key, page: 1 })
  // تغيّر الفلتر يعيد للصفحة الأولى في نفس الطلب (دون طلب زائد بالصفحة القديمة)
  const want = state.key === key ? state.page : 1
  const request = [...args, want, size]
  const { data, loading, reload, loadedKey } = useApi<Paged<T>>(channel, request, enabled)
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(pages, want)

  // الخادم يحصر رقم الصفحة ضمن المتاح (مثلاً بعد حذف آخر صف في الصفحة الأخيرة).
  // يُعتمد ردّ الطلب الحالي فقط: بيانات فلتر سابق ما زالت معروضة أثناء التحميل لا تغيّر رقم الصفحة.
  const answered = data && loadedKey === JSON.stringify(request) ? data.page : null
  useEffect(() => {
    if (answered !== null && answered !== want) setState({ key, page: answered })
  }, [answered, want, key])

  const setPage = useCallback((p: number) => setState({ key, page: p }), [key])
  return { rows: data?.rows, total, page, pages, size, loading, reload, setPage, setSize }
}

/**
 * يمنع تنفيذ العملية مرتين (نقر مزدوج أو ضغط مطوّل على Enter): كانت تُسجَّل العملية المالية مكررة.
 * run تتجاهل أي استدعاء جديد ما دام السابق لم ينتهِ.
 */
export function useBusy(): [boolean, <R>(fn: () => Promise<R>) => Promise<R | undefined>] {
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const run = useCallback(async <R,>(fn: () => Promise<R>): Promise<R | undefined> => {
    if (lock.current) return undefined
    lock.current = true
    setBusy(true)
    try {
      return await fn()
    } finally {
      lock.current = false
      setBusy(false)
    }
  }, [])
  return [busy, run]
}
