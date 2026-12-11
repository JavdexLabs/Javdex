import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  ASSUMED_LOCAL_SESSION,
  EMPTY_DESKTOP_SESSION,
  sessionAllowsCatalogReads,
  type DesktopSession,
  type DesktopSessionSnapshot,
  type DesktopWriterClaimRequest,
  type DesktopWriterClaimResult
} from '@shared/desktop/session'
import type { DesktopCapabilityMap } from '@shared/desktop/capabilities'
import { DESKTOP_CAPABILITY_ACTIONS } from '@shared/desktop/capabilities'
import { queryClient } from '../query/queryClient'
import { invalidateVideoLibraryQueries } from '../query/invalidateLibraryQueries'

function initialCapabilities(assumeLocal: boolean): DesktopCapabilityMap {
  return Object.fromEntries(
    DESKTOP_CAPABILITY_ACTIONS.map((action) => [
      action,
      {
        action,
        allowed: assumeLocal && action !== 'playRemoteFile',
        reason: !assumeLocal ? 'disconnected' : action === 'playRemoteFile' ? 'localMode' : 'available'
      }
    ])
  ) as DesktopCapabilityMap
}

const FALLBACK_CAPABILITIES = initialCapabilities(true)

interface DesktopSessionContextValue {
  session: DesktopSession
  capabilities: DesktopCapabilityMap
  catalogReadsEnabled: boolean
  reconnect: () => Promise<void>
  claimWriter: (input: DesktopWriterClaimRequest) => Promise<DesktopWriterClaimResult>
}

export const DesktopSessionContext = createContext<DesktopSessionContextValue>({
  session: ASSUMED_LOCAL_SESSION,
  capabilities: FALLBACK_CAPABILITIES,
  catalogReadsEnabled: true,
  reconnect: async () => undefined,
  claimWriter: async () => {
    throw new Error('当前环境不能领取写入凭据')
  }
})

export function DesktopSessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const [session, setSession] = useState<DesktopSession>(() =>
    typeof window.api?.desktop?.getSession === 'function' ? EMPTY_DESKTOP_SESSION : ASSUMED_LOCAL_SESSION)
  const [capabilities, setCapabilities] = useState<DesktopCapabilityMap>(() =>
    session === ASSUMED_LOCAL_SESSION ? FALLBACK_CAPABILITIES : initialCapabilities(false))
  const identityRef = useRef({ catalogId: session.catalogId, generation: session.generation })
  const refetchAfterReset = useRef(false)

  useEffect(() => window.api.metadataTranslation.onApplied(() => invalidateVideoLibraryQueries(queryClient)), [])

  const applySnapshot = useCallback((snapshot: DesktopSessionSnapshot) => {
    if (!sessionAllowsCatalogReads(snapshot.session)) void queryClient.cancelQueries()
    const previous = identityRef.current
    if (
      previous.catalogId !== snapshot.session.catalogId ||
      previous.generation !== snapshot.session.generation
    ) {
      // Keep observers attached, but let them adopt the new session before refetching.
      for (const query of queryClient.getQueryCache().getAll()) query.reset()
      queryClient.getMutationCache().clear()
      refetchAfterReset.current = true
    }
    identityRef.current = {
      catalogId: snapshot.session.catalogId,
      generation: snapshot.session.generation
    }
    setSession(snapshot.session)
    setCapabilities(snapshot.capabilities)
  }, [])

  useEffect(() => {
    if (!refetchAfterReset.current) return
    refetchAfterReset.current = false
    void queryClient.refetchQueries({ type: 'active', fetchStatus: 'idle' })
  }, [session])

  useEffect(() => {
    const desktop = window.api?.desktop
    if (!desktop?.getSession) return
    let cancelled = false
    let receivedEvent = false
    void desktop.getSession().then((snapshot) => {
      if (!cancelled && !receivedEvent) applySnapshot(snapshot)
    }).catch((error: unknown) => {
      if (!cancelled && !receivedEvent) setSession({
        ...EMPTY_DESKTOP_SESSION, state: 'disconnected', message: error instanceof Error ? error.message : String(error)
      })
    })
    const unsubscribe = desktop.onSessionChanged?.(snapshot => { receivedEvent = true; applySnapshot(snapshot) })
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [applySnapshot])

  const reconnect = useCallback(async () => {
    applySnapshot(await window.api.desktop.reconnect())
  }, [applySnapshot])

  const claimWriter = useCallback(
    async (input: DesktopWriterClaimRequest) => {
      const result = await window.api.desktop.claimWriter(input)
      applySnapshot(await window.api.desktop.getSession())
      return result
    },
    [applySnapshot]
  )

  const value = useMemo(
    () => ({
      session,
      capabilities,
      catalogReadsEnabled: sessionAllowsCatalogReads(session),
      reconnect,
      claimWriter
    }),
    [session, capabilities, reconnect, claimWriter]
  )

  return <DesktopSessionContext.Provider value={value}>{children}</DesktopSessionContext.Provider>
}

export function useDesktopSession(): DesktopSessionContextValue {
  return useContext(DesktopSessionContext)
}
