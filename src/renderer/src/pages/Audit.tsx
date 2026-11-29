import { ScrollText, CheckCircle2, XCircle, LogOut } from 'lucide-react'
import { useApi } from '@/lib/hooks'
import { Empty, Loading, PageHeader } from '@/components/ui'
import type { AuditRow } from '@shared/types'

const META: Record<string, { label: string; icon: typeof CheckCircle2; cls: string }> = {
  success: { label: 'دخول ناجح', icon: CheckCircle2, cls: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10' },
  failure: { label: 'محاولة فاشلة', icon: XCircle, cls: 'text-rose-600 bg-rose-50 dark:bg-rose-500/10' },
  logout: { label: 'تسجيل خروج', icon: LogOut, cls: 'text-slate-600 bg-slate-100 dark:bg-slate-800' }
}

export default function Audit() {
  const { data, loading } = useApi<AuditRow[]>('audit:list', [])
  return (
    <div className="fade-in">
      <PageHeader icon={<ScrollText className="h-5 w-5" />} title="سجل الدخول" subtitle="آخر 200 عملية دخول وخروج" />
      <div className="card">
        {loading && !data ? <Loading /> : !data?.length ? <Empty /> : (
          <div className="table-wrap max-h-[calc(100vh-200px)]">
            <table className="tbl">
              <thead><tr><th>#</th><th>المستخدم</th><th>العملية</th><th>التاريخ والوقت</th></tr></thead>
              <tbody>
                {data.map((r, i) => {
                  const m = META[r.status] || META.logout
                  return (
                    <tr key={r.id}>
                      <td className="num text-slate-400">{i + 1}</td>
                      <td className="font-mono font-semibold" dir="ltr">{r.username}</td>
                      <td><span className={`badge ${m.cls}`}><m.icon className="h-3.5 w-3.5" />{m.label}</span></td>
                      <td className="num text-slate-500">{r.ts}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
