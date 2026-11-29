import { useState } from 'react'
import { Building2, Lock, User, LogIn, Moon, Sun } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { Spinner } from '@/components/ui'
import { BRAND } from '@shared/brand'

export default function Login() {
  const { login, settings, setTheme } = useAuth()
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const dark = settings?.theme === 'dark'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      await login(u, p)
    } catch (ex) {
      setErr((ex as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative flex h-full overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* الجانب الزخرفي */}
      <div className="relative hidden flex-1 overflow-hidden bg-gradient-to-br from-brand-600 via-brand-700 to-brand-950 lg:block">
        <div className="absolute -start-24 -top-24 h-96 w-96 rounded-full bg-white/10 blur-3xl" />
        <div className="absolute -bottom-32 end-0 h-[28rem] w-[28rem] rounded-full bg-cyan-400/20 blur-3xl" />
        <div className="absolute inset-0 opacity-[0.07]" style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)', backgroundSize: '28px 28px' }} />
        <div className="relative flex h-full flex-col justify-between p-14 text-white">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/15 backdrop-blur">
              <Building2 className="h-6 w-6" />
            </div>
            <div className="text-lg font-bold">{settings?.office_name}</div>
          </div>
          <div>
            <h2 className="text-4xl font-extrabold leading-tight">
              {BRAND.appName}
            </h2>
            <p className="mt-4 max-w-md text-base leading-8 text-white/75">
              إدارة المناطق والمتاجر والمستأجرين، تحصيل الإيجارات وإصدار الإيصالات، ومتابعة الخزينة والجباية اليومية والشهرية — في مكان واحد.
            </p>
          </div>
          <div className="text-sm text-white/50">الإصدار 2.0</div>
        </div>
      </div>

      {/* نموذج الدخول */}
      <div className="flex flex-1 items-center justify-center p-8">
        <button className="btn btn-ghost btn-icon absolute end-5 top-5" onClick={() => setTheme(dark ? 'light' : 'dark')}>
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <form onSubmit={submit} className="pop-in w-full max-w-sm">
          <div className="mb-8">
            <div className="mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-xl shadow-brand-600/30 lg:hidden">
              <Building2 className="h-7 w-7" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">تسجيل الدخول</h1>
            <p className="mt-1.5 text-sm text-slate-500">أدخل بيانات حسابك للمتابعة</p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="label">اسم المستخدم</label>
              <div className="relative">
                <User className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-slate-400" />
                <input className="input h-11 ps-10" value={u} onChange={(e) => setU(e.target.value)} autoFocus />
              </div>
            </div>
            <div>
              <label className="label">كلمة المرور</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-slate-400" />
                <input className="input h-11 ps-10" type="password" value={p} onChange={(e) => setP(e.target.value)} />
              </div>
            </div>
            {err && <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-400">{err}</div>}
            <button className="btn btn-primary h-11 w-full text-base" disabled={busy || !u || !p}>
              {busy ? <Spinner /> : <LogIn className="h-5 w-5" />}
              دخول
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
