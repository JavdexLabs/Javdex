import { app, Menu, Tray } from 'electron'
import { APP_DISPLAY_NAME } from '@shared/appIdentity'
import { resolveTrayIcon } from './appIcon'

let tray: Tray | null = null
let showWindow: (() => void) | null = null

export function initializeAppTray(onShowWindow: () => void): void {
  showWindow = onShowWindow
}

/** Create before accepting the setting, so an unavailable tray never strands a hidden window. */
export function setCloseToTrayEnabled(enabled: boolean): void {
  if (!enabled) {
    if (tray) showWindow?.()
    destroyAppTray()
    return
  }
  if (tray && !tray.isDestroyed()) return
  if (!showWindow) throw new Error('应用尚未就绪，请稍后重试')
  const icon = resolveTrayIcon()
  if (!icon) throw new Error('无法加载系统托盘图标，请重新安装应用后再试')
  const next = new Tray(icon)
  try {
    next.setToolTip(APP_DISPLAY_NAME)
    const menu = Menu.buildFromTemplate([
      { label: '打开主窗口', click: () => showWindow?.() },
      { type: 'separator' },
      { label: `退出 ${APP_DISPLAY_NAME}`, click: () => app.quit() }
    ])
    if (process.platform === 'darwin') {
      // A menu attached to the macOS status item also opens on a normal left click.
      next.on('right-click', () => next.popUpContextMenu(menu))
    } else {
      next.setContextMenu(menu)
    }
    const handleClick = (event: Electron.KeyboardEvent) => {
      if (process.platform === 'darwin' && event?.ctrlKey) {
        next.popUpContextMenu(menu)
        return
      }
      showWindow?.()
    }
    next.on('click', handleClick)
    next.on('double-click', handleClick)
    tray = next
  } catch (error) {
    next.destroy()
    throw error
  }
}

export function hasAppTray(): boolean {
  return tray !== null && !tray.isDestroyed()
}

export function destroyAppTray(): void {
  tray?.destroy()
  tray = null
}
