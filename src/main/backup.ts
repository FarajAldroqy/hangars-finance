import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { userDir, backupDir, backupDir2, loadSettings } from './settings'
import { fernetEncryptToFile, fernetDecrypt, fernetFileDigest, generateKey, isValidKey } from './fernet'
import { exportBuffer, isValidSqlite, integrityProblem, writeVersion, getDbPath, durableStateMs } from './db'
import { writeFileDurableSync, syncRenameSync } from './durable'
import { logError } from './log'
import type { BackupFile, BackupStatus } from '@shared/types'

// النسخ الاحتياطي. طبقات الحماية (بعد حادثة ضياع بيانات حقيقية):
//  1) لا تُؤخذ نسخة إلا من قاعدة مفتوحة اجتازت فحص السلامة، وتُقرأ النسخة من القرص وتُطابَق بعد كتابتها.
//  2) لا تُحذف نسخة أقدم إلا بعد التحقق من الجديدة، وبسياسة تُبقي نسخاً يومية وشهرية.
//  3) نسخة ثانية في مجلد إضافي خارج القرص (فلاشة/قرص آخر/مجلد سحابي) إن حُدِّد.
//  4) مفتاح التشفير يُحفظ بجانب النسخ، فمجلد النسخ وحده يكفي للاسترجاع على أي جهاز.
//  5) نسخ دورية أثناء العمل، لا عند الإغلاق فقط.
//  6) النسخ لا يوقف العمل: لقطة البيانات تؤخذ من الذاكرة في لحظة، ثم يجري التشفير والكتابة والتحقق
//     والنسخ إلى المجلد الإضافي في الخلفية على دفعات. قرص خارجي بطيء أو مجلد شبكة لا يستجيب
//     يؤخّر النسخة نفسها فقط، لا عمليات المستخدم.

// المفتاح الثابت المستخدم في النظام القديم — نحتفظ به فقط لقراءة نسخه الاحتياطية
const LEGACY_KEY = 'PQ8BLMZZYQedOIZbrV5XdKB3w4mNJz31kc2tyfp_VHg='
const KEY_NAME = 'backup.key'
const BUSY = ['EPERM', 'EACCES', 'EBUSY']

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const errText = (e: unknown): string => String((e as Error)?.message || e)
const errCode = (e: unknown): string => (e as NodeJS.ErrnoException)?.code || ''
const sameDir = (a: string, b: string): boolean => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

function keyFile(): string {
  return path.join(userDir(), KEY_NAME)
}

function readKey(file: string): string | null {
  try {
    const k = fs.readFileSync(file, 'utf-8').trim()
    return isValidKey(k) ? k : null
  } catch {
    return null
  }
}

async function readKeyAsync(file: string): Promise<string | null> {
  try {
    const k = (await fs.promises.readFile(file, 'utf-8')).trim()
    return isValidKey(k) ? k : null
  } catch {
    return null
  }
}

/** مفاتيح محفوظة بجانب النسخ في مجلد معيّن */
async function keysIn(dir: string): Promise<string[]> {
  try {
    const names = (await fs.promises.readdir(dir)).filter((f) => /^backup.*\.key$/i.test(f))
    const keys = await Promise.all(names.map((f) => readKeyAsync(path.join(dir, f))))
    return keys.filter((k): k is string => !!k)
  } catch {
    return []
  }
}

/** مجلدات النسخ: الأساسي، ثم الإضافي إن حُدِّد وكان مكاناً آخر */
export function backupFolders(): string[] {
  const main = backupDir()
  const second = backupDir2()
  return second && !sameDir(second, main) ? [main, second] : [main]
}

function stamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * مفتاح خاص بكل تثبيت (بدل المفتاح المكشوف في كود النظام القديم).
 * ضياع المفتاح = ضياع كل النسخ المشفّرة به، لذلك:
 *  - يُكتب بطريقة تتحمّل انقطاع الكهرباء وتُحفظ منه نسخة ثانية (backup.key.bak) في مجلد البيانات؛
 *  - وإن تعذّرت قراءة الاثنتين يُستعاد من النسخة المحفوظة بجانب النسخ الاحتياطية؛
 *  - ولا يُولَّد مفتاح جديد إلا إن لم يبقَ أي منها، والملف غير الصالح يُحفظ جانباً ولا يُحذف.
 */
export function getKey(): string {
  const main = keyFile()
  const spare = `${main}.bak`
  const fromMain = readKey(main)
  if (fromMain) {
    if (readKey(spare) !== fromMain) {
      try {
        writeFileDurableSync(spare, fromMain)
      } catch (e) {
        logError(e, 'backup key: write spare copy')
      }
    }
    return fromMain
  }
  let k = readKey(spare)
  let source = 'النسخة الثانية backup.key.bak'
  if (!k) {
    for (const d of backupFolders()) {
      k = readKey(path.join(d, KEY_NAME))
      if (k) {
        source = `النسخة المحفوظة بجانب النسخ الاحتياطية (${d})`
        break
      }
    }
  }
  const damaged = fs.existsSync(main)
  if (damaged) {
    // ملف تالف: يُحفظ جانباً (لا يُحذف) قبل أن يُكتب مكانه مفتاح مقروء
    try {
      fs.renameSync(main, `${main}.invalid-${stamp()}`)
    } catch {
      /* ignore */
    }
  }
  if (k) {
    logError(new Error(`ملف مفتاح النسخ الاحتياطية تالف أو مفقود: استُعيد من ${source}`), 'backup key')
  } else {
    if (damaged)
      logError(new Error('ملف مفتاح النسخ الاحتياطية غير صالح: النسخ السابقة المشفّرة به لا يمكن فتحها بالمفتاح الجديد'), 'backup key')
    k = generateKey()
  }
  fs.mkdirSync(userDir(), { recursive: true })
  writeFileDurableSync(main, k)
  try {
    writeFileDurableSync(spare, k)
  } catch (e) {
    logError(e, 'backup key: write spare copy')
  }
  return k
}

/** كتابة ملف صغير بجانب النسخ: ملف مؤقت ← تثبيت على القرص ← إعادة تسمية (دون حجب البرنامج) */
async function writeSmallFile(target: string, text: string): Promise<void> {
  const tmp = `${target}.tmp`
  const fh = await fs.promises.open(tmp, 'w')
  try {
    await fh.writeFile(text)
    await fh.sync()
  } finally {
    await fh.close()
  }
  await finalize(tmp, target)
}

/** يحفظ المفتاح بجانب النسخ. إن وُجد هناك مفتاح تثبيت آخر لا نكتب فوقه. */
async function saveKeyBeside(dir: string, key: string): Promise<void> {
  const main = path.join(dir, KEY_NAME)
  const existing = await readKeyAsync(main)
  if (existing === key) return
  if (!existing) return writeSmallFile(main, key)
  const id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)
  const alt = path.join(dir, `backup-${id}.key`)
  if ((await readKeyAsync(alt)) !== key) await writeSmallFile(alt, key)
}

/**
 * يعطي الملف المكتمل اسمه النهائي. برامج الحماية والمزامنة (OneDrive) على ويندوز تقفل الملف الجديد
 * لحظات: نعيد المحاولة نحو 5 ثوانٍ، ثم ننسخه كحل أخير (القراءة مسموحة حتى أثناء الفحص).
 */
async function finalize(part: string, out: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await fs.promises.rename(part, out)
      return
    } catch (e) {
      if (!BUSY.includes(errCode(e))) throw e
      if (i >= 12) break
      await sleep(Math.min(600, 50 * (i + 1)))
    }
  }
  await fs.promises.copyFile(part, out)
  await fs.promises.unlink(part).catch(() => undefined) // إن بقي مقفولاً يُحذف مع النسخة التالية
}

// ---------------------------------------------------------------- الحالة
interface State {
  /** وقت آخر نسخة أُنشئت وتُحقق منها */
  lastAt: string | null
  lastFile: string | null
  /** بصمة محتوى القاعدة في آخر نسخة — لتخطّي النسخ المتطابقة */
  lastHash: string | null
  lastSize: number | null
  lastError: string | null
  secondAt: string | null
  secondError: string | null
  /**
   * لكل نسخة حديثة (باسم ملفها): وقت كتابة حالة القاعدة التي تحملها، بالمللي ثانية (انظر durableStateMs).
   * اسم النسخة يحمل وقت أخذها بالثانية فقط، وهذا لا يكفي لترتيبها مع نسخ الأمان المحلية عند الاسترجاع:
   * عمليتان ونسخة في ثانية واحدة، أو عملية حُفظت أثناء كتابة النسخة في الخلفية.
   */
  stateTimes?: Record<string, number>
}

/** عدد النسخ التي يُحتفظ بوقت حالتها (الأحدث فقط: هي التي قد تسبق نسخ الأمان المحلية أو تلحقها بلحظات) */
const STATE_TIMES_KEPT = 40

let state: State | null = null
let stateOf = ''

function stateFile(): string {
  return path.join(userDir(), 'backup-status.json')
}

function st(): State {
  const file = stateFile()
  if (state && stateOf === file) return state
  const empty: State = { lastAt: null, lastFile: null, lastHash: null, lastSize: null, lastError: null, secondAt: null, secondError: null }
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf-8'))
    state = v && typeof v === 'object' && !Array.isArray(v) ? { ...empty, ...v } : empty
  } catch {
    state = empty
  }
  stateOf = file
  return state!
}

function saveState(): void {
  try {
    writeFileDurableSync(stateFile(), JSON.stringify(st(), null, 2))
  } catch (e) {
    logError(e, 'backup state') // ضياعها لا يضر: تُنشأ نسخة جديدة في المرة القادمة
  }
}

function noteFailure(e: unknown): void {
  st().lastError = errText(e)
  saveState()
}

/** وقت حالة القاعدة في كل نسخة حديثة، باسم ملفها (للترتيب مع نسخ الأمان عند الاسترجاع). لا يرمي */
export function backupStateTimes(): Record<string, number> {
  const out: Record<string, number> = {}
  try {
    const v = st().stateTimes
    if (v && typeof v === 'object') for (const [name, ms] of Object.entries(v)) if (typeof ms === 'number' && Number.isFinite(ms)) out[name] = ms
  } catch (e) {
    logError(e, 'backup state times')
  }
  return out
}

/** يسجّل وقت حالة نسخة (ويحفظه على القرص)، ويُبقي أحدث STATE_TIMES_KEPT اسماً */
function noteStateTime(name: string, ms: number): void {
  const s = st()
  const all = { ...backupStateTimes(), [name]: ms }
  const entry = (n: string): BackupEntry => ({ name: n, time: backupTime(n, 0), size: 0 })
  const names = Object.keys(all)
    .sort((a, b) => newestBackupFirst(entry(a), entry(b)))
    .slice(0, STATE_TIMES_KEPT)
  s.stateTimes = Object.fromEntries(names.map((n) => [n, all[n]]))
  saveState()
}

/** عدّاد التعديلات عند آخر نسخة احتياطية في هذه الجلسة (لمعرفة هل تغيّرت البيانات بعدها) */
let backedUp: { db: string; version: number } | null = null
let lastBackupMs = 0

/** هل تغيّرت البيانات منذ آخر نسخة احتياطية في هذه الجلسة؟ (فحص فوري بلا قراءة للقرص) */
export function backupIsStale(): boolean {
  return !backedUp || backedUp.db !== getDbPath() || backedUp.version !== writeVersion()
}

/** كم مضى (بالمللي ثانية) منذ آخر نسخة ناجحة في هذه الجلسة */
export function sinceLastBackupMs(): number {
  return lastBackupMs ? Date.now() - lastBackupMs : Infinity
}

/**
 * يتحقق أن ملف النسخة على القرص يُفك بمفتاحنا ويحوي المحتوى ذا البصمة المعطاة تماماً.
 * قفل عابر على الملف (برنامج الحماية يفحص الملف الجديد على ويندوز) ليس فشلاً في التحقق: تُعاد المحاولة.
 */
async function holds(file: string, sha256: string, size?: number | null): Promise<boolean> {
  for (let i = 0; ; i++) {
    try {
      if (size != null && (await fs.promises.stat(file)).size !== size) return false
      return (await fernetFileDigest(file, getKey())) === sha256
    } catch (e) {
      if (!BUSY.includes(errCode(e)) || i >= 10) return false
      await sleep(Math.min(600, 50 * (i + 1)))
    }
  }
}

// ---------------------------------------------------------------- إنشاء النسخة
/** لقطة من البيانات جاهزة للنسخ */
export interface BackupCapture {
  data: Buffer
  sha256: string
  db: string
  version: number
  /** لحظة أخذ اللقطة: منها اسم ملف النسخة، ولو تأخرت كتابته في الخلفية */
  at: Date
  /**
   * وقت كتابة الحالة التي تحملها اللقطة على القرص (انظر durableStateMs). إن كان في الذاكرة ما لم يُحفظ بعد
   * فاللقطة أحدث من كل ما على القرص: وقتها لحظة أخذها.
   */
  stateMs: number
}

/**
 * الخطوة الأولى: لقطة من القاعدة المفتوحة، تُؤخذ داخل طابور قاعدة البيانات (في الذاكرة، بلا قرص).
 * ترمي خطأ إن لم تكن القاعدة مفتوحة أو لم تجتز فحص السلامة: لا تُؤخذ نسخة من قاعدة تالفة أبداً،
 * فلا تحلّ نسخة تالفة محل نسخة سليمة.
 */
export function captureBackup(): BackupCapture {
  try {
    const problem = integrityProblem()
    if (problem)
      throw new Error(`لم تُنشأ نسخة احتياطية لأن فحص سلامة قاعدة البيانات فشل (${problem}). النسخ الاحتياطية السابقة لم تُمسّ.`)
    const version = writeVersion()
    const db = getDbPath()
    const at = new Date()
    // في الذاكرة ما لم يُحفظ بعد: اللقطة أحدث من كل ما كُتب على القرص حتى هذه اللحظة (ومنه ما كُتب في
    // المللي ثانية الجارية، ولذلك +1)
    const stateMs = durableStateMs() ?? at.getTime() + 1
    const data = exportBuffer()
    return { data, sha256: crypto.createHash('sha256').update(data).digest('hex'), db, version, at, stateMs }
  } catch (e) {
    noteFailure(e)
    throw e
  }
}

let writeChain: Promise<unknown> = Promise.resolve()

/**
 * الخطوة الثانية: تشفير اللقطة وكتابتها والتحقق منها (خارج طابور القاعدة، فلا تنتظرها عمليات المستخدم).
 * الضمانات:
 *  - تُكتب باسم مؤقت (.part)، ثم تُقرأ من القرص ويُفك تشفيرها وتُطابَق مع الأصل، ثم تأخذ اسمها النهائي.
 *    انقطاع الكهرباء أثناء الكتابة لا يترك نسخة مبتورة باسم نسخة سليمة.
 *  - لا تُحذف أي نسخة قديمة إلا بعد نجاح الجديدة والتحقق منها.
 *  - إن لم تتغيّر البيانات منذ آخر نسخة (وما زال ملفها سليماً) لا تُنشأ نسخة مكرّرة، فلا يُزيح فتحُ البرنامج
 *    وإغلاقه مراراً النسخَ الأقدم. force: نسخة جديدة في كل الأحوال (طلب المستخدم).
 * النسخ المتعددة تُكتب بالتتابع، والنسخ إلى المجلد الإضافي يبدأ بعدها في الخلفية (يُنتظر بـ mirrorSettled).
 */
export function writeBackup(cap: BackupCapture, opts: { force?: boolean } = {}): Promise<string> {
  const run = writeChain.then(() => doWrite(cap, opts))
  writeChain = run.catch(() => undefined)
  return run.then(
    (out) => {
      scheduleMirror()
      return out
    },
    (e) => {
      noteFailure(e)
      throw e
    }
  )
}

/**
 * الخطوتان معاً. تُستدعى من داخل طابور القاعدة حين يجب أن تكتمل النسخة قبل العملية التالية
 * (استرجاع، استيراد، حذف كبير). للنسخ الذي لا يوقف العمل: backupNow في ipc.ts.
 */
export function createBackup(opts: { force?: boolean } = {}): Promise<string> {
  let cap: BackupCapture
  try {
    cap = captureBackup()
  } catch (e) {
    return Promise.reject(e)
  }
  return writeBackup(cap, opts)
}

async function doWrite(cap: BackupCapture, opts: { force?: boolean }): Promise<string> {
  const s = st()
  const dir = path.resolve(backupDir())
  const done = (): void => {
    backedUp = { db: cap.db, version: cap.version }
    lastBackupMs = Date.now()
  }
  if (!opts.force && s.lastFile && s.lastHash === cap.sha256 && path.dirname(path.resolve(s.lastFile)) === dir && (await holds(s.lastFile, cap.sha256, s.lastSize))) {
    done()
    if (s.lastError) {
      s.lastError = null
      saveState()
    }
    return s.lastFile
  }
  await fs.promises.mkdir(dir, { recursive: true })
  const key = getKey()
  const out = path.join(dir, await nextBackupName(dir, cap.at))
  const part = out + '.part'
  await fernetEncryptToFile(cap.data, key, part)
  if (!(await holds(part, cap.sha256))) {
    await fs.promises.rm(part, { force: true }).catch(() => undefined)
    throw new Error('النسخة الاحتياطية المكتوبة على القرص لا تطابق البيانات (خلل في القرص أو في مجلد النسخ). النسخ السابقة لم تُمسّ.')
  }
  // يُسجَّل قبل أن يأخذ الملف اسمه النهائي: نسخة مكتملة على القرص لا تبقى بلا وقت حالتها إن انقطع التيار هنا
  noteStateTime(path.basename(out), cap.stateMs)
  await finalize(part, out)
  syncRenameSync(out)
  s.lastAt = new Date().toISOString()
  s.lastFile = out
  s.lastHash = cap.sha256
  s.lastSize = (await fs.promises.stat(out)).size
  s.lastError = null
  saveState()
  done()
  try {
    await saveKeyBeside(dir, key)
  } catch (e) {
    logError(e, 'backup: key beside backups') // المفتاح بجانب النسخ احتياط إضافي
  }
  try {
    await prune(dir, loadSettings().max_backups, out)
  } catch (e) {
    logError(e, 'backup: prune')
  }
  return out
}

// ---------------------------------------------------------------- المجلد الإضافي
function fileDigest(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

/** ينسخ ملف نسخة إلى مكان آخر باسم مؤقت، يتحقق أن ما وصل القرص يطابق الأصل، ثم يعطيه اسمه النهائي */
async function copyVerified(src: string, dest: string): Promise<void> {
  const part = dest + '.part'
  await fs.promises.copyFile(src, part)
  const fh = await fs.promises.open(part, 'r+')
  try {
    await fh.sync()
  } finally {
    await fh.close()
  }
  if ((await fileDigest(part)) !== (await fileDigest(src))) {
    await fs.promises.rm(part, { force: true }).catch(() => undefined)
    throw new Error('تعذّر التحقق من النسخة بعد نسخها إلى المجلد الإضافي')
  }
  await finalize(part, dest)
  syncRenameSync(dest)
}

let lastMirrorMs = 0

/**
 * ينسخ إلى المجلد الإضافي كل ما ينقصه من نسخ المجلد الأساسي (الأحدث أولاً).
 * لا يرمي خطأ: فشله يُسجَّل في الحالة ويظهر للمستخدم.
 */
async function mirror(): Promise<void> {
  const s = st()
  const dir = backupDir2()
  lastMirrorMs = Date.now()
  if (!dir) {
    if (s.secondAt || s.secondError) {
      s.secondAt = null
      s.secondError = null
      saveState()
    }
    return
  }
  try {
    const main = backupDir()
    if (sameDir(dir, main)) throw new Error('المجلد الإضافي هو نفسه المجلد الأساسي — اختر مكاناً آخر')
    await fs.promises.mkdir(dir, { recursive: true })
    const have = new Set(await fs.promises.readdir(dir))
    let names: string[] = []
    try {
      names = (await fs.promises.readdir(main))
        .filter((f) => /^backup_.*\.enc$/.test(f))
        .sort()
        .reverse()
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw e // لا نسخ في المجلد الأساسي بعد
    }
    for (const name of names) {
      if (have.has(name)) continue
      const src = path.join(main, name)
      try {
        const info = await fs.promises.stat(src)
        if (!info.isFile() || info.size < BACKUP_POLICY.minBytes) continue
        await copyVerified(src, path.join(dir, name))
      } catch (e) {
        // نسخة حذفتها سياسة الاحتفاظ من المجلد الأساسي أثناء النسخ: ليست خطأ
        if (errCode(e) === 'ENOENT' && !fs.existsSync(src)) continue
        throw e
      }
    }
    await saveKeyBeside(dir, getKey())
    if (names.length) await prune(dir, loadSettings().max_backups, path.join(dir, names[0]))
    s.secondAt = new Date().toISOString()
    s.secondError = null
  } catch (e) {
    s.secondError = errText(e)
  }
  saveState()
}

let mirrorChain: Promise<void> = Promise.resolve()

function scheduleMirror(): void {
  mirrorChain = mirrorChain.then(mirror).catch((e) => logError(e, 'backup: mirror'))
}

/** ينتظر اكتمال النسخ الجاري إلى المجلد الإضافي (لا يرمي أبداً) */
export function mirrorSettled(): Promise<void> {
  return mirrorChain
}

/**
 * يستكمل ما ينقص المجلد الإضافي دون نسخة جديدة (فلاشة أُعيد وصلها بعد غياب).
 * يُستدعى دورياً؛ لا يعمل إن جرت محاولة خلال minGapMs.
 */
export function syncSecondFolder(minGapMs = 0): Promise<void> {
  if (backupDir2() && Date.now() - lastMirrorMs >= minGapMs) scheduleMirror()
  return mirrorChain
}

// ---------------------------------------------------------------- الاحتفاظ بالنسخ
/**
 * إضافةً إلى آخر N نسخة (الإعدادات): لكل يوم من آخر 30 يوماً فيها نسخ أحدثُ نسخة وأكبرُ نسخة،
 * وأحدث نسخة لكل شهر من آخر 12 شهراً فيها نسخ.
 */
export const BACKUP_POLICY = { days: 30, months: 12, minBytes: 1024 }

export interface BackupEntry {
  name: string
  /** وقت النسخة (من اسمها، أو من تاريخ الملف إن لم يحمل الاسم وقتاً) */
  time: number
  size: number
  /** تاريخ الملف: آخر ما يُحتكم إليه في ترتيب نسخ تحمل الوقت نفسه */
  mtime?: number
}

/** وقت النسخة من اسمها backup_YYYYMMDD_HHMMSS (ثابت حتى لو نُسخ الملف فتغيّر تاريخه) */
export function backupTime(name: string, mtimeMs: number): number {
  const m = /^backup_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(name)
  if (!m) return mtimeMs
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
  return Number.isFinite(t) ? t : mtimeMs
}

/** رقم النسخة ضمن الثانية الواحدة: backup_..._3.enc ← 3 (الاسم بلا لاحقة = 1) */
function backupSerial(name: string): number {
  const m = /^backup_\d{8}_\d{6}(?:_(\d+))?\.enc$/.exec(name)
  return m ? Number(m[1] || 1) : 0
}

/** ترتيب النسخ من الأحدث إلى الأقدم: وقت الاسم، ثم رقمها ضمن الثانية، ثم تاريخ الملف */
export function newestBackupFirst(a: BackupEntry, b: BackupEntry): number {
  return b.time - a.time || backupSerial(b.name) - backupSerial(a.name) || (b.mtime ?? 0) - (a.mtime ?? 0) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)
}

/** اسم النسخة التالية (بوقت أخذ لقطتها). نسختان في الثانية نفسها: الثانية تأخذ رقماً أعلى من كل ما في المجلد لتلك الثانية */
async function nextBackupName(dir: string, at: Date): Promise<string> {
  const base = `backup_${stamp(at)}`
  let top = 0
  try {
    for (const f of await fs.promises.readdir(dir)) if (f.startsWith(base)) top = Math.max(top, backupSerial(f.replace(/\.part$/, '')))
  } catch {
    /* المجلد أُنشئ للتو */
  }
  return top ? `${base}_${top + 1}.enc` : `${base}.enc`
}

/**
 * النسخ التي تُحذف. يبقى:
 *  - أحدث keepRecent نسخة؛
 *  - لكل يوم من آخر 30 يوماً فيها نسخ: أحدث نسخة وأكبر نسخة (إن استُبدلت القاعدة بقاعدة فارغة في اليوم
 *    نفسه لا تُزيح النسخ الصغيرة النسخةَ التي فيها البيانات)؛
 *  - أحدث نسخة لكل شهر من آخر 12 شهراً فيها نسخ؛
 *  - أحدث نسخة حجمها ضعف النسخة الأخيرة على الأقل (آخر نسخة من البيانات الكاملة بعد بدء قاعدة جديدة).
 * الملفات الأصغر من أن تكون نسخة (مبتورة من إصدار قديم) لا تُحسب ولا تُحذف.
 */
export function backupsToRemove<T extends BackupEntry>(items: T[], keepRecent: number, p = BACKUP_POLICY): T[] {
  const real = items.filter((f) => f.size >= p.minBytes).sort(newestBackupFirst)
  const keep = new Set<T>(real.slice(0, Math.max(1, keepRecent)))
  const days: string[] = []
  const months: string[] = []
  const largest = new Map<string, T>()
  for (const f of real) {
    const d = new Date(f.time)
    const month = `${d.getFullYear()}-${d.getMonth()}`
    const day = `${month}-${d.getDate()}`
    if (!days.includes(day) && days.length < p.days) {
      days.push(day)
      keep.add(f) // أحدث نسخة في اليوم
    }
    if (days.includes(day)) {
      const big = largest.get(day)
      if (!big || f.size > big.size) largest.set(day, f)
    }
    if (!months.includes(month) && months.length < p.months) {
      months.push(month)
      keep.add(f)
    }
  }
  for (const f of largest.values()) keep.add(f)
  const newest = real[0]
  if (newest) {
    const muchBigger = (f: T): boolean => f.size >= newest.size * 2
    if (![...keep].some(muchBigger)) {
      const g = real.find(muchBigger)
      if (g) keep.add(g)
    }
  }
  return real.filter((f) => !keep.has(f))
}

async function prune(dir: string, keep: number, protect: string): Promise<void> {
  const names = await fs.promises.readdir(dir)
  // بقايا نسخ لم تكتمل (انقطاع أثناء الكتابة)
  for (const f of names) {
    if (/^backup_.*\.enc\.part$/.test(f) && path.join(dir, f) !== protect + '.part') await fs.promises.unlink(path.join(dir, f)).catch(() => undefined)
  }
  const entries: BackupEntry[] = []
  for (const name of names) {
    if (!/^backup_.*\.enc$/.test(name)) continue
    try {
      const info = await fs.promises.stat(path.join(dir, name))
      if (info.isFile()) entries.push({ name, time: backupTime(name, info.mtimeMs), size: info.size, mtime: info.mtimeMs })
    } catch {
      /* حُذف أثناء القراءة */
    }
  }
  for (const f of backupsToRemove(entries, keep)) {
    const p = path.join(dir, f.name)
    if (p !== protect) await fs.promises.unlink(p).catch(() => undefined)
  }
}

// ---------------------------------------------------------------- قبل العمليات الخطرة
let lastSafetyMs = 0

/**
 * قبل عملية حذف كبيرة: نسخة من الحالة الحالية (مرة في الدقيقة على الأكثر). لا تمنع العملية إن فشلت.
 * تُستدعى من داخل طابور القاعدة.
 */
export async function safetyBackup(): Promise<void> {
  if (Date.now() - lastSafetyMs < 60_000) return
  lastSafetyMs = Date.now()
  try {
    await createBackup()
  } catch (e) {
    logError(e, 'safety backup')
  }
}

// ---------------------------------------------------------------- القراءة والاسترجاع
async function listDir(dir: string): Promise<BackupFile[]> {
  let names: string[]
  try {
    names = await fs.promises.readdir(dir)
  } catch {
    return []
  }
  const out: BackupFile[] = []
  for (const f of names) {
    if (!/\.(enc|db)$/i.test(f) || f.startsWith('.') || f.startsWith('~$')) continue
    const p = path.join(dir, f)
    try {
      const info = await fs.promises.stat(p)
      if (info.isFile()) out.push({ name: f, path: p, size: info.size, mtime: info.mtime.toISOString() })
    } catch {
      /* ملف حُذف أثناء القراءة */
    }
  }
  return out.sort((a, b) => b.mtime.localeCompare(a.mtime))
}

/** النسخ المعروضة للاسترجاع: المجلد الأساسي، وإن كان فارغاً فالمجلد الإضافي */
export async function listBackups(): Promise<BackupFile[]> {
  const main = await listDir(backupDir())
  if (main.length) return main
  const d2 = backupDir2()
  return d2 ? listDir(d2) : []
}

/** كل النسخ في المجلدين معاً (للبحث عن أحدث حالة سليمة عند تلف القاعدة: نسخة تالفة في أحدهما قد تكون سليمة في الآخر) */
export async function listAllBackups(): Promise<BackupFile[]> {
  return (await Promise.all(backupFolders().map(listDir))).flat()
}

/** يقرأ ملف نسخة (.enc مشفّر أو .db عادي) ويعيد محتوى قاعدة SQLite */
export async function readBackupFile(file: string): Promise<Buffer> {
  const buf = await fs.promises.readFile(file)
  if (await isValidSqlite(buf)) return buf
  // مفتاح هذا الجهاز، ثم المفاتيح المحفوظة بجانب الملف (نسخة آتية من جهاز آخر)، ثم مفتاح النظام القديم
  const keys = [...new Set([getKey(), ...(await keysIn(path.dirname(file))), LEGACY_KEY])]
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

/** حالة النسخ الاحتياطي للعرض والتنبيه */
export async function backupStatus(): Promise<BackupStatus> {
  const s = st()
  const dir = backupDir()
  const dir2 = backupDir2()
  let count = 0
  try {
    count = (await fs.promises.readdir(dir)).filter((f) => /^backup_.*\.enc$/.test(f)).length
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
