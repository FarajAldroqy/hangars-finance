import { useEffect, useState } from 'react'
import { Settings as SettingsIcon, Save, FolderOpen, DatabaseBackup, RotateCcw, FileSpreadsheet, Database, ImageUp, Palette, Receipt, Info, RefreshCw, Download, KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { api, tryApi } from '@/lib/api'
import { useApi } from '@/lib/hooks'
import { Card, clsx, confirm, Field, Input, Modal, NumberInput, PageHeader, Segmented, Select, Spinner } from '@/components/ui'
import type { BackupFile, BackupStatus, Settings, UpdateState } from '@shared/types'

interface Info {
  db: string
  backups: string
  userDir: string
  version: string
  stats: { name: string; n: number }[]
}

export default function SettingsPage() {
  const { settings, refreshSettings, setTheme, logout } = useAuth()
  const [s, setS] = useState<Settings | null>(settings)
  const [logo, setLogo] = useState('')
  const { data: info, reload: reloadInfo } = useApi<Info>('settings:info', [])
  const { data: bk, reload: reloadBk } = useApi<BackupStatus>('backup:status', [])
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => setS(settings), [settings])
  useEffect(() => {
    api<string>('settings:logo').then(setLogo).catch(() => undefined)
  }, [])

  if (!s) return null
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v })

  // حالة النسخ تُقرأ فوراً ثم مرة أخرى بعد قليل: النسخ إلى المجلد الإضافي يكتمل في الخلفية
  const refreshBackupStatus = () => {
    reloadBk()
    setTimeout(reloadBk, 10_000)
  }

  const save = async () => {
    if (busy) return
    const { theme: _t, ...rest } = s
    setBusy('save')
    const ok = (await tryApi('settings:save', rest)) !== undefined
    setBusy(null)
    if (ok) {
      await refreshSettings()
      reloadInfo()
      refreshBackupStatus()
      toast.success('تم حفظ الإعدادات')
    }
  }

  const backup = async () => {
    if (busy) return
    setBusy('backup')
    const p = await tryApi<string>('backup:create')
    setBusy(null)
    refreshBackupStatus()
    if (p) toast.success(`تم إنشاء نسخة احتياطية مشفّرة`, { description: p })
  }

  const exportKey = async () => {
    const p = await tryApi<string | null>('backup:exportKey')
    if (p) toast.success('تم حفظ نسخة من مفتاح النسخ الاحتياطية', { description: `${p} — احفظها في مكان آمن خارج هذا الجهاز.`, duration: 8000 })
  }

  const legacy = async () => {
    const file = await tryApi<string | null>('backup:pickFile')
    if (!file) return
    const ok = await confirm({
      title: 'استيراد بيانات النظام القديم',
      danger: true,
      confirmText: 'استيراد واستبدال',
      message: (
        <>
          سيتم <b>استبدال كل البيانات الحالية</b> ببيانات الملف:
          <div className="my-2 rounded-lg bg-slate-100 p-2 font-mono text-xs dark:bg-slate-800" dir="ltr">{file}</div>
          تُؤخذ نسخة احتياطية من البيانات الحالية تلقائياً قبل الاستيراد، وستحتاج لتسجيل الدخول من جديد (بحسابات النظام القديم).
        </>
      )
    })
    if (!ok) return
    setBusy('legacy')
    const r = await tryApi<{ regions: number; stores: number; tenants: number; payments: number; employees: number }>('import:legacy', file)
    setBusy(null)
    if (r) {
      toast.success(`تم الاستيراد: ${r.regions} قاطع، ${r.stores} مظلة، ${r.tenants} مستأجر، ${r.payments} دفعة`, { duration: 8000 })
      await logout()
    }
  }

  const excel = async () => {
    setBusy('excel')
    const r = await tryApi<{ regions: number; stores: number; tenants: number; skipped: number } | null>('import:excel')
    setBusy(null)
    if (r) {
      toast.success(`تمت إضافة ${r.regions} قاطع، ${r.stores} مظلة، ${r.tenants} مستأجر${r.skipped ? ` — تم تجاهل ${r.skipped} صف مكرر أو ناقص` : ''}`, { duration: 8000 })
      reloadInfo()
    }
  }

  const statName: Record<string, string> = { regions: 'قاطع', stores: 'مظلة', tenants: 'مستأجر', payments: 'دفعة' }

  return (
    <div>
      <PageHeader
        icon={<SettingsIcon className="h-5 w-5" />}
        title="إعدادات النظام"
        actions={<button className="btn btn-primary" disabled={!!busy} onClick={save}>{busy === 'save' ? <Spinner className="h-4 w-4" /> : <Save className="h-4 w-4" />} حفظ الإعدادات</button>}
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><Receipt className="h-4 w-4 text-brand-500" /> الإيصالات وقواعد السداد</span>} bodyClass="p-5">
          <div className="grid grid-cols-2 gap-4">
            <Field label="اسم الجهة (يظهر على الإيصالات والتقارير)" className="col-span-2"><Input value={s.office_name} onChange={(e) => set('office_name', e.target.value)} /></Field>
            <Field label="عنوان الإيصال"><Input value={s.receipt_title} onChange={(e) => set('receipt_title', e.target.value)} /></Field>
            <Field label="العملة"><Input value={s.currency} onChange={(e) => set('currency', e.target.value)} /></Field>
            <Field label="نسبة غرامة التأخير (%)"><NumberInput value={s.penalty_rate} onChange={(v) => set('penalty_rate', Number(v))} /></Field>
            <Field label="يوم الاستحقاق في الشهر" hint="يُعتبر الشهر متأخراً بعد هذا اليوم"><NumberInput value={s.due_day} onChange={(v) => set('due_day', Number(v))} /></Field>
            <div>
              <span className="label">شعار الإيصال</span>
              <div className="flex items-center gap-3">
                {logo && <img src={logo} className="h-10 w-10 rounded-lg border border-slate-200 object-cover dark:border-slate-700" />}
                <button className="btn btn-outline btn-sm" onClick={async () => { const l = await tryApi<string | null>('settings:pickLogo'); if (l) { setLogo(l); toast.success('تم تغيير الشعار') } }}><ImageUp className="h-3.5 w-3.5" /> تغيير</button>
              </div>
            </div>
          </div>
        </Card>

        <div className="space-y-6">
          <Card title={<span className="flex items-center gap-2"><Palette className="h-4 w-4 text-brand-500" /> المظهر</span>} bodyClass="p-5">
            <Segmented value={settings?.theme || 'light'} onChange={(t) => setTheme(t)} options={[{ value: 'light', label: '☀️ فاتح' }, { value: 'dark', label: '🌙 داكن' }, { value: 'system', label: '💻 حسب النظام' }]} />
          </Card>

          <Card title={<span className="flex items-center gap-2"><DatabaseBackup className="h-4 w-4 text-brand-500" /> النسخ الاحتياطي</span>} bodyClass="p-5 space-y-4">
            {bk && (
              <div className={clsx('rounded-xl border p-3 text-sm', bk.level === 'error' ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300' : bk.level === 'advice' ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300' : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300')}>
                <div className="font-bold">
                  {bk.level === 'error' ? 'تنبيه: مشكلة في النسخ الاحتياطي' : bk.level === 'advice' ? 'النسخ الاحتياطي يعمل على هذا الجهاز فقط' : 'النسخ الاحتياطي يعمل في المكانين'}
                </div>
                {bk.message && <div className="mt-1">{bk.message}</div>}
                <div className="mt-1 text-xs opacity-80">
                  آخر نسخة: {bk.lastAt ? fmtWhen(bk.lastAt) : 'لم تُؤخذ بعد'} • عدد النسخ المحفوظة: {bk.count}
                  {bk.dir2 && <> • آخر نسخ للمجلد الإضافي: {bk.secondAt ? fmtWhen(bk.secondAt) : 'لم ينجح بعد'}</>}
                </div>
              </div>
            )}
            <Field label="مجلد النسخ الاحتياطية" hint="نسخة مشفّرة تلقائياً عند الإغلاق وكل 20 دقيقة أثناء العمل، ويُتحقق منها بعد كتابتها. يُحتفظ بآخر النسخ ونسخة لكل يوم (30 يوماً) ولكل شهر (12 شهراً).">
              <div className="flex gap-2">
                <Input value={s.backup_path} placeholder={info?.backups} onChange={(e) => set('backup_path', e.target.value)} dir="ltr" className="text-right" />
                <button className="btn btn-outline btn-icon h-10 w-10 shrink-0" onClick={async () => { const d = await tryApi<string | null>('settings:pickFolder'); if (d) set('backup_path', d) }}><FolderOpen className="h-4 w-4" /></button>
              </div>
            </Field>
            <Field label="مجلد نسخ إضافي (خارج هذا القرص)" hint="فلاشة تبقى موصولة، قرص آخر، أو مجلد OneDrive / Google Drive. تُنسخ إليه كل نسخة تلقائياً مع مفتاحها، فيكفي وحده لاسترجاع البيانات على أي جهاز.">
              <div className="flex gap-2">
                <Input value={s.backup_path2 || ''} placeholder="غير محدّد" onChange={(e) => set('backup_path2', e.target.value)} dir="ltr" className="text-right" />
                <button className="btn btn-outline btn-icon h-10 w-10 shrink-0" onClick={async () => { const d = await tryApi<string | null>('settings:pickFolder'); if (d) set('backup_path2', d) }}><FolderOpen className="h-4 w-4" /></button>
              </div>
            </Field>
            <Field label="عدد النسخ المحفوظة" hint="أحدث النسخ. تبقى معها أحدث وأكبر نسخة من كل يوم (30 يوماً) وأحدث نسخة من كل شهر (12 شهراً).">
              <NumberInput value={s.max_backups} onChange={(v) => set('max_backups', Number(v))} className="w-32" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-primary" disabled={!!busy} onClick={backup}>{busy === 'backup' ? <Spinner className="h-4 w-4" /> : <DatabaseBackup className="h-4 w-4" />} نسخة احتياطية الآن</button>
              <button className="btn btn-outline" onClick={() => setRestoreOpen(true)}><RotateCcw className="h-4 w-4" /> استرجاع نسخة</button>
              <button className="btn btn-outline" onClick={exportKey}><KeyRound className="h-4 w-4" /> تصدير مفتاح النسخ</button>
            </div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              النسخ الاحتياطية مشفّرة، ومفتاحها (ملف backup.key) محفوظ على هذا الجهاز وبجانب النسخ في كل مجلد نسخ، فمجلد النسخ وحده يكفي للاسترجاع على أي جهاز.
              «تصدير مفتاح النسخ» يحفظ نسخة أخرى منه حيث تشاء. من يحصل على النسخ ومفتاحها يستطيع فتحها، فاحفظ مجلد النسخ الإضافي في مكان آمن.
            </p>
          </Card>
        </div>

        <Card title={<span className="flex items-center gap-2"><Database className="h-4 w-4 text-brand-500" /> استيراد البيانات</span>} bodyClass="p-5 space-y-4">
          <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="font-bold">من النظام القديم (بايثون)</div>
            <p className="mt-1 text-sm text-slate-500">اختر ملف <code className="text-xs">rental.db</code> أو نسخة احتياطية <code className="text-xs">.enc</code> من النظام السابق. تُنقل القواطع والمظلات والمستأجرون والمدفوعات والخزينة والموظفون.</p>
            <button className="btn btn-outline mt-3" disabled={!!busy} onClick={legacy}>{busy === 'legacy' ? <Spinner className="h-4 w-4" /> : <Database className="h-4 w-4" />} اختيار ملف واستيراد</button>
          </div>
          <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="font-bold">من ملف Excel</div>
            <p className="mt-1 text-sm text-slate-500">أوراق باسم <b>القواطع</b> (الاسم) و<b>المظلات</b> (القاطع، رقم المظلة، الإيجار) و<b>المستأجرين</b> (القاطع، رقم المظلة، اسم المستأجر، الهاتف، بداية العقد). تُضاف البيانات إلى الموجود.</p>
            <button className="btn btn-outline mt-3" disabled={!!busy} onClick={excel}>{busy === 'excel' ? <Spinner className="h-4 w-4" /> : <FileSpreadsheet className="h-4 w-4" />} اختيار ملف Excel</button>
          </div>
        </Card>

        <Card title={<span className="flex items-center gap-2"><Info className="h-4 w-4 text-brand-500" /> معلومات</span>} bodyClass="p-5">
          {info && (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-2">
                {info.stats.map((st) => <span key={st.name} className="badge bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"><b className="num">{st.n}</b> {statName[st.name]}</span>)}
              </div>
              <Row k="الإصدار" v={info.version} />
              <Row k="قاعدة البيانات" v={info.db} mono />
              <Row k="مجلد النسخ" v={info.backups} mono />
            </div>
          )}
        </Card>
      </div>
      <UpdatesCard />
      <RestoreDialog open={restoreOpen} onClose={() => setRestoreOpen(false)} onRestored={logout} />
    </div>
  )
}

function fmtWhen(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex gap-3">
      <span className="w-28 shrink-0 text-slate-500">{k}</span>
      <span className={clsx('break-all', mono && 'font-mono text-xs')} dir={mono ? 'ltr' : undefined}>{v}</span>
    </div>
  )
}

function RestoreDialog({ open, onClose, onRestored }: { open: boolean; onClose: () => void; onRestored: () => Promise<void> }) {
  const { data } = useApi<BackupFile[]>('backup:list', [], open)
  const [busy, setBusy] = useState(false)
  const restore = async (path: string, name: string) => {
    if (!(await confirm({ title: 'استرجاع نسخة احتياطية', danger: true, confirmText: 'استرجاع', message: `سيتم استبدال البيانات الحالية بالنسخة "${name}". تُحفظ نسخة من البيانات الحالية أولاً. هل تريد المتابعة؟` }))) return
    setBusy(true)
    const ok = await tryApi('backup:restore', path)
    setBusy(false)
    if (ok !== undefined) {
      toast.success('تم استرجاع النسخة بنجاح. سجّل الدخول من جديد.')
      onClose()
      await onRestored()
    }
  }
  const pickOther = async () => {
    const f = await tryApi<string | null>('backup:pickFile')
    if (f) restore(f, f.split(/[\\/]/).pop() || f)
  }
  return (
    <Modal open={open} onClose={onClose} size="lg" icon={<RotateCcw className="h-5 w-5" />} title="استرجاع نسخة احتياطية" footer={<button className="btn btn-outline" onClick={pickOther}><FolderOpen className="h-4 w-4" /> اختيار ملف آخر...</button>}>
      {busy ? <div className="flex justify-center p-10"><Spinner className="h-7 w-7" /></div> : !data?.length ? (
        <div className="p-8 text-center text-slate-500">لا توجد نسخ احتياطية في المجلد المحدد</div>
      ) : (
        <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
          {data.map((b) => (
            <div key={b.path} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <div>
                <div className="font-mono text-sm" dir="ltr">{b.name}</div>
                <div className="num text-xs text-slate-500">{new Date(b.mtime).toLocaleString('en-GB')} • {(b.size / 1024).toFixed(0)} KB</div>
              </div>
              <button className="btn btn-outline btn-sm" onClick={() => restore(b.path, b.name)}>استرجاع</button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

function UpdatesCard() {
  const [st, setSt] = useState<UpdateState | null>(null)
  useEffect(() => {
    api<UpdateState>('update:state').then(setSt).catch(() => undefined)
    return window.api.onUpdate((s) => setSt(s as UpdateState))
  }, [])
  if (!st) return null
  const check = async () => {
    const r = await tryApi<UpdateState>('update:check')
    if (r) setSt(r)
  }
  const text: Record<UpdateState['status'], string> = {
    disabled: 'التحديث عن بعد يعمل فقط في النسخة المثبّتة على ويندوز.',
    idle: 'لم يتم التحقق بعد.',
    checking: 'جارٍ التحقق من وجود تحديث...',
    none: 'المنظومة محدّثة — أنت تستخدم أحدث نسخة.',
    downloading: st.status === 'downloading' ? `جارٍ تنزيل النسخة ${st.version}... ${st.percent}%` : '',
    ready: st.status === 'ready' ? `النسخة ${st.version} جاهزة للتثبيت.` : '',
    error: st.status === 'error' ? st.message : ''
  }
  return (
    <div className="mt-5">
      <Card title={<span className="flex items-center gap-2"><RefreshCw className="h-4 w-4 text-brand-500" /> التحديثات</span>} bodyClass="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className={clsx(st.status === 'error' && 'text-red-600')}>{text[st.status]}</span>
          <div className="flex gap-2">
            {st.status === 'ready' ? (
              <button className="btn btn-primary" onClick={() => void api('update:install')}><Download className="h-4 w-4" /> إعادة التشغيل والتحديث</button>
            ) : (
              <button className="btn btn-outline" disabled={st.status === 'disabled' || st.status === 'checking' || st.status === 'downloading'} onClick={check}>
                <RefreshCw className={clsx('h-4 w-4', st.status === 'checking' && 'animate-spin')} /> التحقق من التحديثات
              </button>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}
