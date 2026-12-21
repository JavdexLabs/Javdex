import NetworkRootDialog, { type ExistingNetworkRootRequest } from './NetworkRootDialog'
import PersonalCoverPanel from '../components/PersonalCoverPanel'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler
} from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import {
  type MediaLibraryConfigValues,
  type MediaLibraryDeletePreview,
  type MediaLibraryRoot,
  type MediaLibraryRootRemountPreview,
  type MediaLibrarySummary
} from '@shared/mediaLibraryTypes'
import { api } from '../api'
import { useSettingsDraft } from '../settings/useSettingsDraft'
import { useSettingsFormGuard } from '../settings/SettingsLeaveGuard'
import SettingsFormActions from '../components/settings/SettingsFormActions'
import Button from '../components/Button'
import RemoteRootPicker from './RemoteRootPicker'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { CatalogConnectionState } from '../desktop/DesktopSessionOverlay'
import EmptyState from '../components/EmptyState'
import { NavIcon } from '../components/NavIcons'
import SelectControl from '../components/SelectControl'
import { useToast } from '../components/Toast'
import { useScraperPluginCatalog } from '../hooks/useScraperPluginCatalog'
import { useMediaLibraryScanController } from '../hooks/useMediaLibraryScanController'
import { mediaLibraryIdentityStyle } from '../components/mediaLibraryIdentity'
import { SettingsTabBar } from '../components/settings/SettingsPrimitives'
import { ROUTE_PATH } from '../listView/routePaths'
import {
  MEDIA_LIBRARY_SETTINGS_TABS,
  MEDIA_LIBRARY_SETTINGS_TAB_LABELS,
  visibleLibrarySettingsTabs,
  mediaLibrarySettingsPath,
  type MediaLibrarySettingsTab
} from '../listView/mediaLibraryRoutes'
import { parsePositiveRouteId } from '../listView/routeIds'
import {
  settingsPath,
  settingsTabDomId,
  settingsTabPanelDomId
} from '../settings/settingsRoutes'
import {
  buildMediaLibraryConfigPatch,
  buildMediaLibraryIdentityPatch,
  configDraftFromLibrary,
  identityDraftFromLibrary,
  mediaLibraryLifecycleCapabilities,
  mediaLibraryRootAddFailureMessage,
  mediaLibrarySettingsLoadState,
  rootRemovalRequiresCleanup,
  type MediaLibraryConfigKey,
  type MediaLibraryIdentityDraft
} from '../mediaLibrarySettingsState'
import sticky from '../components/StickySurface.module.css'
import styles from './MediaLibrarySettingsPage.module.css'
import {
  DisplaySettingsTab,
  MaintenanceSettingsTab,
  OverviewSettingsTab,
  ScrapingSettingsTab,
  SourcesAndScanSettingsTab
} from './MediaLibrarySettingsTabs'
import {
  MediaLibrarySettingsDialogs,
  RootRemountDialog,
  type MediaLibrarySettingsBusyAction,
  type RootMigrationState,
  type RootRemovalState
} from './MediaLibrarySettingsDialogs'

function isSettingsTab(
  value: string | undefined
): value is MediaLibrarySettingsTab {
  return MEDIA_LIBRARY_SETTINGS_TABS.includes(value as MediaLibrarySettingsTab)
}

function messageFromError(error: unknown): string {
  return String((error as Error)?.message ?? error)
}

export function MediaLibrarySettingsContent({
  libraryId,
  tab,
  libraries,
  onSelectLibrary,
  onSelectTab,
  onTabKeyDown
}: {
  libraryId: number
  tab: MediaLibrarySettingsTab
  libraries: readonly MediaLibrarySummary[]
  onSelectLibrary: (libraryId: number) => void
  onSelectTab: (tab: MediaLibrarySettingsTab) => void
  onTabKeyDown: KeyboardEventHandler<HTMLDivElement>
}): JSX.Element {
  const navigate = useNavigate()
  const { session, catalogReadsEnabled } = useDesktopSession()
  const [remoteRootOpen, setRemoteRootOpen] = useState(false)
  const toast = useToast()
  const queryClient = useQueryClient()
  const { scrapers, defaultScraper } = useScraperPluginCatalog('video')
  const queryKey = useMemo(
    () => ['media-libraries', 'detail', libraryId] as const,
    [libraryId]
  )
  const libraryQuery = useQuery({
    queryKey,
    queryFn: () => api.mediaLibraries.get(libraryId),
    enabled: catalogReadsEnabled,
    refetchInterval: query => session.mode === 'remote' && tab === 'sources' &&
      query.state.data?.roots.some(root => root.networkStatus) ? 30000 : false
  })
  const activeLibrariesQuery = useQuery({
    queryKey: ['media-libraries', 'list', 'active'],
    queryFn: () => api.mediaLibraries.list(),
    enabled: catalogReadsEnabled
  })
  const scan = useMediaLibraryScanController(libraryId, {
    loadLatest: catalogReadsEnabled && tab === 'sources'
  })
  const library = libraryQuery.data ?? null
  // Keep potentially slow network probes out of the invalidations awaited by settings writes.
  const mountRoots = catalogReadsEnabled && session.mode === 'local' && tab === 'sources' &&
    library?.status === 'active'
    ? library.roots.filter(root => (root.state === 'active' || root.state === 'disabled') && root.deviceId && root.inode)
    : []
  const mountQueries = useQueries({
    queries: mountRoots.map(root => ({
      queryKey: ['library-root-mount', libraryId, root.id, library?.revision],
      queryFn: () => api.mediaLibraries.previewRootRemount({ libraryId, rootId: root.id }),
      refetchOnWindowFocus: 'always' as const,
      gcTime: 0,
      retry: false
    }))
  })
  const remounts = new Map<number, MediaLibraryRootRemountPreview>()
  for (const { data } of mountQueries) {
    if (data && data.libraryRevision === library?.revision) remounts.set(data.rootId, data)
  }
  const identityForm = useSettingsDraft<MediaLibraryIdentityDraft | null>(
    library ? identityDraftFromLibrary(library) : null, library != null
  )
  const configForm = useSettingsDraft<MediaLibraryConfigValues | null>(
    library ? configDraftFromLibrary(library.config) : null, library != null
  )
  const { draft: identityDraft, setDraft: setIdentityDraft } = identityForm
  const { draft: configDraft, setDraft: setConfigDraft } = configForm
  const immediateConfigMutationPendingRef = useRef(false)
  const [busy, setBusy] = useState<MediaLibrarySettingsBusyAction>(null)
  const mutationBusyRef = useRef(false)
  const [rootRemoval, setRootRemoval] = useState<RootRemovalState | null>(null)
  const [networkRoot, setNetworkRoot] = useState<ExistingNetworkRootRequest | null>(null)
  const [rootRemount, setRootRemount] = useState<MediaLibraryRootRemountPreview | null>(null)
  const [rootMigration, setRootMigration] = useState<RootMigrationState | null>(
    null
  )
  const [lifecycleConfirm, setLifecycleConfirm] = useState<'archive' | null>(
    null
  )
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deletePreview, setDeletePreview] =
    useState<MediaLibraryDeletePreview | null>(null)

  const refreshSurfaces = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['media-libraries'] }),
      queryClient.invalidateQueries({ queryKey: ['home'] }),
      queryClient.invalidateQueries({ queryKey: ['videos'] })
    ])
    await libraryQuery.refetch()
  }

  const refetchLibrary = libraryQuery.refetch
  const previousScan = useRef(scan.running)
  useEffect(() => {
    if (previousScan.current && !scan.running) {
      if (library?.productionType === 'personal') void refetchLibrary()
      void queryClient.invalidateQueries({ queryKey: ['library-root-mount', libraryId] })
    }
    previousScan.current = scan.running
  }, [scan.running, library?.productionType, refetchLibrary, queryClient, libraryId])

  const applyMutation = async (
    action: Exclude<MediaLibrarySettingsBusyAction, null>,
    operation: () => Promise<unknown>
  ): Promise<boolean> => {
    if (mutationBusyRef.current) return false
    mutationBusyRef.current = true
    setBusy(action)
    try {
      await operation()
      await refreshSurfaces()
      return true
    } finally {
      mutationBusyRef.current = false
      setBusy(null)
    }
  }

  const runMutation = async (
    action: Exclude<MediaLibrarySettingsBusyAction, null>,
    successMessage: string,
    operation: () => Promise<unknown>
  ): Promise<boolean> => {
    try {
      if (!await applyMutation(action, operation)) return false
      toast.show(successMessage, 'success')
      return true
    } catch (error) {
      toast.show(messageFromError(error), 'error')
      return false
    }
  }

  const addRemoteRoot = async (operation: () => Promise<unknown>): Promise<void> => {
    if (await applyMutation('add-root', operation)) setRemoteRootOpen(false)
  }

  const updateConfigDraft = <Key extends keyof MediaLibraryConfigValues>(
    key: Key,
    value: MediaLibraryConfigValues[Key]
  ): void => {
    setConfigDraft((current) =>
      current ? { ...current, [key]: value } : current
    )
  }

  const saveIdentity = async (): Promise<boolean> => {
    if (!library || !identityDraft) return false
    try {
      const patch = buildMediaLibraryIdentityPatch(library, identityDraft)
      if (!patch) {
        toast.show('常规设置没有变化', 'info')
        return true
      }
      return await runMutation('identity', '媒体库常规设置已保存', async () => {
        const updated = await api.mediaLibraries.update({
          libraryId,
          expectedRevision: library.revision,
          patch
        })
        queryClient.setQueryData(queryKey, updated)
        identityForm.accept(identityDraftFromLibrary(updated), identityDraft)
      })
    } catch (error) {
      toast.show(messageFromError(error), 'error')
      return false
    }
  }

  const saveConfig = async (
    keys: readonly MediaLibraryConfigKey[],
    successMessage: string
  ): Promise<boolean> => {
    if (!library || !configDraft) return false
    try {
      const patch = buildMediaLibraryConfigPatch(
        library.config,
        configDraft,
        keys
      )
      if (!patch) {
        toast.show('当前设置没有变化', 'info')
        return true
      }
      return await runMutation('config', successMessage, () =>
        api.mediaLibraries.updateConfig({
          libraryId,
          expectedRevision: library.config.revision,
          patch
        })
      )
    } catch (error) {
      toast.show(messageFromError(error), 'error')
      return false
    }
  }

  useSettingsFormGuard({ label: '媒体库基本信息', dirty: identityForm.dirty, busy: busy === 'identity', save: saveIdentity, discard: identityForm.reset })
  useSettingsFormGuard({ label: '媒体库规则', dirty: configForm.dirty, busy: busy === 'config', save: () => saveConfig(Object.keys(configDraft ?? {}) as MediaLibraryConfigKey[], '媒体库规则已保存'), discard: configForm.reset })

  const addRoots = async (): Promise<void> => {
    if (!library || busy) return
    if (session.mode === 'remote') {
      setRemoteRootOpen(true)
      return
    }
    setBusy('add-root')
    let added = 0
    try {
      const picked = [...new Set(await api.settings.pickFolder())]
      if (picked.length === 0) return
      const initial = await api.mediaLibraries.get(libraryId)
      if (!initial) throw new Error('媒体库不存在')
      let expectedRevision = initial.revision
      for (const path of picked) {
        await api.mediaLibraries.addRoot({
          libraryId,
          expectedRevision,
          root: { path, state: 'active' }
        })
        added += 1
        const current = await api.mediaLibraries.get(libraryId)
        if (!current) throw new Error('媒体库状态刷新失败')
        expectedRevision = current.revision
      }
      await refreshSurfaces()
      toast.show(`已添加 ${added} 个来源目录`, 'success')
    } catch (error) {
      if (added > 0) {
        try {
          await refreshSurfaces()
        } catch {
          // The mutation result is still explicit even if the follow-up refresh also fails.
        }
        toast.show(
          mediaLibraryRootAddFailureMessage(added, messageFromError(error)),
          'error'
        )
      } else {
        toast.show(messageFromError(error), 'error')
      }
    } finally {
      setBusy(null)
    }
  }

  const toggleRoot = async (root: MediaLibraryRoot): Promise<void> => {
    if (!library || (root.state !== 'active' && root.state !== 'disabled'))
      return
    const succeeded = await runMutation(
      'root-state',
      root.state === 'active' ? '来源目录已停用' : '来源目录已启用',
      () =>
        api.mediaLibraries.updateRoot({
          libraryId,
          rootId: root.id,
          expectedRevision: library.revision,
          patch: { state: root.state === 'active' ? 'disabled' : 'active' }
        })
    )
    if (!succeeded) void queryClient.invalidateQueries({ queryKey: ['library-root-mount', libraryId, root.id] })
  }

  const confirmRootRemount = async (): Promise<void> => {
    if (!rootRemount || busy || scan.running) return
    const succeeded = await runMutation(
      'remount-root',
      '挂载已确认，来源目录已启用',
      () => api.mediaLibraries.confirmRootRemount({
        libraryId,
        rootId: rootRemount.rootId,
        expectedRevision: rootRemount.libraryRevision,
        expectedImpactRevision: rootRemount.impactRevision
      })
    )
    setRootRemount(null)
    if (!succeeded) {
      void refetchLibrary()
      void queryClient.invalidateQueries({ queryKey: ['library-root-mount', libraryId, rootRemount.rootId] })
    }
  }

  const requestRootRemoval = async (root: MediaLibraryRoot): Promise<void> => {
    if (!library || busy) return
    if (root.state === 'pending_removal' || root.state === 'archived') return
    setBusy('remove-root')
    try {
      const preview = session.mode === 'remote'
        ? await api.mediaLibraries.previewRootRemoval({ libraryId, rootId: root.id })
        : await api.settings.previewLibraryPathRemoval(libraryId, root.id)
      setRootRemoval({
        kind: rootRemovalRequiresCleanup(preview) ? 'cleanup' : 'direct',
        root,
        preview
      })
    } catch (error) {
      toast.show(messageFromError(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmRootRemoval = async (): Promise<void> => {
    if (!library || !rootRemoval) return
    const target = rootRemoval
    const succeeded = await runMutation(
      'remove-root',
      '来源目录移除任务已更新',
      () =>
        session.mode === 'remote'
          ? api.mediaLibraries.removeRoot({
              libraryId,
              rootId: target.root.id,
              expectedRevision: target.preview.libraryRevision,
              expectedImpactRevision: target.preview.impactRevision
            })
          : target.kind === 'cleanup'
          ? api.settings.confirmLibraryPathRemoval(
              libraryId,
              target.root.id,
              target.preview.libraryRevision,
              target.preview.impactRevision
            )
          : api.mediaLibraries.removeRoot({
              libraryId,
              rootId: target.root.id,
              expectedRevision: target.preview.libraryRevision,
              expectedImpactRevision: target.preview.impactRevision
            })
    )
    if (succeeded) setRootRemoval(null)
  }

  const cancelRootRemoval = async (root: MediaLibraryRoot): Promise<void> => {
    if (!library || root.state !== 'pending_removal') return
    await runMutation(
      'cancel-root-removal',
      '已取消移除，来源目录保持停用',
      () =>
        api.mediaLibraries.cancelRootRemoval({
          libraryId,
          rootId: root.id,
          expectedRevision: library.revision
        })
    )
  }

  const migrationTargetsFrom = (
    candidates: readonly MediaLibrarySummary[] | undefined
  ): MediaLibrarySummary[] =>
    (candidates ?? []).filter(
      (candidate) => candidate.productionType !== 'personal' && candidate.id !== libraryId && candidate.status === 'active'
    )

  const requestRootMigration = async (
    root: MediaLibraryRoot
  ): Promise<void> => {
    if (busy || (root.state !== 'active' && root.state !== 'disabled')) return
    try {
      const candidates =
        activeLibrariesQuery.data ?? (await activeLibrariesQuery.refetch()).data
      const targets = migrationTargetsFrom(candidates)
      if (targets.length === 0) {
        toast.show('没有可接收该目录的其它活动媒体库', 'info')
        return
      }
      setRootMigration({ root, targetLibraryId: targets[0].id, preview: null })
    } catch (error) {
      toast.show(messageFromError(error), 'error')
    }
  }

  const loadRootMigrationPreview = async (): Promise<void> => {
    if (!rootMigration || busy) return
    const requested = rootMigration
    setBusy('migrate-root-preview')
    try {
      const preview = await api.mediaLibraries.previewRootMigration({
        sourceLibraryId: libraryId,
        targetLibraryId: requested.targetLibraryId,
        rootId: requested.root.id
      })
      setRootMigration((current) =>
        current?.root.id === requested.root.id &&
        current.targetLibraryId === requested.targetLibraryId
          ? { ...current, preview }
          : current
      )
    } catch (error) {
      toast.show(messageFromError(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const confirmRootMigration = async (): Promise<void> => {
    if (!rootMigration?.preview) {
      await loadRootMigrationPreview()
      return
    }
    const requested = rootMigration
    const succeeded = await runMutation(
      'migrate-root',
      '来源目录已迁移',
      async () => {
        const result = await api.mediaLibraries.migrateRoot({
          sourceLibraryId: libraryId,
          targetLibraryId: requested.targetLibraryId,
          rootId: requested.root.id,
          expectedSourceRevision: requested.preview!.sourceRevision,
          expectedTargetRevision: requested.preview!.targetRevision,
          expectedImpactRevision: requested.preview!.impactRevision
        })
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['pending-scan-groups'] }),
          queryClient.invalidateQueries({
            queryKey: ['media-library-scan-header', libraryId],
            exact: true
          }),
          queryClient.invalidateQueries({
            queryKey: ['media-library-scan-header', requested.targetLibraryId],
            exact: true
          })
        ])
        return result
      }
    )
    if (succeeded) setRootMigration(null)
  }

  const archiveLibrary = async (): Promise<void> => {
    if (!library) return
    const succeeded = await runMutation('archive', '媒体库已归档', () =>
      api.mediaLibraries.archive({
        libraryId,
        expectedRevision: library.revision
      })
    )
    if (succeeded) setLifecycleConfirm(null)
  }

  const restoreLibrary = async (): Promise<void> => {
    if (!library) return
    await runMutation('restore', '媒体库已恢复', () =>
      api.mediaLibraries.restore({
        libraryId,
        expectedRevision: library.revision
      })
    )
  }

  const openDeleteConfirmation = async (): Promise<void> => {
    if (
      !library ||
      !mediaLibraryLifecycleCapabilities(library).canDelete ||
      busy
    )
      return
    setBusy('delete-preview')
    try {
      const preview = await api.mediaLibraries.previewRemoval(libraryId)
      setDeletePreview(preview)
      setDeleteConfirmation('')
      setDeleteConfirmOpen(true)
    } catch (error) {
      toast.show(messageFromError(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const deleteLibrary = async (): Promise<void> => {
    if (
      !library ||
      !deletePreview ||
      library.status !== 'archived' ||
      deleteConfirmation.trim() !== deletePreview.name
    ) {
      return
    }
    if (busy) return
    setBusy('delete')
    try {
      await api.mediaLibraries.remove({
        libraryId,
        expectedRevision: deletePreview.revision,
        expectedImpactRevision: deletePreview.impactRevision
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['media-libraries'] }),
        queryClient.invalidateQueries({ queryKey: ['home'] }),
        queryClient.invalidateQueries({ queryKey: ['videos'] })
      ])
      toast.show('媒体库已永久删除', 'success')
      navigate(settingsPath('library'), { replace: true })
    } catch (error) {
      toast.show(messageFromError(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  if (!catalogReadsEnabled) return <CatalogConnectionState />
  const loadState = mediaLibrarySettingsLoadState({
    isLoading: libraryQuery.isLoading,
    isError: libraryQuery.isError,
    hasLibrary: library != null,
    hasDrafts: identityDraft != null && configDraft != null
  })

  if (loadState === 'error') {
    return (
      <EmptyState
        title="无法打开媒体库设置"
        description="媒体库不存在，或设置暂时无法读取。"
      >
        <Button size="sm" onClick={() => void libraryQuery.refetch()}>
          重新加载
        </Button>
      </EmptyState>
    )
  }

  const updateConfigImmediately = async <
    Key extends keyof MediaLibraryConfigValues
  >(
    key: Key,
    value: MediaLibraryConfigValues[Key]
  ): Promise<void> => {
    if (
      !library ||
      !configDraft ||
      busy ||
      immediateConfigMutationPendingRef.current ||
      Object.is(configDraft[key], value)
    ) {
      return
    }

    const previousValue = configDraft[key]
    const nextDraft: MediaLibraryConfigValues = {
      ...configDraft,
      [key]: value
    }
    const patch = buildMediaLibraryConfigPatch(
      library.config,
      nextDraft,
      [key]
    )
    if (!patch) return

    setConfigDraft(nextDraft)
    immediateConfigMutationPendingRef.current = true
    setBusy('config')
    try {
      await api.mediaLibraries.updateConfig({
        libraryId,
        expectedRevision: library.config.revision,
        patch
      })
      await refreshSurfaces()
    } catch (error) {
      setConfigDraft((current) =>
        current ? { ...current, [key]: previousValue } : current
      )
      toast.show(messageFromError(error), 'error')
    } finally {
      immediateConfigMutationPendingRef.current = false
      setBusy(null)
    }
  }

  if (loadState === 'loading' || !library || !identityDraft || !configDraft) {
    return <EmptyState loading title="正在读取媒体库设置…" />
  }

  const archived = library.status === 'archived'
  const formDisabled = archived || scan.running || busy !== null
  const configuredScrapers = library.config.defaultVideoScraper
    ? [library.config.defaultVideoScraper, ...scrapers]
    : scrapers
  const scraperOptions = [...new Set(configuredScrapers)]
  const migrationTargets = migrationTargetsFrom(activeLibrariesQuery.data)
  const latestScanSummary = scan.latest?.summary ?? null

  return (
    <>
      <div className={styles.page}>
        <header className={styles.header}>
          <div className={styles.headerMain}>
            <div
              className={styles.identity}
              style={mediaLibraryIdentityStyle(library.color)}
            >
              <span className={styles.identityIcon} aria-hidden>
                <NavIcon name={library.icon} />
              </span>
              <h1 className={styles.pageTitle}>{library.name}</h1>
            </div>
            <div className={styles.headerControls}>
              {libraries.length > 1 ? (
                <div className={styles.libraryPicker}>
                  <SelectControl
                    className={styles.librarySelect}
                    value={libraryId}
                    aria-label="选择要配置的媒体库"
                    onChange={(event) =>
                      onSelectLibrary(Number(event.target.value))
                    }
                  >
                    {libraries.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.status === 'archived' ? '（已归档）' : ''}
                      </option>
                    ))}
                  </SelectControl>
                </div>
              ) : null}
              <span className={styles.status} data-status={library.status}>
                {archived ? '已归档' : '活动中'}
              </span>
              {scan.running ? (
                <span className={styles.activityStatus} role="status">
                  正在扫描
                </span>
              ) : null}
            </div>
          </div>
        </header>

        <div className={`${styles.libraryTabs} ${sticky.surface}`}>
        <SettingsTabBar
          group="library"
          tabs={visibleLibrarySettingsTabs(library.productionType).map((id) => ({
            id,
            label: MEDIA_LIBRARY_SETTINGS_TAB_LABELS[id]
          }))}
          activeTab={tab}
          label="媒体库设置页签"
          onSelect={(nextTab) => {
            if (isSettingsTab(nextTab)) onSelectTab(nextTab)
          }}
          onKeyDown={onTabKeyDown}
        />
        </div>

        <section
          className={tab === 'sources' ? styles.panelStack : styles.panel}
          role="tabpanel"
          id={settingsTabPanelDomId('library', tab)}
          aria-labelledby={settingsTabDomId('library', tab)}
        >
          {tab === 'general' ? (
            <OverviewSettingsTab
              remoteMode={session.mode === 'remote'}
              productionType={library.productionType}
              identityDraft={identityDraft}
              setIdentityDraft={setIdentityDraft}
              formDisabled={formDisabled}
              saveIdentity={async () => { await saveIdentity() }}
            />
          ) : null}
          {tab === 'sources' && library.productionType === 'personal' && library.status === 'active' && (
            <PersonalCoverPanel remote={session.mode === 'remote'} key={`covers-${library.id}`} libraryId={library.id} disabled={formDisabled || scan.running} />
          )}
          {tab === 'sources' ? (
            <SourcesAndScanSettingsTab
              libraryId={libraryId}
              library={library}
              scan={scan}
              latestScanSummary={latestScanSummary}
              configDraft={configDraft}
              configSaving={busy === 'config'}
              updateConfigImmediately={updateConfigImmediately}
              formDisabled={formDisabled}
              navigate={navigate}
              addRoots={addRoots}
              remounts={remounts}
              requestNetworkRoot={library.supportsNetworkRoots ? setNetworkRoot : undefined}
              requestRootRemount={setRootRemount}
              requestRootMigration={requestRootMigration}
              toggleRoot={toggleRoot}
              requestRootRemoval={requestRootRemoval}
              cancelRootRemoval={cancelRootRemoval}
              remoteMode={session.mode === 'remote'}
            />
          ) : null}
          {tab === 'scraping' && library.productionType === 'personal' && <p>个人拍摄库只读取本地资料。</p>}
          {tab === 'scraping' && library.productionType !== 'personal' ? (
            <ScrapingSettingsTab
              configDraft={configDraft}
              updateConfigDraft={updateConfigDraft}
              formDisabled={formDisabled}
              defaultScraper={defaultScraper}
              scraperOptions={scraperOptions}
              saveConfig={async (keys, message) => { await saveConfig(keys, message) }}
            />
          ) : null}
          {tab === 'display' ? (
            <DisplaySettingsTab
              productionType={library.productionType}
              configDraft={configDraft}
              updateConfigDraft={updateConfigDraft}
              formDisabled={formDisabled}
              saveConfig={async (keys, message) => { await saveConfig(keys, message) }}
            />
          ) : null}
          {tab === 'danger' ? (
            <MaintenanceSettingsTab
              library={library}
              archived={archived}
              busy={busy}
              requestArchive={() => setLifecycleConfirm('archive')}
              restoreLibrary={restoreLibrary}
              openDeleteConfirmation={openDeleteConfirmation}
            />
          ) : null}
          {tab !== 'sources' && tab !== 'danger' ? (
            <div className={`${styles.formActions} ${sticky.surface}`}>
              <SettingsFormActions dirty={identityForm.dirty || configForm.dirty} saving={busy === 'config' || busy === 'identity'} disabled={formDisabled} conflict={identityForm.conflict || configForm.conflict}
                onSave={() => void (async () => { if (identityForm.dirty && !await saveIdentity()) return; if (configForm.dirty) await saveConfig(Object.keys(configDraft) as MediaLibraryConfigKey[], '媒体库规则已保存') })()}
                onCancel={() => { identityForm.reset(); configForm.reset() }} />
            </div>
          ) : null}
        </section>
      </div>

      {remoteRootOpen ? (
        <RemoteRootPicker busy={busy === 'add-root'} available={!formDisabled && session.state === 'available'}
          networkTarget={library.supportsNetworkRoots ? {
            libraryId,
            onCommit: input => addRemoteRoot(() => api.mediaLibraries.networkCommit(input))
          } : undefined}
          onCancel={() => setRemoteRootOpen(false)}
          onAdd={selection => addRemoteRoot(() => api.mediaLibraries.addRoot({
            libraryId, expectedRevision: library.revision, root: { ...selection, state: 'active' }
          }))} />
      ) : null}

      {networkRoot && networkRoot.libraryId === libraryId && (
        <NetworkRootDialog initial={networkRoot} busy={busy === 'network-root'} disabled={scan.running || session.state !== 'available'}
          canRestore={library.roots.some(root => root.id === networkRoot.rootId && root.networkStatus?.canRestoreLocal)}
          onCancel={() => setNetworkRoot(null)}
          onCommit={async input => {
            const ok = await runMutation('network-root', input.request.action === 'register' ? '已登记原目录，请在迁移后确认网络来源' : '来源目录设置已保存',
              () => api.mediaLibraries.networkCommit(input))
            if (ok) setNetworkRoot(null)
            return ok
          }} />
      )}
      {rootRemount && (
        <RootRemountDialog
          preview={rootRemount}
          busy={busy === 'remount-root'}
          disabled={scan.running}
          onCancel={() => setRootRemount(null)}
          onConfirm={() => void confirmRootRemount()}
        />
      )}
      <MediaLibrarySettingsDialogs
        rootRemoval={rootRemoval}
        setRootRemoval={setRootRemoval}
        rootMigration={rootMigration}
        setRootMigration={setRootMigration}
        migrationTargets={migrationTargets}
        lifecycleConfirm={lifecycleConfirm}
        setLifecycleConfirm={setLifecycleConfirm}
        deleteConfirmOpen={deleteConfirmOpen}
        setDeleteConfirmOpen={setDeleteConfirmOpen}
        deletePreview={deletePreview}
        setDeletePreview={setDeletePreview}
        deleteConfirmation={deleteConfirmation}
        setDeleteConfirmation={setDeleteConfirmation}
        library={library}
        busy={busy}
        confirmRootRemoval={confirmRootRemoval}
        confirmRootMigration={confirmRootMigration}
        archiveLibrary={archiveLibrary}
        deleteLibrary={deleteLibrary}
      />
    </>
  )
}

export default function MediaLibrarySettingsPage(): JSX.Element {
  const params = useParams()
  const libraryId = parsePositiveRouteId(params.libraryId)
  const tab = params.tab
  if (libraryId == null) return <Navigate to={ROUTE_PATH.home} replace />
  if (!isSettingsTab(tab)) {
    return (
      <Navigate to={mediaLibrarySettingsPath(libraryId, 'sources')} replace />
    )
  }
  return <Navigate to={mediaLibrarySettingsPath(libraryId, tab)} replace />
}
