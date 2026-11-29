import { useMemo, useState } from 'react'
import { Users, Plus, Pencil, Trash2, Printer, Phone } from 'lucide-react'
import { toast } from 'sonner'
import { useApi } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTable } from '@/lib/print'
import { confirm, Empty, Loading, PageHeader, SearchBox, Select } from '@/components/ui'
import { TenantDialog } from '@/components/StoreDialogs'
import { normalizeArabic } from '@shared/format'
import type { Tenant } from '@shared/types'

export default function Tenants() {
  const { can } = useAuth()
  const [region, setRegion] = useState<number | null>(null)
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])
  const { data, loading, reload } = useApi<Tenant[]>('tenants:list', [region])
  const [q, setQ] = useState('')
  const [dlg, setDlg] = useState<{ tenant?: Tenant | null } | null>(null)

  const list = useMemo(() => {
    const nq = normalizeArabic(q)
    return (data || []).filter((t) => !nq || normalizeArabic(t.full_name).includes(nq) || (t.phone || '').includes(nq) || normalizeArabic(t.store_code || '').includes(nq))
  }, [data, q])

  const remove = async (t: Tenant) => {
    if (!(await confirm({ title: 'حذف مستأجر', danger: true, confirmText: 'حذف', message: `سيُحذف "${t.full_name}" مع جميع مدفوعاته وإيراداتها في الخزينة، ويصبح المتجر ${t.store_code || ''} شاغراً.` }))) return
    if ((await tryApi('tenants:delete', t.id)) !== undefined) {
      toast.success('تم حذف المستأجر')
      reload()
    }
  }

  const print = () =>
    printTable({
      title: 'قائمة المستأجرين',
      subtitle: region ? regions?.find((r) => r.id === region)?.name : 'جميع المناطق',
      headers: ['الاسم', 'الهاتف', 'البريد', 'الصفة', 'المنطقة', 'رقم المتجر', 'بداية العقد'],
      rows: list.map((t) => [t.full_name, t.phone || '', t.email || '', t.type || '', t.region_name || '', t.store_code || '', t.created_at.slice(0, 10)])
    })

  return (
    <div className="fade-in">
      <PageHeader
        icon={<Users className="h-5 w-5" />}
        title="المستأجرون"
        subtitle={`${data?.length ?? 0} مستأجر`}
        actions={
          <>
            <button className="btn btn-outline" onClick={print}>
              <Printer className="h-4 w-4" /> طباعة
            </button>
            {can('tenants', 'add') && (
              <button className="btn btn-primary" onClick={() => setDlg({})}>
                <Plus className="h-4 w-4" /> مستأجر جديد
              </button>
            )}
          </>
        }
      />
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
          <SearchBox value={q} onChange={setQ} placeholder="ابحث بالاسم أو الهاتف أو رقم المتجر..." />
          <Select className="w-52" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
            <option value="">جميع المناطق</option>
            {regions?.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </Select>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !list.length ? (
          <Empty icon={<Users className="h-7 w-7" />} title={data?.length ? 'لا توجد نتائج' : 'لا يوجد مستأجرون بعد'} hint={!data?.length && 'يمكنك تعيين مستأجر لأي متجر شاغر'} />
        ) : (
          <div className="table-wrap max-h-[calc(100vh-260px)]">
            <table className="tbl">
              <thead>
                <tr>
                  <th>المستأجر</th>
                  <th>الهاتف</th>
                  <th>الصفة</th>
                  <th>المنطقة</th>
                  <th>المتجر</th>
                  <th>بداية العقد</th>
                  <th className="w-24"></th>
                </tr>
              </thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-sm font-bold text-white">{t.full_name.charAt(0)}</div>
                        <div>
                          <div className="font-semibold text-slate-800 dark:text-slate-100">{t.full_name}</div>
                          {t.email && <div className="text-xs text-slate-500">{t.email}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="num" dir="ltr">
                      {t.phone ? <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300"><Phone className="h-3.5 w-3.5 text-slate-400" />{t.phone}</span> : <span className="text-slate-300">—</span>}
                    </td>
                    <td><span className="badge bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">{t.type}</span></td>
                    <td>{t.region_name || '—'}</td>
                    <td className="num font-bold">{t.store_code || '—'}</td>
                    <td className="num text-slate-500">{t.created_at.slice(0, 10)}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        {can('tenants', 'edit') && (
                          <button className="btn btn-ghost btn-icon h-8 w-8" title="تعديل" onClick={() => setDlg({ tenant: t })}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {can('tenants', 'delete') && (
                          <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف" onClick={() => remove(t)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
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
      <TenantDialog open={!!dlg} onClose={() => setDlg(null)} tenant={dlg?.tenant} onSaved={reload} />
    </div>
  )
}
