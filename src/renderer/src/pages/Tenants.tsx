import { useMemo, useState } from 'react'
import { Users, Plus, Pencil, Trash2, Printer, Phone } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, useDebounced, usePagination } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTable } from '@/lib/print'
import { confirm, Empty, Loading, PageHeader, Pager, SearchBox, Select } from '@/components/ui'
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

  // نص البحث يُجهَّز مرة واحدة لكل مستأجر، والبحث يُؤجَّل حتى يتوقف المستخدم عن الكتابة
  const dq = useDebounced(q, 200)
  const indexed = useMemo(
    () => (data || []).map((t) => ({ t, key: `${normalizeArabic(t.full_name)}\n${t.phone || ''}\n${normalizeArabic(t.store_code || '')}` })),
    [data]
  )
  const list = useMemo(() => {
    const nq = normalizeArabic(dq)
    return nq ? indexed.filter((x) => x.key.includes(nq)).map((x) => x.t) : indexed.map((x) => x.t)
  }, [indexed, dq])
  const pg = usePagination(list, `${region}|${dq}`)

  const remove = async (t: Tenant) => {
    if (!(await confirm({ title: 'حذف مستأجر', danger: true, confirmText: 'حذف', message: `سيُحذف "${t.full_name}" مع جميع مدفوعاته وإيراداتها في الخزينة، وتصبح المظلة ${t.store_code || ''} شاغرة.` }))) return
    if ((await tryApi('tenants:delete', t.id)) !== undefined) {
      toast.success('تم حذف المستأجر')
      reload()
    }
  }

  const print = () =>
    printTable({
      title: 'قائمة المستأجرين',
      subtitle: region ? regions?.find((r) => r.id === region)?.name : 'جميع القواطع',
      headers: ['الاسم', 'الهاتف', 'البريد', 'الصفة', 'القاطع', 'رقم المظلة', 'بداية العقد'],
      rows: list.map((t) => [t.full_name, t.phone || '', t.email || '', t.type || '', t.region_name || '', t.store_code || '', t.created_at.slice(0, 10)])
    })

  return (
    <div>
      <PageHeader
        icon={<Users className="h-5 w-5" />}
        title="المستأجرون"
        subtitle={dq && data ? `${list.length} من ${data.length} مستأجر` : `${data?.length ?? 0} مستأجر`}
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
      <div className="card card-table" data-paged>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-3 dark:border-slate-800 xl:p-4">
          <SearchBox value={q} onChange={setQ} placeholder="ابحث بالاسم أو الهاتف أو رقم المظلة..." />
          <Select className="w-52" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
            <option value="">جميع القواطع</option>
            {regions?.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </Select>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !list.length ? (
          <Empty icon={<Users className="h-7 w-7" />} title={data?.length ? 'لا توجد نتائج' : 'لا يوجد مستأجرون بعد'} hint={!data?.length && 'يمكنك تعيين مستأجر لأي مظلة شاغرة'} />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>المستأجر</th>
                  <th>الهاتف</th>
                  <th>الصفة</th>
                  <th>القاطع</th>
                  <th>المظلة</th>
                  <th>بداية العقد</th>
                  <th className="w-24"></th>
                </tr>
              </thead>
              <tbody>
                {pg.rows.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-amber-500 text-sm font-bold text-white">{t.full_name.charAt(0)}</div>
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
        <Pager page={pg.page} pages={pg.pages} total={pg.total} size={pg.size} onPage={pg.setPage} onSize={pg.setSize} unit="مستأجر" />
      </div>
      <TenantDialog open={!!dlg} onClose={() => setDlg(null)} tenant={dlg?.tenant} onSaved={reload} />
    </div>
  )
}
