import { useEffect, useState } from 'react'
import { UserCog, Plus, Pencil, Trash2, Banknote, History, Printer } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, useBusy, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTable } from '@/lib/print'
import { clsx, confirm, Empty, Field, Input, Loading, Modal, MonthSelect, NumberInput, PageHeader, Select, Toggle, YearSelect } from '@/components/ui'
import { ROLE_LABELS, type Role } from '@shared/permissions'
import { AR_MONTHS, money } from '@shared/format'
import type { Employee, SalaryRecord } from '@shared/types'

const ROLE_CLS: Record<Role, string> = {
  admin: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300',
  supervisor: 'bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300',
  staff: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  auditor: 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
}

export default function Employees() {
  const { can, user, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const { data, loading, reload } = useApi<Employee[]>('employees:list', [])
  const [form, setForm] = useState<{ emp?: Employee } | null>(null)
  const [pay, setPay] = useState<Employee | null>(null)
  const [hist, setHist] = useState<Employee | null>(null)

  const remove = async (e: Employee) => {
    if (!(await confirm({ title: 'حذف موظف', danger: true, confirmText: 'حذف', message: `حذف حساب "${e.full_name}" نهائياً؟` }))) return
    if ((await tryApi('employees:delete', e.id)) !== undefined) {
      toast.success('تم حذف الموظف')
      reload()
    }
  }

  const print = async () => {
    const rows = await tryApi<(Employee & { months: string })[]>('employees:report')
    if (!rows) return
    printTable({
      title: 'جرد الموظفين',
      headers: ['الاسم الكامل', 'اسم المستخدم', 'الدور', 'الراتب', 'الحالة', 'الشهور المدفوعة'],
      rows: rows.map((e) => [e.full_name, e.username, ROLE_LABELS[e.role], money(e.salary), e.is_active ? 'نشط' : 'موقوف', e.months || '—']),
      footer: ['الإجمالي', '', '', money(rows.filter((e) => e.is_active).reduce((s, e) => s + e.salary, 0)), '', '']
    })
  }

  return (
    <div>
      <PageHeader
        icon={<UserCog className="h-5 w-5" />}
        title="الموظفون والمستخدمون"
        subtitle="حسابات الدخول والأدوار والرواتب"
        actions={
          <>
            <button className="btn btn-outline" onClick={print}><Printer className="h-4 w-4" /> طباعة الجرد</button>
            {can('employees', 'add') && <button className="btn btn-primary" onClick={() => setForm({})}><Plus className="h-4 w-4" /> موظف جديد</button>}
          </>
        }
      />
      <div className="card card-table">
        {loading && !data ? (
          <Loading />
        ) : !data?.length ? (
          <Empty />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr><th>الموظف</th><th>اسم المستخدم</th><th>الدور</th><th>الراتب</th><th>الحالة</th><th className="w-72"></th></tr>
              </thead>
              <tbody>
                {data.map((e) => (
                  <tr key={e.id} className={clsx(!e.is_active && 'opacity-60')}>
                    <td>
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600 text-sm font-bold text-white">{e.full_name.charAt(0)}</div>
                        <div className="font-semibold">{e.full_name} {e.id === user?.id && <span className="text-xs text-slate-400">(أنت)</span>}</div>
                      </div>
                    </td>
                    <td className="font-mono text-sm" dir="ltr">{e.username}</td>
                    <td><span className={clsx('badge', ROLE_CLS[e.role])}>{ROLE_LABELS[e.role]}</span></td>
                    <td className="num font-semibold">{money(e.salary)} <span className="text-xs text-slate-400">{cur}</span></td>
                    <td>{e.is_active ? <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400">نشط</span> : <span className="badge bg-slate-100 text-slate-500 dark:bg-slate-800">موقوف</span>}</td>
                    <td>
                      <div className="flex justify-end gap-1.5">
                        {can('employees', 'edit') && can('treasury', 'add') && e.is_active ? (
                          <button className="btn btn-success btn-sm" onClick={() => setPay(e)}><Banknote className="h-3.5 w-3.5" /> دفع راتب</button>
                        ) : null}
                        <button className="btn btn-outline btn-sm" onClick={() => setHist(e)}><History className="h-3.5 w-3.5" /> الرواتب</button>
                        {can('employees', 'edit') && <button className="btn btn-ghost btn-icon h-8 w-8" title="تعديل" onClick={() => setForm({ emp: e })}><Pencil className="h-3.5 w-3.5" /></button>}
                        {can('employees', 'delete') && e.id !== user?.id && (
                          <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف" onClick={() => remove(e)}><Trash2 className="h-3.5 w-3.5" /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <EmployeeForm open={!!form} emp={form?.emp} onClose={() => setForm(null)} onSaved={reload} />
      <PaySalary emp={pay} onClose={() => setPay(null)} />
      <SalaryHistory emp={hist} onClose={() => setHist(null)} />
    </div>
  )
}

function EmployeeForm({ open, emp, onClose, onSaved }: { open: boolean; emp?: Employee; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ full_name: '', username: '', password: '', role: 'staff' as Role, salary: '0', is_active: true })
  useEffect(() => {
    if (open) setF(emp ? { full_name: emp.full_name, username: emp.username, password: '', role: emp.role, salary: String(emp.salary), is_active: !!emp.is_active } : { full_name: '', username: '', password: '', role: 'staff', salary: '0', is_active: true })
  }, [open, emp])

  const [busy, runBusy] = useBusy()
  const save = () =>
    runBusy(async () => {
      const payload = { ...f, salary: Number(f.salary) || 0 }
      const ok = emp ? await tryApi('employees:update', emp.id, payload) : await tryApi('employees:add', payload)
      if (ok === undefined) return
      toast.success(emp ? 'تم حفظ التعديلات' : 'تمت إضافة الموظف')
      onSaved()
      onClose()
    })

  return (
    <Modal open={open} onClose={onClose} icon={<UserCog className="h-5 w-5" />} title={emp ? `تعديل ${emp.full_name}` : 'موظف جديد'} footer={<><button className="btn btn-soft" onClick={onClose}>إلغاء</button><button className="btn btn-primary" disabled={busy} onClick={save}>حفظ</button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="الاسم الكامل" className="col-span-2"><Input autoFocus value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="اسم المستخدم (للدخول)"><Input dir="ltr" className="text-right" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></Field>
        <Field label={emp ? 'كلمة مرور جديدة (اختياري)' : 'كلمة المرور'}><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="الدور">
          <Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            {(Object.keys(ROLE_LABELS) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </Select>
        </Field>
        <Field label="الراتب الشهري"><NumberInput value={f.salary} onChange={(v) => setF({ ...f, salary: v })} /></Field>
        {emp && <div className="col-span-2"><Toggle checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} label="الحساب نشط (يمكنه تسجيل الدخول)" /></div>}
        <div className="col-span-2 rounded-xl bg-slate-50 p-3 text-xs leading-6 text-slate-500 dark:bg-slate-800/50">
          <b>المدير:</b> كل الصلاحيات • <b>المشرف:</b> إدارة القواطع والمظلات والمستأجرين والسداد والخزينة • <b>الموظف:</b> عرض وتسجيل السداد والجباية • <b>المدقق:</b> عرض فقط لكل الأقسام
        </div>
      </div>
    </Modal>
  )
}

function PaySalary({ emp, onClose }: { emp: Employee | null; onClose: () => void }) {
  const now = currentYm()
  const [year, setYear] = useState(now.year)
  const [month, setMonth] = useState(now.month)
  const [amount, setAmount] = useState('')
  useEffect(() => {
    if (emp) {
      setYear(now.year)
      setMonth(now.month)
      setAmount(String(emp.salary))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emp])
  const [busy, runBusy] = useBusy()
  const pay = () =>
    runBusy(async () => {
      if (!emp) return
      if ((await tryApi('employees:paySalary', emp.id, year, month, Number(amount))) !== undefined) {
        toast.success(`تم دفع راتب ${AR_MONTHS[month]} وخصمه من الخزينة`)
        onClose()
      }
    })
  return (
    <Modal open={!!emp} onClose={onClose} size="sm" icon={<Banknote className="h-5 w-5" />} title={`دفع راتب — ${emp?.full_name}`} footer={<><button className="btn btn-soft" onClick={onClose}>إلغاء</button><button className="btn btn-success" disabled={busy || !(Number(amount) > 0)} onClick={pay}>دفع وخصم من الخزينة</button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="الشهر"><MonthSelect value={month} onChange={(m) => setMonth(m || now.month)} className="w-full" /></Field>
        <Field label="السنة"><YearSelect value={year} onChange={(y) => setYear(y || now.year)} className="w-full" /></Field>
        <Field label="المبلغ" className="col-span-2"><NumberInput value={amount} onChange={setAmount} className="h-12 text-lg font-bold" /></Field>
      </div>
    </Modal>
  )
}

function SalaryHistory({ emp, onClose }: { emp: Employee | null; onClose: () => void }) {
  const { can } = useAuth()
  const { data, reload } = useApi<SalaryRecord[]>('employees:salaries', [emp?.id], !!emp)
  const del = async (s: SalaryRecord) => {
    if (!(await confirm({ title: 'إلغاء راتب', danger: true, confirmText: 'حذف', message: `حذف راتب ${AR_MONTHS[s.month]} ${s.year} وإرجاع مبلغه للخزينة؟` }))) return
    if ((await tryApi('employees:deleteSalary', s.id)) !== undefined) {
      toast.success('تم حذف الراتب')
      reload()
    }
  }
  return (
    <Modal open={!!emp} onClose={onClose} icon={<History className="h-5 w-5" />} title={`سجل رواتب ${emp?.full_name}`}>
      {!data ? <Loading /> : !data.length ? <Empty title="لم تُدفع رواتب بعد" /> : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="tbl">
            <thead><tr><th>الشهر</th><th>المبلغ</th><th>المصدر</th><th>تاريخ الدفع</th><th className="w-10"></th></tr></thead>
            <tbody>
              {data.map((s) => (
                <tr key={s.id}>
                  <td className="font-semibold">{AR_MONTHS[s.month]} {s.year}</td>
                  <td className="num font-bold">{money(s.amount)}</td>
                  <td>{s.source}</td>
                  <td className="num text-xs text-slate-500">{s.paid_at.slice(0, 16)}</td>
                  <td>{can('employees', 'delete') && <button className="btn btn-ghost btn-icon h-7 w-7 text-rose-600" onClick={() => del(s)}><Trash2 className="h-3.5 w-3.5" /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}
