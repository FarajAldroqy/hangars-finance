import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import type { Settings } from '@shared/types'
import { BRAND } from '@shared/brand'
import { writeFileDurableSync } from './durable'
import { logError } from './log'

export function userDir(): string {
  return app.getPath('userData')
}

export function defaultBackupDir(): string {
  // مجلد بيانات بديل (HANGARS_DATA_DIR، في وضع التطوير فقط): نسخه الاحتياطية تبقى داخله،
  // فلا تختلط بنسخ البيانات الأصلية ولا تزيحها
  const alt = !app.isPackaged && process.env['HANGARS_DATA_DIR']
  if (alt) return path.join(alt, 'Backups')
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
let problem: string | null = null

function readJson(f: string): Partial<Settings> | null {
  try {
    const v = JSON.parse(fs.readFileSync(f, 'utf-8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

/**
 * الإعدادات تؤثر في الحسابات (نسبة الغرامة، يوم الاستحقاق) وفي مكان النسخ الاحتياطية، فلا يصح أن تعود
 * للافتراضي بصمت إن تلف ملفها عند انقطاع الكهرباء: تُحفظ منها نسخة ثانية (settings.json.bak) تُقرأ عند
 * تلف الأولى، وإن تعذّرت قراءة الاثنتين يُبلَّغ المستخدم عند التشغيل (settingsProblem).
 */
export function loadSettings(): Settings {
  if (cache) return cache
  const main = file()
  let s = readJson(main)
  if (!s && fs.existsSync(main)) {
    s = readJson(`${main}.bak`)
    if (s) {
      logError(new Error('ملف الإعدادات تالف: استُعيدت الإعدادات من النسخة الثانية settings.json.bak'), 'settings')
      try {
        writeFileDurableSync(main, JSON.stringify(s, null, 2))
      } catch (e) {
        logError(e, 'settings: restore from spare copy')
      }
    } else {
      problem = 'تعذّرت قراءة ملف الإعدادات (تالف) فأُعيدت الإعدادات الافتراضية.'
      logError(new Error(problem), 'settings')
      try {
        fs.renameSync(main, `${main}.corrupt`)
      } catch {
        /* ignore */
      }
    }
  } else if (!s) {
    // الملف الأساسي مفقود والنسخة الثانية موجودة (انقطاع أثناء أول حفظ، أو حذف الملف)
    s = readJson(`${main}.bak`)
  } else if (!readJson(`${main}.bak`)) {
    // تثبيت سابق بلا نسخة ثانية: تُنشأ من الملف السليم
    try {
      writeFileDurableSync(`${main}.bak`, JSON.stringify(s, null, 2))
    } catch (e) {
      logError(e, 'settings: write spare copy')
    }
  }
  // الاسم القديم الافتراضي يُستبدل بالاسم الجديد
  if (s && s.office_name === 'الإدارة المالية للهناجر') s.office_name = BRAND.officeName
  cache = { ...DEFAULTS, ...(s || {}) }
  return cache
}

/** يُلزم القراءة التالية بإعادة تحميل الإعدادات من القرص */
export function resetSettingsCache(): void {
  cache = null
  problem = null
}

/** رسالة للمستخدم إن عادت الإعدادات للافتراضي بسبب تلف ملفها (تُعرض مرة عند التشغيل) */
export function settingsProblem(): string | null {
  loadSettings()
  return problem
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch }
  next.penalty_rate = Math.max(0, Math.min(100, Number(next.penalty_rate) || 0))
  next.due_day = Math.max(1, Math.min(28, Math.round(Number(next.due_day) || 10)))
  next.receipt_copies = Math.max(1, Math.min(3, Math.round(Number(next.receipt_copies) || 1)))
  next.max_backups = Math.max(1, Math.min(50, Math.round(Number(next.max_backups) || 5)))
  fs.mkdirSync(userDir(), { recursive: true })
  const text = JSON.stringify(next, null, 2)
  // ملف مؤقت ← fsync ← إعادة تسمية: انقطاع الكهرباء لا يترك ملف إعدادات فارغاً أو مبتوراً
  writeFileDurableSync(file(), text)
  try {
    writeFileDurableSync(`${file()}.bak`, text)
  } catch (e) {
    logError(e, 'settings: write spare copy')
  }
  cache = next
  problem = null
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
