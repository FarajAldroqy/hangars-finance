import { useMemo, useState } from 'react'
import { CalendarDays, Plus, Minus, Printer, Trash2, Eye } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, useBusy, usePagination, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printDailyDetails, printTable } from '@/lib/print'
import { clsx, confirm, Empty, Loading, Modal, MonthSelect, PageHeader, Pager, Segmented, Select, YearSelect } from '@/components/ui'
import { MoneyDialog } from '@/components/MoneyDialog'
import { AR_MONTHS, money } from '@shared/format'
import type { DailyFilter, DailyRow, DailyTx } from '@shared/types'

type TypeF = 'all' | 'income' | 'expense'

export default function Daily() {
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const now = currentYm()
  const [year, setYear] = useState<number | null>(now.year)
  const [month, setMonth] = useState<number | null>(now.month)
  const [region, setRegion] = useState<number | null>(null)
  const [type, setType] = useState<TypeF>('all')
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])
  const filter = useMemo<DailyFilter>(() => ({ year, month: year ? month : null, region_id: region, type }), [year, month, region, type])
  const { data, loading, reload } = useApi<DailyRow[]>('daily:rows', [filter])
  const [dlg, setDlg] = useState<'income' | 'expense' | null>(null)
  const [day, setDay] = useState<DailyRow | null>(null)
  const { data: details, reload: reloadDetails } = useApi<DailyTx[]>('daily:details', [day?.date, region, type], !!day)

  const rows = useMemo(() => data || [], [data])
  const tot = useMemo(
    () => rows.reduce((a, r) => ({ income: a.income + r.income, expense: a.expense + r.expense, net: a.net + r.net }), { income: 0, expense: 0, net: 0 }),
    [rows]
  )
  // تُرسم صفحة واحدة من الأيام؛ الإجماليات عن كل أيام الفترة
  const pg = usePagination(rows, JSON.stringify(filter))
  const [busy, runBusy] = useBusy()
  // أرقام اليوم المفتوح تُؤخذ من البيانات الحالية، فتتحدّث بعد حذف عملية منه
  const live: DailyRow | null = day ? rows.find((r) => r.date === day.date) || { ...day, income: 0, expense: 0, net: 0, count: 0 } : null
  const regionName = region ? regions?.find((r) => r.id === region)?.name : 'جميع القواطع'
  const period = year ? (month ? `${AR_MONTHS[month]} ${year}` : `سنة ${year}`) : 'كل الفترات'

  const removeTx = (t: DailyTx) =>
    runBusy(async () => {
      if (!(await confirm({ title: 'حذف عملية', danger: true, confirmText: 'حذف', message: `حذف ${t.type === 'income' ? 'الإيراد' : 'المصروف'} بمبلغ ${money(t.amount)}${t.note ? ` (${t.note})` : ''} من الجباية والخزينة؟` }))) return
      if ((await tryApi('daily:delete', t.id)) !== undefined) {
        toast.success('تم حذف العملية')
        reload()
        reloadDetails()
      }
    })

  const print = (detailed: boolean) => {
    if (!detailed) {
      return printTable({
        title: 'تقرير الجباية اليومية',
        subtitle: `${regionName} — ${period}`,
        headers: ['اليوم', 'التاريخ', 'الإيرادات', 'المصروفات', 'الصافي', 'عدد العمليات'],
        rows: rows.map((r) => [r.day_name, r.date, money(r.income), money(r.expense), money(r.net), r.count]),
        footer: ['الإجمالي', '', money(tot.income), money(tot.expense), money(tot.net), '']
      })
    }
    // التفصيلي يُبنى في العملية الرئيسية باستعلام واحد (كان: طلب مستقل لكل يوم من أيام الفترة)
    return printDailyDetails(filter)
  }

  const printDay = () => {
    if (!live || !details) return
    const day = live
    printTable({
      title: `تفاصيل حركة يوم ${day.day_name} ${day.date}`,
      subtitle: regionName,
      headers: ['الوقت', 'القاطع', 'النوع', 'المبلغ', 'البيان'],
      rows: details.map((t) => [t.created_at.slice(11, 16), t.region_name || 'عام', t.type === 'income' ? 'إيراد' : 'مصروف', money(t.amount), t.note || '']),
      footer: ['', '', 'الصافي', money(day.net), `إيرادات ${money(day.income)} — مصروفات ${money(day.expense)}`]
    })
  }

  const add = async (kind: 'income' | 'expense', a: number, note: string, rid: number | null) => {
    const ok = (await tryApi('daily:add', kind, a, rid, note)) !== undefined
    if (ok) {
      toast.success(kind === 'income' ? 'تمت إضافة الإيراد للجباية والخزينة' : 'تمت إضافة المصروف للجباية والخزينة')
      reload()
    }
    return ok
  }

  return (
    <div>
      <PageHeader
        icon={<CalendarDays className="h-5 w-5" />}
        title="الجباية اليومية"
        subtitle="إيرادات ومصروفات يومية لكل قاطع — تُسجَّل تلقائياً في الخزينة"
        actions={
          <>
            <button className="btn btn-outline" onClick={() => print(false)}><Printer className="h-4 w-4" /> ملخص</button>
            <button className="btn btn-outline" onClick={() => print(true)}><Printer className="h-4 w-4" /> تفصيلي</button>
            {can('daily', 'add') && (
              <>
                <button className="btn btn-success" onClick={() => setDlg('income')}><Plus className="h-4 w-4" /> إيراد</button>
                <button className="btn btn-danger" onClick={() => setDlg('expense')}><Minus className="h-4 w-4" /> مصروف</button>
              </>
            )}
          </>
        }
      />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Summary label={`إيرادات ${period}`} value={tot.income} cls="text-emerald-600 dark:text-emerald-400" cur={cur} />
        <Summary label={`مصروفات ${period}`} value={tot.expense} cls="text-rose-600 dark:text-rose-400" cur={cur} />
        <Summary label="الصافي" value={tot.net} cls={tot.net >= 0 ? 'text-brand-600 dark:text-brand-400' : 'text-rose-600'} cur={cur} />
      </div>

      <div className="card card-table" data-paged>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-3 dark:border-slate-800 xl:p-4">
          <Select className="w-48" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
            <option value="">جميع القواطع</option>
            {regions?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <Segmented value={type} onChange={setType} options={[{ value: 'all', label: 'الكل' }, { value: 'income', label: 'إيرادات فقط' }, { value: 'expense', label: 'مصروفات فقط' }]} />
          <div className="ms-auto flex gap-2">
            <MonthSelect value={month} onChange={setMonth} allowAll />
            <YearSelect value={year} onChange={setYear} allowAll />
          </div>
        </div>
        {loading && !data ? (
          <Loading />
        ) : !rows.length ? (
          <Empty icon={<CalendarDays className="h-7 w-7" />} title="لا توجد حركات في هذه الفترة" />
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>اليوم</th>
                  <th>التاريخ</th>
                  <th>الإيرادات</th>
                  <th>المصروفات</th>
                  <th>الصافي</th>
                  <th>العمليات</th>
                  <th className="w-24"></th>
                </tr>
              </thead>
              <tbody>
                {pg.rows.map((r) => (
                  <tr key={r.date} className="cursor-pointer" onDoubleClick={() => setDay(r)}>
                    <td className="font-semibold">{r.day_name}</td>
                    <td className="num">{r.date}</td>
                    <td className="num font-semibold text-emerald-600 dark:text-emerald-400">{money(r.income)}</td>
                    <td className="num font-semibold text-rose-600 dark:text-rose-400">{money(r.expense)}</td>
                    <td className={clsx('num font-bold', r.net >= 0 ? 'text-slate-800 dark:text-slate-100' : 'text-rose-600')}>{money(r.net)}</td>
                    <td><span className="badge bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">{r.count}</span></td>
                    <td>
                      <button className="btn btn-ghost btn-sm" onClick={() => setDay(r)}><Eye className="h-3.5 w-3.5" /> التفاصيل</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>الإجمالي</td>
                  <td className="num text-emerald-600">{money(tot.income)}</td>
                  <td className="num text-rose-600">{money(tot.expense)}</td>
                  <td className="num">{money(tot.net)}</td>
                  <td colSpan={2}></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <Pager page={pg.page} pages={pg.pages} total={pg.total} size={pg.size} onPage={pg.setPage} onSize={pg.setSize} unit="يوم" />
      </div>

      <MoneyDialog open={dlg === 'income'} onClose={() => setDlg(null)} title="إضافة إيراد يومي" icon={<Plus className="h-5 w-5" />} tone="success" reasonLabel="الملاحظة" reasonRequired={false} regions={regions} defaultRegion={region} onSubmit={(a, r, rid) => add('income', a, r, rid)} />
      <MoneyDialog open={dlg === 'expense'} onClose={() => setDlg(null)} title="إضافة مصروف يومي" icon={<Minus className="h-5 w-5" />} tone="danger" reasonLabel="الملاحظة" reasonRequired={false} regions={regions} defaultRegion={region} onSubmit={(a, r, rid) => add('expense', a, r, rid)} />

      <Modal
        open={!!day}
        onClose={() => setDay(null)}
        size="lg"
        icon={<CalendarDays className="h-5 w-5" />}
        title={day ? `حركة يوم ${day.day_name} ${day.date} — ${regionName}` : ''}
        footer={<button className="btn btn-outline" onClick={printDay}><Printer className="h-4 w-4" /> طباعة تفاصيل اليوم</button>}
      >
        {live && (
          <div className="mb-4 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-500/10"><div className="num text-lg font-extrabold text-emerald-600">{money(live.income)}</div><div className="text-xs text-slate-500">الإيرادات</div></div>
            <div className="rounded-xl bg-rose-50 p-3 dark:bg-rose-500/10"><div className="num text-lg font-extrabold text-rose-600">{money(live.expense)}</div><div className="text-xs text-slate-500">المصروفات</div></div>
            <div className="rounded-xl bg-brand-50 p-3 dark:bg-brand-500/10"><div className="num text-lg font-extrabold text-brand-600">{money(live.net)}</div><div className="text-xs text-slate-500">الصافي</div></div>
          </div>
        )}
        {!details ? (
          <Loading />
        ) : !details.length ? (
          <Empty title="لا توجد عمليات" />
        ) : (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800">
            <table className="tbl">
              <thead>
                <tr><th>الوقت</th><th>النوع</th><th>القاطع</th><th>المبلغ</th><th>البيان</th><th className="w-10"></th></tr>
              </thead>
              <tbody>
                {details.map((t) => (
                  <tr key={t.id}>
                    <td className="num text-xs text-slate-500">{t.created_at.slice(11, 16)}</td>
                    <td>{t.type === 'income' ? <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400">إيراد</span> : <span className="badge bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400">مصروف</span>}</td>
                    <td>{t.region_name || 'عام'}</td>
                    <td className="num font-bold">{money(t.amount)}</td>
                    <td className="text-sm text-slate-600 dark:text-slate-300">{t.note || '—'}</td>
                    <td>
                      {can('daily', 'delete') && (
                        <button className="btn btn-ghost btn-icon h-7 w-7 text-rose-600" title="حذف" disabled={busy} onClick={() => removeTx(t)}><Trash2 className="h-3.5 w-3.5" /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </div>
  )
}

function Summary({ label, value, cls, cur }: { label: string; value: number; cls: string; cur: string }) {
  return (
    <div className="card p-5">
      <div className="text-sm text-slate-500">{label}</div>
      <div className={clsx('num mt-1 text-2xl font-extrabold', cls)}>{money(value)} <span className="text-sm font-semibold text-slate-400">{cur}</span></div>
    </div>
  )
}
