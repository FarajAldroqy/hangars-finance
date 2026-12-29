import { useEffect, useMemo, useState } from 'react'
import { Wallet, ArrowDownCircle, ArrowUpCircle, Printer, Trash2, TrendingUp, TrendingDown } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, useBusy, usePagedApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTreasury } from '@/lib/print'
import { clsx, confirm, Empty, Input, Loading, MonthSelect, PageHeader, Pager, Select, Spinner, YearSelect } from '@/components/ui'
import { MoneyDialog } from '@/components/MoneyDialog'
import { AR_MONTHS, money } from '@shared/format'
import type { TreasuryEntry, TreasuryFilter, TreasurySummary } from '@shared/types'

type Kind = 'income' | 'expense'

export default function Treasury() {
  const { can, settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const now = currentYm()
  const [year, setYear] = useState<number | null>(now.year)
  const [month, setMonth] = useState<number | null>(now.month)
  const [day, setDay] = useState<number | null>(null)
  const [mode, setMode] = useState<'month' | 'range'>('month')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [region, setRegion] = useState<number | null>(null)
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])
  const filter = useMemo<TreasuryFilter>(
    () =>
      mode === 'range'
        ? { from: from || null, to: to || null, region_id: region }
        : { year, month: year ? month : null, day: year && month ? day : null, region_id: region },
    [mode, from, to, year, month, day, region]
  )
  // الملخص (الرصيد والمجاميع والأعداد) يُحسب في قاعدة البيانات؛ القيود نفسها تُحمَّل صفحةً صفحة في كل قائمة
  const { data, loading, reload } = useApi<TreasurySummary>('treasury:get', [filter])
  const [dlg, setDlg] = useState<Kind | null>(null)
  const [version, setVersion] = useState(0)

  const datePeriod =
    mode === 'range'
      ? from && to ? `من ${from} إلى ${to}` : from ? `من ${from}` : to ? `حتى ${to}` : 'كل الفترات'
      : !year ? 'كل الفترات' : !month ? `سنة ${year}` : day ? `${day}/${month}/${year}` : `${AR_MONTHS[month]} ${year}`
  const regionName = region ? regions?.find((x) => x.id === region)?.name : null
  const period = regionName ? `${datePeriod} — ${regionName}` : datePeriod
  const days = year && month ? new Date(year, month, 0).getDate() : 31

  const changed = () => {
    reload()
    setVersion((v) => v + 1)
  }

  return (
    <div>
      <PageHeader
        icon={<Wallet className="h-5 w-5" />}
        title="الخزينة"
        subtitle="جميع الإيرادات والمصروفات — الإيجارات والجباية والرواتب والقيود اليدوية"
        actions={
          can('treasury', 'add') && (
            <>
              <button className="btn btn-success" onClick={() => setDlg('income')}>
                <ArrowDownCircle className="h-4 w-4" /> إيداع
              </button>
              <button className="btn btn-danger" onClick={() => setDlg('expense')}>
                <ArrowUpCircle className="h-4 w-4" /> سحب / مصروف
              </button>
            </>
          )
        }
      />

      {loading && !data ? (
        <Loading />
      ) : data ? (
        <div className="space-y-4 xl:space-y-6">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="rounded-2xl bg-brand-700 p-5 text-white shadow-soft xl:p-6">
              <div className="flex items-center gap-2 text-sm font-semibold text-white/80">
                <Wallet className="h-4 w-4" /> الرصيد الحالي
              </div>
              <div className="num mt-3 text-3xl font-extrabold xl:text-4xl">{money(data.balance)}</div>
              <div className="mt-1 text-sm text-white/70">{cur}</div>
            </div>
            <div className="card flex items-center gap-4 p-5 xl:p-6">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10"><TrendingUp className="h-6 w-6" /></div>
              <div className="min-w-0">
                <div className="text-sm text-slate-500">إيرادات {period}</div>
                <div className="num text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">{money(data.income_total)}</div>
              </div>
            </div>
            <div className="card flex items-center gap-4 p-5 xl:p-6">
              <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/10"><TrendingDown className="h-6 w-6" /></div>
              <div className="min-w-0">
                <div className="text-sm text-slate-500">مصروفات {period}</div>
                <div className="num text-2xl font-extrabold text-rose-600 dark:text-rose-400">{money(data.expense_total)}</div>
              </div>
            </div>
          </div>

          <div className="card flex flex-wrap items-center gap-2 p-3">
            <span className="px-2 text-sm font-semibold text-slate-500">القاطع:</span>
            <Select className="w-40" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
              <option value="">جميع القواطع</option>
              {regions?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
            <span className="px-2 text-sm font-semibold text-slate-500">الفترة:</span>
            <Select
              className="w-44"
              value={mode}
              onChange={(e) => {
                const m = e.target.value as 'month' | 'range'
                setMode(m)
                if (m === 'range' && !from && !to) {
                  // افتراضياً: من أول الشهر الحالي حتى اليوم
                  const d = new Date()
                  const pad = (n: number) => String(n).padStart(2, '0')
                  setFrom(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`)
                  setTo(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
                }
              }}
            >
              <option value="month">حسب الشهر</option>
              <option value="range">من تاريخ إلى تاريخ</option>
            </Select>
            {mode === 'month' ? (
              <>
                <YearSelect value={year} onChange={setYear} allowAll />
                {year && <MonthSelect value={month} onChange={(m) => { setMonth(m); setDay(null) }} allowAll />}
                {year && month && (
                  <Select className="w-32" value={day ?? ''} onChange={(e) => setDay(Number(e.target.value) || null)}>
                    <option value="">كل الأيام</option>
                    {Array.from({ length: days }, (_, i) => <option key={i} value={i + 1}>يوم {i + 1}</option>)}
                  </Select>
                )}
              </>
            ) : (
              <>
                <span className="text-sm text-slate-500">من</span>
                <Input type="date" className="w-40" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                <span className="text-sm text-slate-500">إلى</span>
                <Input type="date" className="w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              </>
            )}
            {region && <span className="text-xs text-slate-400">القيود اليدوية والرواتب لا تتبع قاطعاً ولا تظهر عند اختيار قاطع</span>}
          </div>

          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2 xl:gap-6">
            <EntryList kind="income" filter={filter} count={data.income_count} version={version} canDelete={can('treasury', 'delete')} onChanged={changed} />
            <EntryList kind="expense" filter={filter} count={data.expense_count} version={version} canDelete={can('treasury', 'delete')} onChanged={changed} />
          </div>
        </div>
      ) : null}

      <MoneyDialog
        open={dlg === 'income'}
        onClose={() => setDlg(null)}
        title="إيداع في الخزينة"
        icon={<ArrowDownCircle className="h-5 w-5" />}
        tone="success"
        onSubmit={async (a, r) => {
          const ok = (await tryApi('treasury:addIncome', a, r)) !== undefined
          if (ok) { toast.success('تم الإيداع'); changed() }
          return ok
        }}
      />
      <MoneyDialog
        open={dlg === 'expense'}
        onClose={() => setDlg(null)}
        title="سحب / مصروف من الخزينة"
        icon={<ArrowUpCircle className="h-5 w-5" />}
        tone="danger"
        onSubmit={async (a, r) => {
          const ok = (await tryApi('treasury:addExpense', a, r)) !== undefined
          if (ok) { toast.success('تم تسجيل المصروف'); changed() }
          return ok
        }}
      />
    </div>
  )
}

/**
 * قائمة قيود (إيرادات أو مصروفات) بصفحاتها. مكوّن مستقل على مستوى الملف:
 * كان معرّفاً داخل الصفحة فيُعاد بناء الجدولين كاملين مع كل تغيّر في حالتها.
 */
function EntryList({
  kind,
  filter,
  count,
  version,
  canDelete,
  onChanged
}: {
  kind: Kind
  filter: TreasuryFilter
  count: number
  version: number
  canDelete: boolean
  onChanged: () => void
}) {
  const list = usePagedApi<TreasuryEntry>('treasury:entries', [kind, filter])
  const [busy, runBusy] = useBusy()
  const income = kind === 'income'
  const { reload } = list

  // قيد أُضيف أو حُذف من أي مكان في الصفحة
  useEffect(() => {
    if (version) reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])

  const remove = (e: TreasuryEntry) =>
    runBusy(async () => {
      if (!(await confirm({ title: 'حذف قيد', danger: true, confirmText: 'حذف', message: `حذف ${income ? 'الإيراد' : 'المصروف'} "${e.reason}" بمبلغ ${money(e.amount)}؟` }))) return
      if ((await tryApi('treasury:delete', kind, e.id)) !== undefined) {
        toast.success('تم حذف القيد')
        onChanged()
      }
    })

  const rows = list.rows
  return (
    <div className="card card-table" data-paged>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800 xl:px-5">
        <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-100">
          <span className={clsx('h-2 w-2 rounded-full', income ? 'bg-emerald-500' : 'bg-rose-500')} />
          {income ? 'الإيرادات' : 'المصروفات'} ({count.toLocaleString('en-US')})
          {list.loading && rows && <Spinner className="h-4 w-4 text-slate-400" />}
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => printTreasury(kind, filter)}>
          <Printer className="h-3.5 w-3.5" /> طباعة
        </button>
      </div>
      {!rows ? (
        <Loading />
      ) : !rows.length ? (
        <Empty title={income ? 'لا توجد إيرادات في هذه الفترة' : 'لا توجد مصروفات في هذه الفترة'} />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>البيان</th>
                <th>المبلغ</th>
                <th>التاريخ</th>
                {canDelete && <th className="w-10"></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="text-sm">{r.reason}</td>
                  <td className={clsx('num whitespace-nowrap font-bold', income ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>{money(r.amount)}</td>
                  <td className="num whitespace-nowrap text-xs text-slate-500">{r.created_at.slice(0, 16)}</td>
                  {canDelete && (
                    <td>
                      {r.manual ? (
                        <button className="btn btn-ghost btn-icon h-7 w-7 text-rose-600" title="حذف" disabled={busy} onClick={() => remove(r)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={list.page} pages={list.pages} total={list.total} size={list.size} onPage={list.setPage} onSize={list.setSize} unit="قيد" />
    </div>
  )
}
