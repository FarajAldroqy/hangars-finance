import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MapPinned, Plus, Pencil, Trash2, Store, ChevronLeft } from 'lucide-react'
import { toast } from 'sonner'
import { useApi } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { confirm, Empty, Field, Input, Loading, Modal, PageHeader, SearchBox } from '@/components/ui'
import { normalizeArabic } from '@shared/format'
import type { Region } from '@shared/types'

export default function Regions() {
  const { can } = useAuth()
  const nav = useNavigate()
  const { data, loading, reload } = useApi<Region[]>('regions:list', [])
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<{ id?: number; name: string } | null>(null)

  const save = async () => {
    if (!edit) return
    const ok = edit.id ? await tryApi('regions:update', edit.id, edit.name) : await tryApi('regions:create', edit.name)
    if (ok !== undefined) {
      toast.success(edit.id ? 'تم تعديل المنطقة' : 'تمت إضافة المنطقة')
      setEdit(null)
      reload()
    }
  }

  const remove = async (r: Region) => {
    const msg = r.stores_count
      ? `ستُحذف منطقة "${r.name}" مع ${r.stores_count} متجراً وجميع مستأجريها ومدفوعاتها نهائياً. لا يمكن التراجع عن ذلك.`
      : `هل تريد حذف منطقة "${r.name}"؟`
    if (!(await confirm({ title: 'حذف منطقة', message: msg, danger: true, confirmText: 'حذف نهائي' }))) return
    if ((await tryApi('regions:delete', r.id)) !== undefined) {
      toast.success('تم حذف المنطقة')
      reload()
    }
  }

  const list = (data || []).filter((r) => !q || normalizeArabic(r.name).includes(normalizeArabic(q)))

  return (
    <div className="fade-in">
      <PageHeader
        icon={<MapPinned className="h-5 w-5" />}
        title="المناطق والمتاجر"
        subtitle="اختر منطقة لعرض متاجرها وإدارة المستأجرين والسداد"
        actions={
          <>
            <SearchBox value={q} onChange={setQ} placeholder="ابحث عن منطقة..." />
            {can('regions', 'add') && (
              <button className="btn btn-primary" onClick={() => setEdit({ name: '' })}>
                <Plus className="h-4 w-4" /> منطقة جديدة
              </button>
            )}
          </>
        }
      />

      {loading && !data ? (
        <Loading />
      ) : !list.length ? (
        <div className="card">
          <Empty
            icon={<MapPinned className="h-7 w-7" />}
            title={q ? 'لا توجد نتائج' : 'لا توجد مناطق بعد'}
            hint={!q && 'أضف أول منطقة لتبدأ بإضافة المتاجر'}
            action={!q && can('regions', 'add') && <button className="btn btn-primary" onClick={() => setEdit({ name: '' })}><Plus className="h-4 w-4" /> إضافة منطقة</button>}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {list.map((r) => {
            const total = r.stores_count || 0
            const rented = r.rented_count || 0
            const pct = total ? Math.round((rented / total) * 100) : 0
            return (
              <div key={r.id} onClick={() => nav(`/regions/${r.id}`)} className="card group cursor-pointer p-5 transition hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-lg dark:hover:border-brand-500/30">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="grid h-11 w-11 place-items-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">
                      <MapPinned className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="font-extrabold text-slate-900 dark:text-white">{r.name}</div>
                      <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                        <Store className="h-3.5 w-3.5" /> {total} متجر
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-1 opacity-0 transition group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
                    {can('regions', 'edit') && (
                      <button className="btn btn-ghost btn-icon h-8 w-8" title="تعديل" onClick={() => setEdit({ id: r.id, name: r.name })}>
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {can('regions', 'delete') && (
                      <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف" onClick={() => remove(r)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-5">
                  <div className="mb-1.5 flex justify-between text-xs">
                    <span className="text-slate-500">
                      مؤجّر <b className="num text-slate-700 dark:text-slate-200">{rented}</b> • شاغر <b className="num text-slate-700 dark:text-slate-200">{total - rented}</b>
                    </span>
                    <span className="num font-bold text-brand-600 dark:text-brand-400">{pct}%</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div className="h-full rounded-full bg-gradient-to-l from-brand-500 to-cyan-400 transition-all" style={{ width: `${pct}%` }} />
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-end text-xs font-bold text-brand-600 opacity-0 transition group-hover:opacity-100 dark:text-brand-400">
                  عرض المتاجر <ChevronLeft className="h-4 w-4" />
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Modal
        open={!!edit}
        onClose={() => setEdit(null)}
        size="sm"
        icon={<MapPinned className="h-5 w-5" />}
        title={edit?.id ? 'تعديل منطقة' : 'منطقة جديدة'}
        footer={
          <>
            <button className="btn btn-soft" onClick={() => setEdit(null)}>
              إلغاء
            </button>
            <button className="btn btn-primary" disabled={!edit?.name.trim()} onClick={save}>
              حفظ
            </button>
          </>
        }
      >
        <Field label="اسم المنطقة">
          <Input autoFocus value={edit?.name || ''} onChange={(e) => setEdit((s) => s && { ...s, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && save()} />
        </Field>
      </Modal>
    </div>
  )
}
