import { useEffect, useMemo, useState } from 'react'
import { Store, UserPlus, CreditCard, History, Printer, Trash2, Pencil, Check, AlertTriangle, CalendarClock } from 'lucide-react'
import { toast } from 'sonner'
import { api, tryApi } from '@/lib/api'
import { useApi, useBusy } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { printReceipt } from '@/lib/print'
import { clsx, confirm, Empty, Field, Input, Loading, Modal, NumberInput, Select, Toggle } from './ui'
import { AR_MONTHS, money, toLatinDigits } from '@shared/format'
import type { DueMonth, MonthStatus, StoreRow, Tenant } from '@shared/types'

// ------------------------------------------------------------ Store add/edit
export function StoreDialog({
  open,
  onClose,
  regionId,
  store,
  onSaved
}: {
  open: boolean
  onClose: () => void
  regionId: number
  store?: StoreRow | null
  onSaved: () => void
}) {
  const [code, setCode] = useState('')
  const [rent, setRent] = useState('')
  const [keepOpen, setKeepOpen] = useState(false)
  const [busy, runBusy] = useBusy()

  useEffect(() => {
    if (open) {
      setCode(store?.code || '')
      setRent(store ? String(store.rent_amount) : rent || '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, store])

  // runBusy: نقرة مزدوجة أو ضغط مطوّل على Enter لا يحفظ مرتين
  const save = () =>
    runBusy(async () => {
      if (!code.trim() || rent === '') return
      const r = Number(rent)
      const ok = store ? await tryApi('stores:update', store.id, code, r) : await tryApi('stores:create', regionId, code, r)
      if (ok === undefined) return
      toast.success(store ? 'تم تعديل المظلة' : `تمت إضافة المظلة ${toLatinDigits(code)}`)
      onSaved()
      if (!store && keepOpen) {
        // إضافة متتالية: نقترح الرقم التالي ونُبقي الإيجار
        const n = parseInt(toLatinDigits(code), 10)
        setCode(isNaN(n) ? '' : String(n + 1))
      } else onClose()
    })

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      icon={<Store className="h-5 w-5" />}
      title={store ? `تعديل المظلة ${store.code}` : 'إضافة مظلة'}
      footer={
        <>
          {!store && <div className="me-auto"><Toggle checked={keepOpen} onChange={setKeepOpen} label={<span className="text-xs text-slate-500">إضافة متتالية</span>} /></div>}
          <button className="btn btn-soft" onClick={onClose}>إلغاء</button>
          <button className="btn btn-primary" disabled={busy || !code.trim() || rent === ''} onClick={save}>حفظ</button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="رقم المظلة">
          <Input autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Field label="قيمة الإيجار الشهري">
          <NumberInput value={rent} onChange={setRent} onKeyDown={(e) => e.key === 'Enter' && !e.repeat && save()} />
        </Field>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------ Tenant assign/edit
function monthStart(offset: number): string {
  const d = new Date()
  const x = new Date(d.getFullYear(), d.getMonth() + offset, 1)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-01`
}

export function TenantDialog({
  open,
  onClose,
  storeId,
  storeLabel,
  tenant,
  onSaved
}: {
  open: boolean
  onClose: () => void
  storeId?: number | null
  storeLabel?: string
  tenant?: Tenant | null
  onSaved: () => void
}) {
  const [f, setF] = useState({ full_name: '', phone: '', email: '', type: 'صاحب عقد', start_date: monthStart(0) })
  const [startMode, setStartMode] = useState<'this' | 'next' | 'custom'>('this')
  const [pickStore, setPickStore] = useState<number | null>(null)
  const [busy, runBusy] = useBusy()
  const needStore = !tenant && !storeId
  const { data: vacant } = useApi<{ id: number; code: string; region_name: string }[]>('stores:vacant', [null], open && needStore)

  useEffect(() => {
    if (!open) return
    if (tenant) {
      setF({ full_name: tenant.full_name, phone: tenant.phone || '', email: tenant.email || '', type: tenant.type || 'صاحب عقد', start_date: tenant.created_at.slice(0, 10) })
      setStartMode('custom')
    } else {
      setF({ full_name: '', phone: '', email: '', type: 'صاحب عقد', start_date: monthStart(0) })
      setStartMode('this')
    }
    setPickStore(null)
  }, [open, tenant])

  const start = startMode === 'this' ? monthStart(0) : startMode === 'next' ? monthStart(1) : f.start_date
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })

  const save = () =>
    runBusy(async () => {
      const payload = { ...f, start_date: start }
      const sid = storeId ?? pickStore
      const ok = tenant ? await tryApi('tenants:update', tenant.id, payload) : await tryApi('tenants:assign', sid, payload)
      if (ok === undefined) return
      toast.success(tenant ? 'تم تحديث بيانات المستأجر' : `تم تعيين المستأجر — بداية العقد ${start.slice(0, 7)}`)
      onSaved()
      onClose()
    })

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={<UserPlus className="h-5 w-5" />}
      title={tenant ? 'تعديل بيانات المستأجر' : `تعيين مستأجر${storeLabel ? ' — ' + storeLabel : ''}`}
      footer={
        <>
          <button className="btn btn-soft" onClick={onClose}>إلغاء</button>
          <button className="btn btn-primary" disabled={busy || !f.full_name.trim() || (needStore && !pickStore)} onClick={save}>حفظ</button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        {needStore && (
          <Field label="المظلة (الشاغرة)" className="col-span-2">
            <Select value={pickStore ?? ''} onChange={(e) => setPickStore(Number(e.target.value) || null)}>
              <option value="">— اختر مظلة شاغرة —</option>
              {vacant?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.region_name} — مظلة {s.code}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="اسم المستأجر" className="col-span-2">
          <Input autoFocus value={f.full_name} onChange={set('full_name')} />
        </Field>
        <Field label="الهاتف">
          <Input value={f.phone} onChange={set('phone')} dir="ltr" className="text-right" />
        </Field>
        <Field label="البريد الإلكتروني">
          <Input value={f.email} onChange={set('email')} dir="ltr" className="text-right" />
        </Field>
        <Field label="صفة المستأجر">
          <Select value={f.type} onChange={set('type')}>
            <option>صاحب عقد</option>
            <option>مستفيد</option>
          </Select>
        </Field>
        <div />
        <div className="col-span-2">
          <span className="label">بداية احتساب الإيجار</span>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['this', 'الشهر الحالي', monthStart(0)],
                ['next', 'الشهر القادم', monthStart(1)],
                ['custom', 'تاريخ محدد', '']
              ] as const
            ).map(([k, label, d]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStartMode(k)}
                className={clsx(
                  'rounded-xl border px-3 py-2.5 text-start',
                  startMode === k ? 'border-brand-500 bg-brand-50 ring-4 ring-brand-500/10 dark:bg-brand-500/10' : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
                )}
              >
                <div className="text-sm font-bold">{label}</div>
                {d && <div className="num text-xs text-slate-500">{d.slice(0, 7)}</div>}
              </button>
            ))}
          </div>
          {startMode === 'custom' && <Input type="date" className="mt-2" value={f.start_date} onChange={set('start_date')} />}
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------ Payment
interface Line extends DueMonth {
  selected: boolean
  amount: string
}

export function PayDialog({ open, onClose, store, onPaid }: { open: boolean; onClose: () => void; store: StoreRow | null; onPaid: () => void }) {
  const { settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const [lines, setLines] = useState<Line[] | null>(null)
  const [applyPenalty, setApplyPenalty] = useState(true)
  const [note, setNote] = useState('')
  const [showFuture, setShowFuture] = useState(false)
  const [busy, runBusy] = useBusy()

  useEffect(() => {
    if (!open || !store) return
    setLines(null)
    setNote('')
    setApplyPenalty(true)
    setShowFuture(false)
    api<DueMonth[]>('payments:due', store.id)
      .then((d) => {
        // افتراضياً: تحديد الشهر الحالي، أو أقدم شهر مستحق إن لم يكن الحالي مستحقاً
        const hasCurrent = d.some((m) => m.is_current)
        const firstDue = d.find((m) => !m.is_future)
        setLines(
          d.map((m) => ({
            ...m,
            selected: hasCurrent ? m.is_current : m === (firstDue || d[0]),
            amount: String(m.total)
          }))
        )
      })
      .catch((e) => toast.error(e.message))
  }, [open, store])

  // تبديل الغرامات: يعيد احتساب المبالغ المقترحة
  useEffect(() => {
    setLines((ls) => ls && ls.map((l) => ({ ...l, amount: String(applyPenalty ? l.total : l.rent) })))
  }, [applyPenalty])

  const overdue = lines?.filter((l) => !l.is_future && !l.is_current) || []
  const visible = lines?.filter((l) => !l.is_future || showFuture || l.selected) || []
  const selected = lines?.filter((l) => l.selected) || []
  const total = selected.reduce((s, l) => s + (Number(l.amount) || 0), 0)
  const unpaidOverdue = overdue.filter((l) => !l.selected)

  const toggle = (i: Line) => setLines((ls) => ls!.map((l) => (l === i ? { ...l, selected: !l.selected } : l)))
  const setAmount = (i: Line, v: string) => setLines((ls) => ls!.map((l) => (l === i ? { ...l, amount: v } : l)))
  const selectAllDue = () => setLines((ls) => ls!.map((l) => ({ ...l, selected: l.selected || !l.is_future })))

  // runBusy: لا يُسجَّل السداد مرتين مهما تكرر النقر
  const submit = () =>
    runBusy(async () => {
      if (!store || !selected.length) return
      try {
        const rn = await api<string>('payments:pay', {
          store_id: store.id,
          note,
          items: selected.map((l) => ({
            year: l.year,
            month: l.month,
            amount: Number(l.amount) || 0,
            penalty: applyPenalty ? l.penalty : 0
          }))
        })
        toast.success(`تم السداد بنجاح — إيصال رقم ${rn}`)
        onPaid()
        onClose()
        void printReceipt(rn)
      } catch (e) {
        toast.error((e as Error).message)
      }
    })

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={<CreditCard className="h-5 w-5" />}
      title={store ? `سداد إيجار — مظلة ${store.code}` : 'سداد'}
      footer={
        <>
          <div className="me-auto text-sm">
            <span className="text-slate-500">الإجمالي ({selected.length} شهر): </span>
            <b className="num text-lg text-emerald-600 dark:text-emerald-400">{money(total)} {cur}</b>
          </div>
          <button className="btn btn-soft" onClick={onClose}>إلغاء</button>
          <button className="btn btn-success" disabled={busy || !selected.length} onClick={submit}>
            <Check className="h-4 w-4" /> تأكيد السداد وطباعة الإيصال
          </button>
        </>
      }
    >
      {!store || !lines ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 rounded-2xl bg-slate-50 p-4 text-sm dark:bg-slate-800/50">
            <div>
              <div className="text-xs text-slate-500">المستأجر</div>
              <div className="font-bold">{store.tenant_name}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">الإيجار الشهري</div>
              <div className="num font-bold">{money(store.rent_amount)} {cur}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">بداية العقد</div>
              <div className="num font-bold">{store.contract_start?.slice(0, 10)}</div>
            </div>
          </div>

          {overdue.length > 0 && (
            <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex-1">
                على المستأجر <b>{overdue.length}</b> شهر/شهور متأخرة قبل الشهر الحالي.
                {unpaidOverdue.length > 0 && <span> الشهور غير المحددة ستبقى ديناً عليه.</span>}
              </div>
              {unpaidOverdue.length > 0 && <button className="btn btn-sm bg-amber-600 text-white hover:bg-amber-700" onClick={selectAllDue}>تحديد كل المستحق</button>}
            </div>
          )}

          <div className="flex items-center justify-between">
            <Toggle checked={applyPenalty} onChange={setApplyPenalty} label={`تطبيق غرامة التأخير (${settings?.penalty_rate ?? 10}%)`} />
            <button className="btn btn-ghost btn-sm" onClick={() => setShowFuture((v) => !v)}>
              <CalendarClock className="h-4 w-4" /> {showFuture ? 'إخفاء الشهور القادمة' : 'سداد مسبق لشهور قادمة'}
            </button>
          </div>

          {visible.length ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800">
              <table className="tbl">
                <thead>
                  <tr>
                    <th className="w-10"></th>
                    <th>الشهر</th>
                    <th>الإيجار</th>
                    <th>الغرامة</th>
                    <th className="w-40">المبلغ المحصّل</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((l) => (
                    <tr key={`${l.year}-${l.month}`} className={clsx(l.selected && 'selected', 'cursor-pointer')} onClick={() => toggle(l)}>
                      <td>
                        <span className={clsx('grid h-5 w-5 place-items-center rounded-md border-2', l.selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 dark:border-slate-600')}>
                          {l.selected && <Check className="h-3 w-3" strokeWidth={3} />}
                        </span>
                      </td>
                      <td>
                        <span className="font-semibold">{AR_MONTHS[l.month]} {l.year}</span>
                        {l.is_current && <span className="badge ms-2 bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">الحالي</span>}
                        {l.late && <span className="badge ms-2 bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400">متأخر</span>}
                        {l.is_future && <span className="badge ms-2 bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300">مسبق</span>}
                      </td>
                      <td className="num">{money(l.rent)}</td>
                      <td className={clsx('num', applyPenalty && l.penalty ? 'font-semibold text-rose-600' : 'text-slate-400')}>{applyPenalty ? money(l.penalty) : '—'}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <NumberInput className="h-9" value={l.amount} disabled={!l.selected} onChange={(v) => setAmount(l, v)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="لا توجد شهور مستحقة" hint="جميع الشهور حتى الآن مدفوعة. يمكنك السداد المسبق لشهور قادمة." />
          )}

          <Field label="ملاحظة (اختياري) — تظهر على الإيصال">
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      )}
    </Modal>
  )
}

// ------------------------------------------------------------ Payment history of a store
export function HistoryDialog({ open, onClose, store, onChanged }: { open: boolean; onClose: () => void; store: StoreRow | null; onChanged: () => void }) {
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const { data, loading, reload } = useApi<MonthStatus[]>('payments:months', [store?.id], open && !!store)
  const [edit, setEdit] = useState<MonthStatus | null>(null)
  const [eAmount, setEAmount] = useState('')
  const [eNote, setENote] = useState('')
  const [busy, runBusy] = useBusy()

  const paidCount = useMemo(() => data?.filter((m) => m.paid).length || 0, [data])
  const paidTotal = useMemo(() => data?.reduce((s, m) => s + m.amount, 0) || 0, [data])

  const delReceipt = (rn: string) =>
    runBusy(async () => {
      const months = data?.filter((m) => m.receipt_number === rn).length || 0
      if (!(await confirm({ title: 'حذف إيصال', danger: true, confirmText: 'حذف', message: `سيتم حذف الإيصال ${rn} وجميع دفعاته (${months}) وإيراداتها من الخزينة. هل تريد المتابعة؟` }))) return
      if ((await tryApi('payments:deleteReceipt', rn)) !== undefined) {
        toast.success('تم حذف الإيصال ودفعاته')
        reload()
        onChanged()
      }
    })

  const saveEdit = () =>
    runBusy(async () => {
      if (!edit?.payment_id) return
      if ((await tryApi('payments:update', edit.payment_id, Number(eAmount), eNote)) !== undefined) {
        toast.success('تم تعديل الدفعة')
        setEdit(null)
        reload()
        onChanged()
      }
    })

  return (
    <Modal open={open} onClose={onClose} size="lg" icon={<History className="h-5 w-5" />} title={store ? `سجل مدفوعات المظلة ${store.code} — ${store.tenant_name || ''}` : ''}>
      {loading && !data ? (
        <Loading />
      ) : !data?.length ? (
        <Empty title="لا يوجد مستأجر أو سجل لهذه المظلة" />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-500/10">
              <div className="num text-xl font-extrabold text-emerald-600">{paidCount}</div>
              <div className="text-xs text-slate-500">شهر مدفوع</div>
            </div>
            <div className="rounded-xl bg-rose-50 p-3 dark:bg-rose-500/10">
              <div className="num text-xl font-extrabold text-rose-600">{data.length - paidCount}</div>
              <div className="text-xs text-slate-500">شهر غير مدفوع</div>
            </div>
            <div className="rounded-xl bg-brand-50 p-3 dark:bg-brand-500/10">
              <div className="num text-xl font-extrabold text-brand-600">{money(paidTotal)}</div>
              <div className="text-xs text-slate-500">إجمالي المدفوع ({cur})</div>
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800">
            <table className="tbl">
              <thead>
                <tr>
                  <th>الشهر</th>
                  <th>الحالة</th>
                  <th>المبلغ</th>
                  <th>تاريخ الدفع</th>
                  <th>الإيصال</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {data.map((m) => (
                  <tr key={`${m.year}-${m.month}`}>
                    <td className="font-semibold">{AR_MONTHS[m.month]} {m.year}</td>
                    <td>
                      {m.paid ? (
                        <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400">مدفوع</span>
                      ) : (
                        <span className="badge bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400">غير مدفوع</span>
                      )}
                    </td>
                    <td className="num">{m.paid ? money(m.amount) : '—'}</td>
                    <td className="num text-xs text-slate-500">{m.paid_at?.slice(0, 16) || '—'}</td>
                    <td className="num font-mono text-xs">{m.receipt_number || '—'}</td>
                    <td>
                      {m.paid && m.receipt_number && (
                        <div className="flex justify-end gap-1">
                          <button className="btn btn-ghost btn-icon h-8 w-8" title="طباعة الإيصال" onClick={() => printReceipt(m.receipt_number!)}>
                            <Printer className="h-3.5 w-3.5" />
                          </button>
                          {can('payments', 'edit') && (
                            <button className="btn btn-ghost btn-icon h-8 w-8" title="تعديل المبلغ" onClick={() => { setEdit(m); setEAmount(String(m.amount)); setENote(m.note || '') }}>
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {can('payments', 'delete') && (
                            <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف الإيصال" onClick={() => delReceipt(m.receipt_number!)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Modal
        open={!!edit}
        onClose={() => setEdit(null)}
        size="sm"
        title={edit ? `تعديل دفعة ${AR_MONTHS[edit.month]} ${edit.year}` : ''}
        footer={
          <>
            <button className="btn btn-soft" onClick={() => setEdit(null)}>إلغاء</button>
            <button className="btn btn-primary" disabled={busy} onClick={saveEdit}>حفظ</button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="المبلغ">
            <NumberInput value={eAmount} onChange={setEAmount} />
          </Field>
          <Field label="الملاحظة">
            <Input value={eNote} onChange={(e) => setENote(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </Modal>
  )
}
