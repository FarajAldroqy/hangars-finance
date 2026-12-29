import fs from 'fs'
import path from 'path'
import { app } from 'electron'

const MAX_LOG_BYTES = 1024 * 1024

/** يسجّل الخطأ في error.log داخل مجلد البيانات (ولا يرمي أبداً) */
export function logError(err: unknown, context = ''): void {
  try {
    const file = path.join(app.getPath('userData'), 'error.log')
    // لا نترك السجل يكبر بلا حد
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, file + '.old')
    } catch {
      /* الملف غير موجود بعد */
    }
    const text = (err as Error)?.stack || String(err)
    fs.appendFileSync(file, `[${new Date().toISOString()}]${context ? ' ' + context : ''} ${text}\n`)
  } catch {
    /* ignore */
  }
}
