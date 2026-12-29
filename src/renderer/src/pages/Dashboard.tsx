import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { MapPinned, Store, Users, Banknote, Wallet, TrendingUp, LayoutDashboard, KeyRound, DoorOpen } from 'lucide-react'
import { useApi, currentYm } from '@/lib/hooks'
import { useAuth } from '@/lib/auth'
import { Card, Empty, Loading, MonthSelect, PageHeader, StatCard, STATUS_META, YearSelect } from '@/components/ui'
import { AR_MONTHS, money } from '@shared/format'
import type { DashboardData } from '@shared/types'

export default function Dashboard() {
  const { user, can, settings } = useAuth()
  const nav = useNavigate()
  const now = currentYm()
  const [year, setYear] = useState<number>(now.year)
  const [month, setMonth] = useState<number>(now.month)
  const { data, loading } = useApi<DashboardData>('dashboard:get', [year, month])
  const cur = settings?.currency || 'د.ل'
  const dark = settings?.theme === 'dark'

  const hour = new Date().getHours()
  const greet = hour < 12 ? 'صباح الخير' : 'مساء الخير'

  const pie = data
    ? Object.entries(data.status)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => ({ key: k, name: STATUS_META[k].label, value: v, color: STATUS_META[k].color }))
    : []
  const occupied = data && data.stores ? Math.round((data.rented / data.stores) * 100) : 0

  return (
    <div>
      <PageHeader
        icon={<LayoutDashboard className="h-5 w-5" />}
        title={`${greet}، ${user?.full_name}`}
        subtitle={`نظرة عامة على شهر ${AR_MONTHS[month]} ${year}`}
        actions={
          <>
            <MonthSelect value={month} onChange={(m) => setMonth(m || now.month)} />
            <YearSelect value={year} onChange={(y) => setYear(y || now.year)} />
          </>
        }
      />

      {loading && !data ? (
        <Loading />
      ) : data ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="القواطع" value={data.regions} icon={<MapPinned className="h-5 w-5" />} tone="violet" onClick={can('regions') ? () => nav('/regions') : undefined} />
            <StatCard
              label="المظلات"
              value={data.stores}
              hint={`مؤجّرة ${data.rented} • شاغرة ${data.vacant} • إشغال ${occupied}%`}
              icon={<Store className="h-5 w-5" />}
              tone="blue"
            />
            <StatCard label="المستأجرون" value={data.tenants} icon={<Users className="h-5 w-5" />} tone="amber" onClick={can('tenants') ? () => nav('/tenants') : undefined} />
            <StatCard
              label={`مدفوعات عن ${AR_MONTHS[month]}`}
              value={`${money(data.month_total)} ${cur}`}
              hint={`الإجمالي الكلي: ${money(data.all_total)} ${cur}`}
              icon={<Banknote className="h-5 w-5" />}
              tone="green"
            />
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <Card
              className="xl:col-span-2"
              title={
                <span className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-brand-500" /> الإيرادات المحصّلة — آخر 12 شهراً
                </span>
              }
              bodyClass="p-4 pt-6"
            >
              <div className="h-72" dir="ltr">
                <ResponsiveContainer>
                  <AreaChart data={data.monthly} margin={{ left: 8, right: 8 }}>
                    <defs>
                      <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#337dfc" stopOpacity={0.35} />
                        <stop offset="100%" stopColor="#337dfc" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke={dark ? '#1e293b' : '#eef2f7'} vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8', fontFamily: 'Cairo' }} axisLine={false} tickLine={false} reversed />
                    <YAxis orientation="right" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={60} tickFormatter={(v) => (v >= 1000 ? `${v / 1000}k` : v)} />
                    <Tooltip
                      contentStyle={{ fontFamily: 'Cairo', borderRadius: 12, border: 'none', boxShadow: '0 8px 24px rgba(0,0,0,.12)', background: dark ? '#0f172a' : '#fff', direction: 'rtl' }}
                      formatter={(v: number) => [`${money(v)} ${cur}`, 'الإيرادات']}
                      labelFormatter={(l, p) => (p?.[0] ? `${l} ${p[0].payload.year}` : l)}
                    />
                    <Area type="monotone" dataKey="total" stroke="#337dfc" strokeWidth={2.5} fill="url(#g1)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card title={`حالة المظلات — ${AR_MONTHS[month]}`} bodyClass="p-5">
              {pie.length ? (
                <>
                  <div className="relative h-48" dir="ltr">
                    <ResponsiveContainer>
                      <PieChart>
                        <Pie data={pie} dataKey="value" innerRadius={58} outerRadius={84} paddingAngle={2} stroke="none" isAnimationActive={false}>
                          {pie.map((p) => (
                            <Cell key={p.key} fill={p.color} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ fontFamily: 'Cairo', borderRadius: 12, border: 'none', background: dark ? '#0f172a' : '#fff' }} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <div className="num text-2xl font-extrabold text-slate-900 dark:text-white">{data.stores}</div>
                      <div className="text-xs text-slate-500">مظلة</div>
                    </div>
                  </div>
                  <div className="mt-4 space-y-2">
                    {pie.map((p) => (
                      <div key={p.key} className="flex items-center justify-between text-sm">
                        <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
                          {p.name}
                        </span>
                        <span className="num font-bold">{p.value}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <Empty title="لا توجد مظلات بعد" hint="ابدأ بإضافة قاطع ثم مظلاته" />
              )}
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <Card className="card-table xl:col-span-2" title="آخر المدفوعات" actions={can('payments') && <button className="btn btn-ghost btn-sm" onClick={() => nav('/payments')}>عرض الكل</button>}>
              {data.recent.length ? (
                <div className="table-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>الإيصال</th>
                        <th>المستأجر</th>
                        <th>المظلة</th>
                        <th>عن شهر</th>
                        <th>المبلغ</th>
                        <th>التاريخ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recent.map((p) => (
                        <tr key={p.id}>
                          <td className="num font-mono text-xs text-slate-500">{p.receipt_number}</td>
                          <td className="font-semibold">{p.tenant_name}</td>
                          <td>
                            {p.store_code} <span className="text-xs text-slate-400">• {p.region_name}</span>
                          </td>
                          <td>{AR_MONTHS[p.month]} {p.year}</td>
                          <td className="num font-bold text-emerald-600 dark:text-emerald-400">{money(p.amount)}</td>
                          <td className="num text-xs text-slate-500">{p.created_at.slice(0, 16)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="لا توجد مدفوعات بعد" />
              )}
            </Card>

            <div className="space-y-4">
              {can('treasury') && (
                <StatCard label="رصيد الخزينة" value={`${money(data.balance)} ${cur}`} icon={<Wallet className="h-5 w-5" />} tone={data.balance >= 0 ? 'cyan' : 'rose'} onClick={() => nav('/treasury')} />
              )}
              <StatCard label="مظلات مؤجّرة" value={data.rented} hint={`نسبة الإشغال ${occupied}%`} icon={<KeyRound className="h-5 w-5" />} tone="green" />
              <StatCard label="مظلات شاغرة" value={data.vacant} icon={<DoorOpen className="h-5 w-5" />} tone="slate" />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
