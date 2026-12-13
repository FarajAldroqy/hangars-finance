import fs from 'fs'
import path from 'path'
import initSqlJs, { Database, SqlValue } from 'sql.js'
import bcrypt from 'bcryptjs'

type Params = SqlValue[] | Record<string, SqlValue>

let SQL: Awaited<ReturnType<typeof initSqlJs>> | null = null
let db: Database | null = null
let dbPath = ''
let txDepth = 0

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

async function ensureSql(): Promise<NonNullable<typeof SQL>> {
  if (!SQL) SQL = await initSqlJs({ wasmBinary: fs.readFileSync(locateWasm()) })
  return SQL
}

// ---------------------------------------------------------------- سلامة الملفات
// قواعد هذه الوحدة (بعد حادثة ضياع بيانات حقيقية):
//  1) لا نكتب أبداً فوق ملف القاعدة مباشرة: نكتب ملفاً مؤقتاً ونثبّته على القرص (fsync) ثم نعيد تسميته.
//  2) نحتفظ بالملف السابق (‎.prev) بجانب الحالي، فإن تلف الحالي رجعنا إليه.
//  3) ملف تالف لا يُفتح ولا يُحذف ولا يُنسخ احتياطياً: يُترك أو يُحفظ باسم آخر للتشخيص.

const SQLITE_MAGIC = 'SQLite format 3\u0000'

function hasSqliteHeader(buf: Uint8Array): boolean {
  return buf.length >= 512 && Buffer.from(buf.subarray(0, 16)).toString('latin1') === SQLITE_MAGIC
}

/** فحص كامل لبنية الملف (وليس الترويسة فقط)؛ needApp: يجب أن يحتوي جداول المنظومة */
function checkBuffer(buf: Buffer, needApp: boolean): boolean {
  if (!SQL || !hasSqliteHeader(buf)) return false
  let t: Database | null = null
  try {
    t = new SQL.Database(buf)
    const r = t.exec('PRAGMA quick_check')
    if (r[0]?.values[0]?.[0] !== 'ok') return false
    if (needApp) {
      const n = t.exec("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('employees','stores','tenants')")
      if (Number(n[0]?.values[0]?.[0]) !== 3) return false
    }
    return true
  } catch {
    return false
  } finally {
    try {
      t?.close()
    } catch {
      /* ignore */
    }
  }
}

/** يتحقق أن الملف قاعدة SQLite سليمة البنية */
export async function isValidSqlite(buf: Buffer): Promise<boolean> {
  await ensureSql()
  return checkBuffer(buf, false)
}

/** مثل isAppDatabase لكن متزامن — يتطلب أن تكون القاعدة قد فُتحت مرة (المحرك مهيّأ) */
export function isAppDatabaseSync(buf: Buffer): boolean {
  return checkBuffer(buf, true)
}

/** يتحقق أن الملف قاعدة بيانات سليمة لهذه المنظومة */
export async function isAppDatabase(buf: Buffer): Promise<boolean> {
  await ensureSql()
  return checkBuffer(buf, true)
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** كتابة مع تثبيت على القرص: لا نعتبر الملف مكتوباً حتى يؤكد النظام وصوله للقرص */
export function writeDurable(file: string, data: Uint8Array): void {
  const fd = fs.openSync(file, 'w')
  try {
    let off = 0
    while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off, off)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** إعادة تسمية مع إعادة المحاولة: في ويندوز قد يمسك برنامج الحماية الملف للحظات */
function renameRetry(from: string, to: string): void {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(code || '')) throw e
      sleepSync(25 * (i + 1))
    }
  }
}

function readIf(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch {
    return null
  }
}

function fileStamp(): string {
  return nowStamp().replace(/[-: ]/g, '')
}

/** يحفظ ملفاً تالفاً باسم آخر بدل حذفه */
function quarantine(file: string): void {
  if (!fs.existsSync(file)) return
  let to = `${file}.corrupt-${fileStamp()}`
  for (let i = 2; fs.existsSync(to); i++) to = `${file}.corrupt-${fileStamp()}-${i}`
  renameRetry(file, to)
}

/** ملف القاعدة تالف أو مفقود ولا يوجد بجانبه ما يُرجع إليه */
export class DbCorruptError extends Error {
  constructor(
    public readonly file: string,
    public readonly reason: 'corrupt' | 'missing'
  ) {
    super(reason === 'corrupt' ? 'ملف قاعدة البيانات تالف' : 'ملف قاعدة البيانات مفقود')
    this.name = 'DbCorruptError'
  }
}

export interface OpenResult {
  /** opened: فُتح الملف كالمعتاد — created: أول تشغيل — recovered: الملف الحالي تالف ورجعنا لحالة محفوظة بجانبه */
  state: 'opened' | 'created' | 'recovered'
  from?: 'tmp' | 'prev'
}

function closeQuiet(): void {
  if (!db) return
  try {
    db.close()
  } catch {
    /* ignore */
  }
  db = null
}

/**
 * يفتح قاعدة البيانات. لا يفتح ملفاً تالفاً أبداً ولا ينشئ قاعدة فارغة فوق بيانات موجودة:
 * إن تلف الملف الحالي يرجع للملف المؤقت السليم أو السابق، وإلا يرمي DbCorruptError دون أن يغيّر شيئاً.
 */
export async function openDatabase(file: string): Promise<OpenResult> {
  const sql = await ensureSql()
  closeQuiet()
  dbPath = file
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const prev = file + '.prev'

  let result: OpenResult = { state: 'opened' }
  let buf: Buffer | null = null
  const mainBuf = readIf(file)
  const mainOk = !!mainBuf && checkBuffer(mainBuf, true)

  // 1) ملف مؤقت باقٍ = آخر حفظ لم تكتمل إعادة تسميته. إن كان سليماً فهو أحدث حالة.
  const tmpBuf = readIf(tmp)
  if (tmpBuf) {
    if (checkBuffer(tmpBuf, true)) {
      if (mainBuf) {
        if (mainOk) renameRetry(file, prev)
        else quarantine(file)
      }
      renameRetry(tmp, file)
      buf = tmpBuf
      if (mainBuf && !mainOk) result = { state: 'recovered', from: 'tmp' }
    } else {
      fs.rmSync(tmp, { force: true })
    }
  }

  if (!buf) {
    if (mainOk) {
      buf = mainBuf
    } else {
      // 2) الملف الحالي تالف أو مفقود: نرجع للملف السابق إن كان سليماً
      const prevBuf = readIf(prev)
      if (prevBuf && checkBuffer(prevBuf, true)) {
        if (mainBuf) quarantine(file)
        writeDurable(tmp, prevBuf)
        renameRetry(tmp, file)
        buf = prevBuf
        result = { state: 'recovered', from: 'prev' }
      } else if (!mainBuf && !prevBuf) {
        result = { state: 'created' } // لا شيء على القرص: أول تشغيل
      } else {
        throw new DbCorruptError(file, mainBuf ? 'corrupt' : 'missing')
      }
    }
  }

  const d = buf ? new sql.Database(buf) : new sql.Database()
  try {
    d.exec(SCHEMA)
  } catch (e) {
    d.close()
    throw e
  }
  db = d
  seedAdmin()
  persist()
  return result
}

/** يستبدل قاعدة البيانات بمحتوى معيّن (استرجاع نسخة). الحالة الحالية تبقى كملف سابق، والتالف يُحفظ باسم آخر. */
export async function installDatabase(file: string, buf: Buffer): Promise<OpenResult> {
  await ensureSql()
  if (!checkBuffer(buf, true)) throw new Error('الملف ليس قاعدة بيانات صالحة لهذه المنظومة')
  if (db) closeDatabase()
  const cur = readIf(file)
  fs.rmSync(file + '.tmp', { force: true })
  writeDurable(file + '.tmp', buf)
  if (cur) {
    if (checkBuffer(cur, true)) renameRetry(file, file + '.prev')
    else quarantine(file)
  }
  renameRetry(file + '.tmp', file)
  return openDatabase(file)
}

/** يبدأ بقاعدة فارغة بطلب صريح من المستخدم. الملفات التالفة تُحفظ بأسماء أخرى ولا تُحذف. */
export async function createFreshDatabase(file: string): Promise<OpenResult> {
  closeQuiet()
  quarantine(file)
  quarantine(file + '.prev')
  fs.rmSync(file + '.tmp', { force: true })
  return openDatabase(file)
}

export function isDatabaseOpen(): boolean {
  return !!db
}

export function closeDatabase(): void {
  if (!db) return
  try {
    persist()
  } finally {
    closeQuiet()
  }
}

export function getDbPath(): string {
  return dbPath
}

export function openTemp(buf: Buffer): Database {
  if (!SQL) throw new Error('SQL not initialised')
  return new SQL.Database(buf)
}

function conn(): Database {
  if (!db) throw new Error('قاعدة البيانات غير مفتوحة')
  return db
}

/** حفظ ذري ومثبّت على القرص، مع الاحتفاظ بالملف السابق */
export function persist(): void {
  if (!db || !dbPath) return
  const data = db.export()
  // export() يعيد ضبط بعض الإعدادات
  db.exec('PRAGMA foreign_keys = ON;')
  if (!hasSqliteHeader(data)) throw new Error('تعذّر حفظ قاعدة البيانات: المحتوى غير صالح')
  const tmp = dbPath + '.tmp'
  writeDurable(tmp, data)
  if (fs.existsSync(dbPath)) {
    try {
      renameRetry(dbPath, dbPath + '.prev')
    } catch {
      /* الملف السابق احتياط إضافي؛ فشل تدويره لا يمنع الحفظ */
    }
  }
  renameRetry(tmp, dbPath)
}

export function exportBuffer(): Buffer {
  const c = conn()
  const data = Buffer.from(c.export())
  // export() يعيد ضبط بعض الإعدادات
  c.exec('PRAGMA foreign_keys = ON;')
  if (!hasSqliteHeader(data)) throw new Error('محتوى قاعدة البيانات غير صالح')
  return data
}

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
  return all<T>(sql, params)[0]
}

export function scalar<T = number>(sql: string, params: Params = []): T {
  const row = get<Record<string, unknown>>(sql, params)
  return (row ? Object.values(row)[0] : null) as T
}

export function run(sql: string, params: Params = []): { lastId: number; changes: number } {
  const c = conn()
  c.run(sql, params)
  const lastId = Number(scalar('SELECT last_insert_rowid()'))
  const changes = c.getRowsModified()
  if (txDepth === 0) persist()
  return { lastId, changes }
}

/** تنفيذ مجموعة عمليات كمعاملة واحدة ثم الحفظ مرة واحدة */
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
  c.exec('BEGIN')
  try {
    const result = fn()
    c.exec('COMMIT')
    txDepth = 0
    persist()
    return result
  } catch (e) {
    try {
      c.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    txDepth = 0
    throw e
  }
}

function seedAdmin(): void {
  const n = scalar<number>('SELECT COUNT(*) FROM employees')
  if (!n) {
    conn().run(
      `INSERT INTO employees (username, password_hash, full_name, role, is_active) VALUES (?,?,?,?,1)`,
      ['admin', bcrypt.hashSync('admin123', 10), 'مدير النظام', 'admin']
    )
  }
}
