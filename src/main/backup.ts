import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { userDir, backupDir, backupDir2, loadSettings } from './settings'
import { fernetEncrypt, fernetDecrypt, generateKey } from './fernet'
import { exportBuffer, isValidSqlite, isAppDatabase, isAppDatabaseSync, isDatabaseOpen, closeDatabase, writeDurable } from './db'
import type { BackupFile, BackupStatus } from '@shared/types'

// النسخ الاحتياطي. طبقات الحماية (بعد حادثة ضياع بيانات حقيقية):
//  1) لا تُؤخذ نسخة إلا من قاعدة مفتوحة وسليمة، وتُفحص قبل الكتابة وبعدها.
//  2) لا تُحذف نسخة أقدم إلا بعد التحقق من الجديدة، وبسياسة تُبقي نسخاً يومية وشهرية.
//  3) نسخة ثانية في مجلد إضافي خارج القرص (فلاشة/قرص آخر/مجلد سحابي) إن حُدِّد.
//  4) مفتاح التشفير يُحفظ بجانب النسخ، فمجلد النسخ وحده يكفي للاسترجاع على أي جهاز.
//  5) نسخ دورية أثناء العمل، لا عند الإغلاق فقط.

// المفتاح الثابت المستخدم في النظام القديم — نحتفظ به فقط لقراءة نسخه الاحتياطية
const LEGACY_KEY = 'PQ8BLMZZYQedOIZbrV5XdKB3w4mNJz31kc2tyfp_VHg='
const KEY_NAME = 'backup.key'

function keyFile(): string {
  return path.join(userDir(), KEY_NAME)
}

function validKey(k: string): boolean {
  try {
    return Buffer.from(k.trim().replace(/-/g, '+').replace(/_/g, '/'), 'base64').length === 32
  } catch {
    return false
  }
}

function readKey(file: string): string | null {
  try {
    const k = fs.readFileSync(file, 'utf-8').trim()
    return validKey(k) ? k : null
  } catch {
    return null
  }
}

/** مفاتيح محفوظة بجانب النسخ في مجلد معيّن */
function keysIn(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /^backup.*\.key$/i.test(f))
      .map((f) => readKey(path.join(dir, f)))
      .filter((k): k is string => !!k)
  } catch {
    return []
  }
}

/**
 * مفتاح خاص بكل تثبيت. إن فُقد ملف المفتاح أو تلف نسترجعه من النسخة المحفوظة بجانب النسخ الاحتياطية،
 * حتى لا تصبح النسخ السابقة غير قابلة للفتح.
 */
export function getKey(): string {
  const own = readKey(keyFile())
  if (own) return own
  const dirs = [backupDir(), backupDir2()].filter((d): d is string => !!d)
  let k: string | null = null
  for (const d of dirs) {
    k = readKey(path.join(d, KEY_NAME))
    if (k) break
  }
  if (!k) k = generateKey()
  fs.mkdirSync(userDir(), { recursive: true })
  writeDurable(keyFile(), Buffer.from(k, 'utf-8'))
  return k
}

/** يحفظ المفتاح بجانب النسخ. إن وُجد هناك مفتاح تثبيت آخر لا نكتب فوقه. */
function saveKeyBeside(dir: string, key: string): void {
  const main = path.join(dir, KEY_NAME)
  const existing = readKey(main)
  if (existing === key) return
  if (!existing) return writeDurable(main, Buffer.from(key, 'utf-8'))
  const id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)
  const alt = path.join(dir, `backup-${id}.key`)
  if (readKey(alt) !== key) writeDurable(alt, Buffer.from(key, 'utf-8'))
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex')
const sameDir = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

// ---------------------------------------------------------------- الحالة
interface State {
  lastAt: string | null
  lastFile: string | null
  /** بصمة محتوى القاعدة في آخر نسخة — لتخطّي النسخ المتطابقة */
  lastHash: string | null
  lastError: string | null
  secondAt: string | null
  secondError: string | null
}

let state: State | null = null
let lastBackupMs = 0

function stateFile(): string {
  return path.join(userDir(), 'backup-status.json')
}

function st(): State {
  if (state) return state
  const empty: State = { lastAt: null, lastFile: null, lastHash: null, lastError: null, secondAt: null, secondError: null }
  try {
    state = { ...empty, ...JSON.parse(fs.readFileSync(stateFile(), 'utf-8')) }
  } catch {
    state = empty
  }
  return state!
}

function saveState(): void {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(st(), null, 2), 'utf-8')
  } catch {
    /* الحالة للعرض فقط */
  }
}

const errText = (e: unknown): string => String((e as Error)?.message || e)

// ---------------------------------------------------------------- الكتابة
/** يكتب ملف نسخة مثبّتاً على القرص ثم يتأكد أن ما كُتب هو المقصود */
function writeBackupFile(dir: string, name: string, enc: Buffer): string {
  fs.mkdirSync(dir, { recursive: true })
  const out = path.join(dir, name)
  const part = out + '.part'
  writeDurable(part, enc)
  fs.renameSync(part, out)
  if (!fs.readFileSync(out).equals(enc)) throw new Error('تعذّر التحقق من النسخة الاحتياطية بعد كتابتها')
  return out
}

function makeBackup(data: Buffer): string {
  const s = st()
  let out: string
  try {
    // لا نسخة من محتوى غير سليم: كانت نسخ من ملف تالف تزيح النسخ السليمة
    if (!isAppDatabaseSync(data)) throw new Error('محتوى قاعدة البيانات غير سليم — لم تُؤخذ نسخة احتياطية')
    const key = getKey()
    const enc = fernetEncrypt(data, key)
    if (!fernetDecrypt(enc, key).equals(data)) throw new Error('فشل التحقق من تشفير النسخة الاحتياطية')
    const dir = backupDir()
    const name = `backup_${stamp()}.enc`
    out = writeBackupFile(dir, name, enc)
    try {
      saveKeyBeside(dir, key)
    } catch {
      /* المفتاح بجانب النسخ احتياط إضافي */
    }
    prune(dir, loadSettings().max_backups, out)
    s.lastAt = new Date().toISOString()
    s.lastFile = out
    s.lastHash = sha(data)
    s.lastError = null
    lastBackupMs = Date.now()
  } catch (e) {
    s.lastError = errText(e)
    saveState()
    throw e
  }
  mirror()
  saveState()
  return out
}

/**
 * نسخة احتياطية مشفّرة من القاعدة المفتوحة (تُؤخذ دائماً، للزر اليدوي وقبل الاستيراد/الاسترجاع).
 * ترمي خطأ ولا تكتب ولا تحذف شيئاً إن لم تكن القاعدة مفتوحة وسليمة.
 */
export function createBackup(): string {
  return makeBackup(exportBuffer())
}

/**
 * نسخة تلقائية (عند الإغلاق، دورياً، قبل الحذف): تتخطى إن لم تتغير البيانات منذ آخر نسخة،
 * حتى لا تزيح نسخ متطابقة النسخَ الأقدم. تعيد مسار النسخة أو null إن لم تكن هناك حاجة.
 */
export function autoBackup(): string | null {
  if (!isDatabaseOpen()) return null
  const data = exportBuffer()
  const s = st()
  if (s.lastHash === sha(data) && s.lastFile && fs.existsSync(s.lastFile)) {
    lastBackupMs = Date.now()
    mirror()
    saveState()
    return null
  }
  return makeBackup(data)
}

/** نسخ إلى المجلد الإضافي كل ما ينقصه من نسخ المجلد الأساسي. لا يرمي خطأ: فشله يُسجَّل في الحالة. */
function mirror(): void {
  const s = st()
  const dir = backupDir2()
  if (!dir) {
    s.secondAt = null
    s.secondError = null
    return
  }
  try {
    const main = backupDir()
    if (sameDir(dir, main)) throw new Error('المجلد الإضافي هو نفسه المجلد الأساسي — اختر مكاناً آخر')
    fs.mkdirSync(dir, { recursive: true })
    const have = new Set(fs.readdirSync(dir))
    const names = fs.readdirSync(main).filter((f) => /^backup_.*\.enc$/.test(f))
    let newest = ''
    for (const name of names) {
      if (!have.has(name)) writeBackupFile(dir, name, fs.readFileSync(path.join(main, name)))
      if (name > newest) newest = name
    }
    saveKeyBeside(dir, getKey())
    if (newest) prune(dir, loadSettings().max_backups, path.join(dir, newest))
    s.secondAt = new Date().toISOString()
    s.secondError = null
  } catch (e) {
    s.secondError = errText(e)
  }
}

// ---------------------------------------------------------------- الاحتفاظ
/** عدد الأيام/الشهور التي نحتفظ لكل منها بنسخة، إضافةً إلى آخر النسخ */
const DAILY_DAYS = 30
const MONTHLY_MONTHS = 12

/**
 * سياسة الاحتفاظ: آخر `keep` نسخة + لكل يوم من آخر 30 يوماً فيها نسخ: أحدث نسخة وأكبر نسخة
 * + أحدث نسخة لكل شهر من آخر 12 شهراً فيها نسخ.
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
    .sort((a, b) => b.day.localeCompare(a.day) || b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name)) // الأحدث أولاً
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
  const months = [...new Set(files.map((f) => f.day.slice(0, 6)))].sort().reverse().slice(0, MONTHLY_MONTHS)
  for (const month of months) {
    const first = files.find((f) => f.day.startsWith(month))
    if (first) keepSet.add(first.full)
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

// ---------------------------------------------------------------- دورة الحياة
/** يُستدعى عند إغلاق البرنامج: نسخة احتياطية ثم حفظ وإغلاق — فقط إن كانت القاعدة مفتوحة */
export function backupAndClose(onError?: (e: unknown) => void): void {
  if (!isDatabaseOpen()) return
  try {
    autoBackup()
  } catch (e) {
    onError?.(e)
  }
  try {
    closeDatabase()
  } catch (e) {
    onError?.(e)
  }
}

let lastSafetyMs = 0

/** قبل عملية حذف كبيرة: نسخة من الحالة الحالية (مرة في الدقيقة على الأكثر). لا تمنع العملية إن فشلت. */
export function safetyBackup(onError?: (e: unknown) => void): void {
  if (Date.now() - lastSafetyMs < 60_000) return
  lastSafetyMs = Date.now()
  try {
    autoBackup()
  } catch (e) {
    onError?.(e)
  }
}

const AUTO_EVERY_MS = 20 * 60 * 1000
let timer: ReturnType<typeof setInterval> | null = null

/** نسخ دوري أثناء العمل: عند البدء ثم كل 20 دقيقة إن تغيّرت البيانات */
export function startAutoBackup(onError?: (e: unknown) => void): void {
  const tick = (): void => {
    if (!isDatabaseOpen() || Date.now() - lastBackupMs < AUTO_EVERY_MS) return
    try {
      autoBackup()
    } catch (e) {
      onError?.(e)
    }
  }
  tick()
  if (timer) clearInterval(timer)
  timer = setInterval(tick, 5 * 60 * 1000)
}

// ---------------------------------------------------------------- القراءة والاسترجاع
function listDir(dir: string): BackupFile[] {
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

/** النسخ المعروضة للاسترجاع: المجلد الأساسي، وإن كان فارغاً فالمجلد الإضافي */
export function listBackups(): BackupFile[] {
  const main = listDir(backupDir())
  if (main.length) return main
  const d2 = backupDir2()
  try {
    return d2 ? listDir(d2) : []
  } catch {
    return []
  }
}

/** يقرأ ملف نسخة (.enc مشفّر أو .db عادي) ويعيد محتوى قاعدة SQLite */
export async function readBackupFile(file: string): Promise<Buffer> {
  const buf = fs.readFileSync(file)
  if (await isValidSqlite(buf)) return buf
  // مفتاح هذا الجهاز، ثم المفاتيح المحفوظة بجانب الملف (نسخة آتية من جهاز آخر)، ثم مفتاح النظام القديم
  const keys = [...new Set([getKey(), ...keysIn(path.dirname(file)), LEGACY_KEY])]
  for (const key of keys) {
    try {
      const dec = fernetDecrypt(buf, key)
      if (await isValidSqlite(dec)) return dec
    } catch {
      /* try next key */
    }
  }
  throw new Error('تعذّر فك تشفير الملف أو أنه ليس قاعدة بيانات صالحة')
}

/** أحدث نسخة احتياطية سليمة لهذه المنظومة في المجلدين (تتجاوز النسخ التالفة أو غير القابلة للفك) */
export async function latestValidBackup(): Promise<{ file: string; mtime: string; buf: Buffer } | null> {
  const all = listDir(backupDir())
  const d2 = backupDir2()
  if (d2 && !sameDir(d2, backupDir())) {
    try {
      all.push(...listDir(d2))
    } catch {
      /* المجلد الإضافي غير متاح */
    }
  }
  all.sort((a, b) => b.mtime.localeCompare(a.mtime))
  for (const b of all) {
    try {
      const buf = await readBackupFile(b.path)
      if (await isAppDatabase(buf)) return { file: b.path, mtime: b.mtime, buf }
    } catch {
      /* نسخة غير صالحة: نجرّب الأقدم */
    }
  }
  return null
}

/** حالة النسخ الاحتياطي للعرض والتنبيه */
export function backupStatus(): BackupStatus {
  const s = st()
  const dir = backupDir()
  const dir2 = backupDir2()
  let count = 0
  try {
    count = fs.readdirSync(dir).filter((f) => /^backup_.*\.enc$/.test(f)).length
  } catch {
    /* لا مجلد بعد */
  }
  let level: BackupStatus['level'] = 'ok'
  let message = ''
  if (s.lastError) {
    level = 'error'
    message = `فشل آخر نسخ احتياطي: ${s.lastError}`
  } else if (dir2 && s.secondError) {
    level = 'error'
    message = `تعذّر النسخ إلى المجلد الإضافي (${dir2}): ${s.secondError}`
  } else if (!dir2) {
    level = 'advice'
    message = 'كل النسخ الاحتياطية على هذا الجهاز فقط. حدّد مجلد نسخ إضافياً على فلاشة أو قرص آخر لحمايتها من تعطّل القرص أو سرقة الجهاز.'
  }
  return { level, message, lastAt: s.lastAt, count, dir, dir2, secondAt: dir2 ? s.secondAt : null }
}
