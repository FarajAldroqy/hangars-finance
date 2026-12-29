import fs from 'fs'
import path from 'path'
import initSqlJs, { Database, SqlValue, Statement } from 'sql.js'
import bcrypt from 'bcryptjs'

type Params = SqlValue[] | Record<string, SqlValue>
type SqlJs = Awaited<ReturnType<typeof initSqlJs>>

let SQL: SqlJs | null = null
let db: Database | null = null
let dbPath = ''
let txDepth = 0
let txWrote = false

// ---- حالة الحفظ على القرص
/** توجد تغييرات في الذاكرة لم تُكتب على القرص بعد */
let dirty = false
/** عدّاد يزيد مع كل تعديل ناجح على البيانات (لمعرفة هل غيّر طلبٌ ما شيئاً) */
let writes = 0
/** رقم تسلسلي لكل لقطة؛ يمنع لقطة أقدم من استبدال لقطة أحدث */
let snapSeq = 0
let committedSeq = 0
let flushTail: Promise<void> = Promise.resolve()
/** لقطة يكتبها حفظٌ غير متزامن الآن ولم تصبح دائمة بعد (يستكملها الحفظ الطارئ إن لزم) */
let inFlight: Uint8Array | null = null
const stmtCache = new Map<string, Statement>()
let warn: (err: unknown, context: string) => void = () => undefined

/** يحدد أين تُسجَّل تحذيرات طبقة البيانات (error.log في التطبيق) */
export function setDbLogger(fn: (err: unknown, context: string) => void): void {
  warn = fn
}

export const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS regions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  rent_amount REAL NOT NULL CHECK(rent_amount >= 0),
  region_id INTEGER NOT NULL REFERENCES regions(id) ON DELETE CASCADE,
  UNIQUE (code, region_id)
);

CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  store_id INTEGER UNIQUE REFERENCES stores(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'صاحب عقد',
  created_at TEXT NOT NULL,            -- تاريخ بداية العقد YYYY-MM-DD
  registered_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_number TEXT NOT NULL UNIQUE, -- YYYY/MM/NNNN
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  total_amount REAL NOT NULL DEFAULT 0,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  tenant_id INTEGER REFERENCES tenants(id) ON DELETE SET NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  amount REAL NOT NULL CHECK(amount >= 0),
  penalty REAL NOT NULL DEFAULT 0,
  note TEXT,
  receipt_number TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (store_id, tenant_id, year, month)
);
CREATE INDEX IF NOT EXISTS idx_payments_store ON payments(store_id, year, month);
CREATE INDEX IF NOT EXISTS idx_payments_receipt ON payments(receipt_number);
CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at);

CREATE TABLE IF NOT EXISTS incomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount REAL NOT NULL,
  reason TEXT NOT NULL,
  payment_id INTEGER REFERENCES payments(id) ON DELETE CASCADE,
  daily_id INTEGER REFERENCES daily_transactions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amount REAL NOT NULL,
  reason TEXT NOT NULL,
  salary_id INTEGER REFERENCES employee_salaries(id) ON DELETE CASCADE,
  daily_id INTEGER REFERENCES daily_transactions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  salary REAL NOT NULL DEFAULT 0 CHECK(salary >= 0),
  role TEXT NOT NULL CHECK (role IN ('admin','supervisor','staff','auditor')),
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS employee_salaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
  amount REAL NOT NULL CHECK(amount >= 0),
  source TEXT NOT NULL DEFAULT 'الخزينة',
  paid_at TEXT NOT NULL,
  UNIQUE(employee_id, year, month)
);

CREATE TABLE IF NOT EXISTS login_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  status TEXT NOT NULL,
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,                  -- YYYY-MM-DD
  region_id INTEGER REFERENCES regions(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK(type IN ('income','expense')),
  amount REAL NOT NULL CHECK(amount > 0),
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_transactions(date);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`

/**
 * فهارس الأداء — تُنشأ تلقائياً عند أول تشغيل بعد التحديث.
 * بدونها كان حذف دفعة/مستأجر/متجر يمسح جدول الخزينة كاملاً لكل صف محذوف
 * (فحص المفاتيح الأجنبية)، فيتجمّد البرنامج كلما كبرت البيانات.
 * الفهارس الجزئية (WHERE ... IS NOT NULL) تُبقي حجم القاعدة صغيراً.
 */
const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_stores_region ON stores(region_id)',
  'CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payments(tenant_id)',
  'CREATE INDEX IF NOT EXISTS idx_payments_period ON payments(year, month)',
  'CREATE INDEX IF NOT EXISTS idx_receipts_store ON receipts(store_id)',
  'CREATE INDEX IF NOT EXISTS idx_receipts_tenant ON receipts(tenant_id)',
  'CREATE INDEX IF NOT EXISTS idx_incomes_payment ON incomes(payment_id) WHERE payment_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_incomes_daily ON incomes(daily_id) WHERE daily_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_incomes_created ON incomes(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_expenses_salary ON expenses(salary_id) WHERE salary_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_expenses_daily ON expenses(daily_id) WHERE daily_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_expenses_created ON expenses(created_at)'
]

export function nowStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function today(d = new Date()): string {
  return nowStamp(d).slice(0, 10)
}

function locateWasm(): string {
  // يعمل في وضع التطوير وداخل الحزمة (asar)
  return require.resolve('sql.js/dist/sql-wasm.wasm')
}

async function initSql(): Promise<SqlJs> {
  if (!SQL) SQL = await initSqlJs({ wasmBinary: fs.readFileSync(locateWasm()) })
  return SQL
}

// ---------------------------------------------------------------- ملفات القرص
// بروتوكول الحفظ (آمن عند انقطاع الكهرباء وعند قفل برامج الحماية للملفات على ويندوز):
//   1) تُكتب اللقطة كاملة في rental.db.tmp ثم fsync
//   2) تُسمّى rental.db.new  ← من هذه اللحظة اللقطة دائمة (أي ملف .new هو لقطة مكتملة)
//   3) تستبدل rental.db      ← إن تعذّر مؤقتاً تُستكمل في الحفظ التالي أو عند التشغيل القادم
const NEW = '.new'
const TMP = '.tmp'
const TMP_SYNC = '.tmp-sync'
const RUNNING = '.running'
const RETRY_DELAYS = [15, 30, 60, 120, 250, 500, 1000, 1000, 1000]
const RETRY_DELAYS_SYNC = [10, 20, 40, 80, 160, 320, 400]
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EEXIST'])

const isBusy = (e: unknown): boolean => BUSY_CODES.has((e as NodeJS.ErrnoException)?.code || '')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** يعيد المحاولة عند الأخطاء العابرة (ملف مقفول من برنامج الحماية/الفهرسة) */
async function retry<T>(fn: () => T | Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (e) {
      if (!isBusy(e) || i >= RETRY_DELAYS.length) throw e
      await sleep(RETRY_DELAYS[i])
    }
  }
}

function retrySync<T>(fn: () => T): T {
  for (let i = 0; ; i++) {
    try {
      return fn()
    } catch (e) {
      if (!isBusy(e) || i >= RETRY_DELAYS_SYNC.length) throw e
      sleepSync(RETRY_DELAYS_SYNC[i])
    }
  }
}

function rmQuiet(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* ignore */
  }
}

const WIN = process.platform === 'win32'

/**
 * يثبّت إعادة التسمية على القرص (أفضل جهد): دون ذلك قد يتراجع نظام الملفات عن إعادة تسمية حديثة
 * عند انقطاع الكهرباء فتضيع آخر عملية. على ويندوز لا يمكن فتح المجلد، فيُثبَّت الملف نفسه
 * (يُلزم NTFS بكتابة سجلّه)؛ على الأنظمة الأخرى يُثبَّت المجلد.
 */
async function syncRename(target: string): Promise<void> {
  try {
    const fh = await fs.promises.open(WIN ? target : path.dirname(target), WIN ? 'r+' : 'r')
    try {
      await fh.sync()
    } finally {
      await fh.close()
    }
  } catch {
    /* أفضل جهد */
  }
}

function syncRenameSync(target: string): void {
  try {
    const fd = fs.openSync(WIN ? target : path.dirname(target), WIN ? 'r+' : 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    /* أفضل جهد */
  }
}

/** فحص سريع لترويسة SQLite وحجم الملف (يكشف الملفات المبتورة) */
export function looksLikeSqlite(buf: Uint8Array): boolean {
  if (buf.length < 512) return false
  const magic = 'SQLite format 3\u0000'
  for (let i = 0; i < 16; i++) if (buf[i] !== magic.charCodeAt(i)) return false
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  let pageSize = b.readUInt16BE(16)
  if (pageSize === 1) pageSize = 65536
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) return false
  const pages = b.readUInt32BE(28)
  // نفس قاعدة SQLite: عدد الصفحات في الترويسة يُعتمد إذا تطابق عدّادا التغيير،
  // وملف أقصر مما تذكره الترويسة = ملف مبتور (انقطاع أثناء كتابة قديمة غير ذرّية)
  if (pages > 0 && b.readUInt32BE(24) === b.readUInt32BE(92)) return pages * pageSize <= buf.length
  return buf.length >= pageSize
}

// ---------------------------------------------------------------- نسخ الأمان المحلية
// قبل أن تستبدل لقطةٌ جديدة الملفَ الرئيسي يُحتفظ بالملف السابق (رابط ثابت: بلا نسخ ولا زمن يُذكر)
// داخل مجلد snapshots بجانب القاعدة. هذه الملفات لا يُكتب فيها بعد إنشائها أبداً، فلا يطالها
// انقطاع الكهرباء أثناء حفظ لاحق. إن تلف الملف الرئيسي (قرص لم يُثبّت آخر كتابة قبل انقطاع التيار)
// يُعرض عند التشغيل استرجاع أحدث نسخة سليمة منها، فلا يُفقد إلا ما كُتب بعدها.
const SNAP_DIR = 'snapshots'

/** ما يبقى من نسخ الأمان: آخر حالتين متتاليتين + حالات متباعدة + آخر حالة من كل يوم سابق */
export const SNAPSHOT_POLICY = { last: 2, spaced: 4, spacingMs: 5 * 60_000, days: 2 }

export interface SafetySnapshot {
  path: string
  name: string
  /** رقم تسلسلي متزايد (الترتيب به لا بالساعة، فلا يختل إن تغيّر تاريخ الجهاز) */
  seq: number
  /** وقت حفظ هذه الحالة */
  time: Date
}

function snapBase(file: string): string {
  return path.basename(file).replace(/\.db$/i, '')
}

export function snapshotDir(file: string): string {
  return path.join(path.dirname(file), SNAP_DIR)
}

function stampOf(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** نسخ الأمان المحلية لهذه القاعدة، الأحدث أولاً */
export function listSafetySnapshots(file: string): SafetySnapshot[] {
  const dir = snapshotDir(file)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const prefix = `${snapBase(file)}-`
  const out: SafetySnapshot[] = []
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const m = /^(\d{8})-(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.db$/.exec(name.slice(prefix.length))
    if (!m) continue
    out.push({
      path: path.join(dir, name),
      name,
      seq: Number(m[1]),
      time: new Date(+m[2], +m[3] - 1, +m[4], +m[5], +m[6], +m[7])
    })
  }
  return out.sort((a, b) => b.seq - a.seq)
}

/** يحدد نسخ الأمان التي تبقى (الباقي يُحذف) */
export function planSnapshots<T extends { seq: number; time: Date }>(items: T[], p = SNAPSHOT_POLICY): Set<T> {
  const desc = [...items].sort((a, b) => b.seq - a.seq)
  const keep = new Set<T>(desc.slice(0, p.last))
  // سلسلة متباعدة تُبنى من الأقدم إلى الأحدث، فلا تتبدّل اختياراتها كلما أُضيفت نسخة جديدة
  const chain: T[] = []
  for (let i = desc.length - 1; i >= 0; i--) {
    const prev = chain[chain.length - 1]
    const gap = prev ? desc[i].time.getTime() - prev.time.getTime() : Infinity
    if (gap >= p.spacingMs || gap < 0) chain.push(desc[i])
  }
  for (const g of chain.slice(-p.spaced)) keep.add(g)
  const days: string[] = []
  for (const g of desc) {
    const day = stampOf(g.time).slice(0, 8)
    if (days.includes(day)) continue
    days.push(day)
    if (days.length > 1) keep.add(g) // آخر حالة من يوم سابق
    if (days.length > p.days) break
  }
  return keep
}

let snapLinkBroken = false
let snapLastAt = 0
let snapLastKey = ''
let snapWarned = false

// الرابط الثابت يشارك الملفَّ حجمه وتاريخه، والنسخ الكامل يُعطى التاريخ نفسه؛ فالتطابق فيهما يعني الحالة نفسها
// (لا يُعتمد على رقم الملف ino: على ويندوز قد يتجاوز دقة الأعداد فتتساوى أرقام ملفين مختلفين).
// التاريخ يُقارَن مقرَّباً إلى المللي ثانية (mtime): ضبط تاريخ ملف (utimes) قد ينقصه جزءاً من المللي ثانية،
// فلو قورن بعد حذف الكسور لاختلف تاريخ النسخة الكاملة عن تاريخ أصلها في نصف الحالات.
const sameFile = (a: fs.Stats, b: fs.Stats): boolean => a.size === b.size && a.mtime.getTime() === b.mtime.getTime()

interface SnapshotJob {
  st: fs.Stats
  key: string
  existing: SafetySnapshot[]
  dir: string
  name: string
  target: string
  seq: number
}

/** هل يحتاج الملف الرئيسي الحالي إلى نسخة أمان؟ null: لا ملف بعد، أو محفوظ من قبل */
function snapshotJob(file: string): SnapshotJob | null {
  let st: fs.Stats
  try {
    st = fs.statSync(file)
  } catch {
    return null // لا ملف رئيسي بعد (أول حفظ لقاعدة جديدة)
  }
  if (st.size < 512) return null
  const key = `${st.size}:${st.mtimeMs}`
  if (key === snapLastKey) return null
  const existing = listSafetySnapshots(file)
  const newest = existing[0]
  if (newest) {
    try {
      if (sameFile(fs.statSync(newest.path), st)) {
        snapLastKey = key
        return null
      }
    } catch {
      /* حُذفت للتو */
    }
  }
  const dir = snapshotDir(file)
  const seq = (newest ? newest.seq : 0) + 1
  const name = `${snapBase(file)}-${String(seq).padStart(8, '0')}-${stampOf(st.mtime)}.db`
  return { st, key, existing, dir, name, target: path.join(dir, name), seq }
}

/** بعد إنشاء النسخة: يُحذف ما لا تُبقيه سياسة الاحتفاظ */
function snapshotKept(job: SnapshotJob, now: number): void {
  snapLastKey = job.key
  snapLastAt = now
  const all = [{ path: job.target, name: job.name, seq: job.seq, time: job.st.mtime }, ...job.existing]
  const keep = planSnapshots(all)
  for (const g of all) if (!keep.has(g)) rmQuiet(g.path)
  for (const f of fs.readdirSync(job.dir)) if (f.endsWith('.db.part') && path.join(job.dir, f) !== `${job.target}.part`) rmQuiet(path.join(job.dir, f))
}

/**
 * يحتفظ بالملف الرئيسي الحالي كنسخة أمان قبل استبداله. لا يرمي أبداً ولا يؤخّر الحفظ.
 * يُستدعى قبل كل استبدال للملف الرئيسي (حفظ عادي، حفظ طوارئ، إكمال لقطة معلّقة عند الفتح)
 * فلا تنقطع السلسلة: الحالة السابقة مباشرةً موجودة دائماً.
 */
async function keepSafetySnapshot(file: string): Promise<void> {
  try {
    const job = snapshotJob(file)
    if (!job) return
    const now = Date.now()
    // دون روابط ثابتة (قرص FAT/exFAT) النسخة نسخٌ كامل: يُكتفى بواحدة كل بضع دقائق
    if (snapLinkBroken && snapLastAt && now >= snapLastAt && now - snapLastAt < SNAPSHOT_POLICY.spacingMs) return
    fs.mkdirSync(job.dir, { recursive: true })
    if (!snapLinkBroken) {
      try {
        fs.linkSync(file, job.target)
      } catch {
        snapLinkBroken = true
      }
    }
    if (snapLinkBroken) {
      const part = `${job.target}.part`
      await fs.promises.copyFile(file, part)
      const fh = await fs.promises.open(part, 'r+')
      try {
        await fh.sync()
        await fh.utimes(job.st.atime, job.st.mtime)
      } finally {
        await fh.close()
      }
      fs.renameSync(part, job.target)
    }
    snapshotKept(job, now)
  } catch (e) {
    if (!snapWarned) {
      snapWarned = true
      warn(e, 'db: safety snapshot')
    }
  }
}

/** صيغة متزامنة لمسار الطوارئ: رابط ثابت فقط (لا نسخ كامل يؤخّر حفظ الطوارئ). لا ترمي */
function keepSafetySnapshotSync(file: string): void {
  try {
    if (snapLinkBroken) return
    const job = snapshotJob(file)
    if (!job) return
    fs.mkdirSync(job.dir, { recursive: true })
    fs.linkSync(file, job.target)
    snapshotKept(job, Date.now())
  } catch {
    /* حفظ الطوارئ لا يتوقف على نسخة الأمان */
  }
}

/** يحذف نسخ الأمان الأقدم ويُبقي أحدث count (لتحرير مساحة عند امتلاء القرص) */
function trimSafetySnapshots(file: string, count: number): number {
  let removed = 0
  for (const g of listSafetySnapshots(file).slice(count)) {
    try {
      fs.rmSync(g.path, { force: true })
      removed++
    } catch {
      /* ignore */
    }
  }
  return removed
}

function readIfExists(file: string): Buffer | null {
  if (!fs.existsSync(file)) return null
  return retrySync(() => fs.readFileSync(file))
}

/** يقرأ آخر حالة دائمة للقاعدة أثناء التشغيل (للتراجع عن عملية تعذّر حفظها) */
function readDurable(file: string): Buffer | null {
  const pending = file + NEW
  let fromPending: Buffer | null = null
  if (fs.existsSync(pending)) {
    try {
      const buf = retrySync(() => fs.readFileSync(pending))
      if (looksLikeSqlite(buf)) {
        fromPending = buf
        keepSafetySnapshotSync(file)
        try {
          retrySync(() => fs.renameSync(pending, file))
        } catch (e) {
          warn(e, 'db: promote pending snapshot')
        }
      } else {
        warn(new Error(`لقطة معلّقة غير صالحة: ${pending}`), 'db: recover')
        try {
          fs.renameSync(pending, `${pending}.bad`)
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      warn(e, 'db: recover')
    }
  }
  rmQuiet(file + TMP)
  rmQuiet(file + TMP_SYNC)
  if (fromPending) return fromPending
  return fs.existsSync(file) ? retrySync(() => fs.readFileSync(file)) : null
}

/** يكتب لقطة كاملة ذرّياً دون حجب العملية الرئيسية */
async function writeSnapshot(file: string, data: Uint8Array, seq: number): Promise<void> {
  const tmp = file + TMP
  const fh = await retry(() => fs.promises.open(tmp, 'w'))
  try {
    await fh.writeFile(data)
    await fh.sync()
  } finally {
    await fh.close()
  }
  const pending = file + NEW
  // 2) tmp → .new
  for (let i = 0; ; i++) {
    if (seq < committedSeq) {
      rmQuiet(tmp) // حُفظت لقطة أحدث أثناء الكتابة
      return
    }
    try {
      fs.renameSync(tmp, pending)
      break
    } catch (e) {
      if (!isBusy(e) || i >= RETRY_DELAYS.length) throw e
      await sleep(RETRY_DELAYS[i])
    }
  }
  committedSeq = seq
  await syncRename(pending)
  // قبل الاستبدال: الملف الرئيسي الحالي يبقى نسخة أمان محلية
  await keepSafetySnapshot(file)
  // 3) .new → الملف الرئيسي (فشلها ليس خطأً: اللقطة دائمة وستُستكمل لاحقاً)
  for (let i = 0; ; i++) {
    if (seq < committedSeq) return
    try {
      fs.renameSync(pending, file)
      return
    } catch (e) {
      if (!isBusy(e) || i >= RETRY_DELAYS.length) {
        warn(e, 'db: promote snapshot (will retry on next save)')
        return
      }
      await sleep(RETRY_DELAYS[i])
    }
  }
}

function writeSnapshotSync(file: string, data: Uint8Array, seq: number): void {
  const tmp = file + TMP_SYNC
  const fd = retrySync(() => fs.openSync(tmp, 'w'))
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  retrySync(() => fs.renameSync(tmp, file + NEW))
  committedSeq = seq
  // حفظ عادي سابق تعذّر إكماله قد يكون ترك ملفه المؤقت: صار أقدم من هذه اللقطة فلا يبقى على القرص
  rmQuiet(file + TMP)
  syncRenameSync(file + NEW)
  keepSafetySnapshotSync(file)
  try {
    retrySync(() => fs.renameSync(file + NEW, file))
  } catch (e) {
    warn(e, 'db: promote snapshot (sync)')
  }
}

// ---------------------------------------------------------------- فتح وإغلاق
function applyPragmas(d: Database): void {
  // export() في sql.js يعيد فتح الاتصال فتُفقد هذه الإعدادات — تُطبَّق بعد كل تصدير
  d.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = MEMORY; PRAGMA temp_store = MEMORY;')
}

function pragmaNumber(d: Database, name: string): number {
  return Number(d.exec(`PRAGMA ${name}`)[0].values[0][0])
}

/** يجهّز القاعدة (المخطط + الفهارس + حساب المدير). يعيد true إن تغيّر شيء يستوجب الحفظ */
function prepareDb(d: Database): boolean {
  const before = pragmaNumber(d, 'schema_version') // يرمي إن لم يكن الملف قاعدة SQLite
  d.exec(SCHEMA)
  for (const sql of INDEXES) {
    try {
      d.exec(sql)
    } catch (e) {
      warn(e, 'db: index')
    }
  }
  applyPragmas(d)
  const seeded = seedAdmin(d)
  return seeded || pragmaNumber(d, 'schema_version') !== before
}

function seedAdmin(d: Database): boolean {
  const n = Number(d.exec('SELECT COUNT(*) FROM employees')[0].values[0][0])
  if (n) return false
  d.run(`INSERT INTO employees (username, password_hash, full_name, role, is_active) VALUES (?,?,?,?,1)`, [
    'admin',
    bcrypt.hashSync('admin123', 10),
    'مدير النظام',
    'admin'
  ])
  return true
}

function clearStmtCache(): void {
  for (const s of stmtCache.values()) {
    try {
      s.free()
    } catch {
      /* ignore */
    }
  }
  stmtCache.clear()
}

function closeHandle(): void {
  clearStmtCache()
  if (db) {
    try {
      db.close()
    } catch (e) {
      warn(e, 'db: close')
    }
    db = null
  }
  txDepth = 0
  txWrote = false
}

/** ينتظر انتهاء أي حفظ جارٍ (دون رمي أخطائه) */
async function flushIdle(): Promise<void> {
  await flushTail
}

export class DatabaseCorruptError extends Error {}
/** ملف القاعدة غير موجود مع أن هناك ما يدل على بيانات سابقة (لا نبدأ بقاعدة فارغة بصمت) */
export class DatabaseMissingError extends DatabaseCorruptError {}

export interface OpenReport {
  /** أُنشئت قاعدة جديدة فارغة */
  created: boolean
  /** الجلسة السابقة لم تُغلق بشكل نظيف (انقطاع كهرباء أو إنهاء مفاجئ) */
  unclean: boolean
  /** لقطة آخر حفظ لم تكتمل على القرص: تُركت جانباً وفُتحت الحالة السليمة السابقة لها */
  discardedPending: boolean
  /** الفهارس لم تطابق الجداول فأُعيد بناؤها */
  reindexed: boolean
}

const firstCell = (d: Database, sql: string): string => String(d.exec(sql)[0]?.values[0]?.[0] ?? '')
const errText = (e: unknown): string => (e as Error)?.message || String(e)

/** فحص بنية الملف صفحةً صفحة (أجزاء من الثانية حتى مع قاعدة كبيرة). يرمي عند أي تلف */
function structuralCheck(d: Database): void {
  pragmaNumber(d, 'schema_version') // يرمي إن لم يكن الملف قاعدة SQLite
  const verdict = firstCell(d, 'PRAGMA quick_check(1)')
  if (verdict !== 'ok') throw new Error(`فحص السلامة: ${verdict || 'بلا نتيجة'}`)
}

/**
 * يتأكد أن الفهارس تطابق الجداول (كتابة ضائعة في صفحة فهرس تجعل الاستعلامات تُسقط صفوفاً بصمت).
 * الجداول هي المرجع: عند عدم التطابق يُعاد بناء الفهارس. لا يمنع الفتح أبداً.
 */
function healIndexes(d: Database): boolean {
  try {
    const verdict = firstCell(d, 'PRAGMA integrity_check(1)')
    if (verdict === 'ok') return false
    warn(new Error(`الفهارس لا تطابق الجداول (${verdict}) — يُعاد بناؤها`), 'db: open')
    d.exec('REINDEX')
    const after = firstCell(d, 'PRAGMA integrity_check(1)')
    if (after !== 'ok') warn(new Error(`بعد إعادة بناء الفهارس: ${after}`), 'db: open')
    return true
  } catch (e) {
    warn(e, 'db: reindex')
    return false
  }
}

/**
 * يفتح محتوى ملف قاعدة بعد فحصه ويجهّزه. يرمي عند أي تلف دون أن يمسّ القاعدة المفتوحة حالياً.
 * requireApp: يجب أن يحوي جداول هذا البرنامج (شرط على كل لقطة قبل أن تأخذ مكان الملف الرئيسي).
 */
function openChecked(sql: SqlJs, bytes: Uint8Array, requireApp = false): { d: Database; changed: boolean; reindexed: boolean } {
  if (!looksLikeSqlite(bytes)) throw new Error('الملف فارغ أو مبتور أو ليس قاعدة بيانات')
  const d = new sql.Database(bytes)
  try {
    structuralCheck(d)
    if (requireApp && !hasAppTables(d)) throw new Error(NOT_APP_DB)
    const changed = prepareDb(d)
    const reindexed = healIndexes(d)
    return { d, changed: changed || reindexed, reindexed }
  } catch (e) {
    try {
      d.close()
    } catch {
      /* ignore */
    }
    throw e
  }
}

/** الجداول التي لا توجد إلا في قاعدة هذا البرنامج (تميّزها عن قاعدة النظام السابق وعن أي ملف SQLite آخر) */
const REQUIRED_TABLES = ['stores', 'payments', 'employees', 'daily_transactions']
const NOT_APP_DB = 'الملف ليس قاعدة بيانات هذا البرنامج'

function hasAppTables(d: Database): boolean {
  const names = REQUIRED_TABLES.map((n) => `'${n}'`).join(',')
  return Number(firstCell(d, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (${names})`)) === REQUIRED_TABLES.length
}

/**
 * يفحص محتوى ملف (نسخة أمان أو نسخة احتياطية) قبل اعتماده للاسترجاع:
 * بنية سليمة + جداول هذا البرنامج. يعيد وصف المشكلة أو null إن كان صالحاً.
 */
export async function checkDatabaseBytes(buf: Uint8Array): Promise<string | null> {
  if (!looksLikeSqlite(buf)) return 'الملف فارغ أو مبتور أو ليس قاعدة بيانات'
  const sql = await initSql()
  let t: Database | null = null
  try {
    t = new sql.Database(buf)
    structuralCheck(t)
    return hasAppTables(t) ? null : NOT_APP_DB
  } catch (e) {
    return errText(e)
  } finally {
    try {
      t?.close()
    } catch {
      /* ignore */
    }
  }
}

/** فحص بنية القاعدة المفتوحة (قبل كل نسخة احتياطية). يعيد وصف المشكلة أو null */
export function integrityProblem(): string | null {
  try {
    const verdict = firstCell(conn(), 'PRAGMA quick_check(1)')
    return verdict === 'ok' ? null : verdict || 'بلا نتيجة'
  } catch (e) {
    return errText(e)
  }
}

/**
 * ملفات تركها الإصدار السابق (1.0.x) بجانب القاعدة عند أول تشغيل بعد التحديث:
 *  - ‎.prev: الحالة السابقة للقاعدة ← تُنقل إلى مجلد نسخ الأمان فتدخل ضمن مرشّحي الاسترجاع.
 *  - ‎.tmp: في ذلك الإصدار كان الملف المؤقت يُثبَّت على القرص قبل إعادة تسميته، فإن بقي بعد انقطاع
 *    الكهرباء فهو أحدث حالة ← يُعامل كلقطة معلّقة (‎.new) ويُفحص كاملاً مثلها قبل اعتماده.
 * ملف ‎.tmp لهذا الإصدار كتابةٌ لم تكتمل ولا يوثق بها؛ يُميَّز بوجود علامة التشغيل ‎.running
 * التي لا يكتبها إلا هذا الإصدار. يعيد true إن وُجد ملف مؤقت من الإصدار السابق (جلسته لم تُغلق نظيفاً).
 * وإن أُعيد تثبيت الإصدار السابق ثم حُدّث البرنامج من جديد فلقطةٌ معلّقة بقيت قبل ذلك لا تُعتمد (انظر أدناه).
 */
function adoptLegacyFiles(file: string): boolean {
  const prev = `${file}.prev`
  const pending = file + NEW
  // ملف ‎.prev لا يكتبه إلا الإصدار السابق، وهذا الإصدار ينقله عند كل فتح. وجوده مع لقطة معلّقة يعني أن الإصدار
  // السابق أُعيد تثبيته وعمل على القاعدة بعد جلسةٍ لهذا الإصدار انقطعت: اللقطة أقدم مما كُتب بعدها، فلا تأخذ
  // مكان الملف الرئيسي. تُترك جانباً قبل نقل ‎.prev (الدليل الوحيد على ذلك)؛ وإن تعذّر إبعادها يُرمى الخطأ
  // فيتوقف الفتح دون تغيير شيء، بدل أن تحلّ محل بيانات أحدث.
  if (fs.existsSync(prev) && fs.existsSync(pending)) {
    retrySync(() => fs.renameSync(pending, `${pending}.stale`))
    warn(new Error(`لقطة معلّقة أقدم مما كتبه الإصدار السابق بعدها، تُركت جانباً: ${pending}.stale`), 'db: open')
  }
  try {
    const st = fs.statSync(prev)
    if (st.size >= 512) {
      const dir = snapshotDir(file)
      fs.mkdirSync(dir, { recursive: true })
      const newest = listSafetySnapshots(file)[0]
      const name = `${snapBase(file)}-${String((newest ? newest.seq : 0) + 1).padStart(8, '0')}-${stampOf(st.mtime)}.db`
      retrySync(() => fs.renameSync(prev, path.join(dir, name)))
    } else {
      rmQuiet(prev)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') warn(e, 'db: previous-version .prev file')
  }
  const tmp = file + TMP
  if (fs.existsSync(file + RUNNING) || fs.existsSync(pending) || !fs.existsSync(tmp)) return false
  // إن تعذّرت إعادة التسمية (ملف مقفول) يُرمى الخطأ فيتوقف الفتح دون حذف الملف: قد يكون أحدث حالة للبيانات
  retrySync(() => fs.renameSync(tmp, pending))
  return true
}

/**
 * يفتح القاعدة بعد فحص سلامتها. ترتيب المصادر: لقطة آخر حفظ (.new) إن كانت مكتملة وسليمة، ثم الملف الرئيسي.
 * لا يُستبدل الملف الرئيسي بلقطة لم تجتز الفحص، ولا تُنشأ قاعدة فارغة مكان ملف تالف.
 * create=false: غياب الملف يُعدّ خطأً (توجد بيانات سابقة) بدل البدء بقاعدة فارغة.
 */
export async function openDatabase(file: string, opts: { create?: boolean } = {}): Promise<OpenReport> {
  const sql = await initSql()
  // إن كانت هناك قاعدة مفتوحة بتغييرات غير محفوظة نحفظها قبل الاستبدال
  if (db && dirty) await flush()
  await flushIdle()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const report: OpenReport = { created: false, unclean: fs.existsSync(file + RUNNING), discardedPending: false, reindexed: false }
  if (report.unclean) warn(new Error('الجلسة السابقة لم تُغلق بشكل نظيف (انقطاع كهرباء أو إنهاء مفاجئ)'), 'db: open')

  snapLastKey = '' // ملف آخر (أو جلسة جديدة): لا يُفترض أن حالته محفوظة كنسخة أمان
  if (adoptLegacyFiles(file)) report.unclean = true
  let opened: { d: Database; changed: boolean; reindexed: boolean } | null = null
  // 1) لقطة آخر حفظ لم تُستبدل بها القاعدة بعد: تُفحص كاملة قبل أن تأخذ مكان الملف الرئيسي.
  //    قرص لم يُثبّت الكتابة قبل انقطاع التيار يترك ملفاً بترويسة صحيحة ومحتوى تالف؛ لو استُبدل به
  //    الملف الرئيسي دون فحص لضاعت الحالة السليمة الوحيدة.
  const pending = file + NEW
  const pendingBytes = readIfExists(pending)
  if (pendingBytes) {
    try {
      opened = openChecked(sql, pendingBytes, true)
      // الملف الرئيسي الذي ستحلّ اللقطة محله يبقى نسخة أمان (انقطع التيار قبل أن يُحتفظ به)
      await keepSafetySnapshot(file)
      try {
        retrySync(() => fs.renameSync(pending, file))
      } catch (e) {
        warn(e, 'db: promote pending snapshot')
      }
    } catch (e) {
      warn(new Error(`لقطة معلّقة غير صالحة (${errText(e)}): ${pending}`), 'db: recover')
      try {
        fs.renameSync(pending, `${pending}.bad`)
      } catch {
        /* ignore */
      }
      report.discardedPending = true
    }
  }
  rmQuiet(file + TMP)
  rmQuiet(file + TMP_SYNC)

  // 2) الملف الرئيسي
  if (!opened) {
    const bytes = readIfExists(file)
    if (bytes) {
      try {
        opened = openChecked(sql, bytes)
      } catch (e) {
        // ملف تالف أو فارغ أو مبتور: لا نعمل عليه ولا نبدأ بقاعدة فارغة بصمت (فتبدو البيانات كأنها اختفت)
        throw new DatabaseCorruptError(`ملف قاعدة البيانات تالف أو غير صالح (${errText(e)})`)
      }
    } else if (report.discardedPending) {
      throw new DatabaseCorruptError('ملف قاعدة البيانات مفقود ولقطة آخر حفظ غير مكتملة')
    } else if (opts.create === false) {
      throw new DatabaseMissingError('ملف قاعدة البيانات غير موجود')
    } else {
      const d = new sql.Database()
      try {
        prepareDb(d)
      } catch (e) {
        d.close()
        throw e
      }
      opened = { d, changed: true, reindexed: false }
      report.created = true
    }
  }

  closeHandle()
  db = opened.d
  dbPath = file
  dirty = opened.changed
  report.reindexed = opened.reindexed
  // علامة التشغيل تُكتب قبل أول حفظ: ملف ‎.tmp يبقى بعد انقطاعٍ أثناء هذا الحفظ كتابةٌ لم تكتمل، لا ملف من الإصدار السابق
  try {
    fs.writeFileSync(file + RUNNING, String(process.pid))
  } catch {
    /* ignore */
  }
  if (dirty) await flush()
  return report
}

/** حفظ ثم إغلاق (المسار العادي عند الخروج) */
export async function closeDatabase(): Promise<void> {
  if (!db) return
  const file = dbPath
  let failure: unknown = null
  try {
    await flush()
  } catch (e) {
    // محاولة أخيرة بالمسار المتزامن قبل إغلاق القاعدة (بعدها لا يبقى ما يُحفظ منه)
    try {
      flushSync()
    } catch {
      failure = e
    }
  }
  closeHandle()
  inFlight = null
  // علامة التشغيل لا تُزال إلا بعد إغلاق اكتمل حفظه ولم يترك ملفاً مؤقتاً: ملف ‎.tmp بلا علامة تشغيل
  // يُعامل عند التشغيل القادم كملف من الإصدار السابق (أحدث حالة)، فلا يصح أن يبقى منا ملف مؤقت أقدم من القاعدة
  if (failure) throw failure // لم يكتمل الحفظ: تبقى علامة التشغيل (جلسة لم تُغلق نظيفة)
  rmQuiet(file + TMP)
  rmQuiet(file + TMP_SYNC)
  if (!fs.existsSync(file + TMP)) rmQuiet(file + RUNNING)
}

export function getDbPath(): string {
  return dbPath
}

/** يتحقق أن الملف قاعدة SQLite صالحة */
export async function isValidSqlite(buf: Uint8Array): Promise<boolean> {
  if (!looksLikeSqlite(buf)) return false
  try {
    const sql = await initSql()
    const t = new sql.Database(buf)
    try {
      t.exec('PRAGMA schema_version;')
    } finally {
      t.close()
    }
    return true
  } catch {
    return false
  }
}

export function openTemp(buf: Uint8Array): Database {
  if (!SQL) throw new Error('SQL not initialised')
  return new SQL.Database(buf)
}

function conn(): Database {
  if (!db) throw new Error('قاعدة البيانات غير مفتوحة')
  return db
}

// ---------------------------------------------------------------- الحفظ
/** لقطة كاملة من القاعدة (في الذاكرة فقط — سريعة) */
function snapshot(): Uint8Array {
  const c = conn()
  if (txDepth > 0) throw new Error('لا يمكن حفظ القاعدة أثناء معاملة مفتوحة')
  clearStmtCache() // export() يحرّر كل العبارات المجهّزة
  const data = c.export()
  applyPragmas(c)
  return data
}

export function isDirty(): boolean {
  return dirty
}

/**
 * وقت كتابة الحالة الدائمة المطابقة لما في الذاكرة الآن (تاريخ ملفها بالمللي ثانية وكسورها كما يحفظه
 * نظام الملفات)، أو null إن كان في الذاكرة ما لم يصل القرص بعد. نسخة الأمان التي ستُحفظ لاحقاً من هذه الحالة
 * تحمل التاريخ نفسه بتمامه (رابط ثابت للملف نفسه)، فتُعرَّف به النسخة الاحتياطية المأخوذة الآن: أتحمل الحالة
 * نفسها أم أحدث منها أم أقدم.
 */
export function durableStateMs(): number | null {
  if (!db || !dbPath || dirty || inFlight) return null
  // لقطة معلّقة (تعذّر وضعها مكان الملف الرئيسي للتو) هي أحدث حالة دائمة
  for (const f of [dbPath + NEW, dbPath]) {
    try {
      return fs.statSync(f).mtimeMs
    } catch {
      /* التالي */
    }
  }
  return null
}

/** عدّاد التعديلات: يتغيّر كلما عُدّلت البيانات في الذاكرة */
export function writeVersion(): number {
  return writes
}

/**
 * حفظ دائم وذرّي للتغييرات دون حجب العملية الرئيسية.
 * طبقة IPC تنتظره قبل الرد على الواجهة، فلا تُعلَن عملية ناجحة قبل وصولها للقرص.
 */
export function flush(): Promise<void> {
  const run = flushTail.then(doFlush)
  flushTail = run.catch(() => undefined)
  return run
}

async function doFlush(): Promise<void> {
  if (!db || !dbPath || !dirty) return
  const data = snapshot()
  const seq = ++snapSeq
  dirty = false
  inFlight = data
  try {
    try {
      await writeSnapshot(dbPath, data, seq)
    } catch (e) {
      // القرص ممتلئ: نحرّر مساحة بحذف نسخ الأمان الأقدم (تبقى الأحدث) ونعيد المحاولة مرة واحدة
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOSPC' || committedSeq >= seq || !trimSafetySnapshots(dbPath, 1)) throw e
      warn(e, 'db: disk full — old safety snapshots removed, retrying')
      await writeSnapshot(dbPath, data, seq)
    }
  } catch (e) {
    // حُفظت اللقطة نفسها (أو أحدث) بالمسار المتزامن أثناء هذه الكتابة: لا شيء ضائع
    if (committedSeq >= seq) return
    dirty = true
    throw e
  } finally {
    if (inFlight === data) inFlight = null
  }
}

/**
 * حفظ متزامن — للطوارئ فقط (إنهاء جلسة ويندوز). يحجب العملية حتى تنتهي الكتابة.
 * إن كان حفظ عادي ما زال يكتب لقطته (لم تصبح دائمة بعد) تُكتب اللقطة نفسها فوراً.
 */
export function flushSync(): void {
  if (!db || !dbPath || txDepth > 0) return
  const data = dirty ? snapshot() : inFlight
  if (!data) return
  writeSnapshotSync(dbPath, data, ++snapSeq)
  dirty = false
}

/** يتراجع عن كل ما لم يُحفظ: يعيد تحميل القاعدة من آخر حالة دائمة على القرص */
export async function reloadFromDisk(): Promise<void> {
  const sql = await initSql()
  await flushIdle()
  const bytes = readDurable(dbPath)
  if (!bytes) throw new Error('لا توجد قاعدة بيانات محفوظة على القرص')
  const next = new sql.Database(bytes)
  let changed: boolean
  try {
    changed = prepareDb(next)
  } catch (e) {
    next.close()
    throw e
  }
  closeHandle()
  db = next
  dirty = changed
  writes++
}

/** يستبدل القاعدة الحالية بمحتوى آخر (استرجاع نسخة): يُكتب على القرص ذرّياً ثم يُفعَّل في الذاكرة */
export async function replaceDatabase(bytes: Uint8Array): Promise<void> {
  const sql = await initSql()
  if (!dbPath) throw new Error('قاعدة البيانات غير مفتوحة')
  await flushIdle()
  let next: Database
  let data: Uint8Array
  try {
    // تُفحص بنية النسخة كاملة قبل أن تأخذ مكان البيانات الحالية (نسخة أُخذت من قاعدة تالفة تُرفض هنا)
    next = openChecked(sql, bytes).d
  } catch (e) {
    throw new Error(`الملف ليس قاعدة بيانات صالحة (${errText(e)})`)
  }
  try {
    data = next.export()
    applyPragmas(next)
  } catch (e) {
    try {
      next.close()
    } catch {
      /* ignore */
    }
    throw new Error(`الملف ليس قاعدة بيانات صالحة (${errText(e)})`)
  }
  try {
    await writeSnapshot(dbPath, data, ++snapSeq)
  } catch (e) {
    next.close()
    throw e
  }
  closeHandle()
  db = next
  dirty = false
  writes++
}

/** محتوى القاعدة الحالي (للنسخ الاحتياطي) */
export function exportBuffer(): Buffer {
  const data = snapshot()
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

// ---------------------------------------------------------------- الاستعلامات
export function all<T = Record<string, unknown>>(sql: string, params: Params = []): T[] {
  const stmt = conn().prepare(sql)
  try {
    stmt.bind(params)
    const rows: T[] = []
    while (stmt.step()) rows.push(stmt.getAsObject() as T)
    return rows
  } finally {
    stmt.free()
  }
}

export function get<T = Record<string, unknown>>(sql: string, params: Params = []): T | undefined {
  const stmt = conn().prepare(sql)
  try {
    stmt.bind(params)
    return stmt.step() ? (stmt.getAsObject() as T) : undefined
  } finally {
    stmt.free()
  }
}

export function scalar<T = number>(sql: string, params: Params = []): T {
  const stmt = conn().prepare(sql)
  try {
    stmt.bind(params)
    return (stmt.step() ? stmt.get()[0] : null) as T
  } finally {
    stmt.free()
  }
}

function markDirty(): void {
  dirty = true
  writes++
}

/** عبارة مجهّزة تُعاد استخدامها (تسريع كبير للاستيراد والعمليات المتكررة) */
function cached(sql: string): Statement {
  let s = stmtCache.get(sql)
  if (!s) {
    if (stmtCache.size >= 64) clearStmtCache()
    s = conn().prepare(sql)
    stmtCache.set(sql, s)
  }
  return s
}

/** تنفيذ عبارة تعديل. الحفظ على القرص يتم لاحقاً عبر flush() (مرة واحدة لكل طلب) */
export function run(sql: string, params: Params = []): { lastId: number; changes: number } {
  const c = conn()
  const stmt = cached(sql)
  try {
    stmt.run(params)
  } catch (e) {
    try {
      stmt.reset()
    } catch {
      /* ignore */
    }
    throw e
  }
  const changes = c.getRowsModified()
  const idStmt = cached('SELECT last_insert_rowid()')
  idStmt.step()
  const lastId = Number(idStmt.get()[0])
  idStmt.reset()
  if (changes > 0) {
    if (txDepth === 0) markDirty()
    else txWrote = true
  }
  return { lastId, changes }
}

/** تنفيذ مجموعة عمليات كمعاملة واحدة: إما تُنفَّذ كلها أو لا شيء */
export function tx<T>(fn: () => T): T {
  const c = conn()
  if (txDepth > 0) {
    txDepth++
    try {
      return fn()
    } finally {
      txDepth--
    }
  }
  txDepth = 1
  txWrote = false
  c.exec('BEGIN')
  try {
    const result = fn()
    if (result instanceof Promise) throw new Error('tx: لا يُسمح بدوال غير متزامنة داخل المعاملة')
    c.exec('COMMIT')
    txDepth = 0
    if (txWrote) markDirty()
    return result
  } catch (e) {
    try {
      c.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    txDepth = 0
    throw e
  } finally {
    txWrote = false
  }
}

/**
 * معاملة مع تعطيل فحص المفاتيح الأجنبية — لاستيراد بيانات النظام القديم فقط،
 * إذ قد تحوي مراجع يتيمة (دفعة لمتجر محذوف) كان يقبلها النظام السابق.
 */
export function txUnchecked<T>(fn: () => T): T {
  const c = conn()
  if (txDepth > 0) throw new Error('txUnchecked: لا يمكن استخدامها داخل معاملة')
  c.exec('PRAGMA foreign_keys = OFF')
  try {
    return tx(fn)
  } finally {
    c.exec('PRAGMA foreign_keys = ON')
  }
}
