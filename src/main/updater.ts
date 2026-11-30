import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/types'

// التحديث عن بعد: يفحص إصدارات GitHub، ينزّل التحديث في الخلفية،
// ثم يُعلِم الواجهة لتعرض زر "إعادة التشغيل للتحديث".

let state: UpdateState = { status: 'idle' }
let getWin: () => BrowserWindow | null = () => null

function set(s: UpdateState): void {
  state = s
  getWin()?.webContents.send('update:state', s)
}

export function updatesEnabled(): boolean {
  return app.isPackaged && process.platform === 'win32'
}

export function initUpdater(getWindow: () => BrowserWindow | null): void {
  getWin = getWindow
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
    set({ status: 'downloading', version: v, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }))
  autoUpdater.on('error', (e) => set({ status: 'error', message: friendly(e) }))

  // فحص بعد التشغيل بقليل، ثم كل 4 ساعات
  setTimeout(() => void checkForUpdates(), 10_000)
  setInterval(() => void checkForUpdates(), 4 * 60 * 60 * 1000)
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

/** يغلق البرنامج ويثبّت التحديث ثم يعيد فتحه */
export function installUpdate(): void {
  if (state.status !== 'ready') return
  // صامت + إعادة التشغيل بعد التثبيت. النسخة الاحتياطية وإغلاق القاعدة يتمّان في before-quit
  autoUpdater.quitAndInstall(true, true)
}
