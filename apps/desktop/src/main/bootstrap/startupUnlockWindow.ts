import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { APP_DISPLAY_NAME } from '@shared/appIdentity'
import { STARTUP_PASSWORD_MAX_LENGTH, STARTUP_UNLOCK_IPC } from '@shared/desktop/startupPassword'
import { windowChrome } from '../desktop/windowChrome'
import { resolveWindowIcon } from '../appIcon'
import { readDesktopPalette } from '../settings/settingsStore'
import type { StartupPassword } from './startupPassword'

export function createStartupUnlockWindow(password: StartupPassword, lifecycle: {
  canShow(): boolean
  unlocked(): void
  loadFailed(error: unknown): void
}) {
  const appRoot = app.getAppPath()
  const developmentUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
  const entry = developmentUrl
    ? new URL('startup-unlock.html', developmentUrl).href
    : pathToFileURL(path.join(appRoot, 'out', 'renderer', 'startup-unlock.html')).href
  let current: BrowserWindow | null = null

  const trustSender = (event: IpcMainInvokeEvent): void => {
    const frame = event.senderFrame
    if (!lifecycle.canShow() || !current || current.isDestroyed() || event.sender !== current.webContents ||
        !frame || frame !== event.sender.mainFrame || frame.url !== entry) {
      throw new Error('已拒绝来自非解锁窗口的请求')
    }
  }

  ipcMain.handle(STARTUP_UNLOCK_IPC.status, event => {
    trustSender(event)
    return { ...password.unlockStatus(), palette: readDesktopPalette() }
  })
  ipcMain.handle(STARTUP_UNLOCK_IPC.unlock, async (event, value: unknown) => {
    trustSender(event)
    if (typeof value !== 'string' || !value || value.length > STARTUP_PASSWORD_MAX_LENGTH) {
      throw new Error('请输入有效长度的密码')
    }
    const attempt = await password.unlock(value)
    if (attempt.outcome === 'accepted') lifecycle.unlocked()
    return attempt
  })
  ipcMain.handle(STARTUP_UNLOCK_IPC.quit, event => {
    trustSender(event)
    app.quit()
  })

  return {
    show(): void {
      if (!lifecycle.canShow()) return
      if (current && !current.isDestroyed()) {
        if (current.isMinimized()) current.restore()
        if (current.isVisible()) current.focus()
        return
      }
      if (!password.isLocked) return
      const icon = resolveWindowIcon()
      const window = new BrowserWindow({
        ...windowChrome(readDesktopPalette(), 'unlock'),
        width: 416,
        height: 280,
        minWidth: 340,
        minHeight: 250,
        show: false,
        autoHideMenuBar: true,
        title: APP_DISPLAY_NAME,
        ...(icon ? { icon } : {}),
        webPreferences: {
          preload: path.join(appRoot, 'out', 'preload', 'startupUnlock.js'),
          partition: 'startup-unlock',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          devTools: false
        }
      })
      current = window
      window.webContents.on('will-frame-navigate', event => event.preventDefault())
      window.webContents.on('will-attach-webview', event => event.preventDefault())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.once('did-finish-load', () => {
        if (current === window && !window.isDestroyed() && lifecycle.canShow()) window.show()
      })
      window.webContents.once('render-process-gone', () => {
        if (current === window && lifecycle.canShow()) lifecycle.loadFailed(new Error('解锁窗口已退出'))
      })
      window.on('closed', () => {
        if (current !== window) return
        current = null
        if (password.isLocked) password.lock()
      })
      void window.loadURL(entry).catch(error => {
        if (current === window && lifecycle.canShow()) lifecycle.loadFailed(error)
      })
    },
    dismiss(): void {
      const window = current
      current = null
      if (window && !window.isDestroyed()) window.destroy()
    }
  }
}
