import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import {
  LayoutDashboard,
  MapPinned,
  Users,
  Wallet,
  CalendarDays,
  CalendarRange,
  UserCog,
  ScrollText,
  Settings as SettingsIcon,
  LogOut,
  Moon,
  Sun,
  Building2,
  Receipt,
  KeyRound
} from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { ROLE_LABELS, type Section } from '@shared/permissions'
import { clsx, confirm } from './ui'
import { api } from '@/lib/api'
import { ChangePasswordDialog } from './ChangePassword'
import { toast } from 'sonner'
import { BRAND } from '@shared/brand'
import type { BackupStatus, UpdateState } from '@shared/types'

const NAV: { to: string; label: string; icon: typeof LayoutDashboard; section: Section; group?: string }[] = [
  { to: '/', label: 'الرئيسية', icon: LayoutDashboard, section: 'dashboard' },
  { to: '/regions', label: 'القواطع', icon: MapPinned, section: 'regions', group: 'العقارات' },
  { to: '/tenants', label: 'المستأجرون', icon: Users, section: 'tenants', group: 'العقارات' },
  { to: '/payments', label: 'المدفوعات', icon: Receipt, section: 'payments', group: 'العقارات' },
  { to: '/treasury', label: 'الخزينة', icon: Wallet, section: 'treasury', group: 'المالية' },
  { to: '/daily', label: 'الجباية اليومية', icon: CalendarDays, section: 'daily', group: 'المالية' },
  { to: '/monthly', label: 'الجباية الشهرية', icon: CalendarRange, section: 'monthly', group: 'المالية' },
  { to: '/employees', label: 'الموظفون', icon: UserCog, section: 'employees', group: 'الإدارة' },
  { to: '/audit', label: 'سجل الدخول', icon: ScrollText, section: 'audit', group: 'الإدارة' },
  { to: '/settings', label: 'الإعدادات', icon: SettingsIcon, section: 'settings', group: 'الإدارة' }
]

export function Layout() {
  const { user, logout, can, settings, setTheme } = useAuth()
  const nav = useNavigate()
  const [pwOpen, setPwOpen] = useState(false)
  const dark = settings?.theme === 'dark'

  useEffect(() => {
    api<boolean>('auth:defaultPassword').then((d) => {
      if (d) toast.warning('أنت تستخدم كلمة المرور الافتراضية للمدير. يُنصح بتغييرها.', { duration: 8000, action: { label: 'تغيير', onClick: () => setPwOpen(true) } })
    }).catch(() => undefined)
  }, [])

  // تنبيه للمدير إن كان النسخ الاحتياطي متعطلاً أو لا توجد نسخة خارج الجهاز
  useEffect(() => {
    if (!can('settings')) return
    api<BackupStatus>('backup:status')
      .then((b) => {
        if (b.level === 'ok') return
        const show = b.level === 'error' ? toast.error : toast.warning
        show(b.level === 'error' ? 'مشكلة في النسخ الاحتياطي' : 'لا توجد نسخة احتياطية خارج هذا الجهاز', {
          id: 'backup-status',
          description: b.message,
          duration: b.level === 'error' ? Infinity : 12000,
          action: { label: 'الإعدادات', onClick: () => nav('/settings') }
        })
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // عند جاهزية تحديث جديد: رسالة بزر لإعادة التشغيل والتثبيت
  useEffect(() => {
    const onState = (s: UpdateState) => {
      if (s.status === 'ready')
        toast.success(`نسخة جديدة جاهزة (${s.version})`, {
          id: 'update-ready',
          description: 'أعد تشغيل المنظومة لتثبيت التحديث. ستُؤخذ نسخة احتياطية تلقائياً قبل الإغلاق.',
          duration: Infinity,
          action: { label: 'إعادة التشغيل والتحديث', onClick: () => void api('update:install') }
        })
    }
    api<UpdateState>('update:state').then(onState).catch(() => undefined)
    return window.api.onUpdate((s) => onState(s as UpdateState))
  }, [])

  const items = NAV.filter((n) => can(n.section))
  let lastGroup: string | undefined

  const doLogout = async () => {
    if (await confirm({ title: 'تسجيل الخروج', message: 'هل تريد تسجيل الخروج من المنظومة؟', confirmText: 'خروج' })) {
      await logout()
      nav('/')
    }
  }

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-e border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3 px-5 py-5">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-600/30">
            <Building2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-extrabold text-slate-900 dark:text-white">{BRAND.appName}</div>
            <div className="truncate text-xs text-slate-500">{settings?.office_name}</div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-4">
          {items.map((n) => {
            const header = n.group && n.group !== lastGroup ? n.group : null
            lastGroup = n.group
            return (
              <div key={n.to}>
                {header && <div className="px-3 pb-1.5 pt-4 text-[11px] font-bold uppercase tracking-wider text-slate-400">{header}</div>}
                <NavLink
                  to={n.to}
                  end={n.to === '/'}
                  className={({ isActive }) =>
                    clsx(
                      'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition',
                      isActive
                        ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <n.icon className={clsx('h-[18px] w-[18px]', isActive ? 'text-brand-600 dark:text-brand-400' : 'text-slate-400 group-hover:text-slate-600')} />
                      {n.label}
                    </>
                  )}
                </NavLink>
              </div>
            )
          })}
        </nav>

        <div className="border-t border-slate-100 p-3 dark:border-slate-800">
          <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-slate-700 to-slate-900 text-sm font-bold text-white dark:from-slate-600 dark:to-slate-800">
              {user?.full_name?.charAt(0)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-bold text-slate-800 dark:text-slate-100">{user?.full_name}</div>
              <div className="truncate text-xs text-slate-500">{user && ROLE_LABELS[user.role]}</div>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1">
            <button className="btn btn-ghost btn-sm h-9" title={dark ? 'الوضع الفاتح' : 'الوضع الداكن'} onClick={() => setTheme(dark ? 'light' : 'dark')}>
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button className="btn btn-ghost btn-sm h-9" title="تغيير كلمة المرور" onClick={() => setPwOpen(true)}>
              <KeyRound className="h-4 w-4" />
            </button>
            <button className="btn btn-ghost btn-sm h-9 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="تسجيل الخروج" onClick={doLogout}>
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1500px] p-6 lg:p-8">
          <Outlet />
        </div>
      </main>
      <ChangePasswordDialog open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  )
}
