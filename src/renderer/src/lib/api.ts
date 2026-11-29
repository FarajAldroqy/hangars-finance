import { toast } from 'sonner'

export class ApiError extends Error {}

/** استدعاء العملية الرئيسية؛ يرمي ApiError برسالة عربية عند الفشل */
export async function api<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await window.api.invoke(channel, ...args)
  if (!res.ok) throw new ApiError(res.error || 'حدث خطأ')
  return res.data as T
}

/** مثل api لكن يعرض رسالة الخطأ تلقائياً ويعيد undefined */
export async function tryApi<T = unknown>(channel: string, ...args: unknown[]): Promise<T | undefined> {
  try {
    return await api<T>(channel, ...args)
  } catch (e) {
    toast.error((e as Error).message)
    return undefined
  }
}
