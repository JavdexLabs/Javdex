export const CLASSIC_THEMES = ['graphite', 'warm', 'slate', 'light'] as const
export const APPEARANCE_MODES = ['classic', 'glass'] as const
export const GLASS_TONES = ['day', 'night'] as const

export type ThemeId = (typeof CLASSIC_THEMES)[number]
export type GlassTone = (typeof GLASS_TONES)[number]
export type DesktopPalette = ThemeId | `glass-${GlassTone}`

/** The original theme key stays readable by older desktop versions. */
export interface DesktopAppearance {
  theme: ThemeId
  appearanceMode: (typeof APPEARANCE_MODES)[number]
  glassTone: GlassTone
}

export function normalizeTheme(value: unknown): ThemeId {
  return CLASSIC_THEMES.includes(value as ThemeId) ? (value as ThemeId) : 'graphite'
}

export function normalizeAppearance(value: Partial<DesktopAppearance>): DesktopAppearance {
  return {
    theme: normalizeTheme(value.theme),
    appearanceMode: value.appearanceMode === 'glass' ? 'glass' : 'classic',
    glassTone: value.glassTone === 'night' ? 'night' : 'day'
  }
}

export function desktopPalette({ appearanceMode, glassTone, theme }: DesktopAppearance): DesktopPalette {
  return appearanceMode === 'glass' ? `glass-${glassTone}` : theme
}
