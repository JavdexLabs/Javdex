import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { desktopPalette, normalizeAppearance, type DesktopAppearance } from '@shared/desktop/appearance'
import { PRIVACY_MODE_SCOPES } from '@shared/settingsTypes'
import { api } from '../api'
import { applyPrivacyMode, readCachedPrivacyMode, type PrivacyModeSettings } from '../privacyMode'
import { applyTheme, cacheAppearance, readCachedAppearance } from '../theme'

interface ThemeCtx {
  appearance: DesktopAppearance
  setAppearance: (appearance: DesktopAppearance) => Promise<void>
  privacyMode: PrivacyModeSettings
  syncPrivacyMode: (settings: PrivacyModeSettings) => void
}

const DEFAULT_PRIVACY_MODE: PrivacyModeSettings = {
  privacyModeEnabled: false,
  privacyModeScopes: [...PRIVACY_MODE_SCOPES]
}

const Ctx = createContext<ThemeCtx>({
  appearance: normalizeAppearance({}),
  setAppearance: async () => {},
  privacyMode: DEFAULT_PRIVACY_MODE,
  syncPrivacyMode: () => {}
})

export function useTheme(): ThemeCtx {
  return useContext(Ctx)
}

export function ThemeProvider({ children }: { children: ReactNode }): JSX.Element {
  const [appearance, setAppearanceState] = useState(readCachedAppearance)
  const [privacyMode, setPrivacyModeState] = useState<PrivacyModeSettings>(
    () => readCachedPrivacyMode() ?? DEFAULT_PRIVACY_MODE
  )
  const privacyRevisionRef = useRef(0)
  const themeRevisionRef = useRef(0)
  const savedThemeRef = useRef(appearance)
  const themeQueueRef = useRef(Promise.resolve())

  useEffect(() => {
    const privacyRevision = privacyRevisionRef.current
    const themeRevision = themeRevisionRef.current
    let cancelled = false
    themeQueueRef.current = api.settings
      .get()
      .then((s) => {
        if (cancelled) return
        const saved = normalizeAppearance(s)
        savedThemeRef.current = saved
        cacheAppearance(saved)
        if (themeRevision === themeRevisionRef.current) {
          applyTheme(desktopPalette(saved))
          setAppearanceState(saved)
        }
        if (privacyRevision === privacyRevisionRef.current) {
          applyPrivacyMode(s)
          setPrivacyModeState(s)
        }
      })
      .catch(() => {
        if (!cancelled && themeRevision === themeRevisionRef.current) applyTheme(desktopPalette(savedThemeRef.current))
      })
    return () => { cancelled = true }
  }, [])

  const setAppearance = useCallback(async (next: DesktopAppearance) => {
    const revision = ++themeRevisionRef.current
    applyTheme(desktopPalette(next))
    setAppearanceState(next)
    const operation = themeQueueRef.current
      .catch(() => {})
      .then(async () => {
        try {
          await api.settings.update(next)
          savedThemeRef.current = next
          cacheAppearance(next)
        } catch (error) {
          if (revision === themeRevisionRef.current) {
            applyTheme(desktopPalette(savedThemeRef.current))
            setAppearanceState(savedThemeRef.current)
          }
          throw error
        }
      })
    themeQueueRef.current = operation.catch(() => {})
    await operation
  }, [])

  const syncPrivacyMode = useCallback((settings: PrivacyModeSettings) => {
    privacyRevisionRef.current += 1
    applyPrivacyMode(settings)
    setPrivacyModeState(settings)
  }, [])

  return (
    <Ctx.Provider value={{ appearance, setAppearance, privacyMode, syncPrivacyMode }}>
      {children}
    </Ctx.Provider>
  )
}
