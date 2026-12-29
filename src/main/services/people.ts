import bcrypt from 'bcryptjs'
import { all, get, run, scalar, tx, nowStamp } from '../db'
import { AppError, getUser, requirePerm, setUser } from './session'
import { balance } from './finance'
import type { Role } from '@shared/permissions'
import type { AuditRow, Employee, SalaryRecord, User } from '@shared/types'

const ROLES: Role[] = ['admin', 'supervisor', 'staff', 'auditor']
const AUDIT_KEEP = 200

function audit(username: string, status: string, employeeId: number | null = null): void {
  // بعد استرجاع نسخة أو استيراد قد لا يكون رقم الموظف الحالي موجوداً في القاعدة الجديدة
  if (employeeId != null && !get('SELECT 1 FROM employees WHERE id = ?', [employeeId])) employeeId = null
  run('INSERT INTO login_audit (employee_id, username, status, ts) VALUES (?,?,?,?)', [employeeId, username, status, nowStamp()])
  run(`DELETE FROM login_audit WHERE id NOT IN (SELECT id FROM login_audit ORDER BY id DESC LIMIT ${AUDIT_KEEP})`)
}

export function login(username: string, password: string): User {
  username = (username || '').trim()
  const emp = get<{ id: number; username: string; password_hash: string; full_name: string; role: Role; is_active: number }>(
    'SELECT * FROM employees WHERE username = ? COLLATE NOCASE',
    [username]
  )
  if (!emp || !bcrypt.compareSync(password || '', emp.password_hash)) {
    audit(username || '—', 'failure', emp?.id ?? null)
    throw new AppError('اسم المستخدم أو كلمة المرور غير صحيحة')
  }
  if (!emp.is_active) {
    audit(username, 'failure', emp.id)
    throw new AppError('هذا الحساب موقوف. تواصل مع مدير النظام.')
  }
  audit(emp.username, 'success', emp.id)
  const user: User = { id: emp.id, username: emp.username, full_name: emp.full_name, role: emp.role }
  setUser(user)
  return user
}

export function logout(): void {
  const u = getUser()
  if (u) audit(u.username, 'logout', u.id)
  setUser(null)
}

export function changeOwnPassword(oldPass: string, newPass: string): void {
  const u = getUser()
  if (!u) throw new AppError('يجب تسجيل الدخول أولاً')
  const row = get<{ password_hash: string }>('SELECT password_hash FROM employees WHERE id = ?', [u.id])
  if (!row || !bcrypt.compareSync(oldPass || '', row.password_hash)) throw new AppError('كلمة المرور الحالية غير صحيحة')
  if ((newPass || '').length < 4) throw new AppError('كلمة المرور الجديدة يجب أن تكون 4 أحرف على الأقل')
  run('UPDATE employees SET password_hash = ? WHERE id = ?', [bcrypt.hashSync(newPass, 10), u.id])
}

export function usingDefaultPassword(): boolean {
  const u = getUser()
  if (!u || u.username !== 'admin') return false
  const row = get<{ password_hash: string }>('SELECT password_hash FROM employees WHERE id = ?', [u.id])
  return !!row && bcrypt.compareSync('admin123', row.password_hash)
}

// ---------------------------------------------------------------- Employees
export function listEmployees(): Employee[] {
  requirePerm('employees')
  return all<Employee>('SELECT id, full_name, username, role, salary, is_active FROM employees ORDER BY is_active DESC, id')
}

export interface EmployeeInput {
  full_name: string
  username: string
  password?: string
  role: Role
  salary: number
  is_active?: boolean
}

function validate(e: EmployeeInput, id: number | null): void {
  if (!e.full_name?.trim()) throw new AppError('الاسم الكامل مطلوب')
  if (!e.username?.trim()) throw new AppError('اسم المستخدم مطلوب')
  if (!/^[\w.\-؀-ۿ]+$/.test(e.username.trim())) throw new AppError('اسم المستخدم يجب ألا يحتوي على مسافات')
  if (!ROLES.includes(e.role)) throw new AppError('الدور غير صحيح')
  if (!(Number(e.salary) >= 0)) throw new AppError('الراتب غير صحيح')
  const dup = get('SELECT 1 FROM employees WHERE username = ? COLLATE NOCASE AND id <> ?', [e.username.trim(), id ?? -1])
  if (dup) throw new AppError('اسم المستخدم مستخدم مسبقاً')
}

export function addEmployee(e: EmployeeInput): void {
  requirePerm('employees', 'add')
  validate(e, null)
  if (!e.password || e.password.length < 4) throw new AppError('كلمة المرور يجب أن تكون 4 أحرف على الأقل')
  run('INSERT INTO employees (full_name, username, password_hash, role, salary, is_active) VALUES (?,?,?,?,?,1)', [
    e.full_name.trim(),
    e.username.trim(),
    bcrypt.hashSync(e.password, 10),
    e.role,
    Number(e.salary) || 0
  ])
}

function activeAdmins(excludeId: number): number {
  return scalar<number>("SELECT COUNT(*) FROM employees WHERE role = 'admin' AND is_active = 1 AND id <> ?", [excludeId])
}

export function updateEmployee(id: number, e: EmployeeInput): void {
  const me = requirePerm('employees', 'edit')
  validate(e, id)
  const cur = get<{ role: Role; is_active: number }>('SELECT role, is_active FROM employees WHERE id = ?', [id])
  if (!cur) throw new AppError('الموظف غير موجود')
  const active = e.is_active === undefined ? cur.is_active === 1 : e.is_active
  if (cur.role === 'admin' && (e.role !== 'admin' || !active) && activeAdmins(id) === 0)
    throw new AppError('لا يمكن إزالة صلاحية آخر مدير نشط في النظام')
  if (id === me.id && !active) throw new AppError('لا يمكنك إيقاف حسابك الحالي')
  tx(() => {
    run('UPDATE employees SET full_name = ?, username = ?, role = ?, salary = ?, is_active = ? WHERE id = ?', [
      e.full_name.trim(),
      e.username.trim(),
      e.role,
      Number(e.salary) || 0,
      active ? 1 : 0,
      id
    ])
    if (e.password) {
      if (e.password.length < 4) throw new AppError('كلمة المرور يجب أن تكون 4 أحرف على الأقل')
      run('UPDATE employees SET password_hash = ? WHERE id = ?', [bcrypt.hashSync(e.password, 10), id])
    }
  })
}

export function deleteEmployee(id: number): void {
  const me = requirePerm('employees', 'delete')
  if (id === me.id) throw new AppError('لا يمكنك حذف حسابك الحالي')
  const cur = get<{ role: Role }>('SELECT role FROM employees WHERE id = ?', [id])
  if (!cur) throw new AppError('الموظف غير موجود')
  if (cur.role === 'admin' && activeAdmins(id) === 0) throw new AppError('لا يمكن حذف آخر مدير في النظام')
  if (scalar<number>('SELECT COUNT(*) FROM employee_salaries WHERE employee_id = ?', [id]))
    throw new AppError('لهذا الموظف رواتب مسجّلة في الخزينة. أوقف حسابه بدل حذفه للحفاظ على السجلات المالية.')
  run('DELETE FROM employees WHERE id = ?', [id])
}

// ---------------------------------------------------------------- Salaries
export function paySalary(employeeId: number, year: number, month: number, amount?: number): void {
  requirePerm('employees', 'edit')
  requirePerm('treasury', 'add')
  const emp = get<{ full_name: string; salary: number }>('SELECT full_name, salary FROM employees WHERE id = ?', [employeeId])
  if (!emp) throw new AppError('الموظف غير موجود')
  const amt = amount ?? emp.salary
  if (!(amt > 0)) throw new AppError('راتب الموظف صفر — حدّد الراتب أولاً')
  if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100)) throw new AppError('الشهر أو السنة غير صحيحة')
  if (get('SELECT 1 FROM employee_salaries WHERE employee_id = ? AND year = ? AND month = ?', [employeeId, year, month]))
    throw new AppError(`تم دفع راتب شهر ${month}/${year} لهذا الموظف مسبقاً`)
  if (amt > balance()) throw new AppError('لا يوجد رصيد كافٍ في الخزينة')
  tx(() => {
    const now = nowStamp()
    const sid = run('INSERT INTO employee_salaries (employee_id, year, month, amount, source, paid_at) VALUES (?,?,?,?,?,?)', [
      employeeId,
      year,
      month,
      amt,
      'الخزينة',
      now
    ]).lastId
    run('INSERT INTO expenses (amount, reason, salary_id, created_at) VALUES (?,?,?,?)', [
      amt,
      `راتب الموظف ${emp.full_name} عن شهر ${month}/${year}`,
      sid,
      now
    ])
  })
}

export function salaryRecords(employeeId: number): SalaryRecord[] {
  requirePerm('employees')
  return all<SalaryRecord>(
    'SELECT id, year, month, amount, source, paid_at FROM employee_salaries WHERE employee_id = ? ORDER BY year DESC, month DESC',
    [employeeId]
  )
}

export function deleteSalary(id: number): void {
  requirePerm('employees', 'delete')
  tx(() => {
    run('DELETE FROM expenses WHERE salary_id = ?', [id])
    run('DELETE FROM employee_salaries WHERE id = ?', [id])
  })
}

export function allSalariesForReport() {
  return all<{ employee_id: number; year: number; month: number }>('SELECT employee_id, year, month FROM employee_salaries ORDER BY year, month')
}

/** تقرير الموظفين مع الشهور المدفوعة لكل موظف (تجميع بخريطة بدل مسح كل الرواتب لكل موظف) */
export function employeesReport(): (Employee & { months: string })[] {
  const emps = listEmployees()
  const byEmp = new Map<number, string[]>()
  for (const s of allSalariesForReport()) {
    let list = byEmp.get(s.employee_id)
    if (!list) byEmp.set(s.employee_id, (list = []))
    list.push(`${s.month}/${s.year}`)
  }
  return emps.map((e) => ({ ...e, months: (byEmp.get(e.id) || []).join('، ') }))
}

// ---------------------------------------------------------------- Audit
export function auditLog(): AuditRow[] {
  requirePerm('audit')
  return all<AuditRow>('SELECT id, username, status, ts FROM login_audit ORDER BY id DESC')
}
