import fs from 'fs'
import path from 'path'
import { userDir, backupDir, loadSettings } from './settings'
import { fernetEncrypt, fernetDecrypt, generateKey } from './fernet'
import { exportBuffer, isValidSqlite, isAppDatabase, isDatabaseOpen, closeDatabase, writeDurable } from './db'
import type { BackupFile } from '@shared/types'

// المفتاح الثابت المستخدم في النظام القديم — نحتفظ به فقط لقراءة نسخه الاحتياطية
const LEGACY_KEY = 'PQ8BLMZZYQedOIZbrV5XdKB3w4mNJz31kc2tyfp_VHg='

function keyFile(): string {
  return path.join(userDir(), 'backup.key')
}

/** مفتاح خاص بكل تثبيت (بدل المفتاح المكشوف في كود النظام القديم) */
export function getKey(): string {
  try {
    const k = fs.readFileSync(keyFile(), 'utf-8').trim()
    if (k) return k
  } catch {
    /* create */
  }
  const k = generateKey()
  fs.mkdirSync(userDir(), { recursive: true })
  fs.writeFileSync(keyFile(), k, 'utf-8')
  return k
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * نسخة احتياطية مشفّرة من القاعدة المفتوحة.
 * ترمي خطأ (ولا تكتب ولا تحذف شيئاً) إن لم تكن القاعدة مفتوحة وسليمة — حتى لا تحلّ
 * نسخة من ملف تالف محل نسخة سليمة.
 */
export function createBackup(): string {
  const data = exportBuffer()
  const dir = backupDir()
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `backup_${stamp()}.enc`)
  const enc = fernetEncrypt(data, getKey())
  const part = out + '.part'
  writeDurable(part, enc)
  fs.renameSync(part, out)
  // لا نحذف أي نسخة أقدم قبل التأكد أن الجديدة كُتبت كما هي
  if (!fs.readFileSync(out).equals(enc)) throw new Error('تعذّر التحقق من النسخة الاحتياطية بعد كتابتها')
  prune(dir, loadSettings().max_backups, out)
  return out
}

/** عدد الأيام التي نحتفظ لكل منها بنسخة، إضافةً إلى آخر النسخ */
const DAILY_DAYS = 30

/**
 * سياسة الاحتفاظ: آخر `keep` نسخة + لكل يوم من آخر 30 يوماً فيها نسخ: أحدث نسخة وأكبر نسخة.
 * (أكبر نسخة: إن استُبدلت القاعدة بقاعدة فارغة في اليوم نفسه لا تُزيح النسخ الصغيرة النسخةَ التي فيها البيانات.)
 */
function prune(dir: string, keep: number, protect: string): void {
  const p2 = (n: number) => String(n).padStart(2, '0')
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^backup_.*\.enc$/.test(f))
    .map((f) => {
      const full = path.join(dir, f)
      const st = fs.statSync(full)
      const m = /^backup_(\d{8})_/.exec(f)
      const d = new Date(st.mtimeMs)
      const day = m ? m[1] : `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`
      return { full, name: f, mtimeMs: st.mtimeMs, size: st.size, day }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name)) // الأحدث أولاً
  const keepSet = new Set<string>([protect])
  for (const f of files.slice(0, Math.max(1, keep))) keepSet.add(f.full)
  const days = [...new Set(files.map((f) => f.day))].sort().reverse().slice(0, DAILY_DAYS)
  for (const day of days) {
    const ofDay = files.filter((f) => f.day === day)
    keepSet.add(ofDay[0].full)
    let largest = ofDay[0]
    for (const f of ofDay) if (f.size > largest.size) largest = f
    keepSet.add(largest.full)
  }
  for (const f of files) {
    if (keepSet.has(f.full)) continue
    try {
      fs.unlinkSync(f.full)
    } catch {
      /* ignore */
    }
  }
}

/** يُستدعى عند إغلاق البرنامج: نسخة احتياطية ثم حفظ وإغلاق — فقط إن كانت القاعدة مفتوحة */
export function backupAndClose(onError?: (e: unknown) => void): void {
  if (!isDatabaseOpen()) return
  try {
    createBackup()
  } catch (e) {
    onError?.(e)
  }
  try {
    closeDatabase()
  } catch (e) {
    onError?.(e)
  }
}

/** أحدث نسخة احتياطية سليمة لهذه المنظومة (تتجاوز النسخ التالفة أو غير القابلة للفك) */
export async function latestValidBackup(): Promise<{ file: string; mtime: string; buf: Buffer } | null> {
  for (const b of listBackups()) {
    try {
      const buf = await readBackupFile(b.path)
      if (await isAppDatabase(buf)) return { file: b.path, mtime: b.mtime, buf }
    } catch {
      /* نسخة غير صالحة: نجرّب الأقدم */
    }
  }
  return null
}

export function listBackups(): BackupFile[] {
  const dir = backupDir()
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => /\.(enc|db)$/i.test(f) && !f.startsWith('.') && !f.startsWith('~$'))
    .map((f) => {
      const p = path.join(dir, f)
      const st = fs.statSync(p)
      return { name: f, path: p, size: st.size, mtime: st.mtime.toISOString() }
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime))
}

/** يقرأ ملف نسخة (.enc مشفّر أو .db عادي) ويعيد محتوى قاعدة SQLite */
export async function readBackupFile(file: string): Promise<Buffer> {
  const buf = fs.readFileSync(file)
  if (await isValidSqlite(buf)) return buf
  for (const key of [getKey(), LEGACY_KEY]) {
    try {
      const dec = fernetDecrypt(buf, key)
      if (await isValidSqlite(dec)) return dec
    } catch {
      /* try next key */
    }
  }
  throw new Error('تعذّر فك تشفير الملف أو أنه ليس قاعدة بيانات صالحة')
}
