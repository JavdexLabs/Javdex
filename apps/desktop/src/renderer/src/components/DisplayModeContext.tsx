import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  DEFAULT_VIDEO_BADGES,
  normalizeVideoBadges,
  type VideoBadgeSettings,
  normalizeCoverDisplayMode,
  normalizeCoverSizePreset,
  normalizeListLoadMode,
  normalizeListPageSize,
  type CoverDisplayMode,
  type CoverSizePreset,
  type ListLoadMode,
  type ListPageSize
} from '@shared/settingsTypes'
import { useToast } from './Toast'

export type CoverMode = CoverDisplayMode

interface DisplayModeCtx {
  mode: CoverMode
  persistCoverMode: (mode: CoverMode) => Promise<boolean>
  coverSize: CoverSizePreset
  persistCoverSize: (size: CoverSizePreset) => Promise<boolean>
  listLoadMode: ListLoadMode
  setListLoadMode: (mode: ListLoadMode) => void
  listPageSize: ListPageSize
  setListPageSize: (size: ListPageSize) => void
  persistListPageSize: (size: ListPageSize) => Promise<boolean>
  videoBadges: VideoBadgeSettings
  syncVideoBadges: (patch: Partial<VideoBadgeSettings>) => void
}

const LEGACY_STORAGE_KEY = 'coverDisplayMode'
const COVER_MODE_HINT = 'desktopCoverMode'
const COVER_SIZE_HINT = 'desktopCoverSize'

const Ctx = createContext<DisplayModeCtx>({
  mode: 'portrait',
  persistCoverMode: async () => true,
  coverSize: 'md',
  persistCoverSize: async () => true,
  listLoadMode: 'scroll',
  setListLoadMode: () => {},
  listPageSize: 100,
  setListPageSize: () => {},
  persistListPageSize: async () => true,
  videoBadges: DEFAULT_VIDEO_BADGES,
  syncVideoBadges: () => {}
})

export function useDisplayMode(): DisplayModeCtx {
  return useContext(Ctx)
}

function readLayoutHint(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function readLegacyCoverMode(): CoverMode | null {
  const value = readLayoutHint(LEGACY_STORAGE_KEY)
  if (value === 'landscape' || value === 'portrait') return value
  return null
}

function clearLegacyCoverMode(): void {
  try { localStorage.removeItem(LEGACY_STORAGE_KEY) } catch { /* Storage is optional. */ }
}

function useSavedPreference<T>(
  initial: T | (() => T),
  save: (value: T) => Promise<T>,
  onError?: (cause: unknown) => void,
  layoutHint?: string
) {
  const [value, render] = useState(initial)
  const revision = useRef(0)
  const visibleRevision = useRef(0)
  const confirmed = useRef({ revision: 0, value })
  const confirm = useCallback((revision: number, value: T) => {
    confirmed.current = { revision, value }
    // Only confirmed dimensions seed the next first paint. Settings remain authoritative.
    if (layoutHint) {
      try { localStorage.setItem(layoutHint, String(value)) } catch { /* Storage is optional. */ }
    }
  }, [layoutHint])
  const load = useCallback((next: T) => {
    if (confirmed.current.revision === 0) {
      confirm(0, next)
      if (visibleRevision.current === 0) render(next)
    }
    return revision.current === 0
  }, [confirm])
  const set = useCallback((next: T) => {
    confirm(++revision.current, next)
    visibleRevision.current = revision.current
    render(next)
  }, [confirm])
  const persist = useCallback(async (next: T) => {
    const request = ++revision.current
    visibleRevision.current = request
    render(next)
    try {
      const saved = await save(next)
      if (request > confirmed.current.revision) confirm(request, saved)
      if (request >= visibleRevision.current) {
        visibleRevision.current = request
        render(saved)
      }
      return true
    } catch (cause) {
      if (request === visibleRevision.current) {
        visibleRevision.current = confirmed.current.revision
        render(confirmed.current.value)
        onError?.(cause)
      }
      return false
    }
  }, [confirm, save, onError])
  return [value, set, load, persist] as const
}

async function saveCoverMode(value: CoverMode): Promise<CoverMode> {
  const settings = await window.api.settings.update({ coverDisplayMode: value })
  clearLegacyCoverMode()
  return normalizeCoverDisplayMode(settings.coverDisplayMode)
}

async function saveCoverSize(value: CoverSizePreset): Promise<CoverSizePreset> {
  return normalizeCoverSizePreset((await window.api.settings.update({ coverSizePreset: value })).coverSizePreset)
}

async function savePageSize(value: ListPageSize): Promise<ListPageSize> {
  return normalizeListPageSize((await window.api.settings.update({ listPageSize: value })).listPageSize)
}

export function DisplayModeProvider({ children }: { children: ReactNode }): JSX.Element {
  const toast = useToast()
  const reportCoverError = useCallback((cause: unknown) => {
    toast.show(`封面设置保存失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
  }, [toast])
  const [applicationMode, , loadCoverMode, persistCoverMode] = useSavedPreference<CoverMode>(
    () => readLegacyCoverMode() ?? normalizeCoverDisplayMode(readLayoutHint(COVER_MODE_HINT)),
    saveCoverMode, reportCoverError, COVER_MODE_HINT)
  const [coverSize, , loadCoverSize, persistCoverSize] = useSavedPreference<CoverSizePreset>(
    () => normalizeCoverSizePreset(readLayoutHint(COVER_SIZE_HINT)),
    saveCoverSize, reportCoverError, COVER_SIZE_HINT)
  const [listPageSize, setListPageSize, loadPageSize, persistListPageSize] = useSavedPreference<ListPageSize>(100, savePageSize)
  const [listLoadMode, setListLoadModeState] = useState<ListLoadMode>('scroll')
  const [badgeOverrides, setBadgeOverrides] = useState<Partial<VideoBadgeSettings>>({})
  const touchedLoadMode = useRef(false)

  useEffect(() => {
    let active = true
    window.api.settings
      .get()
      .then(async (settings) => {
        if (!active) return
        // A save from Appearance may finish before the initial read.
        setBadgeOverrides(current => ({ ...normalizeVideoBadges(settings), ...current }))
        loadCoverSize(normalizeCoverSizePreset(settings.coverSizePreset))
        loadPageSize(normalizeListPageSize(settings.listPageSize))
        if (!touchedLoadMode.current) setListLoadModeState(normalizeListLoadMode(settings.listLoadMode))
        const legacy = readLegacyCoverMode()
        const fromSettings = normalizeCoverDisplayMode(settings.coverDisplayMode)
        if (legacy && legacy !== fromSettings) {
          if (!loadCoverMode(legacy)) return
          try {
            const saved = await saveCoverMode(legacy)
            if (active) loadCoverMode(saved)
          } catch {
            // Keep the legacy value for the next startup if migration fails.
          }
          return
        }
        clearLegacyCoverMode()
        loadCoverMode(fromSettings)
      })
      .catch(() => { /* Retain defaults and any already saved changes. */ })
    return () => {
      active = false
    }
  }, [loadCoverMode, loadCoverSize, loadPageSize])

  const setListLoadMode = useCallback((next: ListLoadMode) => {
    touchedLoadMode.current = true
    setListLoadModeState(normalizeListLoadMode(next))
  }, [])

  const syncVideoBadges = useCallback((patch: Partial<VideoBadgeSettings>): void => {
    setBadgeOverrides(current => ({ ...current, ...patch }))
  }, [])

  useEffect(() => {
    if (document.documentElement?.dataset) {
      document.documentElement.dataset.coverMode = applicationMode
    }
  }, [applicationMode])

  useEffect(() => {
    if (document.documentElement?.dataset) {
      document.documentElement.dataset.coverSize = coverSize
    }
  }, [coverSize])

  return (
    <Ctx.Provider
      value={{
        mode: applicationMode,
        persistCoverMode,
        coverSize,
        persistCoverSize,
        listLoadMode,
        setListLoadMode,
        listPageSize,
        setListPageSize,
        persistListPageSize,
        videoBadges: { ...DEFAULT_VIDEO_BADGES, ...badgeOverrides },
        syncVideoBadges
      }}
    >
      {children}
    </Ctx.Provider>
  )
}
