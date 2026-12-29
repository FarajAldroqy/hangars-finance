import fs from 'fs'
import path from 'path'
import os from 'os'
import { BrowserWindow, app } from 'electron'
import { loadSettings, logoDataUrl } from './settings'
import { amountToArabicWords, AR_MONTHS, money } from '@shared/format'

const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

function cairoFontCss(): string {
  // نضمّن خط Cairo داخل ملف الطباعة ليعمل بدون إنترنت
  try {
    const dir = path.dirname(require.resolve('@fontsource/cairo/package.json'))
    const pick = (w: number) => {
      const f = path.join(dir, 'files', `cairo-arabic-${w}-normal.woff2`)
      return fs.existsSync(f) ? `@font-face{font-family:'Cairo';font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(f).toString('base64')}) format('woff2');}` : ''
    }
    return [400, 600, 700, 800].map(pick).join('\n')
  } catch {
    return ''
  }
}

let fontCache: string | null = null

function page(title: string, body: string, opts: { size?: string; extraCss?: string } = {}): string {
  if (fontCache === null) fontCache = cairoFontCss()
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
${fontCache}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;font-family:'Cairo',Tahoma,Arial,sans-serif;color:#1f2937;background:#eef1f5}
.sheet{background:#fff;max-width:1000px;margin:72px auto 24px;padding:28px 32px;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 4px;color:#1d4ed8;text-align:center}
.sub{color:#6b7280;text-align:center;margin-bottom:18px;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{border:1px solid #e5e7eb;padding:7px 8px;text-align:center}
th{background:#eff6ff;color:#1e3a8a;font-weight:700}
tbody tr:nth-child(even){background:#f9fafb}
tfoot td{font-weight:800;background:#f1f5f9}
.toolbar{position:fixed;top:0;inset-inline:0;display:flex;gap:8px;justify-content:center;padding:12px;background:#0f172a;z-index:10}
.toolbar button{font-family:inherit;font-size:14px;border:0;border-radius:8px;padding:8px 22px;cursor:pointer;font-weight:700}
.toolbar .p{background:#2563eb;color:#fff}.toolbar .c{background:#334155;color:#e2e8f0}
.paid{color:#15803d;font-weight:700}.unpaid{color:#b91c1c}.none{color:#9ca3af}
@page{size:${opts.size || 'A4'};margin:10mm}
@media print{body{background:#fff}.toolbar{display:none}.sheet{box-shadow:none;margin:0;max-width:none;padding:0;border-radius:0}}
${opts.extraCss || ''}
</style></head>
<body><div class="toolbar"><button class="p" onclick="window.print()">🖨️ طباعة</button><button class="c" onclick="window.close()">إغلاق</button></div>
${body}
</body></html>`
}

function printDir(): string {
  return path.join(app.getPath('temp'), 'hangars-print')
}

/** يحذف ملفات معاينة بقيت من تشغيل سابق (تعطّل أو إغلاق مفاجئ) */
export function cleanPrintTemp(): void {
  try {
    const dir = printDir()
    for (const f of fs.readdirSync(dir)) if (/^print_.*\.html$/.test(f)) fs.rmSync(path.join(dir, f), { force: true })
  } catch {
    /* المجلد غير موجود */
  }
}

// كل نافذة معاينة عملية مستقلة تستهلك ذاكرة؛ نُبقي عدداً محدوداً ونغلق الأقدم تلقائياً
const MAX_PRINT_WINDOWS = 3
const printWindows: BrowserWindow[] = []
let printSeq = 0

export function closePrintWindows(): void {
  for (const w of [...printWindows]) if (!w.isDestroyed()) w.destroy()
  printWindows.length = 0
}

export interface PrintOptions {
  pageSize: 'A4' | 'A5'
  landscape: boolean
}

/** فتح نافذة معاينة للطباعة.
 *  عند تمرير printOpts تُفتح نافذة الطباعة من التطبيق نفسه بمقاس الورق والاتجاه المحدّدين مسبقاً،
 *  لأن نافذة الطباعة في النظام تتجاهل مقاس @page وتعود لمقاس الورق الافتراضي (A4 طولي). */
export async function openPrintWindow(html: string, title: string, autoPrint = false, printOpts?: PrintOptions): Promise<void> {
  const dir = printDir()
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, `print_${Date.now()}_${++printSeq}.html`)
  let out = html
  if (printOpts) out = out.replace('onclick="window.print()"', `onclick="location.hash='p'+Date.now()"`)
  else if (autoPrint) out = out.replace('</body>', '<script>setTimeout(()=>window.print(),400)</script></body>')
  await fs.promises.writeFile(file, out, 'utf-8')
  while (printWindows.length >= MAX_PRINT_WINDOWS) {
    const oldest = printWindows.shift()
    if (oldest && !oldest.isDestroyed()) oldest.destroy()
  }
  const win = new BrowserWindow({
    width: 1050,
    height: 820,
    title,
    autoHideMenuBar: true,
    backgroundColor: '#eef1f5',
    webPreferences: { sandbox: true, contextIsolation: true, spellcheck: false }
  })
  const doPrint = (): void => {
    if (win.isDestroyed() || !printOpts) return
    win.webContents.print({ silent: false, printBackground: true, pageSize: printOpts.pageSize, landscape: printOpts.landscape })
  }
  if (printOpts) win.webContents.on('did-navigate-in-page', (_e, url) => { if (/#p\d+$/.test(url)) doPrint() })
  printWindows.push(win)
  win.on('closed', () => {
    const i = printWindows.indexOf(win)
    if (i >= 0) printWindows.splice(i, 1)
    fs.promises.unlink(file).catch(() => undefined)
  })
  try {
    await win.loadFile(file)
  } catch (e) {
    // أُغلقت النافذة قبل اكتمال التحميل — ليس خطأً
    if (!win.isDestroyed()) throw e
    return
  }
  if (printOpts && autoPrint) setTimeout(doPrint, 400)
}

// ---------------------------------------------------------------- Receipt
export interface ReceiptData {
  receipt_number: string
  created_at: string
  created_by: string | null
  note: string | null
  tenant_name: string
  store_code: string
  rent_amount: number
  region_name: string
  payments: { year: number; month: number; amount: number; penalty: number }[]
  total: number
}

function periods(months: { year: number; month: number }[]): string {
  const sorted = [...months].sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month))
  const out: string[] = []
  let i = 0
  while (i < sorted.length) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1].year * 12 + sorted[j + 1].month === sorted[j].year * 12 + sorted[j].month + 1) j++
    const a = sorted[i]
    const b = sorted[j]
    const last = new Date(b.year, b.month, 0).getDate()
    out.push(`من ${a.year}/${String(a.month).padStart(2, '0')}/01 إلى ${b.year}/${String(b.month).padStart(2, '0')}/${last}`)
    i = j + 1
  }
  return out.join('، ')
}

export function receiptHtml(r: ReceiptData): string {
  const s = loadSettings()
  const logo = logoDataUrl()
  const [date, time = ''] = r.created_at.split(' ')
  const monthsLabel = r.payments.map((p) => `${AR_MONTHS[p.month]} ${p.year}`).join('، ')
  const penalties = r.payments.filter((p) => p.penalty > 0)
  const penaltyText = penalties.map((p) => `غرامة تأخير ${AR_MONTHS[p.month]}: ${money(p.penalty)} ${s.currency}`).join(' — ')

  const one = `
  <div class="receipt">
    <div class="rh">
      <div class="tag">${esc(s.receipt_title)}</div>
      <div class="office">${esc(s.office_name)}<div class="rn">رقم الإيصال: <b>${esc(r.receipt_number)}</b></div></div>
      ${logo ? `<img src="${logo}" class="logo">` : '<div style="width:72px"></div>'}
    </div>
    <div class="meta">
      <div><span>التاريخ:</span> <bdi dir="ltr">${esc(date.replace(/-/g, '/'))} ${esc(time.slice(0, 5))}</bdi></div>
      <div><span>القاطع:</span> ${esc(r.region_name)}</div>
    </div>
    <div class="line">بقيمة إيجار شهري قدرها (<b>${money(r.rent_amount)} ${esc(s.currency)}</b>) عن الفترة ${esc(periods(r.payments))}</div>
    <table>
      <thead><tr><th>إسم المنتفع</th><th>رقم المظلة</th><th>القيمة المحصّلة عن<br><small>${esc(monthsLabel)}</small></th></tr></thead>
      <tbody><tr><td>${esc(r.tenant_name)}</td><td>${esc(r.store_code)}</td><td class="amt">${money(r.total)} ${esc(s.currency)}</td></tr></tbody>
    </table>
    <div class="words">فقط ( <b>${esc(amountToArabicWords(r.total, 'دينار ليبي'))}</b> ) لا غير</div>
    ${r.note || penalties.length ? `<div class="notes">${r.note ? 'ملاحظات: ' + esc(r.note) + ' ' : ''}${esc(penaltyText)}</div>` : ''}
    <div class="sign"><div>توقيع: <span class="sl"></span></div></div>
  </div>`

  return page(`إيصال ${r.receipt_number}`, `<div class="sheet receipts">${one}</div>`, {
    size: 'A5 landscape',
    extraCss: `
    @page{margin:6mm}
    .receipts{max-width:820px;padding:20px}
    .receipt{border:1.5px solid #d1d5db;border-radius:14px;padding:18px 26px;page-break-inside:avoid;display:flex;flex-direction:column;justify-content:space-between;gap:8px}
    .rh{display:flex;align-items:center;justify-content:space-between;gap:12px}
    .tag{background:#b91c1c;color:#fff;font-weight:800;padding:8px 18px;border-radius:8px;font-size:18px;min-width:110px;text-align:center}
    .office{flex:1;text-align:center;font-size:26px;font-weight:800;color:#1d4ed8}
    .rn{font-size:16px;color:#374151;font-weight:600;margin-top:2px}
    .logo{width:92px;height:92px;object-fit:contain}
    .meta{display:flex;justify-content:space-between;font-size:16px}
    .meta span{color:#6b7280}
    .line{font-size:16px}
    .receipt table{font-size:16px}
    .receipt th,.receipt td{padding:10px 8px}
    .amt{font-weight:800;color:#1d4ed8;font-size:20px}
    .words{text-align:center;font-size:18px}
    .notes{font-size:14px;color:#b91c1c}
    .sign{display:flex;justify-content:flex-end;margin-top:14px;font-size:17px}
    .sl{display:inline-block;border-bottom:1.5px solid #111;width:160px;margin-inline-start:8px}
    @media print{.receipts{padding:0;max-width:none;width:100%}.receipt{height:135mm}}`
  })
}

// ---------------------------------------------------------------- Generic table report
export interface TableReport {
  title: string
  subtitle?: string
  headers: string[]
  rows: (string | number)[][]
  footer?: (string | number)[]
  landscape?: boolean
  rowClasses?: string[][]
  /** تنبيه يظهر أعلى التقرير (مثلاً: التقرير مقتطع) */
  note?: string
  /** العدد الكلي للسجلات إن اختلف عن عدد الصفوف المعروضة */
  count?: number
}

export function tableHtml(r: TableReport): string {
  const logo = logoDataUrl()
  const s = loadSettings()
  const head = `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
    ${logo ? `<img src="${logo}" style="width:56px;height:56px;border-radius:10px;object-fit:cover">` : '<span></span>'}
    <div style="flex:1"><h1>${esc(r.title)}</h1><div class="sub">${esc(s.office_name)}${r.subtitle ? ' — ' + esc(r.subtitle) : ''}</div></div>
    <div style="font-size:12px;color:#6b7280;width:110px;text-align:left">${new Date().toLocaleDateString('en-GB')}</div></div>`
  const body = r.rows
    .map((row, i) => `<tr>${row.map((c, j) => `<td class="${r.rowClasses?.[i]?.[j] || ''}">${esc(c)}</td>`).join('')}</tr>`)
    .join('')
  const foot = r.footer ? `<tfoot><tr>${r.footer.map((c) => `<td>${esc(c)}</td>`).join('')}</tr></tfoot>` : ''
  const note = r.note
    ? `<div style="margin:0 0 12px;padding:8px 12px;border:1px solid #f59e0b;background:#fffbeb;color:#92400e;border-radius:8px;font-size:13px;font-weight:700;text-align:center">${esc(r.note)}</div>`
    : ''
  return page(
    r.title,
    `<div class="sheet">${head}${note}<table><thead><tr>${r.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${r.headers.length}">لا توجد بيانات</td></tr>`}</tbody>${foot}</table>
    <div style="margin-top:14px;font-size:12px;color:#6b7280">عدد السجلات: ${r.count ?? r.rows.length}</div></div>`,
    { size: r.landscape ? 'A4 landscape' : 'A4' }
  )
}

export function tmpDir(): string {
  return os.tmpdir()
}
