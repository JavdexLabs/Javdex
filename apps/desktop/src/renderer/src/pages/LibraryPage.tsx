import NoteDeletionChoice, { type NoteDeletionAction } from '../notes/NoteDeletionChoice'
import FilterTrigger from '../components/FilterTrigger'
import { useTheme } from '../components/ThemeProvider'
import PageHeader from '../components/PageHeader'
import ListPage from '../components/ListPage'
import PageContent from '../components/PageContent'
import ResultCount, { CountLabel } from '../components/ResultCount'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMatch, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Archive,
  Captions,
  Languages,
  Plus,
  Film,
  ListPlus,
  SearchCheck,
  SearchX,
  Settings,
  Trash2
} from 'lucide-react'
import type {
  Video,
  VideoCard,
  VideoDetail,
  VideoEditInput,
  VideoQuery
} from '@shared/videoTypes'
import { expectedVideoVersion } from '@shared/protocol/versions'
import { compactPreview, createBulkPreviewQueue, type BulkPreviewImpact } from './library/bulkPreview'
import type { LibraryListDefaults } from '../listView/listQueryParams'
import type {
  VideoDirectorChoiceRequired,
  VideoScrapeField,
  VideoScrapeTranslation,
  VideoScrapeUpdateMode
} from '@shared/videoScrapeTypes'
import { ALL_VIDEO_SCRAPE_FIELDS, VIDEO_SCRAPE_FIELD_OPTIONS, VIDEO_SCRAPE_UPDATE_MODE_OPTIONS } from '@shared/videoScrapeTypes'
import { api } from '../api'
import { useDebounce } from '../hooks/useDebounce'
import { useTagLabels } from '../hooks/useTagLabels'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import { useRangeSelection } from '../hooks/useRangeSelection'
import { FilmPlayButtons, FilmSource, useFilmSelectionActions } from '../filmQueue/FilmPlayButtons'
import { useToast } from '../components/Toast'
import VirtualPosterGrid from '../components/VirtualPosterGrid'
import AppliedFilterBar, { type AppliedFilterItem } from '../components/AppliedFilterBar'
import LibraryFilterPopover, { type LibraryFilterState } from '../components/LibraryFilterPopover'
import { FilterPanelAnchor } from '../components/FilterPanelContent'
import ListToolbar, { ListContext } from '../components/ListToolbar'
import AddToPlaylistModal from '../components/AddToPlaylistModal'
import AddVideosToPlaylistModal from '../components/AddVideosToPlaylistModal'
import BatchSubtitleModal from '../playback/BatchSubtitleModal'
import BatchMetadataTranslationModal from './library/BatchMetadataTranslationModal'
import LibraryActionsMenu from './library/LibraryActionsMenu'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import EditMetadataModal from '../components/EditMetadataModal'
import Modal from '../components/Modal'
import VideoDeleteImpact from '../components/VideoDeleteImpact'
import ScrapeFieldsModal from '../components/ScrapeFieldsModal'
import SortSwitch, { type SortSwitchOption } from '../components/SortSwitch'
import LibraryCoverControl from '../components/LibraryCoverControl'
import {
  LIBRARY_DEFAULTS,
  LIST_PARAM,
  canonicalizeLibrarySearchParams,
  libraryPlaybackFields,
  libraryQueryHash,
  libraryVideoQueryFromSearchParams,
  parseScrapedStatus,
  parseSort,
  parseTagIds,
  parseVideoPendingScrape,
  parseVideoResourceFilters,
  parseYear,
  patchSearchParams,
  playbackFilterLabels,
  videoResourceFiltersParam
} from '../listView/listQueryParams'
import { ROUTE_MATCH } from '../listView/routePaths'
import { mediaLibraryPath, mediaLibrarySettingsPath } from '../listView/mediaLibraryRoutes'
import { pendingCenterPath } from '../listView/pendingRoutes'
import { forgetPrimaryListLocation } from '../listView/primaryNavigationMemory'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { useScraperPluginCatalog } from '../hooks/useScraperPluginCatalog'
import { useInfiniteVideoList } from '../query/useInfiniteVideoList'
import { mediaLibraryCatalogScope } from '../query/catalogScopes'
import { mediaLibraryKeys, videoKeys } from '../query/queryKeys'
import { invalidateVideoLibraryQueries } from '../query/invalidateLibraryQueries'
import { useBatchScrapeActivity } from '../hooks/useBatchScrapeActivity'
import ListMaintenanceBanner from '../components/ListMaintenanceBanner'
import EmptyState from '../components/EmptyState'
import ListSurface from '../components/ListSurface'
import SelectionToolbar from '../components/SelectionToolbar'
import { VIDEO_RESOURCE_FILTER_LABELS } from '../components/videoResourcePresentation'
import { UI_ICON_SM } from '../components/iconDefaults'
import { startDefaultUnscrapedVideoBatch } from '../utils/defaultBatchScrape'
import { withVideoBatchRequestScope } from '../utils/videoBatchScope'
import VideoResourceImportModal from '../components/VideoResourceImportModal'
import DirectorScrapeChoiceModal from '../components/DirectorScrapeChoiceModal'
import {
  dismissMaintenanceHint,
  isMaintenanceHintDismissed,
  MAINTENANCE_HINT_KEYS
} from '../utils/maintenanceHints'
import Button from '../components/Button'
import styles from './LibraryPage.module.css'
import { mediaLibrarySurfaceMode } from './mediaLibrarySurfaceState'
import { rememberRecentMediaLibraryId } from '../listView/recentMediaLibrary'

const STATUS_LABELS: Record<string, string> = {
  all: '全部',
  '0': '未刮削',
  '1': '已刮削',
  '2': '刮削失败'
}

const SORT_LABELS: Record<NonNullable<VideoQuery['sortBy']>, string> = {
  add_time: '添加时间',
  release_date: '发行日期',
  rating: '自定义评分',
  external_rating: '外部评分',
  code: '番号'
}

const SORT_SWITCH_OPTIONS: SortSwitchOption<NonNullable<VideoQuery['sortBy']>>[] = [
  { value: 'release_date', label: '发行', title: '发行日期' },
  { value: 'add_time', label: '添加', title: '添加时间' },
  { value: 'rating', label: '自定义评分' },
  { value: 'external_rating', label: '外部评分' },
  { value: 'code', label: '番号' }
]

interface SingleScrapeRequest {
  target: Pick<Video, 'id' | 'code'>
  fields: VideoScrapeField[]
  site: string
  mode?: VideoScrapeUpdateMode
  translation?: VideoScrapeTranslation
}

interface PendingDirectorChoice extends SingleScrapeRequest {
  choice: VideoDirectorChoiceRequired
}

export default function LibraryPage({ libraryId }: { libraryId: number }): JSX.Element {
  const queryClient = useQueryClient()
  const groupedToolbar = useTheme().appearance.appearanceMode === 'glass'
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const filterBtnRef = useRef<HTMLButtonElement>(null)
  const removalPreviewRequestRef = useRef(0)
  const [filterOpen, setFilterOpen] = useState(false)
  const detailOpen = Boolean(useMatch({ path: ROUTE_MATCH.mediaLibraryVideoOpen, end: false }))
  const [playlistTarget, setPlaylistTarget] = useState<VideoCard | null>(null)
  const [showBulkPlaylist, setShowBulkPlaylist] = useState(false)
  const [subtitleIds, setSubtitleIds] = useState<number[] | null>(null)
  const [translationSelection, setTranslationSelection] = useState<{ scopeKey: string; videoIds: number[] } | null>(null)
  const { session, capabilities } = useDesktopSession()
  const libraryScopeKey = JSON.stringify([libraryId, session.mode, session.catalogId, session.generation])
  const canTranslate = capabilities.editCatalog.allowed
  useEffect(() => setTranslationSelection(null), [libraryScopeKey, canTranslate])
  const [editingVideo, setEditingVideo] = useState<VideoDetail | null>(null)
  const [editLoadingId, setEditLoadingId] = useState<number | null>(null)
  const [scrapeTarget, setScrapeTarget] = useState<VideoCard | null>(null)
  const [pendingDirectorChoice, setPendingDirectorChoice] =
    useState<PendingDirectorChoice | null>(null)
  const [directorChoiceBusy, setDirectorChoiceBusy] = useState(false)
  const [showBulkScrape, setShowBulkScrape] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<VideoCard | null>(null)
  const [noteAction, setNoteAction] = useState<NoteDeletionAction>('keep')
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [removalPreviewLoading, setRemovalPreviewLoading] = useState(false)
  const [removalImpacts, setRemovalImpacts] = useState<Map<number, BulkPreviewImpact>>(
    new Map()
  )
  const previewQueue = useMemo(() => createBulkPreviewQueue(), [])
  const removalPreviewAbort = useRef<AbortController | null>(null)
  useEffect(() => () => {
    removalPreviewRequestRef.current += 1
    removalPreviewAbort.current?.abort()
  }, [])
  const [showResourceImport, setShowResourceImport] = useState(false)
  const { scrapers, pluginDetails, defaultScraper } = useScraperPluginCatalog('video')
  const [scraperName, setScraperName] = useState('')
  const scope = useMemo(() => mediaLibraryCatalogScope(libraryId), [libraryId])
  const libraryQuery = useQuery({
    queryKey: mediaLibraryKeys.detail(libraryId),
    queryFn: () => api.mediaLibraries.get(libraryId)
  })
  const library = libraryQuery.data ?? null
  const surfaceMode = mediaLibrarySurfaceMode(library)
  useEffect(() => {
    if (library?.status === 'active') rememberRecentMediaLibraryId(library.id)
  }, [library?.id, library?.status])
  const libraryDefaults = useMemo<LibraryListDefaults>(
    () => ({
      status: 'all',
      year: 'all',
      sortBy: library?.config.defaultSortBy ?? LIBRARY_DEFAULTS.sortBy,
      sortDir: library?.config.defaultSortDir ?? LIBRARY_DEFAULTS.sortDir
    }),
    [library?.config.defaultSortBy, library?.config.defaultSortDir]
  )
  const effectiveDefaultScraper = library?.config.defaultVideoScraper || defaultScraper

  const dismissOverlays = useCallback(() => {
    setFilterOpen(false)
    setPlaylistTarget(null)
    setShowBulkPlaylist(false)
    setSubtitleIds(null)
    setTranslationSelection(null)
    setEditingVideo(null)
    setEditLoadingId(null)
    setScrapeTarget(null)
    setPendingDirectorChoice(null)
    setDirectorChoiceBusy(false)
    setShowBulkScrape(false)
    setDeleteTarget(null)
    setConfirmBulkDelete(false)
    removalPreviewRequestRef.current += 1
    removalPreviewAbort.current?.abort()
    setRemovalPreviewLoading(false)
    setRemovalImpacts(new Map())
    setShowResourceImport(false)
  }, [])

  useDismissOverlaysOnNavigate(dismissOverlays, location.pathname)

  const canonical = useMemo(
    () => canonicalizeLibrarySearchParams(searchParams, library?.productionType === 'personal'),
    [searchParams, library?.productionType]
  )
  useEffect(() => {
    if (canonical.toString() !== searchParams.toString()) {
      setSearchParams(canonical, { replace: true })
    }
  }, [canonical, searchParams, setSearchParams])

  const urlQ = searchParams.get(LIST_PARAM.q) ?? ''
  const [searchInput, setSearchInput] = useState(urlQ)
  useEffect(() => {
    setSearchInput(urlQ)
  }, [urlQ])

  const debouncedQ = useDebounce(searchInput, 300)
  useEffect(() => {
    const trimmed = debouncedQ.trim()
    if (trimmed === urlQ.trim()) return
    setSearchParams(
      (prev) => patchSearchParams(prev, { [LIST_PARAM.q]: trimmed || null }),
      { replace: true }
    )
  }, [debouncedQ, urlQ, setSearchParams])

  const queryHash = useMemo(
    () => libraryQueryHash(canonical, libraryDefaults),
    [canonical, libraryDefaults]
  )
  const scopedQueryHash = `${libraryId}:${queryHash}`
  const scrollMemoryKey = `library:${libraryId}:${queryHash}`

  const query = useMemo<VideoQuery>(
    () => libraryVideoQueryFromSearchParams(canonical, libraryDefaults),
    [canonical, libraryDefaults]
  )

  const { sortBy, sortDir } = parseSort(
    searchParams.get(LIST_PARAM.sort),
    searchParams.get(LIST_PARAM.dir),
    libraryDefaults
  )
  const status = parseScrapedStatus(searchParams.get(LIST_PARAM.status))
  const pendingScrape = parseVideoPendingScrape(searchParams.get(LIST_PARAM.pending))
  const year = parseYear(searchParams.get(LIST_PARAM.year))
  const tagIds = useMemo(
    () => parseTagIds(searchParams.get(LIST_PARAM.tags)),
    [searchParams]
  )
  const codePrefix = (searchParams.get(LIST_PARAM.prefix) ?? '').trim().toUpperCase()
  const resourceKinds = useMemo(
    () => parseVideoResourceFilters(searchParams.get(LIST_PARAM.resources)),
    [searchParams]
  )

  const patchParams = useCallback(
    (patch: Record<string, string | null | undefined>): void => {
      setSearchParams((prev) => patchSearchParams(prev, patch), { replace: true })
    },
    [setSearchParams]
  )

  const tagNames = useTagLabels(tagIds, surfaceMode === 'active' && !detailOpen)
  const [years, setYears] = useState<number[]>([])

  useEffect(() => {
    if (surfaceMode !== 'active') return
    api.videos.years(scope).then(setYears).catch(() => {})
  }, [scope, surfaceMode])

  useEffect(() => {
    if (effectiveDefaultScraper) {
      setScraperName((prev) => prev || effectiveDefaultScraper)
    }
  }, [effectiveDefaultScraper])

  const filterState: LibraryFilterState = {
    notes: query.hasNotes === undefined ? 'all' : query.hasNotes ? 'yes' : 'no',
    censorship: query.censorship,
    edition: query.edition,
    playback: query.playback,
    status,
    pendingScrape,
    year,
    codePrefix,
    sortBy,
    sortDir,
    tagIds,
    resourceKinds
  }

  const patchFilters = (patch: Partial<LibraryFilterState>): void => {
    const updates: Record<string, string | null | undefined> = {}
    for (const { key } of libraryPlaybackFields) {
      const value = patch[key]
      if (value !== undefined) updates[LIST_PARAM[key]] = value === 'all' ? null : value
    }
    if (patch.status !== undefined) {
      updates[LIST_PARAM.status] = patch.status === 'all' ? null : String(patch.status)
    }
    if (patch.notes !== undefined) updates[LIST_PARAM.notes] = patch.notes === 'all' ? null : patch.notes
    if (patch.pendingScrape !== undefined) {
      updates[LIST_PARAM.pending] = patch.pendingScrape === 'all' ? null : patch.pendingScrape
    }
    if (patch.year !== undefined) {
      updates[LIST_PARAM.year] = patch.year === 'all' ? null : String(patch.year)
    }
    if (patch.sortBy !== undefined) updates[LIST_PARAM.sort] = patch.sortBy
    if (patch.sortDir !== undefined) updates[LIST_PARAM.dir] = patch.sortDir
    if (patch.codePrefix !== undefined) {
      updates[LIST_PARAM.prefix] = patch.codePrefix.trim() || null
    }
    if (patch.tagIds !== undefined) {
      updates[LIST_PARAM.tags] = patch.tagIds.length ? patch.tagIds.join(',') : null
    }
    if (patch.resourceKinds !== undefined) {
      updates[LIST_PARAM.resources] = videoResourceFiltersParam(patch.resourceKinds)
    }
    patchParams(updates)
  }

  const resetFilters = (): void => {
    forgetPrimaryListLocation(mediaLibraryPath(libraryId))
    setSearchParams(
      (prev) =>
        patchSearchParams(prev, {
          [LIST_PARAM.censorship]: null,
          [LIST_PARAM.edition]: null,
          [LIST_PARAM.playback]: null,
          [LIST_PARAM.status]: null,
          [LIST_PARAM.pending]: null,
          [LIST_PARAM.notes]: null,
          [LIST_PARAM.year]: null,
          [LIST_PARAM.prefix]: null,
          [LIST_PARAM.tags]: null,
          [LIST_PARAM.resources]: null,
          [LIST_PARAM.sort]: null,
          [LIST_PARAM.dir]: null
        }),
      { replace: true }
    )
  }

  const hasNonDefaultSort =
    sortBy !== libraryDefaults.sortBy || sortDir !== libraryDefaults.sortDir

  const handlePageError = useCallback(
    (e: unknown) => toast.show(String((e as Error).message ?? e), 'error'),
    [toast]
  )

  const { videos, total, knownTotal, loading, loadingMore, hasMore, loadMore, isFetching, refetchSilent, window: catalogWindow } =
    useInfiniteVideoList(scope, query, scopedQueryHash, handlePageError, surfaceMode === 'active')

  const unscrapedQuery = useQuery({
    queryKey: videoKeys.list(scope, { scrapedStatus: 0, limit: 1 }, 'unscraped-count'),
    queryFn: async () => {
      const result = await api.videos.list(scope, { scrapedStatus: 0, limit: 1, offset: 0 })
      return { total: result.total }
    },
    enabled: surfaceMode === 'active',
    staleTime: 5_000
  })
  const refetchUnscraped = unscrapedQuery.refetch
  const refetchLibrarySurface = useCallback(() => {
    refetchSilent()
    void refetchUnscraped()
  }, [refetchSilent, refetchUnscraped])

  useListSurfaceRefetch(detailOpen, refetchLibrarySurface)

  const {
    selectedIds,
    selectedCount,
    selectedItems: selectedVideos,
    selectingRange,
    selectionError,
    selectionMode,
    toggleSelection: toggleVideoSelection,
    clearSelection
  } = useRangeSelection(videos, scopedQueryHash, {
    window: catalogWindow,
    onError: handlePageError
  })
  const filmSource = useMemo(() => ({ kind: 'catalog' as const, scope, query }), [scope, query])
  const playSelection = useFilmSelectionActions(filmSource, selectedIds, clearSelection, selectingRange)
  useEffect(() => {
    removalPreviewRequestRef.current += 1
    removalPreviewAbort.current?.abort()
    setRemovalImpacts(new Map())
    setConfirmBulkDelete(false)
    setDeleteTarget(null)
  }, [scopedQueryHash, selectedIds])


  const [unscrapedBannerHidden, setUnscrapedBannerHidden] = useState(() =>
    isMaintenanceHintDismissed(MAINTENANCE_HINT_KEYS.videoBanner)
  )
  const { videoBatchActive } = useBatchScrapeActivity()
  const unscrapedCount = unscrapedQuery.data?.total ?? 0
  const showUnscrapedBanner =
    library?.productionType !== 'personal' && !unscrapedBannerHidden && !catalogWindow.error && status !== 0 && unscrapedCount > 0

  const dismissUnscrapedBanner = (): void => {
    dismissMaintenanceHint(MAINTENANCE_HINT_KEYS.videoBanner)
    setUnscrapedBannerHidden(true)
  }

  const startUnscrapedBatch = async (): Promise<void> => {
    if (!effectiveDefaultScraper) {
      toast.show('请先在设置中配置默认影片刮削插件', 'error')
      return
    }
    try {
      await startDefaultUnscrapedVideoBatch(effectiveDefaultScraper, libraryId)
      toast.show(`已开始“${library?.name ?? `媒体库 #${libraryId}`}”批量刮削`, 'success')
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const openEdit = async (video: Pick<VideoCard, 'id'>): Promise<void> => {
    if (editLoadingId !== null) return
    setEditLoadingId(video.id)
    try {
      const detail = await api.videos.get(scope, video.id)
      if (!detail) {
        toast.show('未找到该影片', 'error')
        return
      }
      setEditingVideo(detail)
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    } finally {
      setEditLoadingId(null)
    }
  }

  const saveEdit = async (input: VideoEditInput): Promise<void> => {
    if (!editingVideo) return
    await api.videos.edit(editingVideo.id, input, expectedVideoVersion(editingVideo))
    setEditingVideo(null)
    toast.show('元数据已保存', 'success')
    invalidateVideoLibraryQueries(queryClient)
    refetchLibrarySurface()
  }

  const executeSingleScrape = async (
    request: SingleScrapeRequest,
    directorSelectionId?: number
  ): Promise<void> => {
    setScraperName(request.site)
    if (directorSelectionId != null) setDirectorChoiceBusy(true)
    try {
      const res = await api.scrape.one(
        request.target.id,
        request.site || undefined,
        request.fields,
        request.mode,
        directorSelectionId,
        libraryId,
        request.translation
      )
      if (res.directorChoice) {
        setPendingDirectorChoice({ ...request, choice: res.directorChoice })
        return
      }
      if (res.pending) {
        setScrapeTarget(null)
        toast.show(['发现多个候选，已保存到待确认中心', ...res.warnings].join('；'), 'info')
        navigate(pendingCenterPath({ type: 'scrape', videoId: request.target.id }))
        return
      }
      setPendingDirectorChoice(null)
      const hasWarnings = res.warnings.length > 0
      toast.show(
        res.applied
          ? hasWarnings
            ? `已更新 ${request.target.code}；${res.warnings.join('；')}`
            : `已更新 ${request.target.code}`
          : hasWarnings
            ? `所选字段未应用：${res.warnings.join('；')}`
            : '所选字段无可写入内容',
        res.applied && !hasWarnings ? 'success' : 'info'
      )
      if (res.applied) {
        invalidateVideoLibraryQueries(queryClient)
        refetchLibrarySurface()
      }
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    } finally {
      setDirectorChoiceBusy(false)
    }
  }

  const runSingleScrape = (
    fields: VideoScrapeField[],
    site: string,
    mode?: VideoScrapeUpdateMode,
    translation?: VideoScrapeTranslation
  ): void => {
    if (!scrapeTarget) return
    const request: SingleScrapeRequest = {
      target: { id: scrapeTarget.id, code: scrapeTarget.code },
      fields,
      site,
      mode,
      translation
    }
    setScrapeTarget(null)
    void executeSingleScrape(request)
  }

  const markScrapeSuccess = async (video: Pick<VideoCard, 'id'>): Promise<void> => {
    try {
      const detail = await api.videos.get({ kind: 'all' }, video.id)
      if (!detail) throw new Error('影片不存在')
      await api.videos.markScrapeSuccess(video.id, expectedVideoVersion(detail))
      toast.show('已标记为刮削成功', 'success')
      invalidateVideoLibraryQueries(queryClient)
      refetchLibrarySurface()
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const runBulkScrape = async (
    fields: VideoScrapeField[],
    site: string,
    mode?: VideoScrapeUpdateMode,
    translation?: VideoScrapeTranslation
  ): Promise<void> => {
    const videoIds = [...selectedIds]
    if (videoIds.length === 0) return
    setShowBulkScrape(false)
    setScraperName(site)
    try {
      await api.scrape.videoBatchStart(
        withVideoBatchRequestScope(
          { kind: 'library', libraryId },
          {
            status: 'all',
            videoIds,
            fields,
            scraperName: site || undefined,
            translation,
            mode
          }
        )
      )
      toast.show(
        `已开始“${library?.name ?? `媒体库 #${libraryId}`}”批量刮削 ${videoIds.length} 部影片`,
        'success'
      )
      clearSelection()
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const loadDeletePreviews = async (targets: readonly Pick<Video, 'id'>[], detail = false): Promise<void> => {
    removalPreviewAbort.current?.abort()
    const controller = new AbortController()
    removalPreviewAbort.current = controller
    const requestId = ++removalPreviewRequestRef.current
    setRemovalPreviewLoading(true)
    setRemovalImpacts(new Map())
    try {
      const impacts = await previewQueue.run(targets, async (video) =>
        compactPreview(await api.videos.previewDeleteGlobally(video.id), detail), controller.signal)
      if (requestId !== removalPreviewRequestRef.current) return
      if (impacts) setRemovalImpacts(impacts)
    } catch (error) {
      if (requestId !== removalPreviewRequestRef.current) return
      setDeleteTarget(null)
      setConfirmBulkDelete(false)
      toast.show(String((error as Error).message ?? error), 'error')
    } finally {
      if (requestId === removalPreviewRequestRef.current) setRemovalPreviewLoading(false)
    }
  }

  const affectedNoteCount = [...removalImpacts.values()].reduce((sum, item) => sum + (item.noteCount ?? 0), 0)

  const openSingleRemoval = (video: VideoCard): void => {
    setNoteAction('keep')
    setDeleteTarget(video)
    void loadDeletePreviews([video], true)
  }

  const openBulkRemoval = (): void => {
    setNoteAction('keep')
    setConfirmBulkDelete(true)
    void loadDeletePreviews(selectedVideos)
  }

  const deleteVideos = async (targets: readonly Pick<Video, 'id'>[]): Promise<void> => {
    if (deleting || targets.length === 0) return
    if (targets.some((video) => !removalImpacts.has(video.id))) {
      toast.show('删除影响预览尚未就绪，请稍后重试', 'error')
      return
    }
    setDeleting(true)
    if (affectedNoteCount && noteAction === 'export') {
      try {
        const ids = targets.filter(video => removalImpacts.get(video.id)?.noteCount).map(video => video.id)
        const exported = await api.notes.exportAffected(session.catalogId ?? '', ids)
        if (exported !== affectedNoteCount) throw new Error('笔记数量有变化，请关闭对话框并重新预览')
      } catch (error) {
        setDeleting(false)
        toast.show((error as Error).message, 'error')
        return
      }
    }
    let deleted = 0
    let failed = 0
    for (const video of targets) {
      try {
        const impact = removalImpacts.get(video.id)
        if (!impact) throw new Error('缺少删除影响预览')
        await api.videos.deleteGlobally({
          videoId: video.id,
          operationId:
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `delete-${video.id}-${Date.now()}`,
          ...(impact.noteCount && noteAction !== 'keep' ? { noteAction: 'purge' as const } : {}),
          expectedRevision: impact.revision
        })
        deleted += 1
      } catch {
        failed += 1
      }
    }
    setDeleting(false)
    setDeleteTarget(null)
    setConfirmBulkDelete(false)
    setRemovalImpacts(new Map())
    if (targets.length > 1) clearSelection()
    if (deleted > 0) {
      invalidateVideoLibraryQueries(queryClient)
      refetchLibrarySurface()
    } else {
      refetchSilent()
    }
    if (failed > 0) {
      toast.show(`已删除 ${deleted} 部，${failed} 部失败`, 'error')
    } else {
      toast.show(targets.length > 1 ? `已删除 ${deleted} 部影片` : '已删除影片', 'success')
    }
  }

  const appliedFilters: AppliedFilterItem[] = []
  for (const { key, label } of libraryPlaybackFields) {
    const value = query[key]
    if (!value) continue
    appliedFilters.push({
      key,
      label: key === 'playback' ? playbackFilterLabels[value] : `${label} ${playbackFilterLabels[value]}`,
      onRemove: () => patchFilters({ [key]: 'all' })
    })
  }
  if (status !== 'all') {
    appliedFilters.push({
      key: 'status',
      label: STATUS_LABELS[String(status)],
      onRemove: () => patchFilters({ status: 'all' })
    })
  }
  if (query.hasNotes !== undefined) {
    appliedFilters.push({
      key: 'notes', label: query.hasNotes ? '有笔记' : '无笔记', onRemove: () => patchFilters({ notes: 'all' })
    })
  }
  if (pendingScrape !== 'all') {
    appliedFilters.push({
      key: 'pending',
      label: pendingScrape === 'pending' ? '仅待确认刮削' : '排除待确认刮削',
      onRemove: () => patchFilters({ pendingScrape: 'all' })
    })
  }
  if (year !== 'all') {
    appliedFilters.push({
      key: 'year',
      label: String(year),
      onRemove: () => patchFilters({ year: 'all' })
    })
  }
  if (codePrefix) {
    appliedFilters.push({
      key: 'prefix',
      label: `系列 ${codePrefix}`,
      onRemove: () => patchFilters({ codePrefix: '' })
    })
  }
  if (hasNonDefaultSort) {
    appliedFilters.push({
      key: 'sort',
      label: `${SORT_LABELS[sortBy]}${sortDir === 'asc' ? ' ↑' : ' ↓'}`,
      onRemove: () =>
        patchParams({
          [LIST_PARAM.sort]: libraryDefaults.sortBy,
          [LIST_PARAM.dir]: libraryDefaults.sortDir
        })
    })
  }
  for (const id of tagIds) {
    appliedFilters.push({
      key: `tag:${id}`,
      label: tagNames.get(id) ?? String(id),
      onRemove: () => patchFilters({ tagIds: tagIds.filter((x) => x !== id) })
    })
  }
  for (const kind of resourceKinds) {
    appliedFilters.push({
      key: `resource:${kind}`,
      label: VIDEO_RESOURCE_FILTER_LABELS[kind],
      onRemove: () =>
        patchFilters({ resourceKinds: resourceKinds.filter((item) => item !== kind) })
    })
  }
  const hasAppliedFilters = appliedFilters.length > 0
  const emptyDueToFilter = Boolean(debouncedQ.trim()) || hasAppliedFilters
  const openLibrarySettings = (): void => navigate(mediaLibrarySettingsPath(libraryId, 'sources'))

  if (surfaceMode === 'archived' && library) {
    return (
      <ListPage >
        <PageHeader>
          <ListToolbar
            title="已归档媒体库"
            actions={
              <Button
                type="button"
                size="sm"
                onClick={() => navigate(mediaLibrarySettingsPath(libraryId, 'danger'))}
              >
                <Settings {...UI_ICON_SM} aria-hidden />
                恢复设置
              </Button>
            }
          />
        </PageHeader>
        <ListSurface variant="fill" withInner={false}>
          <PageContent >
            <EmptyState
              icon={<Archive {...UI_ICON_SM} aria-hidden />}
              title="该媒体库已归档"
              description="归档期间不会扫描、导入或刮削，也不会显示可写的影片列表。恢复后原有目录、成员和资源会重新可用。"
            >
              <Button
                size="sm"
                onClick={() => navigate(mediaLibrarySettingsPath(libraryId, 'danger'))}
              >
                前往恢复媒体库
              </Button>
            </EmptyState>
          </PageContent>
        </ListSurface>
      </ListPage>
    )
  }

  return (
    <ListPage >
      <PageHeader className={styles.header} role="group" aria-label="媒体库工具栏">
        <ListToolbar
          selection={selectionMode && (
            <SelectionToolbar
              countLabel={`已选择 ${selectedCount} 部影片 · ${selectingRange ? '正在读取范围…' : 'Shift 连选'}`}
              onClear={clearSelection}
              actions={[
                ...playSelection,
                {
                  key: 'playlist',
                  label: '加入清单',
                  icon: <ListPlus {...UI_ICON_SM} aria-hidden />,
                  onClick: () => setShowBulkPlaylist(true)
                },
                ...(library?.productionType === 'personal' ? [] : [{
                  key: 'scrape',
                  label: '刮削元数据',
                  icon: <SearchCheck {...UI_ICON_SM} aria-hidden />,
                  onClick: () => setShowBulkScrape(true)
                }]),
                {
                  key: 'subtitles',
                  label: '生成 AI 字幕',
                  icon: <Captions {...UI_ICON_SM} aria-hidden />,
                  disabled: !canTranslate || selectingRange,
                  title: !canTranslate ? '当前资料库无法保存字幕' : selectingRange ? '正在读取所选影片' : undefined,
                  onClick: () => setSubtitleIds([...selectedIds])
                },
                {
                  key: 'translate',
                  label: '翻译元数据',
                  icon: <Languages {...UI_ICON_SM} aria-hidden />,
                  disabled: !canTranslate || selectingRange,
                  title: !canTranslate ? '当前资料库无法编辑' : selectingRange ? '正在读取所选影片' : undefined,
                  onClick: () => setTranslationSelection({ scopeKey: libraryScopeKey, videoIds: [...selectedIds] })
                },
                {
                  key: 'delete',
                  label: '删除影片',
                  icon: <Trash2 {...UI_ICON_SM} aria-hidden />,
                  danger: true,
                  onClick: openBulkRemoval
                }
              ]}
            />
          )}
          search={{
            value: searchInput,
            placeholder: library?.productionType === 'personal' ? '搜索标题或演员…' : '搜索番号、标题或演员（含别名）…',
            ariaLabel: '搜索',
            onChange: setSearchInput
          }}
          filter={
            <FilterPanelAnchor joined={groupedToolbar}>
              <FilterTrigger ref={filterBtnRef} open={filterOpen} active={hasAppliedFilters}
                joined={groupedToolbar} disabled={selectionMode} onClick={() => setFilterOpen((open) => !open)} />
              <LibraryFilterPopover
                libraryId={libraryId}
                total={knownTotal}
                failed={Boolean(catalogWindow.error)}
                personal={library?.productionType === 'personal'}
                open={filterOpen && surfaceMode === 'active' && !detailOpen}
                onClose={() => setFilterOpen(false)}
                years={years}
                state={filterState}
                onChange={patchFilters}
                onReset={resetFilters}
                anchorRef={filterBtnRef}
              />
            </FilterPanelAnchor>
          }
          controls={
            <>
              <SortSwitch
                label="排序"
                options={library?.productionType === 'personal' ? SORT_SWITCH_OPTIONS.filter(option => option.value !== 'code') : SORT_SWITCH_OPTIONS}
                quickValues={['release_date', 'add_time']}
                value={sortBy}
                dir={sortDir}
                onChange={(nextSortBy, nextSortDir) =>
                  patchParams({
                    [LIST_PARAM.sort]: nextSortBy,
                    [LIST_PARAM.dir]: nextSortDir
                  })
                }
              />
              <LibraryCoverControl inline={groupedToolbar} disabled={selectionMode || detailOpen} />
            </>
          }
          actions={
            <>
              <FilmPlayButtons selection={{ source: filmSource }} filtered={!!query.search || hasAppliedFilters}
                disabled={!knownTotal || detailOpen || searchInput.trim() !== (query.search ?? '')} />
              <Button type="button" variant="primary" size="sm" onClick={() => setShowResourceImport(true)}>
                <Plus {...UI_ICON_SM} aria-hidden />
                添加影片
              </Button>
              <LibraryActionsMenu
                key={libraryScopeKey}
                library={library}
                disabled={selectionMode || detailOpen}
                onSettings={openLibrarySettings}
              />
            </>
          }
          resultCount={
            <ResultCount width="media" aria-live="polite" fetching={isFetching && !loading && videos.length > 0}>
              <CountLabel total={library ? knownTotal : undefined} unit="部"
                failed={libraryQuery.isError || (!library && !libraryQuery.isPending) || catalogWindow.error} />
            </ResultCount>
          }
        />

        <ListContext disabled={selectionMode}>
          {hasAppliedFilters && (
            <AppliedFilterBar items={appliedFilters} onClear={resetFilters} />
          )}

          {showUnscrapedBanner ? (
            <ListMaintenanceBanner
              busy={videoBatchActive}
              title={`全库 ${unscrapedCount} 部影片未刮削`}
              detail={
                videoBatchActive
                  ? '影片批量刮削任务进行中，任务范围可在设置的任务详情中查看。'
                  : '可为当前媒体库批量补齐元数据与封面。'
              }
              secondaryLabel="查看未刮削"
              primaryLabel={videoBatchActive ? '刮削进行中…' : '一键刮削'}
              onSecondary={() => patchFilters({ status: 0 })}
              onPrimary={() => void startUnscrapedBatch()}
              onDismiss={dismissUnscrapedBanner}
              primaryDisabled={videoBatchActive || !effectiveDefaultScraper}
              primaryDisabledReason={
                videoBatchActive
                  ? '批量刮削任务进行中'
                  : !effectiveDefaultScraper
                    ? '请先在设置中配置默认影片刮削插件'
                    : undefined
              }
            />
          ) : null}
        </ListContext>
      </PageHeader>

      {selectionError ? <p role="alert">{selectionError}</p> : null}
      <ListSurface variant="fill" withInner={false}>
        {libraryQuery.isLoading || loading ? (
          <PageContent >
            <EmptyState loading title="加载中…" />
          </PageContent>
        ) : !library ? (
          <PageContent >
            <EmptyState
              icon={<Film {...UI_ICON_SM} aria-hidden />}
              title="无法打开媒体库"
              description={
                libraryQuery.isError ? '读取媒体库配置失败，请稍后重试。' : '该媒体库不存在或已被归档。'
              }
            >
              {libraryQuery.isError ? (
                <Button size="sm" onClick={() => void libraryQuery.refetch()}>
                  重新加载
                </Button>
              ) : null}
            </EmptyState>
          </PageContent>
        ) : catalogWindow.error && total === 0 ? (
          <PageContent >
            <EmptyState title="读取影片失败" description="请重试加载当前列表。">
              <Button size="sm" onClick={catalogWindow.retry}>重试</Button>
            </EmptyState>
          </PageContent>
        ) : total === 0 ? (
          <PageContent >
            <EmptyState
              icon={
                emptyDueToFilter ? (
                  <SearchX {...UI_ICON_SM} aria-hidden />
                ) : (
                  <Film {...UI_ICON_SM} aria-hidden />
                )
              }
              title={emptyDueToFilter ? '没有匹配的影片' : '媒体库为空'}
              description={
                emptyDueToFilter
                  ? '调整搜索或筛选条件后再试。'
                  : library.rootCount > 0
                    ? '扫描媒体库来源后，影片会显示在这里。'
                    : '请先在媒体库设置中添加来源目录。'
              }
            >
              {!emptyDueToFilter && (
                <Button size="sm" onClick={openLibrarySettings}>
                  {library.rootCount > 0 ? '管理来源与扫描' : '添加来源并扫描'}
                </Button>
              )}
            </EmptyState>
          </PageContent>
        ) : (
          <FilmSource.Provider value={filmSource}>
          <VirtualPosterGrid
            builtinActions="all"
            scrollMemoryKey={scrollMemoryKey}
            videos={videos}
            catalogWindow={catalogWindow}
            detailLibraryId={libraryId}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
            selectedIds={selectedIds}
            selectionMode={selectionMode}
            onToggleSelect={toggleVideoSelection}
            onEdit={(video) => {
              void openEdit(video)
            }}
            onAddToPlaylist={setPlaylistTarget}
            onScrape={library?.productionType === 'personal' ? undefined : setScrapeTarget}
            onMarkScrapeSuccess={library?.productionType === 'personal' ? undefined : (video) => {
              void markScrapeSuccess(video)
            }}
            onDelete={openSingleRemoval}
            deleteLabel="删除影片"
          />
          </FilmSource.Provider>
        )}
      </ListSurface>

      {playlistTarget && (
        <AddToPlaylistModal
          libraryId={libraryId}
          videoId={playlistTarget.id}
          videoCode={playlistTarget.code || playlistTarget.title || ''}
          onCancel={() => setPlaylistTarget(null)}
        />
      )}

      {showResourceImport && (
        <VideoResourceImportModal
          personal={library?.productionType === 'personal'}
          libraryId={libraryId}
          onCancel={() => setShowResourceImport(false)}
          onImported={(result) => {
            setShowResourceImport(false)
            toast.show(
              result.createdVideo
                ? '影片已导入'
                : result.resource
                  ? '资源已添加'
                  : '相关链接已添加',
              'success'
            )
            invalidateVideoLibraryQueries(queryClient)
          }}
        />
      )}

      {subtitleIds && (
        <BatchSubtitleModal key={libraryId} libraryId={libraryId} videoIds={subtitleIds} onClose={() => setSubtitleIds(null)} />
      )}

      {canTranslate && translationSelection?.scopeKey === libraryScopeKey && (
        <BatchMetadataTranslationModal
          libraryId={libraryId}
          libraryName={library?.name ?? `媒体库 #${libraryId}`}
          videoIds={translationSelection.videoIds}
          onClose={() => setTranslationSelection(null)}
        />
      )}

      {showBulkPlaylist && (
        <AddVideosToPlaylistModal
          source={filmSource}
          videoIds={[...selectedIds]}
          onCancel={() => setShowBulkPlaylist(false)}
          onChanged={() => {
            setShowBulkPlaylist(false)
            clearSelection()
          }}
        />
      )}

      {editingVideo && (
        <EditMetadataModal
          video={editingVideo}
          onCancel={() => setEditingVideo(null)}
          onSave={saveEdit}
        />
      )}

      {scrapeTarget && (
        <ScrapeFieldsModal
          title={`刮削元数据 · ${scrapeTarget.code}`}
          hint="先确定站点与更新方式，再勾选要写入的字段。"
          options={VIDEO_SCRAPE_FIELD_OPTIONS}
          scrapers={scrapers}
          pluginDetails={pluginDetails}
          initialScraperName={scraperName}
          scraperTitle="刮削站点"
          initialSelected={ALL_VIDEO_SCRAPE_FIELDS}
          updateModeOptions={VIDEO_SCRAPE_UPDATE_MODE_OPTIONS}
          initialUpdateMode="replace"
          confirmText="开始刮削"
          onCancel={() => setScrapeTarget(null)}
          onConfirmVideo={(fields, site, _scope, mode, _missing, translation) => {
            runSingleScrape(fields, site, mode as VideoScrapeUpdateMode | undefined, translation)
          }}
        />
      )}

      {pendingDirectorChoice && (
        <DirectorScrapeChoiceModal
          choice={pendingDirectorChoice.choice}
          busy={directorChoiceBusy}
          onCancel={() => setPendingDirectorChoice(null)}
          onChoose={(directorId) => {
            void executeSingleScrape(pendingDirectorChoice, directorId)
          }}
        />
      )}

      {showBulkScrape && (
        <ScrapeFieldsModal
          title="批量刮削元数据"
          hint={`先确定站点与更新方式，再勾选要写入的字段。只处理当前媒体库中已选择的 ${selectedCount} 部影片。`}
          options={VIDEO_SCRAPE_FIELD_OPTIONS}
          scrapers={scrapers}
          pluginDetails={pluginDetails}
          initialScraperName={scraperName}
          scraperTitle="刮削站点"
          initialSelected={ALL_VIDEO_SCRAPE_FIELDS}
          updateModeOptions={VIDEO_SCRAPE_UPDATE_MODE_OPTIONS}
          confirmText="开始批量刮削"
          onCancel={() => setShowBulkScrape(false)}
          onConfirmVideo={(fields, site, _scope, mode, _missing, translation) => {
            void runBulkScrape(fields, site, mode as VideoScrapeUpdateMode | undefined, translation)
          }}
        />
      )}

      {deleteTarget && (
        <Modal
          title="删除影片"
          size="lg"
          layout="picker"
          danger
          confirmText="永久删除"
          confirmDisabled={removalPreviewLoading || !removalImpacts.has(deleteTarget.id)}
          busy={deleting}
          onConfirm={() => {
            if (!deleting) void deleteVideos([deleteTarget])
          }}
          onCancel={() => {
            if (!deleting) {
              removalPreviewRequestRef.current += 1
              removalPreviewAbort.current?.abort()
              setDeleteTarget(null)
              setRemovalImpacts(new Map())
            }
          }}
        >
          {removalPreviewLoading && !removalImpacts.get(deleteTarget.id) ? (
            <p>正在读取完整影响范围…</p>
          ) : null}
          <NoteDeletionChoice count={affectedNoteCount} value={noteAction} onChange={setNoteAction} disabled={deleting} />
          {removalImpacts.get(deleteTarget.id) ? (
            <VideoDeleteImpact impact={removalImpacts.get(deleteTarget.id)!.detail!} />
          ) : null}
        </Modal>
      )}





      {confirmBulkDelete && (
        <Modal
          title="批量删除影片"
          size="md"
          layout={affectedNoteCount ? "picker" : "short-form"}
          danger
          confirmText="永久删除"
          confirmDisabled={
            removalPreviewLoading || selectedVideos.some((video) => !removalImpacts.has(video.id))
          }
          busy={deleting}
          onConfirm={() => {
            if (!deleting) void deleteVideos(selectedVideos)
          }}
          onCancel={() => {
            if (!deleting) {
              removalPreviewRequestRef.current += 1
              removalPreviewAbort.current?.abort()
              setConfirmBulkDelete(false)
              setRemovalImpacts(new Map())
            }
          }}
        >
          确定要永久删除已选择的 {selectedCount} 部影片吗？会删除全局影片资料、各媒体库中的成员关系，以及本地视频 / STRM 源文件。
          <NoteDeletionChoice count={affectedNoteCount} value={noteAction} onChange={setNoteAction} disabled={deleting} />
          {removalImpacts.size > 0 ? (
            <div>
              将删除{' '}
              {[...removalImpacts.values()].reduce(
                (totalResources, impact) => totalResources + impact.sourcePathCount,
                0
              )}{' '}
              个本地或 STRM 源文件，并移除{' '}
              {[...removalImpacts.values()].reduce(
                (totalResources, impact) => totalResources + impact.resourceCount,
                0
              )}{' '}
              条资源记录
            </div>
          ) : null}
        </Modal>
      )}
    </ListPage>
  )
}
