import type { Role } from './permissions'

export interface User {
  id: number
  username: string
  full_name: string
  role: Role
}

export interface Region {
  id: number
  name: string
  stores_count?: number
  rented_count?: number
}

export type StoreStatus = 'vacant' | 'future' | 'paid' | 'partial' | 'unpaid' | 'late'

export interface StoreRow {
  id: number
  code: string
  rent_amount: number
  region_id: number
  region_name?: string
  tenant_id: number | null
  tenant_name: string | null
  tenant_phone: string | null
  contract_start: string | null
  status: StoreStatus
  debt_months: number
}

export interface Tenant {
  id: number
  full_name: string
  phone: string | null
  email: string | null
  store_id: number | null
  store_code: string | null
  region_id: number | null
  region_name: string | null
  type: string | null
  created_at: string
}

export interface DueMonth {
  year: number
  month: number
  rent: number
  penalty: number
  total: number
  is_current: boolean
  is_future: boolean
  late: boolean
}

export interface MonthStatus {
  year: number
  month: number
  paid: boolean
  payment_id: number | null
  amount: number
  note: string | null
  paid_at: string | null
  receipt_number: string | null
}

export interface Payment {
  id: number
  store_id: number
  tenant_id: number | null
  year: number
  month: number
  amount: number
  note: string | null
  created_at: string
  receipt_number: string | null
  store_code?: string
  tenant_name?: string | null
  region_name?: string | null
}

/** صفحة واحدة من قائمة طويلة + العدد الكلي (التقسيم يتم في قاعدة البيانات) */
export interface Paged<T> {
  rows: T[]
  total: number
  page: number
}

export interface PaymentFilter {
  year?: number | null
  month?: number | null
  region_id?: number | null
  store_id?: number | null
  /** عن شهر الإيجار أو حسب تاريخ الدفع */
  by?: 'rent' | 'paid'
  /** نص البحث: اسم المستأجر أو رقم المتجر أو رقم الإيصال */
  q?: string
}

export interface PaymentsSummary {
  total: number
  sum: number
  receipts: number
}

export interface PayRequest {
  store_id: number
  items: { year: number; month: number; amount: number; penalty: number }[]
  note: string
}

export interface MoneyEntry {
  id: number
  amount: number
  reason: string
  created_at: string
}

export interface TreasuryEntry extends MoneyEntry {
  /** 1 = قيد يدوي يمكن حذفه من الخزينة مباشرة */
  manual: number
}

export interface TreasurySummary {
  balance: number
  income_total: number
  expense_total: number
  income_count: number
  expense_count: number
}

export interface DateFilter {
  year?: number | null
  month?: number | null
  day?: number | null
}

/** فلتر الخزينة: فترة (سنة/شهر/يوم أو من–إلى) وقاطع */
export interface TreasuryFilter extends DateFilter {
  /** فترة مخصصة YYYY-MM-DD (تتقدّم على السنة/الشهر/اليوم)، الطرفان داخلان */
  from?: string | null
  to?: string | null
  /** القاطع: قيود الدفعات (عبر المظلة) وقيود الجباية. القيود اليدوية والرواتب لا تتبع قاطعاً */
  region_id?: number | null
}

export interface DailyFilter {
  year?: number | null
  month?: number | null
  region_id?: number | null
  type?: 'all' | 'income' | 'expense'
}

export interface DailyRow {
  date: string
  day_name: string
  income: number
  expense: number
  net: number
  count: number
}

export interface DailyTx {
  id: number
  date: string
  region_id: number | null
  region_name: string | null
  type: 'income' | 'expense'
  amount: number
  note: string | null
  created_by: string | null
  created_at: string
}

export interface MonthlyRow {
  date: string
  day_name: string
  total: number
  count: number
  first_receipt: string | null
  last_receipt: string | null
}

export interface Employee {
  id: number
  full_name: string
  username: string
  role: Role
  salary: number
  is_active: number
}

export interface SalaryRecord {
  id: number
  year: number
  month: number
  amount: number
  source: string
  paid_at: string
}

export interface AuditRow {
  id: number
  username: string
  status: string
  ts: string
}

export interface Settings {
  backup_path: string
  /** مجلد نسخ إضافي خارج القرص */
  backup_path2: string
  theme: 'light' | 'dark' | 'system'
  office_name: string
  receipt_title: string
  penalty_rate: number
  due_day: number
  currency: string
  receipt_copies: number
  max_backups: number
}

export interface DashboardData {
  regions: number
  stores: number
  rented: number
  vacant: number
  tenants: number
  month_total: number
  all_total: number
  balance: number
  status: Record<string, number>
  monthly: { label: string; year: number; month: number; total: number }[]
  recent: Payment[]
}

export interface BackupFile {
  name: string
  path: string
  size: number
  mtime: string
}

// حالة التحديث عن بعد
export type UpdateState =
  | { status: 'disabled' }
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'none' }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'ready'; version: string }
  | { status: 'error'; message: string }

// حالة النسخ الاحتياطي
export interface BackupStatus {
  /** ok: كل شيء سليم — advice: لا يوجد مجلد إضافي — error: فشل نسخ */
  level: 'ok' | 'advice' | 'error'
  message: string
  lastAt: string | null
  count: number
  dir: string
  dir2: string | null
  secondAt: string | null
}
