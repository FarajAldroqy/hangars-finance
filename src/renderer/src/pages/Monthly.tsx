import { useState } from 'react'
import { CalendarRange, Printer } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { printTable } from '@/lib/print'
import { Card, Empty, Loading, MonthSelect, PageHeader, Select, YearSelect } from '@/components/ui'
import { AR_MONTHS, money } from '@shared/format'
import type { MonthlyRow } from '@shared/types'

export default function Monthly() {
  const { settings } = useAuth()
  const cur = settings?.currency || 'د.ل'
  const dark = settings?.theme === 'dark'
  const now = currentYm()
  const [year, setYear] = useState(now.year)
  const [month, setMonth] = useState(now.month)
  const [region, setRegion] = useState<number | null>(null)
  const { data: regions } = useApi<{ id: number; name: string }[]>('regions:options', [])
  const { data, loading } = useApi<MonthlyRow[]>('monthly:rows', [year, month, region])
  const rows = data || []
  const total = rows.reduce((s, r) => s + r.total, 0)
  const receipts = rows.reduce((s, r) => s + r.count, 0)
  const regionName = region ? regions?.find((r) => r.id === region)?.name : 'جميع القواطع'

  const print = () =>
    printTable({
      title: `تقرير الجباية الشهرية — ${AR_MONTHS[month]} ${year}`,
      subtitle: regionName,
      headers: ['اليوم', 'التاريخ', 'الإيراد', 'عدد الإيصالات', 'أول إيصال', 'آخر إيصال'],
      rows: rows.map((r) => [r.day_name, r.date, money(r.total), r.count, r.first_receipt || '', r.last_receipt || '']),
      footer: ['الإجمالي الشهري', '', money(total), receipts, '', '']
    })

  return (
    <div>
      <PageHeader
        icon={<CalendarRange className="h-5 w-5" />}
        title="الجباية الشهرية"
        subtitle="إيرادات الإيجارات المحصّلة يومياً خلال الشهر"
        actions={
          <>
            <Select className="w-44" value={region ?? ''} onChange={(e) => setRegion(Number(e.target.value) || null)}>
              <option value="">جميع القواطع</option>
              {regions?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <MonthSelect value={month} onChange={(m) => setMonth(m || now.month)} />
            <YearSelect value={year} onChange={(y) => setYear(y || now.year)} />
            <button className="btn btn-outline" onClick={print}><Printer className="h-4 w-4" /> طباعة الجرد</button>
          </>
        }
      />
      {loading && !data ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="card p-5"><div className="text-sm text-slate-500">إجمالي الشهر</div><div className="num mt-1 text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">{money(total)} <span className="text-sm text-slate-400">{cur}</span></div></div>
            <div className="card p-5"><div className="text-sm text-slate-500">عدد الإيصالات</div><div className="num mt-1 text-2xl font-extrabold">{receipts}</div></div>
            <div className="card p-5"><div className="text-sm text-slate-500">أيام التحصيل</div><div className="num mt-1 text-2xl font-extrabold">{rows.length}</div></div>
          </div>
          {rows.length > 0 && (
            <Card title="الإيراد اليومي" bodyClass="p-4">
              <div className="h-56" dir="ltr">
                <ResponsiveContainer>
                  <BarChart data={rows.map((r) => ({ d: Number(r.date.slice(8)), total: r.total }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke={dark ? '#1e293b' : '#eef2f7'} vertical={false} />
                    <XAxis dataKey="d" reversed tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                    <YAxis orientation="right" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={55} />
                    <Tooltip cursor={{ fill: dark ? '#1e293b' : '#f1f5f9' }} contentStyle={{ fontFamily: 'Cairo', borderRadius: 12, border: 'none', background: dark ? '#0f172a' : '#fff' }} formatter={(v: number) => [`${money(v)} ${cur}`, 'الإيراد']} labelFormatter={(l) => `يوم ${l}`} />
                    <Bar dataKey="total" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={36} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
          )}
          <div className="card card-table">
            {!rows.length ? (
              <Empty icon={<CalendarRange className="h-7 w-7" />} title="لا توجد إيرادات في هذا الشهر" />
            ) : (
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr><th>اليوم</th><th>التاريخ</th><th>الإيراد</th><th>عدد الإيصالات</th><th>أول إيصال</th><th>آخر إيصال</th></tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.date}>
                        <td className="font-semibold">{r.day_name}</td>
                        <td className="num">{r.date}</td>
                        <td className="num font-bold text-emerald-600 dark:text-emerald-400">{money(r.total)}</td>
                        <td className="num">{r.count}</td>
                        <td className="num font-mono text-xs">{r.first_receipt}</td>
                        <td className="num font-mono text-xs">{r.last_receipt}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td colSpan={2}>الإجمالي الشهري</td><td className="num text-emerald-600">{money(total)}</td><td className="num">{receipts}</td><td colSpan={2}></td></tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
