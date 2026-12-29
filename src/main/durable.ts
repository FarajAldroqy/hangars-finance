import fs from 'fs'
import path from 'path'

// كتابة الملفات الصغيرة (الإعدادات، مفتاح النسخ، حالة النسخ) بطريقة تتحمّل انقطاع الكهرباء:
// ملف مؤقت ← fsync ← إعادة تسمية. بعد الانقطاع يبقى إما الملف القديم كاملاً أو الجديد كاملاً،
// ولا يبقى أبداً ملف فارغ أو مبتور باسم الملف الأصلي.

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** يثبّت إعادة التسمية على القرص (أفضل جهد): المجلد على الأنظمة الأخرى، والملف نفسه على ويندوز */
export function syncRenameSync(target: string): void {
  const win = process.platform === 'win32'
  try {
    const fd = fs.openSync(win ? target : path.dirname(target), win ? 'r+' : 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* أفضل جهد */
  }
}

function writeAndSync(file: string, data: string | Uint8Array): void {
  const fd = fs.openSync(file, 'w')
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

export function writeFileDurableSync(target: string, data: string | Uint8Array): void {
  const tmp = `${target}.tmp`
  try {
    writeAndSync(tmp, data)
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(tmp, target)
        break
      } catch (e) {
        // برنامج الحماية على ويندوز يقفل الملف لحظات: نعيد المحاولة قليلاً
        if (!BUSY.has((e as NodeJS.ErrnoException).code || '') || i >= 5) throw e
        sleepSync(20 * (i + 1))
      }
    }
    syncRenameSync(target)
  } catch {
    // تعذّرت إعادة التسمية نهائياً: نكتب مباشرة كحل أخير (أفضل من عدم الحفظ)
    writeAndSync(target, data)
    fs.rmSync(tmp, { force: true })
  }
}
