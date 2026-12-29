import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { logError } from './log'
import type { UpdateState } from '@shared/types'

// التحديث عن بعد: يفحص إصدارات GitHub، ينزّل التحديث في الخلفية،
// ثم يُعلِم الواجهة لتعرض زر "إعادة التشغيل للتحديث".

let state: UpdateState = { status: 'idle' }
let getWin: () => BrowserWindow | null = () => null
let beforeInstall: () => Promise<void> = async () => undefined
let installing = false

function set(s: UpdateState): void {
  state = s
  try {
    const w = getWin()
    if (w && !w.isDestroyed()) w.webContents.send('update:state', s)
  } catch {
    /* النافذة أُغلقت للتو */
  }
}

export function updatesEnabled(): boolean {
  return app.isPackaged && process.platform === 'win32'
}

/** prepare: يحفظ البيانات ويغلق القاعدة قبل تشغيل المثبّت (انظر installUpdate) */
export function initUpdater(getWindow: () => BrowserWindow | null, prepare: () => Promise<void>): void {
  getWin = getWindow
  beforeInstall = prepare
  if (!updatesEnabled()) {
    state = { status: 'disabled' }
    return
  }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }))
  autoUpdater.on('update-not-available', () => set({ status: 'none' }))
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) => {
    const v = state.status === 'downloading' ? state.version : ''
    const percent = Math.round(p.percent)
    // أحداث التقدّم تتوالى عدة مرات في الثانية: لا تُرسل للواجهة إلا عند تغيّر النسبة
    if (state.status === 'downloading' && state.percent === percent) return
    set({ status: 'downloading', version: v, percent })
  })
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }))
  autoUpdater.on('error', (e) => set({ status: 'error', message: friendly(e) }))

  // فحص بعد التشغيل بقليل، ثم كل 4 ساعات
  setTimeout(() => void checkForUpdates(), 10_000).unref()
  setInterval(() => void checkForUpdates(), 4 * 60 * 60 * 1000).unref()
}

function friendly(e: unknown): string {
  const m = String((e as Error)?.message || e)
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|getaddrinfo|network/i.test(m)) return 'لا يوجد اتصال بالإنترنت'
  return 'تعذّر التحقق من التحديثات'
}

export async function checkForUpdates(): Promise<UpdateState> {
  if (!updatesEnabled()) return state
  if (state.status === 'downloading' || state.status === 'ready' || state.status === 'checking') return state
  try {
    await autoUpdater.checkForUpdates()
  } catch (e) {
    set({ status: 'error', message: friendly(e) })
  }
  return state
}

export function getUpdateState(): UpdateState {
  return state
}

/**
 * يثبّت التحديث ثم يعيد فتح البرنامج.
 * الترتيب مهم لسلامة البيانات: quitAndInstall يشغّل المثبّت فوراً، والمثبّت يُنهي البرنامج قسراً إن لم
 * يُغلق خلال ثوانٍ. لذلك تُؤخذ النسخة الاحتياطية وتُحفظ القاعدة وتُغلق أولاً والبرنامج ما زال يعمل،
 * ولا يُشغَّل المثبّت إلا بعد أن يصبح كل شيء على القرص.
 */
export async function installUpdate(): Promise<void> {
  if (state.status !== 'ready' || installing) return
  installing = true
  try {
    await beforeInstall()
  } catch (e) {
    logError(e, 'update: prepare')
  }
  let quitting = false
  app.once('will-quit', () => (quitting = true))
  // صامت + إعادة التشغيل بعد التثبيت
  autoUpdater.quitAndInstall(true, true)
  // إن لم يبدأ المثبّت (ملف التحديث لم يعد موجوداً) لا يبقى البرنامج مخفياً وقاعدته مغلقة: يُعاد تشغيله
  setTimeout(() => {
    if (quitting) return
    logError(new Error('المثبّت لم يبدأ — إعادة تشغيل البرنامج'), 'update: install')
    app.relaunch()
    app.exit(0)
  }, 5000)
}
