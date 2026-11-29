import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { toast } from 'sonner'

/** تحميل بيانات من العملية الرئيسية مع إعادة التحميل عند تغيّر المعطيات */
export function useApi<T>(channel: string, args: unknown[], enabled = true) {
  const [data, setData] = useState<T | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const key = JSON.stringify(args)
  const seq = useRef(0)

  const reload = useCallback(async () => {
    if (!enabled) return
    const id = ++seq.current
    setLoading(true)
    try {
      const d = await api<T>(channel, ...(JSON.parse(key) as unknown[]))
      if (id === seq.current) setData(d)
    } catch (e) {
      if (id === seq.current) toast.error((e as Error).message)
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [channel, key, enabled])

  useEffect(() => {
    reload()
  }, [reload])

  return { data, loading, reload, setData }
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
