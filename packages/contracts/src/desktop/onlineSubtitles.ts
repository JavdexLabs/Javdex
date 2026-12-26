export const subtitleProviders = ['xunlei', 'subtitlecat'] as const
export type SubtitleProvider = typeof subtitleProviders[number]
export type SubtitleSources = Record<SubtitleProvider, boolean>
export const subtitleProviderNames = { xunlei: '迅雷', subtitlecat: '字幕猫' }
export const defaultSubtitleSources: SubtitleSources = { xunlei: true, subtitlecat: true }

export interface OnlineSubtitleContext {
  id: string
  providers: SubtitleProvider[]
  name: string
  version: string
  disc: number | null
  code: string
  duration: number | null
}

export type SubtitleFormat = 'srt' | 'ass'
export const subtitleLanguages = { 'zh-CN': '简体中文', 'zh-TW': '繁体中文', ja: '日语', en: '英语', other: '其他' }
export type SubtitleLanguage = keyof typeof subtitleLanguages
export interface SubtitleVariant {
  id: string
  languages: SubtitleLanguage[]
  label: string
  format: SubtitleFormat
}

export interface OnlineCandidate {
  id: string
  name: string
  provider: SubtitleProvider
  disc: number | null
  codeMatch: boolean | null
  duration: number | null
  // null means the user hasn't opened this group yet.
  variants: SubtitleVariant[] | null
}

export type OnlineSaveAction = 'download' | 'keep-both' | 'save-as' | 'verify'
export type OnlineSaveResult =
  | { status: 'saved'; name: string; existing: boolean }
  | { status: 'conflict'; name: string }
  | { status: 'uncertain' | 'unavailable'; message: string }
  | { status: 'exported' | 'cancelled' }

export interface OnlineSubtitlePlayback {
  sessionId: string
  selected: string | null
  ai: boolean
}
