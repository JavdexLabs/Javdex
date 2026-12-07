import { app, nativeImage, type NativeImage } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'

function resourceRoots(): string[] {
  return [
    process.resourcesPath,
    path.join(__dirname, '../../resources'),
    path.join(app.getAppPath(), 'resources'),
    path.join(process.cwd(), 'resources')
  ]
}

function buildRoots(): string[] {
  return [
    process.resourcesPath,
    path.join(__dirname, '../../build'),
    path.join(app.getAppPath(), 'build'),
    path.join(process.cwd(), 'build')
  ]
}

function loadIcon(roots: string[], name: string): NativeImage | undefined {
  for (const root of roots) {
    const file = path.join(root, name)
    if (!existsSync(file)) continue
    const icon = nativeImage.createFromPath(file)
    if (!icon.isEmpty()) return icon
  }
  return undefined
}

/** Window / taskbar icon. Windows prefers multi-size .ico. */
export function resolveWindowIcon(): NativeImage | undefined {
  if (process.platform === 'darwin') return undefined
  if (process.platform === 'win32') {
    const ico = loadIcon(buildRoots(), 'icon.ico')
    if (ico) return ico
  }
  return loadIcon(resourceRoots(), 'icon.png')
}

export function resolveTrayIcon(): NativeImage | undefined {
  if (process.platform === 'darwin') {
    const icon = loadIcon(resourceRoots(), 'trayTemplate.png')
    icon?.setTemplateImage(true)
    return icon
  }
  const icon = resolveWindowIcon()
  return process.platform === 'win32' ? icon : icon?.resize({ width: 24, height: 24 })
}

/** The packaged Dock icon is rendered by macOS from the app bundle. Only Electron.app needs an override. */
export function applyDevelopmentDockIcon(): void {
  if (process.platform !== 'darwin' || app.isPackaged) return
  const icon = loadIcon(buildRoots(), 'icon-mac-dev.png') ?? loadIcon(resourceRoots(), 'icon.png')
  if (icon) app.dock?.setIcon(icon)
}
