import path from 'path'
import fs from 'fs'
import { app, BrowserWindow, dialog, shell, Menu } from 'electron'
import { openDatabase, closeDatabase } from './db'
import { registerIpc } from './ipc'
import { userDir } from './settings'
import { createBackup } from './backup'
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
    await openDatabase(path.join(userDir(), 'rental.db'))
  } catch (e) {
    logError(e)
    dialog.showErrorBox('خطأ في قاعدة البيانات', `تعذّر فتح قاعدة البيانات:\n${(e as Error).message}`)
    app.quit()
    return
  }
  registerIpc(() => mainWindow)
  createWindow()
  initUpdater(() => mainWindow)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// نسخة احتياطية مشفّرة تلقائياً عند إغلاق البرنامج (كما في النظام القديم)
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  try {
    createBackup()
  } catch (err) {
    logError(err)
  }
  closeDatabase()
  app.quit()
})

app.on('window-all-closed', () => {
  app.quit()
})
