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

export async function openDatabase(file: string): Promise<void> {
  if (!SQL) {
    const wasmBinary = fs.readFileSync(locateWasm())
    SQL = await initSqlJs({ wasmBinary })
  }
  dbPath = file
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (db) db.close()
  db = fs.existsSync(file) ? new SQL.Database(fs.readFileSync(file)) : new SQL.Database()
  db.exec(SCHEMA)
  seedAdmin()
  persist()
}

export function closeDatabase(): void {
  if (db) {
    persist()
    db.close()
    db = null
  }
}

export function getDbPath(): string {
  return dbPath
}

/** يتحقق أن الملف قاعدة SQLite صالحة */
export async function isValidSqlite(buf: Buffer): Promise<boolean> {
  try {
    if (!SQL) {
      SQL = await initSqlJs({ wasmBinary: fs.readFileSync(locateWasm()) })
    }
    const t = new SQL.Database(buf)
    t.exec('PRAGMA schema_version;')
    t.close()
    return true
  } catch {
    return false
  }
}

export function openTemp(buf: Buffer): Database {
  if (!SQL) throw new Error('SQL not initialised')
  return new SQL.Database(buf)
}

function conn(): Database {
  if (!db) throw new Error('قاعدة البيانات غير مفتوحة')
  return db
}

/** حفظ ذري لقاعدة البيانات على القرص */
export function persist(): void {
  if (!db || !dbPath) return
  const data = db.export()
  const tmp = dbPath + '.tmp'
  fs.writeFileSync(tmp, Buffer.from(data))
  fs.renameSync(tmp, dbPath)
  // export() يعيد ضبط بعض الإعدادات
  db.exec('PRAGMA foreign_keys = ON;')
}

export function exportBuffer(): Buffer {
  return Buffer.from(conn().export())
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
