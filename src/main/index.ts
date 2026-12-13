import path from 'path'
import fs from 'fs'
import { app, BrowserWindow, dialog, shell, Menu } from 'electron'
import { startDatabase, type RecoveryProblem, type RecoveryChoice } from './recovery'
import { registerIpc } from './ipc'
import { userDir } from './settings'
import { backupAndClose, startAutoBackup } from './backup'
import { initUpdater } from './updater'
import { BRAND } from '@shared/brand'

// مجلد بيانات باسم لاتيني ثابت بدل اسم المنتج العربي
// في وضع التطوير فقط: HANGARS_DATA_DIR يوجّه البرنامج إلى مجلد بيانات بديل،
// لتشغيل الاختبارات على نسخة من القاعدة دون لمس البيانات الحقيقية
app.setPath('userData', (!app.isPackaged && process.env.HANGARS_DATA_DIR) || path.join(app.getPath('appData'), BRAND.dataDir))
if (!app.requestSingleInstanceLock()) app.quit()

let mainWindow: BrowserWindow | null = null
let quitting = false

function logError(err: unknown): void {
  try {
    fs.appendFileSync(path.join(userDir(), 'error.log'), `[${new Date().toISOString()}] ${(err as Error)?.stack || err}\n`)
  } catch {
    /* ignore */
  }
}
process.on('uncaughtException', logError)
process.on('unhandledRejection', logError)

function fmtTime(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} الساعة ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** ملف القاعدة تالف أو مفقود: نسأل المستخدم بدل الإغلاق الصامت أو فتح قاعدة فارغة */
function askOnDbProblem(p: RecoveryProblem): RecoveryChoice {
  logError(new Error(`database ${p.reason}; valid backup: ${p.backup ? p.backup.file : 'none'}`))
  const what = p.reason === 'corrupt' ? 'ملف قاعدة البيانات تالف' : 'ملف قاعدة البيانات مفقود'
  const keep = 'لم يُحذف أي شيء: الملف التالف يبقى محفوظاً في مجلد البيانات.'
  if (p.backup) {
    const r = dialog.showMessageBoxSync({
      type: 'warning',
      title: BRAND.appName,
      message: `${what} — وُجدت نسخة احتياطية سليمة`,
      detail:
        `تاريخ النسخة: ${fmtTime(p.backup.time)}\n\n` +
        `عند الاسترجاع تعود البيانات كما كانت في ذلك التاريخ، وما أُدخل بعده يجب إعادة إدخاله.\n${keep}`,
      buttons: ['استرجاع النسخة الاحتياطية', 'إغلاق'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })
    return r === 0 ? 'restore' : 'quit'
  }
  const r = dialog.showMessageBoxSync({
    type: 'error',
    title: BRAND.appName,
    message: `${what} ولا توجد نسخة احتياطية سليمة`,
    detail:
      `${keep}\n\nقبل أي إجراء انسخ هذا المجلد وتواصل مع الدعم الفني:\n${p.dir}\n\n` +
      'يمكنك بدء العمل بقاعدة بيانات فارغة، لكن البيانات السابقة لن تكون فيها.',
    buttons: ['إغلاق', 'بدء بقاعدة بيانات فارغة'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  return r === 1 ? 'fresh' : 'quit'
}

function tellRecovered(from: 'tmp' | 'prev'): void {
  logError(new Error(`database recovered automatically from ${from}`))
  dialog.showMessageBoxSync({
    type: 'warning',
    title: BRAND.appName,
    message: 'تم استرجاع البيانات تلقائياً',
    detail:
      'ملف قاعدة البيانات كان تالفاً (غالباً بسبب انقطاع الكهرباء أثناء الحفظ)، فرجعت المنظومة إلى آخر حالة محفوظة سليمة.\n\n' +
      'قد تكون آخر عملية قبل العطل غير موجودة: راجع آخر إيصال أو قيد أدخلته.',
    buttons: ['متابعة'],
    noLink: true
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    title: BRAND.appName,
    backgroundColor: '#f6f7fb',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'resources', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.maximize()
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => (mainWindow = null))
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  try {
    const opened = await startDatabase(path.join(userDir(), 'rental.db'), { choose: askOnDbProblem, recovered: tellRecovered })
    if (!opened) {
      app.quit()
      return
    }
  } catch (e) {
    logError(e)
    dialog.showErrorBox('خطأ في قاعدة البيانات', `تعذّر فتح قاعدة البيانات:\n${(e as Error).message}`)
    app.quit()
    return
  }
  startAutoBackup(logError)
  registerIpc(() => mainWindow)
  createWindow()
  initUpdater(() => mainWindow)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// نسخة احتياطية مشفّرة تلقائياً عند إغلاق البرنامج (كما في النظام القديم).
// لا تُؤخذ نسخة ولا يُكتب شيء إن لم تُفتح القاعدة بنجاح: نسخة من ملف تالف كانت تزيح النسخ السليمة.
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  backupAndClose(logError)
  app.quit()
})

app.on('window-all-closed', () => {
  app.quit()
})
