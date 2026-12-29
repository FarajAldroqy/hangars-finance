import { useMemo, useState } from 'react'
import { Receipt, Printer, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, useBusy, useDebounced, usePagedApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printPayments, printReceipt } from '@/lib/print'
import { confirm, Empty, Loading, MonthSelect, PageHeader, Pager, SearchBox, Segmented, Select, Spinner, YearSelect } from '@/components/ui'
import { AR_MONTHS, money } from '@shared/format'
import type { Payment, PaymentFilter, PaymentsSummary } from '@shared/types'

export default function Payments() {
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const now = currentYm()
  const [year, setYear] = useState<number | null>(now.year)
  const [month, setMonth] = useState<number | null>(now.month)
  const [region, setRegion] = useState<number | null>(null)
  const [by, setBy] = useState<'paid' | 'rent'>('paid')
  const [q, setQ] = useState('')
  const dq = useDebounced(q, 250)
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])

  // الفلترة والبحث والتقسيم إلى صفحات تتم في قاعدة البيانات: تُحمَّل صفحة واحدة فقط مهما كان عدد الدفعات،
  // والمجاميع تُحسب هناك عن كل ما يطابق الفلتر (لا عن الصفوف المعروضة فقط)
  const filter = useMemo<PaymentFilter>(() => ({ year, month, region_id: region, by, q: dq.trim() }), [year, month, region, by, dq])
  const list = usePagedApi<Payment>('payments:list', [filter])
  const { data: summary, reload: reloadSummary } = useApi<PaymentsSummary>('payments:summary', [filter])
  const [busy, runBusy] = useBusy()

  const rows = list.rows
  const total = summary?.sum ?? 0

  const delReceipt = (rn: string) =>
    runBusy(async () => {
      if (!(await confirm({ title: 'حذف إيصال', danger: true, confirmText: 'حذف', message: `سيتم حذف الإيصال ${rn} وجميع دفعاته وإيراداتها من الخزينة.` }))) return
      const n = await tryApi<number>('payments:deleteReceipt', rn)
      if (n !== undefined) {
        toast.success(`تم حذف الإيصال (${n} دفعة)`)
        list.reload()
        reloadSummary()
      }
    })

  const period = year ? (month ? `${AR_MONTHS[month]} ${year}` : `سنة ${year}`) : 'كل الفترات'

  return (
    <div>
      <PageHeader
        icon={<Receipt className="h-5 w-5" />}
        title="المدفوعات والإيصالات"
        subtitle={summary ? `${summary.total.toLocaleString('en-US')} دفعة • ${summary.receipts.toLocaleString('en-US')} إيصال • ${money(summary.sum)} ${cur} — ${period}` : period}
        actions={
          <button className="btn btn-outline" onClick={() => printPayments(filter)}>
            <Printer className="h-4 w-4" /> طباعة الجرد
          </button>
        }
      />
      <div className="card card-table" data-paged>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-3 dark:border-slate-800 xl:p-4">
          <SearchBox value={q} onChange={setQ} placeholder="مستأجر، مظلة، رقم إيصال..." />
          <Segmented value={by} onChange={setBy} options={[{ value: 'paid', label: 'حسب تاريخ الدفع' }, { value: 'rent', label: 'حسب شهر الإيجار' }]} />
          {list.loading && rows && <Spinner className="h-4 w-4 text-slate-400" />}
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <Select className="w-44" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
              <option value="">جميع القواطع</option>
              {regions?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <MonthSelect value={month} onChange={setMonth} allowAll />
            <YearSelect value={year} onChange={setYear} allowAll />
          </div>
        </div>
        {!rows ? (
          <Loading />
        ) : !rows.length ? (
          <Empty icon={<Receipt className="h-7 w-7" />} title={dq.trim() ? 'لا توجد نتائج مطابقة للبحث' : 'لا توجد مدفوعات في هذه الفترة'} />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>رقم الإيصال</th>
                  <th>عن شهر</th>
                  <th>المستأجر</th>
                  <th>المظلة</th>
                  <th>المبلغ</th>
                  <th>تاريخ الدفع</th>
                  <th>ملاحظات</th>
                  <th className="w-24"></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="num font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">{p.receipt_number}</td>
                    <td className="whitespace-nowrap font-semibold">{AR_MONTHS[p.month]} {p.year}</td>
                    <td>{p.tenant_name}</td>
                    <td>
                      <span className="num font-bold">{p.store_code}</span> <span className="text-xs text-slate-400">• {p.region_name}</span>
                    </td>
                    <td className="num font-bold text-emerald-600 dark:text-emerald-400">{money(p.amount)}</td>
                    <td className="num whitespace-nowrap text-xs text-slate-500">{p.created_at.slice(0, 16)}</td>
                    <td className="text-xs text-slate-500" title={p.note || ''}><div className="line-clamp-2 max-w-[16rem] break-words">{p.note}</div></td>
                    <td>
                      <div className="flex justify-end gap-1">
                        {p.receipt_number && (
                          <button className="btn btn-ghost btn-icon h-8 w-8" title="طباعة الإيصال" onClick={() => printReceipt(p.receipt_number!)}>
                            <Printer className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {p.receipt_number && can('payments', 'delete') && (
                          <button className="btn btn-ghost btn-icon h-8 w-8 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="حذف الإيصال" disabled={busy} onClick={() => delReceipt(p.receipt_number!)}>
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
                  <td colSpan={4}>المجموع ({(summary?.total ?? list.total).toLocaleString('en-US')} دفعة)</td>
                  <td className="num text-emerald-600">{money(total)}</td>
                  <td colSpan={3}></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <Pager page={list.page} pages={list.pages} total={list.total} size={list.size} onPage={list.setPage} onSize={list.setSize} unit="دفعة" />
      </div>
    </div>
  )
}
