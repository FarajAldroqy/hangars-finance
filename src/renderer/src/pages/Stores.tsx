import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowRight, Store, Plus, Printer, CreditCard, History, UserPlus, Pencil, Trash2, MoreVertical, UserCog } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTable } from '@/lib/print'
import { clsx, confirm, Empty, Loading, Modal, MonthSelect, PageHeader, SearchBox, Segmented, StatusBadge, STATUS_META, YearSelect, Field } from '@/components/ui'
import { HistoryDialog, PayDialog, StoreDialog, TenantDialog } from '@/components/StoreDialogs'
import { AR_MONTHS, money, normalizeArabic } from '@shared/format'
import type { Region, StoreRow, Tenant } from '@shared/types'

type Filter = 'all' | 'rented' | 'vacant' | 'late' | 'unpaid' | 'paid'

export default function Stores() {
  const { id } = useParams()
  const regionId = Number(id)
  const nav = useNavigate()
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const now = currentYm()
  const [year, setYear] = useState(now.year)
  const [month, setMonth] = useState(now.month)
  const { data: region } = useApi<Region>('regions:get', [regionId])
  const { data, loading, reload } = useApi<StoreRow[]>('stores:list', [regionId, year, month])
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [menu, setMenu] = useState<number | null>(null)

  const [storeDlg, setStoreDlg] = useState<{ open: boolean; store?: StoreRow | null }>({ open: false })
  const [tenantDlg, setTenantDlg] = useState<{ store: StoreRow; tenant?: Tenant | null } | null>(null)
  const [pay, setPay] = useState<StoreRow | null>(null)
  const [hist, setHist] = useState<StoreRow | null>(null)
  const [yearlyOpen, setYearlyOpen] = useState(false)
  const [yearlyYear, setYearlyYear] = useState(now.year)

  const isCurrent = year === now.year && month === now.month

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, rented: 0, vacant: 0, late: 0, unpaid: 0, paid: 0 }
    for (const s of data || []) {
      c.all++
      if (s.tenant_id) c.rented++
      else c.vacant++
      if (s.status === 'late') c.late++
      if (s.status === 'unpaid') c.unpaid++
      if (s.status === 'paid' || s.status === 'partial') c.paid++
    }
    return c
  }, [data])

  const list = useMemo(() => {
    const nq = normalizeArabic(q)
    return (data || []).filter((s) => {
      if (filter === 'rented' && !s.tenant_id) return false
      if (filter === 'vacant' && s.tenant_id) return false
      if (filter === 'late' && s.status !== 'late') return false
      if (filter === 'unpaid' && s.status !== 'unpaid') return false
      if (filter === 'paid' && s.status !== 'paid' && s.status !== 'partial') return false
      if (nq && !normalizeArabic(s.code).includes(nq) && !normalizeArabic(s.tenant_name || '').includes(nq) && !(s.tenant_phone || '').includes(nq)) return false
      return true
    })
  }, [data, q, filter])

  const tenantOf = (s: StoreRow): Tenant => ({
    id: s.tenant_id!,
    full_name: s.tenant_name || '',
    phone: s.tenant_phone,
    email: null,
    store_id: s.id,
    store_code: s.code,
    region_id: s.region_id,
    region_name: s.region_name || null,
    type: null,
    created_at: s.contract_start || ''
  })

  const openTenantEdit = async (s: StoreRow) => {
    // نجلب البيانات الكاملة (البريد والصفة) قبل التعديل
    const all = await tryApi<Tenant[]>('tenants:list', regionId)
    setTenantDlg({ store: s, tenant: all?.find((t) => t.id === s.tenant_id) || tenantOf(s) })
  }

  const removeTenant = async (s: StoreRow) => {
    if (!(await confirm({ title: 'إنهاء عقد المستأجر', danger: true, confirmText: 'حذف المستأجر', message: `سيُحذف المستأجر "${s.tenant_name}" من المظلة ${s.code} مع جميع مدفوعاته وإيراداتها في الخزينة، وتصبح المظلة شاغرة.` }))) return
    if ((await tryApi('tenants:delete', s.tenant_id)) !== undefined) {
      toast.success('تم حذف المستأجر')
      reload()
    }
  }

  const removeStore = async (s: StoreRow) => {
    const hasData = !!s.tenant_id
    const ok = await confirm({
      title: `حذف المظلة ${s.code}`,
      danger: true,
      confirmText: 'حذف نهائي',
      message: hasData ? (
        <>سيتم أولاً فتح <b>تقرير أرشيفي</b> بمدفوعات وديون المظلة للطباعة، ثم تُحذف المظلة مع المستأجر "{s.tenant_name}" وجميع المدفوعات نهائياً.</>
      ) : (
        'هل تريد حذف هذه المظلة الشاغرة؟'
      )
    })
    if (!ok) return
    if (hasData) await tryApi('print:storeArchive', s.id)
    if ((await tryApi('stores:delete', s.id)) !== undefined) {
      toast.success('تم حذف المظلة')
      reload()
    }
  }

  const printList = () => {
    printTable({
      title: `مظلات قاطع ${region?.name}`,
      subtitle: `الحالة عن شهر ${AR_MONTHS[month]} ${year}`,
      headers: ['رقم المظلة', 'المستأجر', 'الهاتف', 'الإيجار', 'بداية العقد', 'الحالة', 'شهور غير مدفوعة'],
      rows: list.map((s) => [s.code, s.tenant_name || 'شاغرة', s.tenant_phone || '', money(s.rent_amount), s.contract_start?.slice(0, 10) || '', STATUS_META[s.status].label, s.debt_months || '']),
      footer: ['', `${list.length} مظلة`, '', money(list.reduce((a, s) => a + s.rent_amount, 0)), '', '', '']
    })
  }

  const printYearly = async () => {
    const grid = await tryApi<{ code: string; tenant_name: string | null; rent_amount: number; months: string[] }[]>('stores:yearly', regionId, yearlyYear)
    if (!grid) return
    const label = { paid: 'مدفوع', unpaid: 'غير مدفوع', none: '—' } as Record<string, string>
    printTable({
      title: `الجرد السنوي ${yearlyYear} — ${region?.name}`,
      landscape: true,
      headers: ['المستأجر', 'رقم المظلة', 'الإيجار', ...AR_MONTHS.slice(1)],
      rows: grid.map((g) => [g.tenant_name || '—', g.code, money(g.rent_amount), ...g.months.map((m) => label[m])]),
      rowClasses: grid.map((g) => ['', '', '', ...g.months])
    })
    setYearlyOpen(false)
  }

  const FILTERS: { value: Filter; label: string }[] = [
    { value: 'all', label: `الكل ${counts.all}` },
    { value: 'rented', label: `مؤجّرة ${counts.rented}` },
    { value: 'vacant', label: `شاغرة ${counts.vacant}` },
    { value: 'paid', label: `مدفوع ${counts.paid}` },
    { value: 'unpaid', label: `لم يُدفع ${counts.unpaid}` },
    { value: 'late', label: `متأخر ${counts.late}` }
  ]

  return (
    <div className="fade-in" onClick={() => setMenu(null)}>
      <PageHeader
        back={
          <button className="btn btn-outline btn-icon" onClick={() => nav('/regions')} title="رجوع للقواطع">
            <ArrowRight className="h-4 w-4" />
          </button>
        }
        icon={<Store className="h-5 w-5" />}
        title={region ? `مظلات ${region.name}` : '...'}
        subtitle={`${counts.all} مظلة • ${counts.rented} مؤجّرة • ${counts.vacant} شاغرة`}
        actions={
          <>
            <button className="btn btn-outline" onClick={printList}>
              <Printer className="h-4 w-4" /> طباعة القائمة
            </button>
            <button className="btn btn-outline" onClick={() => setYearlyOpen(true)}>
              <Printer className="h-4 w-4" /> الجرد السنوي
            </button>
            {can('stores', 'add') && (
              <button className="btn btn-primary" onClick={() => setStoreDlg({ open: true, store: null })}>
                <Plus className="h-4 w-4" /> إضافة مظلة
              </button>
            )}
          </>
        }
      />

      <div className="card">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
          <SearchBox value={q} onChange={setQ} placeholder="ابحث برقم المظلة أو اسم المستأجر أو الهاتف..." />
          <Segmented value={filter} onChange={setFilter} options={FILTERS} />
          <div className="ms-auto flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-500">الحالة عن:</span>
            <MonthSelect value={month} onChange={(m) => setMonth(m || now.month)} />
            <YearSelect value={year} onChange={(y) => setYear(y || now.year)} />
            {!isCurrent && (
              <button className="btn btn-ghost btn-sm" onClick={() => { setYear(now.year); setMonth(now.month) }}>
                الشهر الحالي
              </button>
            )}
          </div>
        </div>

        {loading && !data ? (
          <Loading />
        ) : !list.length ? (
          <Empty
            icon={<Store className="h-7 w-7" />}
            title={data?.length ? 'لا توجد نتائج مطابقة' : 'لا توجد مظلات في هذا القاطع'}
            action={!data?.length && can('stores', 'add') && <button className="btn btn-primary" onClick={() => setStoreDlg({ open: true, store: null })}><Plus className="h-4 w-4" /> إضافة مظلة</button>}
          />
        ) : (
          <div className="table-wrap max-h-[calc(100vh-290px)]">
            <table className="tbl">
              <thead>
                <tr>
                  <th>رقم المظلة</th>
                  <th>المستأجر</th>
                  <th>الإيجار</th>
                  <th>بداية العقد</th>
                  <th>الحالة</th>
                  <th>متأخرات</th>
                  <th className="w-56"></th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <span className="num inline-grid h-8 min-w-[2.5rem] place-items-center rounded-lg bg-slate-100 px-2 font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">{s.code}</span>
                    </td>
                    <td>
                      {s.tenant_name ? (
                        <div>
                          <div className="font-semibold text-slate-800 dark:text-slate-100">{s.tenant_name}</div>
                          {s.tenant_phone && <div className="num text-xs text-slate-500" dir="ltr">{s.tenant_phone}</div>}
                        </div>
                      ) : (
                        <span className="text-slate-400">— شاغر —</span>
                      )}
                    </td>
                    <td className="num font-semibold">{money(s.rent_amount)} <span className="text-xs font-normal text-slate-400">{cur}</span></td>
                    <td className="num text-slate-500">{s.contract_start?.slice(0, 10) || '—'}</td>
                    <td><StatusBadge status={s.status} /></td>
                    <td className="num">
                      {s.debt_months > 0 ? <span className={clsx('font-bold', s.debt_months > 1 ? 'text-rose-600' : 'text-amber-600')}>{s.debt_months} شهر</span> : <span className="text-slate-300">—</span>}
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1.5">
                        {s.tenant_id ? (
                          <>
                            {can('payments', 'add') && (
                              <button className="btn btn-success btn-sm" onClick={() => setPay(s)}>
                                <CreditCard className="h-3.5 w-3.5" /> سداد
                              </button>
                            )}
                            {can('payments') && (
                              <button className="btn btn-outline btn-sm" onClick={() => setHist(s)}>
                                <History className="h-3.5 w-3.5" /> السجل
                              </button>
                            )}
                          </>
                        ) : (
                          can('tenants', 'add') && (
                            <button className="btn btn-sm bg-amber-500 text-white hover:bg-amber-600" onClick={() => setTenantDlg({ store: s })}>
                              <UserPlus className="h-3.5 w-3.5" /> تعيين مستأجر
                            </button>
                          )
                        )}
                        {(can('stores', 'edit') || can('stores', 'delete') || can('tenants', 'edit')) && (
                          <div className="relative" onClick={(e) => e.stopPropagation()}>
                            <button className="btn btn-ghost btn-icon h-8 w-8" onClick={() => setMenu(menu === s.id ? null : s.id)}>
                              <MoreVertical className="h-4 w-4" />
                            </button>
                            {menu === s.id && (
                              <div className="pop-in absolute end-0 top-9 z-20 w-48 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                                {can('stores', 'edit') && (
                                  <MenuItem icon={<Pencil />} onClick={() => { setMenu(null); setStoreDlg({ open: true, store: s }) }}>تعديل المظلة</MenuItem>
                                )}
                                {s.tenant_id && can('tenants', 'edit') && (
                                  <MenuItem icon={<UserCog />} onClick={() => { setMenu(null); openTenantEdit(s) }}>تعديل المستأجر</MenuItem>
                                )}
                                {s.tenant_id && can('tenants', 'delete') && (
                                  <MenuItem danger icon={<Trash2 />} onClick={() => { setMenu(null); removeTenant(s) }}>حذف المستأجر</MenuItem>
                                )}
                                {can('stores', 'delete') && (
                                  <MenuItem danger icon={<Trash2 />} onClick={() => { setMenu(null); removeStore(s) }}>حذف المظلة</MenuItem>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.length > 0 && (
          <div className="flex flex-wrap items-center gap-4 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span>المعروض: <b className="num">{list.length}</b></span>
            <span>مجموع الإيجارات الشهرية: <b className="num">{money(list.filter((s) => s.tenant_id).reduce((a, s) => a + s.rent_amount, 0))} {cur}</b></span>
          </div>
        )}
      </div>

      <StoreDialog open={storeDlg.open} store={storeDlg.store} regionId={regionId} onClose={() => setStoreDlg({ open: false })} onSaved={reload} />
      <TenantDialog
        open={!!tenantDlg}
        onClose={() => setTenantDlg(null)}
        storeId={tenantDlg?.store.id}
        storeLabel={tenantDlg ? `مظلة ${tenantDlg.store.code}` : ''}
        tenant={tenantDlg?.tenant}
        onSaved={reload}
      />
      <PayDialog open={!!pay} store={pay} onClose={() => setPay(null)} onPaid={reload} />
      <HistoryDialog open={!!hist} store={hist} onClose={() => setHist(null)} onChanged={reload} />
      <Modal
        open={yearlyOpen}
        onClose={() => setYearlyOpen(false)}
        size="sm"
        title="طباعة الجرد السنوي"
        icon={<Printer className="h-5 w-5" />}
        footer={
          <>
            <button className="btn btn-soft" onClick={() => setYearlyOpen(false)}>إلغاء</button>
            <button className="btn btn-primary" onClick={printYearly}>طباعة</button>
          </>
        }
      >
        <Field label="السنة">
          <YearSelect value={yearlyYear} onChange={(y) => setYearlyYear(y || now.year)} className="w-full" />
        </Field>
      </Modal>
    </div>
  )
}

function MenuItem({ icon, children, onClick, danger }: { icon: React.ReactElement; children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        'flex w-full items-center gap-2.5 px-3.5 py-2 text-start text-sm font-semibold transition [&>svg]:h-4 [&>svg]:w-4',
        danger ? 'text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10' : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800'
      )}
    >
      {icon}
      {children}
    </button>
  )
}
