import path from 'path'
import { app, BrowserWindow, dialog, shell, Menu, powerMonitor, screen } from 'electron'
import { closeDatabase, flushSync, setDbLogger, type OpenReport } from './db'
import { registerIpc, exclusive, backupNow } from './ipc'
import { userDir, settingsProblem } from './settings'
import { backupIsStale, sinceLastBackupMs, mirrorSettled, syncSecondFolder } from './backup'
import { startDatabase, type RecoveryProblem, type RecoveryChoice, type RecoverySource } from './recovery'
import { cleanPrintTemp, closePrintWindows } from './print'
import { initUpdater } from './updater'
import { logError } from './log'
import { BRAND } from '@shared/brand'

// مجلد بيانات باسم لاتيني ثابت بدل اسم المنتج العربي.
// في وضع التطوير فقط: HANGARS_DATA_DIR يوجّه البرنامج إلى مجلد بيانات بديل،
// لتشغيل الاختبارات على نسخة من القاعدة دون لمس البيانات الحقيقية
app.setPath('userData', (!app.isPackaged && process.env['HANGARS_DATA_DIR']) || path.join(app.getPath('appData'), BRAND.dataDir))

process.on('uncaughtException', (e) => logError(e, 'uncaughtException'))
process.on('unhandledRejection', (e) => logError(e, 'unhandledRejection'))
setDbLogger(logError)

let mainWindow: BrowserWindow | null = null
let dbReady = false
let quitState: 'no' | 'running' | 'done' = 'no'
let relaunchAfterQuit = false

// ---------------------------------------------------------------- النافذة الرئيسية
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (dbReady) createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createWindow(): void {
  // حدّ أدنى صغير لا يتجاوز مساحة الشاشة الفعلية أبداً: على شاشات 1366×768 مع تكبير ويندوز 125% أو 150%
  // كان الحد القديم (1080×680) أكبر من الشاشة نفسها، فيخرج أسفل النافذة عن الشاشة ولا يمكن الوصول إليه بالتمرير.
  let area = { width: 1360, height: 860 }
  try {
    area = screen.getPrimaryDisplay().workAreaSize
  } catch (e) {
    logError(e, 'screen size')
  }
  const win = new BrowserWindow({
    width: Math.min(1360, area.width),
    height: Math.min(860, area.height),
    minWidth: Math.min(900, area.width),
    minHeight: Math.min(560, area.height),
    show: false,
    title: BRAND.appName,
    backgroundColor: '#f6f7fb',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'resources', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  mainWindow = win

  let shown = false
  const reveal = (): void => {
    if (shown || win.isDestroyed()) return
    shown = true
    win.maximize()
    win.show()
    void showStartupNotices()
  }
  win.once('ready-to-show', reveal)
  // لا تبقَ النافذة مخفية للأبد إن تعثّر تحميل الواجهة
  setTimeout(reveal, 8000)

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // إسقاط ملف على النافذة كان يستبدل الواجهة بمحتوى الملف دون طريق للعودة
  win.webContents.on('will-navigate', (e, url) => {
    const strip = (u: string): string => u.split('#')[0]
    if (strip(url) !== strip(win.webContents.getURL())) e.preventDefault()
  })

  // الواجهة تعطّلت: كل البيانات في العملية الرئيسية، فإعادة التحميل آمنة
  let reloads: number[] = []
  win.webContents.on('render-process-gone', (_e, details) => {
    logError(new Error(`renderer gone: ${details.reason} (exit ${details.exitCode})`), 'renderer')
    if (quitState !== 'no' || win.isDestroyed() || details.reason === 'clean-exit') return
    const now = Date.now()
    reloads = reloads.filter((t) => now - t < 60_000)
    if (reloads.length >= 3) {
      dialog.showErrorBox('تعذّر تشغيل الواجهة', 'تعطّلت واجهة البرنامج عدة مرات متتالية. أغلق البرنامج وأعد تشغيله.\nبياناتك محفوظة.')
      return
    }
    reloads.push(now)
    win.webContents.reload()
  })

  let hangDialog: AbortController | null = null
  win.on('unresponsive', () => {
    if (hangDialog || quitState !== 'no' || win.isDestroyed()) return
    logError(new Error('window unresponsive'), 'renderer')
    const ctl = (hangDialog = new AbortController())
    dialog
      .showMessageBox(win, {
        type: 'warning',
        title: BRAND.appName,
        message: 'الواجهة لا تستجيب',
        detail: 'يمكنك الانتظار قليلاً، أو إعادة تحميل الواجهة. بياناتك المحفوظة لن تتأثر.',
        buttons: ['انتظار', 'إعادة تحميل الواجهة'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: ctl.signal
      })
      .then((r) => {
        if (r.response === 1 && !win.isDestroyed()) win.webContents.forcefullyCrashRenderer()
      })
      .catch(() => undefined)
      .finally(() => {
        if (hangDialog === ctl) hangDialog = null
      })
  })
  win.on('responsive', () => hangDialog?.abort())

  // إنهاء جلسة ويندوز (إيقاف تشغيل/تسجيل خروج): نحفظ فوراً ما لم يُحفظ بعد
  win.on('session-end', emergencySave)

  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) logError(new Error(`did-fail-load ${code} ${desc} ${url}`), 'renderer')
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    // إغلاق النافذة الرئيسية ينهي البرنامج كله؛ كانت نوافذ المعاينة المفتوحة تُبقيه يعمل
    // في الخلفية بلا نافذة، فيتعذّر فتحه من جديد.
    closePrintWindows()
    app.quit()
  })
}

function emergencySave(): void {
  try {
    flushSync()
  } catch (e) {
    logError(e, 'emergency save')
  }
}

// ---------------------------------------------------------------- فتح القاعدة مع الاسترجاع
function when(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} الساعة ${p(d.getHours())}:${p(d.getMinutes())}`
}

const DB_ERROR_TITLE = 'خطأ في قاعدة البيانات'

/**
 * ملف القاعدة تالف أو مفقود: نسأل المستخدم بدل الإغلاق الصامت أو فتح قاعدة فارغة.
 * الحالة المعروضة للاسترجاع فُحصت كاملة قبل عرضها (نسخة أمان محلية أو نسخة احتياطية من أحد المجلدين).
 */
function askOnDbProblem(p: RecoveryProblem): RecoveryChoice {
  const missing = p.reason === 'missing'
  const message = missing ? 'ملف قاعدة البيانات غير موجود.' : 'ملف قاعدة البيانات تالف ولا يمكن فتحه.'
  const kept = missing ? '' : '\nلم يُحذف أي شيء: الملف التالف يبقى محفوظاً في مجلد البيانات باسم ينتهي بـ corrupt.'
  if (p.candidate) {
    const source = p.candidate.kind === 'snapshot' ? 'نسخة أمان محلية' : `النسخة الاحتياطية ${p.candidate.name}`
    const buttons = missing ? ['استرجاع آخر حالة سليمة', 'بدء قاعدة بيانات جديدة', 'إغلاق البرنامج'] : ['استرجاع آخر حالة سليمة', 'إغلاق البرنامج']
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: DB_ERROR_TITLE,
      message,
      detail:
        `آخر حالة سليمة محفوظة للبيانات: ${when(p.candidate.time)} (${source}).` +
        '\nعند الاسترجاع تعود البيانات كما كانت في ذلك الوقت، وما أُدخل بعده يجب إعادة إدخاله.' +
        kept +
        `\n\n${p.error}`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true
    })
    if (choice === 0) return 'restore'
    return missing && choice === 1 ? 'fresh' : 'quit'
  }
  const choice = dialog.showMessageBoxSync({
    type: 'error',
    title: DB_ERROR_TITLE,
    message: `${message} ولا توجد أي حالة سليمة يمكن استرجاعها.`,
    detail:
      'لا نسخ أمان محلية ولا نسخ احتياطية صالحة في:' +
      `\n${p.backupDirs.join('\n')}` +
      `\n\nقبل أي إجراء انسخ مجلد البيانات هذا وتواصل مع الدعم الفني:\n${p.dir}` +
      '\n\nإن كانت لديك نسخة احتياطية في مكان آخر فأغلق البرنامج وضعها في مجلد النسخ ثم أعد التشغيل، أو ابدأ العمل بقاعدة بيانات جديدة فارغة (البيانات السابقة لن تكون فيها).' +
      kept +
      `\n\n${p.error}`,
    buttons: ['إغلاق البرنامج', 'بدء قاعدة بيانات جديدة'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  return choice === 1 ? 'fresh' : 'quit'
}

function tellRestored(from: RecoverySource): void {
  dialog.showMessageBoxSync({
    type: 'info',
    title: BRAND.appName,
    message: `تم استرجاع البيانات كما كانت في ${when(from.time)}.`,
    detail: 'راجع آخر العمليات (آخر إيصال أو قيد أدخلته)، وأعد إدخال ما سُجّل بعد هذا الوقت إن وُجد.',
    buttons: ['موافق'],
    noLink: true
  })
}

function tellRestoreFailed(err: unknown): void {
  dialog.showErrorBox(DB_ERROR_TITLE, `تعذّر استرجاع الحالة السليمة: ${(err as Error)?.message || err}\nلم يتغيّر أي ملف.`)
}

function askRetryOpen(err: unknown): boolean {
  const choice = dialog.showMessageBoxSync({
    type: 'error',
    title: DB_ERROR_TITLE,
    message: 'تعذّر فتح قاعدة البيانات',
    detail: `${(err as Error)?.message || err}\n\nتأكد أن الملف غير مفتوح في برنامج آخر وأن برنامج الحماية لا يمنع الوصول إليه.`,
    buttons: ['إعادة المحاولة', 'إغلاق البرنامج'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  })
  return choice === 0
}

/** تنبيهات ما بعد الفتح (لا تمنع العمل): آخر عملية لم يكتمل حفظها، أو إعدادات عادت للافتراضي. تُعرض بعد ظهور النافذة */
let startupNotices: { message: string; detail: string }[] = []

function queueStartupNotices(report: OpenReport): void {
  const notices = startupNotices
  if (report.discardedPending)
    notices.push({
      message: 'انقطع التشغيل السابق أثناء حفظ آخر عملية ولم تكتمل كتابتها على القرص.',
      detail: 'فُتحت البيانات على آخر حالة سليمة قبلها. راجع آخر عملية أدخلتها قبل الانقطاع (آخر إيصال أو قيد)، وأعد إدخالها إن لم تجدها.'
    })
  const sp = settingsProblem()
  if (sp)
    notices.push({
      message: sp,
      detail: 'راجع صفحة الإعدادات: نسبة الغرامة، يوم الاستحقاق، اسم المكتب، ومجلدَي النسخ الاحتياطية.'
    })
}

async function showStartupNotices(): Promise<void> {
  const notices = startupNotices
  startupNotices = []
  for (const n of notices) {
    const opts = { type: 'warning' as const, title: BRAND.appName, message: n.message, detail: n.detail, buttons: ['موافق'], noLink: true }
    const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    await (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)).catch(() => undefined)
  }
}

// ---------------------------------------------------------------- النسخ الاحتياطي التلقائي أثناء التشغيل
// النسخة عند الإغلاق لا تُؤخذ إن انقطعت الكهرباء أو تُرك البرنامج مفتوحاً أياماً، لذلك:
//  - بُعيد التشغيل تُؤخذ نسخة (إن لم تتغيّر البيانات منذ آخر نسخة يُكتفى بالتحقق من أن ملفها ما زال سليماً).
//  - أثناء العمل تُؤخذ نسخة كل 20 دقيقة إن تغيّرت البيانات، ويُستكمل ما ينقص المجلد الإضافي.
// النسخ لا يوقف العمل: لقطة البيانات من الذاكرة، والكتابة على القرص في الخلفية.
const AUTO_BACKUP_GAP_MS = 20 * 60_000
const AUTO_BACKUP_CHECK_MS = 5 * 60_000
const FIRST_BACKUP_DELAY_MS = 20_000

function autoBackup(reason: string): void {
  if (quitState !== 'no' || !dbReady) return
  backupNow().catch((e) => logError(e, `auto backup (${reason})`))
}

function startAutoBackups(): void {
  setTimeout(() => autoBackup('at start'), FIRST_BACKUP_DELAY_MS).unref()
  setInterval(() => {
    if (quitState !== 'no' || !dbReady) return
    if (backupIsStale()) {
      if (sinceLastBackupMs() >= AUTO_BACKUP_GAP_MS) autoBackup('periodic')
    } else {
      void syncSecondFolder(AUTO_BACKUP_GAP_MS)
    }
  }, AUTO_BACKUP_CHECK_MS).unref()
}

// ---------------------------------------------------------------- الإغلاق
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what}: تجاوز المهلة (${ms}ms)`)), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      }
    )
  })
}

/**
 * تسلسل الإغلاق: تُخفى النوافذ فوراً، ثم (دون تجميد) تُنتظر العمليات الجارية،
 * تُنشأ النسخة الاحتياطية المشفّرة التلقائية وتُنسخ إلى المجلد الإضافي، وتُحفظ القاعدة وتُغلق.
 * لا تُؤخذ نسخة ولا يُكتب شيء إن لم تُفتح القاعدة بنجاح: نسخة من ملف تالف كانت تزيح النسخ السليمة.
 */
async function shutdown(): Promise<void> {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.hide()
  closePrintWindows()
  if (!dbReady) return
  let backupError: unknown = null
  try {
    // نسخة احتياطية مشفّرة تلقائياً عند إغلاق البرنامج (كما في النظام القديم)
    await withTimeout(backupNow(), 120_000, 'backup at quit')
  } catch (e) {
    backupError = e
    logError(e, 'backup at quit')
  }
  try {
    // فشل النسخ إلى المجلد الإضافي يُسجَّل في حالة النسخ ويظهر للمدير عند التشغيل التالي
    await withTimeout(mirrorSettled(), 120_000, 'second backup folder at quit')
  } catch (e) {
    logError(e, 'second backup folder at quit')
  }
  let saveError: unknown = null
  try {
    await exclusive(() => closeDatabase())
  } catch (e) {
    saveError = e
    logError(e, 'close database')
  }
  dbReady = false
  // فشل صامت للنسخ الاحتياطي يعني اكتشاف غياب النسخ يوم الحاجة إليها: نُعلم المستخدم (بعد حفظ القاعدة وإغلاقها)
  if (backupError || saveError) {
    const failure = saveError || backupError
    const reason = failure instanceof Error ? failure.message : String(failure)
    await dialog
      .showMessageBox({
        type: 'warning',
        title: BRAND.appName,
        message: saveError ? 'تعذّر حفظ آخر التغييرات عند الإغلاق' : 'تعذّر إنشاء النسخة الاحتياطية التلقائية',
        detail:
          (saveError
            ? 'العمليات التي ظهرت لها رسالة نجاح محفوظة مسبقاً؛ قد لا يُحفظ فقط سجل الدخول والخروج الأخير.'
            : 'بياناتك محفوظة في قاعدة البيانات، لكن لم تُنشأ نسخة احتياطية هذه المرة. تأكد من مجلد النسخ الاحتياطية في الإعدادات ومن أن برنامج الحماية لا يمنع الكتابة فيه.') +
          `\n\n${reason}`,
        buttons: ['موافق'],
        noLink: true
      })
      .catch(() => undefined)
  }
}

/**
 * قبل تثبيت تحديث: تسلسل الإغلاق كاملاً (نسخة احتياطية، حفظ القاعدة وإغلاقها) والبرنامج ما زال يعمل.
 * المثبّت يُنهي البرنامج قسراً إن لم يُغلق خلال ثوانٍ، فلا يُشغَّل إلا بعد أن يصبح كل شيء على القرص.
 */
function prepareForUpdate(): Promise<void> {
  return shutdownOnce()
}

let shutdownRun: Promise<void> | null = null

/**
 * تسلسل الإغلاق يجري مرة واحدة فقط، وكل من يطلبه (إغلاق النافذة، تثبيت تحديث) ينتظر الجولة نفسها حتى
 * تكتمل؛ فلا يُشغَّل المثبّت والقاعدة ما زالت تُحفظ في إغلاق بدأ قبله.
 */
function shutdownOnce(): Promise<void> {
  if (!shutdownRun) {
    quitState = 'running'
    shutdownRun = shutdown()
      .catch((err) => logError(err, 'shutdown'))
      .then(() => {
        quitState = 'done'
      })
  }
  return shutdownRun
}

// ---------------------------------------------------------------- دورة حياة التطبيق
// نسخة واحدة فقط من البرنامج: نسختان على نفس ملف البيانات تكتب إحداهما فوق الأخرى
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    // طلب فتح أثناء الإغلاق (والنسخة الاحتياطية ما زالت تُكتب): أعد التشغيل فور الانتهاء
    if (quitState !== 'no') relaunchAfterQuit = true
    else showMainWindow()
  })

  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  })

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    let report: OpenReport | null = null
    try {
      report = await startDatabase(path.join(userDir(), 'rental.db'), {
        choose: askOnDbProblem,
        restored: tellRestored,
        restoreFailed: tellRestoreFailed,
        retry: askRetryOpen
      })
    } catch (e) {
      logError(e, 'start database')
      dialog.showErrorBox(DB_ERROR_TITLE, `تعذّر فتح قاعدة البيانات:\n${(e as Error)?.message || e}`)
    }
    if (!report) {
      // القاعدة لم تُفتح: نخرج دون حفظ ودون نسخة احتياطية (لا شيء سليم يُنسخ)
      quitState = 'done'
      app.quit()
      return
    }
    dbReady = true
    cleanPrintTemp()
    registerIpc(() => mainWindow)
    queueStartupNotices(report)
    createWindow()
    powerMonitor.on('shutdown', emergencySave)
    startAutoBackups()
    initUpdater(() => mainWindow, prepareForUpdate)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && quitState === 'no') createWindow()
    })
  })

  app.on('before-quit', (e) => {
    if (quitState === 'done') return
    e.preventDefault()
    if (quitState === 'running') return
    void shutdownOnce().then(() => {
      if (relaunchAfterQuit) app.relaunch()
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
