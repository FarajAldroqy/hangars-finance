import fs from 'fs'
import path from 'path'
import { userDir, backupDir, loadSettings } from './settings'
import { fernetEncrypt, fernetDecrypt, generateKey } from './fernet'
import { exportBuffer, isValidSqlite } from './db'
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

export function createBackup(): string {
  const dir = backupDir()
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, `backup_${stamp()}.enc`)
  fs.writeFileSync(out, fernetEncrypt(exportBuffer(), getKey()))
  prune(dir, loadSettings().max_backups, out)
  return out
}

function prune(dir: string, keep: number, protect: string): void {
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^backup_.*\.enc$/.test(f))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
  while (files.length > keep) {
    const f = files.shift()!
    if (f !== protect) {
      try {
        fs.unlinkSync(f)
      } catch {
        /* ignore */
      }
    }
  }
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
