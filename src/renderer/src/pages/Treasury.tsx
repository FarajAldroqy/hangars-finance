import { useState } from 'react'
import { Wallet, ArrowDownCircle, ArrowUpCircle, Printer, Trash2, TrendingUp, TrendingDown } from 'lucide-react'
import { toast } from 'sonner'
import { useApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { tryApi } from '@/lib/api'
import { printTable } from '@/lib/print'
import { Card, clsx, confirm, Empty, Input, Loading, MonthSelect, PageHeader, Select, YearSelect } from '@/components/ui'
import { MoneyDialog } from '@/components/MoneyDialog'
import { AR_MONTHS, money } from '@shared/format'
import type { MoneyEntry } from '@shared/types'

type Entry = MoneyEntry & { manual: number }
interface TData {
  balance: number
  incomes: Entry[]
  expenses: Entry[]
  income_total: number
  expense_total: number
}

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
  const filter =
    mode === 'range'
      ? { from: from || null, to: to || null, region_id: region }
      : { year, month: year ? month : null, day: year && month ? day : null, region_id: region }
  const { data, loading, reload } = useApi<TData>('treasury:get', [filter])
  const [dlg, setDlg] = useState<'income' | 'expense' | null>(null)

  const datePeriod =
    mode === 'range'
      ? from && to ? `من ${from} إلى ${to}` : from ? `من ${from}` : to ? `حتى ${to}` : 'كل الفترات'
      : !year ? 'كل الفترات' : !month ? `سنة ${year}` : day ? `${day}/${month}/${year}` : `${AR_MONTHS[month]} ${year}`
  const regionName = region ? regions?.find((x) => x.id === region)?.name : null
  const period = regionName ? `${datePeriod} — ${regionName}` : datePeriod

  const remove = async (kind: 'income' | 'expense', e: Entry) => {
    if (!(await confirm({ title: 'حذف قيد', danger: true, confirmText: 'حذف', message: `حذف ${kind === 'income' ? 'الإيراد' : 'المصروف'} "${e.reason}" بمبلغ ${money(e.amount)}؟` }))) return
    if ((await tryApi('treasury:delete', kind, e.id)) !== undefined) {
      toast.success('تم حذف القيد')
      reload()
    }
  }

  const print = (kind: 'income' | 'expense') => {
    const rows = (kind === 'income' ? data?.incomes : data?.expenses) || []
    printTable({
      title: kind === 'income' ? 'جرد الإيرادات' : 'جرد المصروفات',
      subtitle: period,
      headers: ['#', 'المبلغ', 'البيان', 'التاريخ'],
      rows: rows.map((r, i) => [i + 1, money(r.amount), r.reason, r.created_at.slice(0, 16)]),
      footer: ['المجموع', money(rows.reduce((s, r) => s + r.amount, 0)), '', '']
    })
  }

  const days = year && month ? new Date(year, month, 0).getDate() : 31

  const List = ({ kind, rows }: { kind: 'income' | 'expense'; rows: Entry[] }) =>
    !rows.length ? (
      <Empty title={kind === 'income' ? 'لا توجد إيرادات في هذه الفترة' : 'لا توجد مصروفات في هذه الفترة'} />
    ) : (
      <div className="table-wrap max-h-[480px]">
        <table className="tbl">
          <thead>
            <tr>
              <th>البيان</th>
              <th>المبلغ</th>
              <th>التاريخ</th>
              {can('treasury', 'delete') && <th className="w-10"></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="text-sm">{r.reason}</td>
                <td className={clsx('num whitespace-nowrap font-bold', kind === 'income' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>{money(r.amount)}</td>
                <td className="num whitespace-nowrap text-xs text-slate-500">{r.created_at.slice(0, 16)}</td>
                {can('treasury', 'delete') && (
                  <td>
                    {r.manual ? (
                      <button className="btn btn-ghost btn-icon h-7 w-7 text-rose-600" title="حذف" onClick={() => remove(kind, r)}>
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
    )

  return (
    <div className="fade-in">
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
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-600 via-brand-700 to-indigo-800 p-6 text-white shadow-xl shadow-brand-600/20">
              <div className="absolute -end-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
              <div className="relative">
                <div className="flex items-center gap-2 text-sm font-semibold text-white/80">
                  <Wallet className="h-4 w-4" /> الرصيد الحالي
                </div>
                <div className="num mt-3 text-4xl font-extrabold">{money(data.balance)}</div>
                <div className="mt-1 text-sm text-white/70">{cur}</div>
              </div>
            </div>
            <div className="card flex items-center gap-4 p-6">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10"><TrendingUp className="h-6 w-6" /></div>
              <div>
                <div className="text-sm text-slate-500">إيرادات {period}</div>
                <div className="num text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">{money(data.income_total)}</div>
              </div>
            </div>
            <div className="card flex items-center gap-4 p-6">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/10"><TrendingDown className="h-6 w-6" /></div>
              <div>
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
            <Select className="w-40" value={mode} onChange={(e) => {
                const m = e.target.value as 'month' | 'range'
                setMode(m)
                if (m === 'range' && !from && !to) {
                  // افتراضياً: من أول الشهر الحالي حتى اليوم
                  const d = new Date(), pad = (n: number) => String(n).padStart(2, '0')
                  setFrom(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`)
                  setTo(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
                }
              }}>
              <option value="month">حسب الشهر</option>
              <option value="range">من تاريخ إلى تاريخ</option>
            </Select>
            {mode === 'month' ? (
              <>
                <YearSelect value={year} onChange={setYear} allowAll />
                {year && <MonthSelect value={month} onChange={(m) => { setMonth(m); setDay(null) }} allowAll />}
                {year && month && (
                  <Select className="w-28" value={day ?? ''} onChange={(e) => setDay(Number(e.target.value) || null)}>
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

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card
              title={<span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-500" /> الإيرادات ({data.incomes.length})</span>}
              actions={<button className="btn btn-ghost btn-sm" onClick={() => print('income')}><Printer className="h-3.5 w-3.5" /> طباعة</button>}
            >
              <List kind="income" rows={data.incomes} />
            </Card>
            <Card
              title={<span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-rose-500" /> المصروفات ({data.expenses.length})</span>}
              actions={<button className="btn btn-ghost btn-sm" onClick={() => print('expense')}><Printer className="h-3.5 w-3.5" /> طباعة</button>}
            >
              <List kind="expense" rows={data.expenses} />
            </Card>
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
          if (ok) { toast.success('تم الإيداع'); reload() }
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
          if (ok) { toast.success('تم تسجيل المصروف'); reload() }
          return ok
        }}
      />
    </div>
  )
}
