import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { Settings } from '@shared/types'
import { BRAND } from '@shared/brand'

export function userDir(): string {
  return app.getPath('userData')
}

export function defaultBackupDir(): string {
  return path.join(app.getPath('documents'), `${BRAND.dataDir} Backups`)
}

const DEFAULTS: Settings = {
  backup_path: '',
  backup_path2: '',
  theme: 'light',
  office_name: BRAND.officeName,
  receipt_title: 'أمر دفع',
  penalty_rate: 10,
  due_day: 10,
  currency: 'د.ل',
  receipt_copies: 3,
  max_backups: 5
}

function file(): string {
  return path.join(userDir(), 'settings.json')
}

let cache: Settings | null = null

export function loadSettings(): Settings {
  if (cache) return cache
  let s: Partial<Settings> = {}
  try {
    s = JSON.parse(fs.readFileSync(file(), 'utf-8'))
  } catch {
    /* defaults */
  }
  // الاسم القديم الافتراضي يُستبدل بالاسم الجديد
  if (s.office_name === 'الإدارة المالية للهناجر') s.office_name = BRAND.officeName
  cache = { ...DEFAULTS, ...s }
  return cache
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch }
  next.penalty_rate = Math.max(0, Math.min(100, Number(next.penalty_rate) || 0))
  next.due_day = Math.max(1, Math.min(28, Math.round(Number(next.due_day) || 10)))
  next.receipt_copies = Math.max(1, Math.min(3, Math.round(Number(next.receipt_copies) || 1)))
  next.max_backups = Math.max(1, Math.min(50, Math.round(Number(next.max_backups) || 5)))
  fs.mkdirSync(userDir(), { recursive: true })
  fs.writeFileSync(file(), JSON.stringify(next, null, 2), 'utf-8')
  cache = next
  return next
}

export function backupDir(): string {
  const s = loadSettings()
  return s.backup_path && s.backup_path.trim() ? s.backup_path : defaultBackupDir()
}

/** مجلد نسخ إضافي خارج القرص (فلاشة/قرص آخر/مجلد سحابي)، أو null إن لم يُحدَّد */
export function backupDir2(): string | null {
  const p = (loadSettings().backup_path2 || '').trim()
  return p || null
}

export function logoPath(): string {
  const custom = path.join(userDir(), 'receipt_logo')
  for (const ext of ['.png', '.jpg', '.jpeg']) {
    if (fs.existsSync(custom + ext)) return custom + ext
  }
  const base = app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(app.getAppPath(), 'resources')
  return path.join(base, 'receipt_logo.png')
}

export function logoDataUrl(): string {
  try {
    const p = logoPath()
    const ext = path.extname(p).toLowerCase() === '.png' ? 'png' : 'jpeg'
    return `data:image/${ext};base64,${fs.readFileSync(p).toString('base64')}`
  } catch {
    return ''
  }
}
