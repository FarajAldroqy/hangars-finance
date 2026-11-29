import { useMemo, useState } from 'react'
import { Receipt, Printer, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printReceipt, printTable } from '@/lib/print'
import { confirm, Empty, Loading, MonthSelect, PageHeader, SearchBox, Segmented, Select, YearSelect } from '@/components/ui'
import { AR_MONTHS, money, normalizeArabic } from '@shared/format'
import type { Payment } from '@shared/types'

export default function Payments() {
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const now = currentYm()
  const [year, setYear] = useState<number | null>(now.year)
  const [month, setMonth] = useState<number | null>(now.month)
  const [region, setRegion] = useState<number | null>(null)
  const [by, setBy] = useState<'paid' | 'rent'>('paid')
  const [q, setQ] = useState('')
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])
  const { data, loading, reload } = useApi<Payment[]>('payments:list', [{ year, month, region_id: region, by }])

  const list = useMemo(() => {
    const nq = normalizeArabic(q)
    return (data || []).filter(
      (p) => !nq || normalizeArabic(p.tenant_name || '').includes(nq) || normalizeArabic(p.store_code || '').includes(nq) || (p.receipt_number || '').includes(q)
    )
  }, [data, q])
  const total = list.reduce((s, p) => s + p.amount, 0)
  const receipts = new Set(list.map((p) => p.receipt_number)).size

  const delReceipt = async (rn: string) => {
    const n = data?.filter((p) => p.receipt_number === rn).length
    if (!(await confirm({ title: 'حذف إيصال', danger: true, confirmText: 'حذف', message: `سيتم حذف الإيصال ${rn} وجميع دفعاته (${n}) وإيراداتها من الخزينة.` }))) return
    if ((await tryApi('payments:deleteReceipt', rn)) !== undefined) {
      toast.success('تم حذف الإيصال')
      reload()
    }
  }

  const period = year ? (month ? `${AR_MONTHS[month]} ${year}` : `سنة ${year}`) : 'كل الفترات'
  const print = () =>
    printTable({
      title: 'تقرير المدفوعات',
      subtitle: `${by === 'paid' ? 'حسب تاريخ الدفع' : 'حسب شهر الإيجار'} — ${period}${region ? ' — ' + regions?.find((r) => r.id === region)?.name : ''}`,
      headers: ['رقم الإيصال', 'عن شهر', 'المنطقة', 'المتجر', 'المستأجر', 'المبلغ', 'تاريخ الدفع', 'الملاحظات'],
      rows: list.map((p) => [p.receipt_number || '', `${p.month}/${p.year}`, p.region_name || '', p.store_code || '', p.tenant_name || '', money(p.amount), p.created_at.slice(0, 16), p.note || '']),
      footer: ['المجموع', '', '', '', '', money(total), '', ''],
      landscape: true
    })

  return (
    <div className="fade-in">
      <PageHeader
        icon={<Receipt className="h-5 w-5" />}
        title="المدفوعات والإيصالات"
        subtitle={`${list.length} دفعة • ${receipts} إيصال • ${money(total)} ${cur}`}
        actions={
          <button className="btn btn-outline" onClick={print}>
            <Printer className="h-4 w-4" /> طباعة الجرد
          </button>
        }
      />
      <div className="card">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
          <SearchBox value={q} onChange={setQ} placeholder="مستأجر، متجر، رقم إيصال..." />
          <Segmented value={by} onChange={setBy} options={[{ value: 'paid', label: 'حسب تاريخ الدفع' }, { value: 'rent', label: 'حسب شهر الإيجار' }]} />
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <Select className="w-44" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
              <option value="">جميع المناطق</option>
              {regions?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <MonthSelect value={month} onChange={setMonth} allowAll />
            <YearSelect value={year} onChange={setYear} allowAll />
          </div>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !list.length ? (
          <Empty icon={<Receipt className="h-7 w-7" />} title="لا توجد مدفوعات في هذه الفترة" />
        ) : (
          <div className="table-wrap max-h-[calc(100vh-260px)]">
            <table className="tbl">
              <thead>
                <tr>
                  <th>رقم الإيصال</th>
                  <th>عن شهر</th>
                  <th>المستأجر</th>
                  <th>المتجر</th>
                  <th>المبلغ</th>
                  <th>تاريخ الدفع</th>
                  <th>ملاحظات</th>
                  <th className="w-24"></th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td className="num font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">{p.receipt_number}</td>
                    <td className="font-semibold">{AR_MONTHS[p.month]} {p.year}</td>
                    <td>{p.tenant_name}</td>
                    <td>
                      <span className="num font-bold">{p.store_code}</span> <span className="text-xs text-slate-400">• {p.region_name}</span>
                    </td>
                    <td className="num font-bold text-emerald-600 dark:text-emerald-400">{money(p.amount)}</td>
                    <td className="num text-xs text-slate-500">{p.created_at.slice(0, 16)}</td>
                    <td className="max-w-[16rem] truncate text-xs text-slate-500" title={p.note || ''}>{p.note}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <button className="btn btn-ghost btn-icon h-8 w-8" title="طباعة الإيصال" onClick={() => printReceipt(p.receipt_number!)}>
                          <Printer className="h-3.5 w-3.5" />
                        </button>
                        {can('payments', 'delete') && (
                          <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف الإيصال" onClick={() => delReceipt(p.receipt_number!)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4}>المجموع</td>
                  <td className="num text-emerald-600">{money(total)}</td>
                  <td colSpan={3}></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
