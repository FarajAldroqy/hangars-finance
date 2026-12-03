import { useEffect, useRef, useState, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react'
import clsx from 'clsx'
import { X, Search, Loader2, Inbox, AlertTriangle } from 'lucide-react'
import { AR_MONTHS, toLatinDigits } from '@shared/format'

export { clsx }

// ------------------------------------------------------------ Layout bits
export function PageHeader({
  title,
  subtitle,
  icon,
  actions,
  back
}: {
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  back?: ReactNode
}) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        {back}
        {icon && (
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-lg shadow-brand-600/25">
            {icon}
          </div>
        )}
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

const TONES = {
  blue: 'from-brand-500 to-brand-600 shadow-brand-500/25',
  green: 'from-emerald-500 to-emerald-600 shadow-emerald-500/25',
  amber: 'from-amber-400 to-amber-500 shadow-amber-500/25',
  rose: 'from-rose-500 to-rose-600 shadow-rose-500/25',
  violet: 'from-violet-500 to-violet-600 shadow-violet-500/25',
  slate: 'from-slate-500 to-slate-600 shadow-slate-500/25',
  cyan: 'from-cyan-500 to-cyan-600 shadow-cyan-500/25'
}
export type Tone = keyof typeof TONES

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'blue',
  onClick
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  icon: ReactNode
  tone?: Tone
  onClick?: () => void
}) {
  return (
    <div
      onClick={onClick}
      className={clsx('card group relative overflow-hidden p-5 transition', onClick && 'cursor-pointer hover:-translate-y-0.5 hover:shadow-lg')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-500 dark:text-slate-400">{label}</div>
          <div className="num mt-2 truncate text-2xl font-extrabold text-slate-900 dark:text-white">{value}</div>
          {hint && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</div>}
        </div>
        <div className={clsx('grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br text-white shadow-lg', TONES[tone])}>
          {icon}
        </div>
      </div>
    </div>
  )
}

export function Card({ title, actions, children, className, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <div className={clsx('card', className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          <div className="font-bold text-slate-800 dark:text-slate-100">{title}</div>
          {actions}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx('animate-spin', className || 'h-5 w-5')} />
}

export function Loading() {
  return (
    <div className="flex h-48 items-center justify-center text-slate-400">
      <Spinner className="h-7 w-7" />
    </div>
  )
}

export function Empty({ title = 'لا توجد بيانات', hint, icon, action }: { title?: string; hint?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800">
        {icon || <Inbox className="h-7 w-7" />}
      </div>
      <div className="font-bold text-slate-700 dark:text-slate-200">{title}</div>
      {hint && <div className="mt-1 max-w-sm text-sm text-slate-500">{hint}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

// ------------------------------------------------------------ Form controls
export function Field({ label, children, hint, className }: { label: string; children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <label className={clsx('block', className)}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
    </label>
  )
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={clsx('input', props.className)} />
}

/** حقل أرقام يقبل الأرقام العربية والهندية */
export function NumberInput({
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string | number; onChange: (v: string) => void }) {
  return (
    <input
      {...rest}
      inputMode="decimal"
      value={value}
      onChange={(e) => onChange(toLatinDigits(e.target.value).replace(/[^\d.]/g, ''))}
      className={clsx('input num', rest.className)}
    />
  )
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={clsx('input', props.className)} />
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative w-full max-w-xs">
      <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto h-4 w-4 text-slate-400" />
      <input className="input ps-9 pe-8" value={value} placeholder={placeholder || 'بحث...'} onChange={(e) => onChange(e.target.value)} />
      {value && (
        <button className="absolute inset-y-0 end-2 my-auto grid h-6 w-6 place-items-center rounded-md text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" onClick={() => onChange('')}>
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}

export function MonthSelect({ value, onChange, allowAll, className }: { value: number | null; onChange: (m: number | null) => void; allowAll?: boolean; className?: string }) {
  return (
    <select className={clsx('input w-32', className)} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {allowAll && <option value="">كل الشهور</option>}
      {AR_MONTHS.slice(1).map((m, i) => (
        <option key={i} value={i + 1}>
          {i + 1} - {m}
        </option>
      ))}
    </select>
  )
}

export function YearSelect({ value, onChange, allowAll, className }: { value: number | null; onChange: (y: number | null) => void; allowAll?: boolean; className?: string }) {
  const cur = new Date().getFullYear()
  const years: number[] = []
  for (let y = cur + 1; y >= 2020; y--) years.push(y)
  return (
    <select className={clsx('input w-28', className)} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {allowAll && <option value="">كل السنوات</option>}
      {years.map((y) => (
        <option key={y} value={y}>
          {y}
        </option>
      ))}
    </select>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="inline-flex items-center gap-2.5 text-sm font-semibold">
      <span className={clsx('relative h-6 w-11 rounded-full transition', checked ? 'bg-brand-600' : 'bg-slate-300 dark:bg-slate-700')}>
        <span className={clsx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', checked ? 'start-[22px]' : 'start-0.5')} />
      </span>
      {label}
    </button>
  )
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[] }) {
  return (
    <div className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            'rounded-lg px-3 py-1.5 text-xs font-bold transition',
            value === o.value ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// ------------------------------------------------------------ Modal
/** النوافذ المفتوحة حالياً بترتيب فتحها */
const modalStack: object[] = []

export function Modal({
  open,
  onClose,
  title,
  icon,
  children,
  footer,
  size = 'md',
  onTop = false
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  icon?: ReactNode
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** يُعرض فوق أي نافذة أخرى مفتوحة (لنافذة التأكيد) */
  onTop?: boolean
}) {
  // Escape يغلق النافذة العليا فقط (وليس كل النوافذ المفتوحة فوق بعضها)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const token = {}
    modalStack.push(token)
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === token) closeRef.current()
    }
    window.addEventListener('keydown', h)
    return () => {
      window.removeEventListener('keydown', h)
      modalStack.splice(modalStack.indexOf(token), 1)
    }
  }, [open])
  if (!open) return null
  const w = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size]
  return (
    <div className={clsx('fade-in fixed inset-0 flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-sm', onTop ? 'z-[70]' : 'z-50')} onMouseDown={onClose}>
      <div className={clsx('pop-in card flex max-h-[90vh] w-full flex-col overflow-hidden', w)} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-3">
            {icon && <div className="grid h-9 w-9 place-items-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">{icon}</div>}
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">{title}</h3>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">{footer}</div>}
      </div>
    </div>
  )
}

// ------------------------------------------------------------ Confirm (promise based)
type ConfirmOpts = { title: string; message: ReactNode; confirmText?: string; danger?: boolean }
let pushConfirm: ((o: ConfirmOpts & { resolve: (v: boolean) => void }) => void) | null = null

export function confirm(o: ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => (pushConfirm ? pushConfirm({ ...o, resolve }) : resolve(window.confirm(String(o.message)))))
}

export function ConfirmHost() {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    pushConfirm = setState
    return () => {
      pushConfirm = null
    }
  }, [])
  useEffect(() => {
    if (state) setTimeout(() => btn.current?.focus(), 50)
  }, [state])
  const close = (v: boolean) => {
    state?.resolve(v)
    setState(null)
  }
  return (
    <Modal
      open={!!state}
      onClose={() => close(false)}
      onTop
      size="sm"
      title={state?.title}
      icon={state?.danger ? <AlertTriangle className="h-5 w-5 text-rose-500" /> : undefined}
      footer={
        <>
          <button className="btn btn-soft" onClick={() => close(false)}>
            إلغاء
          </button>
          <button ref={btn} className={clsx('btn', state?.danger ? 'btn-danger' : 'btn-primary')} onClick={() => close(true)}>
            {state?.confirmText || 'تأكيد'}
          </button>
        </>
      }
    >
      <div className="text-sm leading-7 text-slate-600 dark:text-slate-300">{state?.message}</div>
    </Modal>
  )
}

// ------------------------------------------------------------ Status badge
export const STATUS_META: Record<string, { label: string; cls: string; dot: string; color: string }> = {
  paid: { label: 'مدفوع', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400', dot: 'bg-emerald-500', color: '#10b981' },
  partial: { label: 'مدفوع وعليه متأخرات', cls: 'bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-400', dot: 'bg-sky-500', color: '#0ea5e9' },
  unpaid: { label: 'لم يُدفع', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400', dot: 'bg-amber-500', color: '#f59e0b' },
  late: { label: 'متأخر', cls: 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400', dot: 'bg-rose-500', color: '#f43f5e' },
  vacant: { label: 'شاغرة', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400', dot: 'bg-slate-400', color: '#94a3b8' },
  future: { label: 'عقد لم يبدأ', cls: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-400', dot: 'bg-violet-500', color: '#8b5cf6' }
}

export function StatusBadge({ status }: { status: string }) {
  const m = STATUS_META[status] || STATUS_META.vacant
  return (
    <span className={clsx('badge', m.cls)}>
      <span className={clsx('h-1.5 w-1.5 rounded-full', m.dot)} />
      {m.label}
    </span>
  )
}
