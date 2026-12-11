import type { BaseWindow, BrowserWindowConstructorOptions, TitleBarOverlay } from 'electron'
import type { DesktopPalette } from '@shared/desktop/appearance'

// Native surfaces are painted before the renderer has a CSS palette.
const canvas: Record<DesktopPalette, string> = {
  graphite: '#101113',
  warm: '#121110',
  slate: '#0f1216',
  light: '#f3f4f6',
  'glass-day': '#eaf1f6',
  'glass-night': '#121820'
}

const buttonPositions = {
  main: { x: 26, y: 22 },
  unlock: { x: 16, y: 12 },
  helper: { x: 16, y: 16 }
}

function controls(palette: DesktopPalette, height: number): TitleBarOverlay {
  return {
    color: '#00000000',
    symbolColor: palette === 'light' || palette === 'glass-day' ? '#233344' : '#edf3f8',
    height
  }
}

export function windowChrome(
  palette: DesktopPalette,
  kind: keyof typeof buttonPositions = 'main',
  platform = process.platform
): BrowserWindowConstructorOptions {
  return {
    titleBarStyle: 'hidden',
    backgroundColor: canvas[palette],
    ...(platform === 'darwin'
      ? { titleBarOverlay: true, trafficLightPosition: buttonPositions[kind] }
      : { titleBarOverlay: controls(palette, kind === 'unlock' ? 38 : 46) })
  }
}

export function syncWindowChrome(window: BaseWindow | null, palette: DesktopPalette): void {
  if (!window || window.isDestroyed()) return
  try {
    window.setBackgroundColor(canvas[palette])
    if (process.platform !== 'darwin') window.setTitleBarOverlay(controls(palette, 46))
  } catch {
    // A native theme refresh must not turn a successful settings write into a rejection.
    console.warn('[desktop] unable to refresh native window colors')
  }
}
