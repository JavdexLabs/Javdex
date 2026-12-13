import { desktopPalette, normalizeAppearance, type DesktopAppearance, type DesktopPalette, type ThemeId } from '@shared/desktop/appearance'

export interface PaletteOption {
  id: DesktopPalette
  label: string
  hint: string
}

export const THEME_OPTIONS: (PaletteOption & { id: ThemeId })[] = [
  { id: 'graphite', label: '石墨', hint: '中性深灰，默认' },
  { id: 'warm', label: '暖灰', hint: '柔和暖灰，低饱和' },
  { id: 'slate', label: '青灰', hint: '冷灰青色，低干扰' },
  { id: 'light', label: '浅色', hint: '清爽浅色，适合白天' }
]

export const GLASS_OPTIONS: PaletteOption[] = [
  { id: 'glass-day', label: '白天', hint: '透亮银白，湖蓝点缀' },
  { id: 'glass-night', label: '夜晚', hint: '深色烟晶，冰蓝点缀' }
]

export function appearanceLabel(appearance: DesktopAppearance): string {
  const palette = desktopPalette(appearance)
  const label = [...THEME_OPTIONS, ...GLASS_OPTIONS].find(option => option.id === palette)?.label
  return `${appearance.appearanceMode === 'glass' ? '液态玻璃' : '经典'} · ${label ?? palette}`
}

export function applyTheme(palette: DesktopPalette): void {
  document.documentElement.dataset.theme = palette
}

// Cache only confirmed settings so an interrupted write can't change the next launch.
const snapshotKey = 'desktopAppearance'

export function cacheAppearance(appearance: DesktopAppearance): void {
  try {
    localStorage.setItem(snapshotKey, JSON.stringify(appearance))
  } catch {
    // Main-process settings remain authoritative when storage is unavailable.
  }
}

export function readCachedAppearance(): DesktopAppearance {
  try {
    return normalizeAppearance(JSON.parse(localStorage.getItem(snapshotKey) ?? '{}'))
  } catch {
    return normalizeAppearance({})
  }
}
