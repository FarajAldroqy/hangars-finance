// يلتقط صوراً لكل شاشات التطبيق للمراجعة البصرية: npm run build && npm run snap -- <مجلد الإخراج>
import { app, BrowserWindow } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'

const out = process.argv[process.argv.length - 1]
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-snap-'))
app.setPath('userData', tmp)
app.setPath('documents', tmp)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(run).catch((e) => {
  // دون هذا يبقى السكربت معلّقاً بلا نهاية عند أي خطأ
  console.error(e)
  app.exit(1)
})

async function run(): Promise<void> {
  const db = await import('../src/main/db')
  const { registerIpc } = await import('../src/main/ipc')
  const people = await import('../src/main/services/people')
  const property = await import('../src/main/services/property')
  const payments = await import('../src/main/services/payments')
  const finance = await import('../src/main/services/finance')
  const importer = await import('../src/main/services/importer')
  await db.openDatabase(path.join(tmp, 'rental.db'))

  // بيانات تجريبية: استيراد القاعدة القديمة ثم بعض الدفعات
  people.login('admin', 'admin123')
  if (process.env.LEGACY_DB) await importer.importLegacy(process.env.LEGACY_DB)
  people.login('admin', 'admin123')
  const stores = property.listStores(null).filter((s) => s.tenant_id)
  let n = 0
  for (const s of stores.slice(0, 120)) {
    const due = payments.getDueMonths(s.id).filter((d) => !d.is_future)
    if (due.length && n++ % 3 !== 0) payments.pay({ store_id: s.id, note: '', items: due.slice(0, 1 + (n % 2)).map((d) => ({ year: d.year, month: d.month, amount: d.rent, penalty: 0 })) })
  }
  // منطقة موجودة فعلاً (أو بلا منطقة إن كانت القاعدة فارغة): قيود المفاتيح الأجنبية مفعّلة الآن
  const regionId = property.regionOptions()[0]?.id ?? null
  finance.addDaily('income', 250, regionId, 'رسوم نظافة')
  finance.addDaily('expense', 75, regionId, 'صيانة إنارة')
  people.addEmployee({ full_name: 'سارة محمد', username: 'sara', password: '1234', role: 'supervisor', salary: 1200 })
  people.logout()

  let win: BrowserWindow | null = null
  registerIpc(() => win)
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true }
  })
  await win.loadFile(path.join(__dirname, '../renderer/index.html'))
  fs.mkdirSync(out, { recursive: true })
  const shot = async (name: string) => {
    await wait(900)
    const img = await win!.webContents.capturePage()
    fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG())
  }
  const js = (code: string) => win!.webContents.executeJavaScript(code)

  await shot('01-login')
  await js(`window.api.invoke('auth:login','admin','admin123')`)
  await win.loadFile(path.join(__dirname, '../renderer/index.html'))
  const routes = [
    ['02-dashboard', '#/'],
    ['03-regions', '#/regions'],
    ['04-stores', '#/regions/1'],
    ['06-tenants', '#/tenants'],
    ['07-payments', '#/payments'],
    ['08-treasury', '#/treasury'],
    ['09-daily', '#/daily'],
    ['10-monthly', '#/monthly'],
    ['11-employees', '#/employees'],
    ['12-settings', '#/settings']
  ]
  for (const [name, hash] of routes) {
    await js(`location.hash='${hash}'`)
    await shot(name)
    if (name === '04-stores') {
      // فتح نافذة السداد لأول متجر متأخر/غير مدفوع
      await js(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('سداد'))?.click()`)
      await shot('05-pay-dialog')
      await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`)
    }
  }
  await js(`window.api.invoke('settings:save',{theme:'dark'}).then(()=>document.documentElement.classList.add('dark'))`)
  await js(`location.hash='#/'`)
  await win.loadFile(path.join(__dirname, '../renderer/index.html'))
  await shot('13-dashboard-dark')
  await js(`location.hash='#/regions/1'`)
  await shot('14-stores-dark')

  // معاينة الإيصال
  const rn = payments.listPayments.length >= 0 ? (await js(`window.api.invoke('payments:list',{}).then(r=>r.data.rows[0]?.receipt_number)`)) : null
  if (rn) {
    const { receiptHtml } = await import('../src/main/print')
    people.login('admin', 'admin123')
    const pw = new BrowserWindow({ width: 1000, height: 1300, show: false })
    const f = path.join(tmp, 'r.html')
    fs.writeFileSync(f, receiptHtml(payments.receiptDetails(rn)))
    await pw.loadFile(f)
    await wait(800)
    fs.writeFileSync(path.join(out, '15-receipt.png'), (await pw.webContents.capturePage()).toPNG())
  }
  await db.closeDatabase()
  app.exit(0)
}
