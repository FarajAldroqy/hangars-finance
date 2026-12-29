import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react'
import clsx from 'clsx'
import { X, Search, Loader2, Inbox, AlertTriangle, ChevronRight, ChevronLeft, ChevronsRight, ChevronsLeft } from 'lucide-react'
import { AR_MONTHS, toLatinDigits } from '@shared/format'
import { PAGE_SIZES } from '@/lib/hooks'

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
      className={clsx('card group relative overflow-hidden p-5', onClick && 'cursor-pointer hover:border-brand-300 dark:hover:border-brand-500/40')}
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
    <select className={clsx('input w-36', className)} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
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
    <select className={clsx('input w-36', className)} value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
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
// النوافذ المفتوحة بترتيب فتحها: زر Esc يغلق العليا فقط، وتمرير الصفحة يتوقف ما دامت إحداها مفتوحة
const modalStack: object[] = []

function syncScrollLock(): void {
  document.documentElement.classList.toggle('modal-open', modalStack.length > 0)
}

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
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const token = {}
    modalStack.push(token)
    syncScrollLock()
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === token) {
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', h)
    return () => {
      window.removeEventListener('keydown', h)
      const i = modalStack.indexOf(token)
      if (i >= 0) modalStack.splice(i, 1)
      syncScrollLock()
    }
  }, [open])
  if (!open) return null
  const w = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size]
  return (
    <div className={clsx('fixed inset-0 flex items-center justify-center bg-slate-950/50 p-3 sm:p-4', onTop ? 'z-[70]' : 'z-50')} onMouseDown={onClose}>
      <div className={clsx('card flex max-h-[92vh] w-full flex-col overflow-hidden', w)} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-3">
            {icon && <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">{icon}</div>}
            <h3 className="truncate text-base font-extrabold text-slate-900 dark:text-white">{title}</h3>
          </div>
          <button className="btn btn-ghost btn-icon shrink-0" onClick={onClose} title="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* خلفية معتمة صريحة: شرط ليعالَج تمرير هذا الصندوق على كرت الشاشة في شاشات ويندوز العادية */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white px-5 py-4 dark:bg-slate-900">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-900">{footer}</div>}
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

// ------------------------------------------------------------ Pagination
/**
 * شريط التنقل بين الصفحات. يلتصق بأسفل النافذة ما دام الجدول ظاهراً، فيبقى في المتناول دائماً.
 * عرض صفحة واحدة (50 صفاً افتراضياً) بدل آلاف الصفوف هو ما يُبقي التمرير والكتابة سلسين مهما كبرت البيانات.
 */
export function Pager({
  page,
  pages,
  total,
  size,
  onPage,
  onSize,
  unit = 'سجل'
}: {
  page: number
  pages: number
  total: number
  size: number
  onPage: (p: number) => void
  onSize: (n: number) => void
  unit?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState(String(page))
  useEffect(() => setDraft(String(page)), [page])
  if (total <= 0) return null
  const from = (page - 1) * size + 1
  const to = Math.min(total, page * size)
  const go = (p: number) => {
    const next = Math.max(1, Math.min(pages, Math.floor(p) || 1))
    setDraft(String(next))
    if (next === page) return
    onPage(next)
    // الصفحة الجديدة تُعرض من أول صف فيها
    const card = root.current?.closest('[data-paged]')
    if (card && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start' })
  }
  // حقل رقم الصفحة فارغ عند مغادرته: يعود لرقم الصفحة الحالية بدل القفز إلى الأولى
  const commit = () => (draft ? go(Number(draft)) : setDraft(String(page)))
  const nav = 'btn btn-outline btn-icon h-8 w-8'
  return (
    <div
      ref={root}
      className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-b-2xl border-t border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 xl:px-4"
    >
      <span className="num font-semibold">
        {from.toLocaleString('en-US')}–{to.toLocaleString('en-US')} من {total.toLocaleString('en-US')} {unit}
      </span>
      <div className="flex items-center gap-1" dir="rtl">
        <button className={nav} disabled={page <= 1} onClick={() => go(1)} title="الصفحة الأولى">
          <ChevronsRight className="h-4 w-4" />
        </button>
        <button className={nav} disabled={page <= 1} onClick={() => go(page - 1)} title="الصفحة السابقة">
          <ChevronRight className="h-4 w-4" />
        </button>
        <span className="flex items-center gap-1.5 px-1 font-semibold">
          صفحة
          <input
            className="input num h-8 w-16 px-1 text-center text-xs"
            inputMode="numeric"
            value={draft}
            disabled={pages <= 1}
            onChange={(e) => setDraft(toLatinDigits(e.target.value).replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
            onBlur={commit}
            title="اكتب رقم الصفحة ثم Enter"
          />
          من <b className="num">{pages.toLocaleString('en-US')}</b>
        </span>
        <button className={nav} disabled={page >= pages} onClick={() => go(page + 1)} title="الصفحة التالية">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button className={nav} disabled={page >= pages} onClick={() => go(pages)} title="الصفحة الأخيرة">
          <ChevronsLeft className="h-4 w-4" />
        </button>
      </div>
      <label className="ms-auto flex items-center gap-1.5">
        صفوف الصفحة
        <select className="input h-8 w-20 px-2 text-xs" value={size} onChange={(e) => onSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

// ------------------------------------------------------------ Error boundary
/** خطأ في رسم صفحة لا يُسقط الواجهة كلها: تظهر رسالة مع زر للمحاولة من جديد */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui]', error, info.componentStack)
  }

  componentDidUpdate(prev: { resetKey?: unknown }): void {
    // الانتقال إلى صفحة أخرى يمسح الخطأ
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="card mx-auto mt-10 max-w-lg p-6 text-center">
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/10">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <div className="font-bold text-slate-800 dark:text-slate-100">تعذّر عرض هذه الصفحة</div>
        <div className="mt-1 text-sm text-slate-500">بياناتك محفوظة ولم تتأثر. أعد المحاولة أو انتقل إلى صفحة أخرى.</div>
        <div className="mt-3 break-all rounded-lg bg-slate-100 p-2 font-mono text-xs text-slate-500 dark:bg-slate-800" dir="ltr">
          {String(this.state.error.message || this.state.error)}
        </div>
        <button className="btn btn-primary mt-4" onClick={() => this.setState({ error: null })}>
          إعادة المحاولة
        </button>
      </div>
    )
  }
}
