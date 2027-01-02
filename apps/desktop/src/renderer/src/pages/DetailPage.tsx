import NoteDeletionChoice from '../notes/NoteDeletionChoice'
import VideoNotes from '../notes/VideoNotes'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Outlet, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom'
import { Bot, ListPlus, Pencil, Play, SearchCheck, SearchX } from 'lucide-react'
import type {
  Video,
  VideoResourceDetail
} from '@shared/videoTypes'
import type { ScopedVideoDetail } from '@shared/catalogTypes'
import { useVideoLifecycleController } from './useVideoLifecycleController'
import { useVideoResourceController } from './useVideoResourceController'
import { useVideoScrapeController } from './useVideoScrapeController'
import { useVideoRatingController } from './useVideoRatingController'
import { normalizeVideoCode } from '@shared/videoCode'
import { api, assetUrl } from '../api'
import { useToast } from '../components/Toast'
import Modal from '../components/Modal'
import VideoMergeChoice from '../components/VideoMergeChoice'
import CoverPlaceholder from '../components/CoverPlaceholder'
import { AppFormField } from '../components/FormPrimitives'
import SelectControl from '../components/SelectControl'
import TextInput from '../components/TextInput'
import EditMetadataModal from '../components/EditMetadataModal'
import ScrapeFieldsModal from '../components/ScrapeFieldsModal'
import ActressName from '../components/ActressName'
import VideoSampleGallery from '../components/VideoSampleGallery'
import VideoTagPanel from '../components/VideoTagPanel'
import RelatedLinksList from '../components/RelatedLinksList'
import AddToPlaylistModal from '../components/AddToPlaylistModal'
import { usePlayNext } from '../filmQueue/useFilmCommand'
import DetailScrollBody from '../components/DetailScrollBody'
import MetaLink from '../components/MetaLink'
import {
  VideoDetailPrimaryMeta,
  VideoDetailSecondaryMeta,
  VideoMaintenanceInfo,
  getVideoScrapeStatusLabel
} from '../components/VideoDetailMeta'
import VideoDetailRatings from '../components/VideoDetailRatings'
import { ProgressFile } from '../components/DialogProgress'
import ImagePreviewLightbox from '../components/ImagePreviewLightbox'
import { useHistoryBackedImagePreviewState } from '../components/ImagePreviewOverlayContext'
import DetailActionBar from '../components/DetailActionBar'
import DetailPane, { DetailPaneOverlay } from '../components/DetailPane'
import DetailSectionTitle from '../components/DetailSectionTitle'
import { DetailSection, DetailSectionCount, DetailSectionHead } from '../components/DetailSection'
import EmptyState from '../components/EmptyState'
import { UI_ICON } from '../components/iconDefaults'
import { useAppBackground } from '../components/AppBackgroundContext'
import ActressAvatar from '../components/ActressAvatar'
import type { VideoEditInput } from '@shared/videoTypes'
import { expectedVideoVersion } from '@shared/protocol/versions'
import type {
  VideoScrapeField,
  VideoScrapeTranslation,
  VideoScrapeUpdateMode
} from '@shared/videoScrapeTypes'
import { VIDEO_SCRAPE_FIELD_OPTIONS, VIDEO_SCRAPE_UPDATE_MODE_OPTIONS, ALL_VIDEO_SCRAPE_FIELDS } from '@shared/videoScrapeTypes'
import { splitVideoCode } from '@shared/codeUtils'
import { resolveVideoDetailDisplayBackgroundPath } from '@shared/detailDisplayBackground'
import { useDismissOverlaysOnNavigate } from '../hooks/useDismissOverlaysOnNavigate'
import { useListSurfaceRefetch } from '../hooks/useListSurfaceRefetch'
import {
  detailFilmSource,
  navigateBackFromVideoDetail,
  navigateToActressFromVideoDetail,
  navigateToVideoListSurface,
  navigateToVideoDetail
} from '../listView/listNavigation'
import { LIST_PARAM } from '../listView/listQueryParams'
import { ROUTE_MATCH } from '../listView/routePaths'
import { pendingCenterPath } from '../listView/pendingRoutes'
import { useScraperPluginCatalog } from '../hooks/useScraperPluginCatalog'
import { invalidateVideoLibraryQueries } from '../query/invalidateLibraryQueries'
import { settingsPath } from '../settings/settingsRoutes'
import PlaybackVersions from '../components/PlaybackVersions'
import VideoResourceImportModal from '../components/VideoResourceImportModal'
import VideoResourceMoveModal from '../components/VideoResourceMoveModal'
import DirectorScrapeChoiceModal from '../components/DirectorScrapeChoiceModal'
import Button from '../components/Button'
import { resourceMoveTargets, VIDEO_RESOURCE_KIND_LABELS } from '../components/videoResourcePresentation'
import { useNavigationLibraries } from '../components/MediaLibraryNav'
import { useDesktopSession } from '../desktop/DesktopSessionContext'
import { mediaLibraryVideoDetailPath } from '../listView/mediaLibraryRoutes'
import VideoLibraryMembershipBadges from '../components/VideoLibraryMembershipBadges'
import VideoDeleteImpact from '../components/VideoDeleteImpact'
import ScrapeStatusBadge, { PendingScrapeBadge } from '../components/ScrapeStatusBadge'
import titleStyles from '../components/DetailTitle.module.css'
import styles from './DetailPage.module.css'
import { isVideoBusinessIdentityConflictError } from './videoBusinessIdentityConflict'
import { useAgentMetadataCollector } from '../components/agentMetadata/AgentMetadataCollectorContext'
import { ALL_CATALOG_SCOPE, mediaLibraryCatalogScope } from '../query/catalogScopes'
import {
  canonicalizeVideoDetailLocationSearch,
  loadDetailWithLibraryFallback,
  parseVideoDetailRouteContext,
  setVideoDetailLibraryId
} from '../listView/videoDetailContext'
import {
  readRecentMediaLibraryId,
  rememberRecentMediaLibraryId
} from '../listView/recentMediaLibrary'
import { resolveVideoDetailDefaultScraper } from './videoDetailScraperState'

const resourceRemovalCopy = {
  local: {
    title: '删除本地文件',
    action: '删除文件',
    impact: '「删除文件」会移除这条资源记录，并删除该路径下仍存在的视频文件。影片资料会保留。'
  },
  strm: {
    title: '删除 STRM 源文件',
    action: '删除源文件',
    impact: '「删除源文件」会移除这条资源记录，并删除该路径下仍存在的 STRM 文件。影片资料和远程内容会保留。'
  },
  link: {
    title: '移除链接资源',
    action: '移除资源',
    impact: '「移除资源」只会从媒体库移除这条链接记录。影片资料和远程内容会保留。'
  }
}

export default function DetailPage(): JSX.Element {
  const { id, videoId: videoIdParam } = useParams()
  const videoId = Number(videoIdParam ?? id)
  const navigate = useNavigate()
  const location = useLocation()
  const libraryActressStack = useMatch(ROUTE_MATCH.libraryActressStack)
  const organizationActressStack = useMatch(ROUTE_MATCH.organizationActressStack)
  const directorActressStack = useMatch(ROUTE_MATCH.directorActressStack)
  const seriesActressStack = useMatch(ROUTE_MATCH.seriesActressStack)
  const playlistActressStack = useMatch(ROUTE_MATCH.playlistActressStack)
  const actressVideoActressStack = useMatch(ROUTE_MATCH.actressActressStack)
  const noteTaskActressStack = useMatch(ROUTE_MATCH.noteTaskActressStack)
  const scanTaskActressStack = useMatch(ROUTE_MATCH.scanTaskActressStack)
  const pendingActressStack = useMatch(ROUTE_MATCH.pendingActressStack)
  const homeActressStack = useMatch(ROUTE_MATCH.homeActressStack)
  const notesActressStack = useMatch(ROUTE_MATCH.notesActressStack)
  const searchActressStack = useMatch(ROUTE_MATCH.searchActressStack)
  const mediaLibraryActressStack = useMatch(ROUTE_MATCH.mediaLibraryActressStack)
  const actressStackOpen = Boolean(
    libraryActressStack ??
      organizationActressStack ??
      directorActressStack ??
      seriesActressStack ??
      playlistActressStack ??
      actressVideoActressStack ??
      noteTaskActressStack ??
      scanTaskActressStack ??
      pendingActressStack ??
      homeActressStack ??
      searchActressStack ??
      notesActressStack ??
      mediaLibraryActressStack
  )
  const queryClient = useQueryClient()
  const { capabilities, session } = useDesktopSession()
  const filmSource = detailFilmSource(location.state, session.catalogId, videoId)
  const playNext = usePlayNext()
  const { data: libraries } = useNavigationLibraries()
  const toast = useToast()
  const toastRef = useRef(toast)
  toastRef.current = toast
  const { setBackground, clearBackground } = useAppBackground()

  const invalidateVideos = (): void => {
    invalidateVideoLibraryQueries(queryClient)
  }

  const detailRouteContext = parseVideoDetailRouteContext(
    location.pathname,
    new URLSearchParams(location.search)
  )
  const requestedLibraryId = detailRouteContext?.libraryId ?? null
  const detailRouteSource = detailRouteContext?.source ?? null
  const queryOwnedDetail = detailRouteContext != null && detailRouteContext.libraryIdSource !== 'path'
  const requestedScope = useMemo(
    () =>
      requestedLibraryId == null
        ? ALL_CATALOG_SCOPE
        : mediaLibraryCatalogScope(requestedLibraryId),
    [requestedLibraryId]
  )
  const [video, setVideo] = useState<ScopedVideoDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const detailRequestRef = useRef(0)
  const detailScopeKey = `${detailRouteSource}:${requestedLibraryId}:${videoId}`
  const currentDetailScopeRef = useRef(detailScopeKey)
  currentDetailScopeRef.current = detailScopeKey
  const [showEdit, setShowEdit] = useState(false)
  const [editIdentityConflict, setEditIdentityConflict] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const { scrapers, pluginDetails, defaultScraper } = useScraperPluginCatalog('video')
  const [scraperSelection, setScraperSelection] = useState<{
    libraryId: number | null
    name: string
  }>({ libraryId: null, name: '' })
  const [videoDetailUseFirstSampleBackground, setVideoDetailUseFirstSampleBackground] =
    useState(false)
  const [showScrapeFields, setShowScrapeFields] = useState(false)
  const [showCorrectImport, setShowCorrectImport] = useState(false)
  const [confirmDiscardForCorrect, setConfirmDiscardForCorrect] = useState(false)
  const [showAddToPlaylist, setShowAddToPlaylist] = useState(false)
  const [showMaintenanceInfo, setShowMaintenanceInfo] = useState(false)
  const [showResourceImport, setShowResourceImport] = useState(false)
  const [correctCode, setCorrectCode] = useState('')
  const [correctError, setCorrectError] = useState('')
  const [correcting, setCorrecting] = useState(false)
  const [tallCover, setTallCover] = useState(false)
  const {
    isOpen: coverPreviewOpen,
    isEnabled: coverPreviewEnabled,
    open: openCoverPreview,
    close: closeCoverPreview
  } = useHistoryBackedImagePreviewState()
  const [mergeCandidates, setMergeCandidates] = useState<Array<Pick<Video, 'id' | 'code' | 'title'>>>([])
  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null)
  const [mergeRetainedId, setMergeRetainedId] = useState<number | null>(null)
  const [mergeBusy, setMergeBusy] = useState(false)
  const [splitTarget, setSplitTarget] = useState<VideoResourceDetail | null>(null)
  const [splitBusy, setSplitBusy] = useState(false)

  const {
    editResourceTarget, closeResourceEditor, savingResource, resourceUpdated, resourceMoved, moveResourceTarget, closeResourceMove,
    removal, removalAction, setRemovalAction, openResourceRemoval, closeResourceRemoval, removingResource,
    localResourceLabel, setLocalResourceLabel, handleSetPrimaryResource, doRemoveResource,
    readResourceLocator, openResourceEditor, openResourceMove, saveLocalResourceLabel
  } = useVideoResourceController({
    scopeKey: detailScopeKey, videoId, libraryId: video?.activeLibraryId ?? null,
    notify: (message, kind) => toast.show(message, kind),
    invalidateVideos,
    refresh: () => { void load({ silent: true }) },
    leave: () => navigateBackFromVideoDetail(navigate, location)
  })

  const { deletion } = useVideoLifecycleController({
    scopeKey: detailScopeKey, videoId, libraryId: video?.activeLibraryId ?? null,
    onCommitted: invalidateVideos,
    onSuccess: (message) => {
      toast.show(message, 'success')
      navigateBackFromVideoDetail(navigate, location)
    },
    onError: (message) => toast.show(message, 'error')
  })
  const { isOpen: confirmDelete, impact: deletePreview, loading: deletePreviewLoading,
    busy: deletingVideo, open: openDeletePreview, close: closeDeletePreview,
    commit: doDelete, reset: resetDeletion } = deletion

  const { execute: executeRescrape, closeDirectorChoice, scraping, pendingDirectorChoice, directorChoiceBusy } = useVideoScrapeController({
    video, scope: detailScopeKey,
    scrape: api.scrape.one,
    onSelected: (libraryId, name) => setScraperSelection({ libraryId, name }),
    onPending: (id) => navigate(pendingCenterPath({ type: 'scrape', videoId: id })),
    onApplied: () => { invalidateVideos(); void load({ silent: true }) },
    notify: (message, tone) => toast.show(message, tone)
  })

  const dismissOverlays = useCallback(() => {
    resetDeletion()
    setShowEdit(false)
    setEditIdentityConflict(null)
    setConfirmClear(false)
    setShowScrapeFields(false)
    closeDirectorChoice()
    setShowCorrectImport(false)
    setShowAddToPlaylist(false)
    setShowMaintenanceInfo(false)
    setShowResourceImport(false)
    closeResourceEditor()
    closeResourceMove()
    closeCoverPreview()
    closeResourceRemoval()
  }, [closeCoverPreview, closeDirectorChoice, resetDeletion, closeResourceEditor, closeResourceMove, closeResourceRemoval])

  useDismissOverlaysOnNavigate(dismissOverlays, location.pathname)

  const activeLibraryQuery = useQuery({
    queryKey: ['media-libraries', 'detail', video?.activeLibraryId ?? null],
    queryFn: () => api.mediaLibraries.get(video!.activeLibraryId),
    enabled: video?.activeLibraryId != null
  })
  const detailDefaultScraper = resolveVideoDetailDefaultScraper(
    video?.activeLibraryId ?? null,
    activeLibraryQuery.data,
    defaultScraper
  )
  const scraperName =
    scraperSelection.libraryId === (video?.activeLibraryId ?? null) && scraperSelection.name
      ? scraperSelection.name
      : detailDefaultScraper

  useEffect(() => {
    api.settings
      .get()
      .then((settings) => {
        setVideoDetailUseFirstSampleBackground(settings.videoDetailUseFirstSampleBackground)
      })
      .catch(() => {})
  }, [])

  const load = useCallback(
    async (options?: { silent?: boolean; notifyOnError?: boolean }) => {
      if (currentDetailScopeRef.current !== detailScopeKey) return
      const silent = options?.silent ?? false
      const request = ++detailRequestRef.current
      if (!silent) {
        setLoading(true)
        setVideo(null)
        setLoadError(null)
      }
      try {
        const detail = queryOwnedDetail
          ? await loadDetailWithLibraryFallback(
              videoId,
              requestedLibraryId,
              readRecentMediaLibraryId(),
              (scope, id) => api.videos.get(scope, id)
            )
          : await api.videos.get(requestedScope, videoId)
        if (request !== detailRequestRef.current || currentDetailScopeRef.current !== detailScopeKey) return
        setLoadError(null)
        if (detail) rememberRecentMediaLibraryId(detail.activeLibraryId)
        setVideo(detail)
      } catch (error) {
        if (request !== detailRequestRef.current || currentDetailScopeRef.current !== detailScopeKey) return
        const message = String((error as Error).message ?? error)
        if (!silent) setLoadError(message)
        if (options?.notifyOnError !== false) toastRef.current.show(message, 'error')
      } finally {
        if (request === detailRequestRef.current && currentDetailScopeRef.current === detailScopeKey) {
          setLoading(false)
        }
      }
    },
    [queryOwnedDetail, requestedLibraryId, requestedScope, videoId, detailScopeKey]
  )
  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<number>).detail === videoId) void load({ silent: true })
    }
    window.addEventListener('video-cover-changed', refresh)
    return () => window.removeEventListener('video-cover-changed', refresh)
  }, [load, videoId])
  useEffect(() => api.playback.onQualityChanged(id => {
    if (id === videoId) void load({ silent: true, notifyOnError: false })
  }), [load, videoId])
  const agentMetadata = useAgentMetadataCollector()

  useListSurfaceRefetch(actressStackOpen, () => {
    void load({ silent: true })
  })

  useEffect(() => {
    void load()
    return () => {
      detailRequestRef.current += 1
    }
  }, [videoId, load])

  useEffect(() => {
    if (!detailRouteContext) return
    const currentSearch = new URLSearchParams(location.search)
    let nextSearch = canonicalizeVideoDetailLocationSearch(location.pathname, currentSearch)
    if (
      video &&
      (detailRouteContext.source === 'home' || detailRouteContext.source === 'search') &&
      detailRouteContext.libraryId !== video.activeLibraryId
    ) {
      nextSearch = setVideoDetailLibraryId(nextSearch, video.activeLibraryId)
    }
    if (nextSearch.toString() === currentSearch.toString()) return
    navigate(
      { pathname: location.pathname, search: nextSearch.toString() },
      { replace: true, state: location.state }
    )
  }, [detailRouteContext, location.pathname, location.search, location.state, navigate, video])

  useLayoutEffect(() => {
    const scope = `video:${videoId}`
    return () => clearBackground(scope)
  }, [clearBackground, videoId])

  useEffect(() => {
    const scope = `video:${videoId}`
    if (!video) return
    const path = resolveVideoDetailDisplayBackgroundPath(
      video,
      videoDetailUseFirstSampleBackground
    )
    if (path) setBackground(scope, { path, label: video.code || video.title || '' })
    else clearBackground(scope)
  }, [video, videoId, videoDetailUseFirstSampleBackground, clearBackground, setBackground])

  const cover = assetUrl(video?.cover_path ?? null)

  useEffect(() => {
    setTallCover(false)
  }, [cover])

  const onCoverLoad = (e: React.SyntheticEvent<HTMLImageElement>): void => {
    const img = e.currentTarget
    setTallCover(img.naturalHeight > img.naturalWidth)
  }

  const onCoverKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!cover || !coverPreviewEnabled || e.defaultPrevented) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      openCoverPreview()
    }
  }

  const handlePlay = async (): Promise<void> => {
    if (!video) return
    try {
      const res = filmSource ? await api.player.play(video.activeLibraryId, videoId, undefined, filmSource)
        : await api.player.play(video.activeLibraryId, videoId)
      if (currentDetailScopeRef.current !== detailScopeKey) return
      if (res.ok) {
        void load({ silent: true })
      } else if (res.fileMissing) {
        const primary = video?.resources.find((resource) => resource.is_primary === 1)
        if (primary?.kind === 'local') openResourceRemoval(primary, 'playback-missing')
        else toast.show(res.error ?? '本地主资源不存在', 'error')
      } else {
        toast.show(res.error ?? '播放失败', 'error')
      }
    } catch (e) {
      if (currentDetailScopeRef.current !== detailScopeKey) return
      toast.show(String((e as Error).message), 'error')
    }
  }

  const handleOpenResource = async (resourceId: number, player?: 'external'): Promise<void> => {
    if (!video) return
    try {
      const result = filmSource ? await api.player.openResource(video.activeLibraryId, resourceId, videoId, player, filmSource)
        : await api.player.openResource(video.activeLibraryId, resourceId, videoId, player)
      if (currentDetailScopeRef.current !== detailScopeKey) return
      if (result.ok) return
      if (result.fileMissing) {
        const resource = video?.resources.find((item) => item.id === resourceId)
        if (resource?.kind === 'local') openResourceRemoval(resource, 'playback-missing')
        else toast.show(result.error ?? '本地资源不存在', 'error')
      } else {
        toast.show(result.error ?? '打开资源失败', 'error')
      }
    } catch (error) {
      if (currentDetailScopeRef.current !== detailScopeKey) return
      toast.show(String((error as Error).message), 'error')
    }
  }

  const handleBuiltinResource = async (resourceId: number): Promise<void> => {
    if (!video) return
    try {
      const target = { libraryId: video.activeLibraryId, videoId, resourceId }
      const result = filmSource ? await api.playback.open(target, filmSource) : await api.playback.open(target)
      if (currentDetailScopeRef.current !== detailScopeKey || result.ok) return
      const resource = video.resources.find((item) => item.id === resourceId)
      if (result.fileMissing && resource?.kind === 'local') openResourceRemoval(resource, 'playback-missing')
      else toast.show(result.error ?? '内置播放不可用', 'error')
    } catch (error) {
      if (currentDetailScopeRef.current === detailScopeKey) toast.show((error as Error).message, 'error')
    }
  }

  const handleRevealResource = async (resourceId: number): Promise<void> => {
    if (!video) return
    try {
      const res = await api.player.revealResource(video.activeLibraryId, resourceId)
      if (currentDetailScopeRef.current !== detailScopeKey) return
      if (res.fileMissing) {
        const resource = video?.resources.find((item) => item.id === resourceId)
        if (resource?.kind === 'local' || resource?.strm_source_path) {
          openResourceRemoval(resource, 'reveal-missing')
        }
        return
      }
      if (!res.ok) toast.show(res.error ?? '打开文件夹失败', 'error')
    } catch (e) {
      if (currentDetailScopeRef.current !== detailScopeKey) return
      toast.show(String((e as Error).message), 'error')
    }
  }


  const openMergeVideos = async (): Promise<void> => {
    if (!video) return
    try {
      const normalizedCode = normalizeVideoCode(video.code)
      const result = await api.videos.list(ALL_CATALOG_SCOPE, {
        search: normalizedCode,
        limit: 100,
        offset: 0
      })
      const candidates = result.items.filter(
        (candidate) =>
          candidate.id !== video.id && normalizeVideoCode(candidate.code) === normalizedCode
      )
      if (candidates.length === 0) {
        toast.show('没有可合并的同番号影片', 'info')
        return
      }
      setMergeCandidates(candidates)
      setMergeTargetId(null)
      setMergeRetainedId(null)
    } catch (error) {
      toast.show(String((error as Error).message), 'error')
    }
  }

  const doMergeVideos = async (): Promise<void> => {
    if (!video || mergeTargetId == null || mergeRetainedId == null || mergeBusy) return
    setMergeBusy(true)
    try {
      const sourceVideoId = mergeRetainedId === video.id ? mergeTargetId : video.id
      const result = await api.videos.merge({
        retainedVideoId: mergeRetainedId,
        sourceVideoId
      })
      setMergeCandidates([])
      toast.show(`影片已合并，保留 ID ${result.retainedVideoId}`, 'success')
      invalidateVideos()
      if (result.retainedVideoId === video.id) void load({ silent: true })
      else {
        navigateToVideoDetail(navigate, location, result.retainedVideoId, {
          replace: true,
          libraryId: video.activeLibraryId
        })
      }
    } catch (error) {
      toast.show(String((error as Error).message), 'error')
    } finally {
      setMergeBusy(false)
    }
  }

  const doSplitResource = async (): Promise<void> => {
    if (!video || !splitTarget || splitBusy) return
    setSplitBusy(true)
    try {
      const result = await api.videos.splitResource(
        video.activeLibraryId,
        videoId,
        splitTarget.id
      )
      setSplitTarget(null)
      toast.show(`资源已拆分到新影片 ID ${result.videoId}`, 'success')
      invalidateVideos()
      navigateToVideoDetail(navigate, location, result.videoId, {
        libraryId: video.activeLibraryId
      })
    } catch (error) {
      toast.show(String((error as Error).message), 'error')
    } finally {
      setSplitBusy(false)
    }
  }

  const handleRescrape = (
    fields: VideoScrapeField[],
    site: string,
    mode?: VideoScrapeUpdateMode,
    translation?: VideoScrapeTranslation
  ): void => {
    setShowScrapeFields(false)
    void executeRescrape(fields, site, mode, undefined, translation)
  }

  const { handleRating, rating: displayedRating } = useVideoRatingController({
    scopeKey: detailScopeKey,
    video,
    updateVideo: detail => { detailRequestRef.current += 1; setVideo(detail) },
    invalidateVideos,
    notifyError: message => toast.show(message, 'error')
  })

  const handleEditSave = async (input: VideoEditInput): Promise<void> => {
    if (!video) return
    try {
      await api.videos.edit(videoId, input, expectedVideoVersion(video))
      setShowEdit(false)
      toast.show('元数据已保存', 'success')
      invalidateVideos()
      void load({ silent: true })
    } catch (e) {
      if (isVideoBusinessIdentityConflictError(e)) {
        setEditIdentityConflict((e as Error).message)
        return
      }
      throw e
    }
  }

  const doClearMeta = async (): Promise<void> => {
    if (!video) return
    try {
      await api.videos.clearMeta(videoId, expectedVideoVersion(video))
      setConfirmClear(false)
      toast.show('已清除元数据', 'success')
      invalidateVideos()
      void load({ silent: true })
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }

  const handleMarkScrapeSuccess = async (): Promise<void> => {
    if (!video) return
    try {
      await api.videos.markScrapeSuccess(videoId, expectedVideoVersion(video))
      toast.show('已标记为刮削成功', 'success')
      invalidateVideos()
      void load({ silent: true })
    } catch (e) {
      toast.show(String((e as Error).message), 'error')
    }
  }


  const openCorrectImport = (): void => {
    setCorrectCode(video?.code ?? '')
    setCorrectError('')
    setShowCorrectImport(true)
  }

  const doCorrectImport = async (discardPendingScrape = false): Promise<void> => {
    const trimmed = correctCode.trim()
    if (!trimmed) {
      setCorrectError('番号不能为空')
      return
    }
    setCorrectError('')
    setCorrecting(true)
    try {
      const res = await api.videos.correctImport(videoId, trimmed, discardPendingScrape)
      if (res.pendingDiscardRequired) {
        setConfirmDiscardForCorrect(true)
        return
      }
      setShowCorrectImport(false)
      setConfirmDiscardForCorrect(false)
      if (res.mergedIntoId) {
        toast.show(`番号已修正为 ${res.code}（已合并到已有记录）`, 'success')
        navigateToVideoDetail(navigate, location, res.mergedIntoId, {
          replace: true,
          libraryId: video?.activeLibraryId
        })
        return
      }
      if (res.code === res.previousCode) {
        toast.show('番号未变更', 'info')
        return
      }
      toast.show(`番号已修正：${res.previousCode} → ${res.code}`, 'success')
      invalidateVideos()
      void load({ silent: true })
    } catch (e) {
      setConfirmDiscardForCorrect(false)
      setCorrectError(String((e as Error).message ?? e))
    } finally {
      setCorrecting(false)
    }
  }

  if (loading) {
    return (
      <DetailPane stacked={actressStackOpen}>
        <DetailScrollBody>
          <EmptyState loading />
        </DetailScrollBody>
      </DetailPane>
    )
  }
  if (!video) {
    return (
      <DetailPane stacked={actressStackOpen}>
        <DetailScrollBody>
          <EmptyState
            icon={<SearchX {...UI_ICON} aria-hidden />}
            title={loadError ? '读取影片失败' : '未找到该影片'}
            description={loadError ?? '该影片可能已被删除或移动。'}
          >
            {loadError ? <Button onClick={() => void load()}>重试</Button> : null}
          </EmptyState>
        </DetailScrollBody>
      </DetailPane>
    )
  }

  const codeParts = splitVideoCode(video.code)
  const primaryResource = video.resources.find(resource => resource.is_primary)
  const canMoveResource = !video.personal && capabilities.editCatalog.allowed &&
    resourceMoveTargets(libraries ?? [], video.activeLibraryId).length > 0
  const hasPrimaryResource = Boolean(primaryResource && !primaryResource.is_missing && (primaryResource.part_number ?? 1) === 1)
  const primaryKindLabel = primaryResource && VIDEO_RESOURCE_KIND_LABELS[primaryResource.kind]
  const primaryName = primaryResource?.display_name?.trim() || (primaryResource?.kind === 'local'
    ? primaryResource.display_locator.split(/[\\/]/).pop()
    : null)
  const removeResourceTarget = removal?.resource
  const removalCopy = resourceRemovalCopy[removeResourceTarget?.strm_source_path ? 'strm'
    : removeResourceTarget?.kind === 'local' ? 'local' : 'link']
  const missingFileTitle = removal?.reason === 'playback-missing' ? '找不到视频文件，无法播放'
    : removal?.reason === 'reveal-missing' ? '找不到文件，无法定位' : undefined
  return (
    <DetailPane
      stacked={actressStackOpen}
      titleAccessory={video.id === videoId && (
        <VideoLibraryMembershipBadges
          activeLibraryId={video.activeLibraryId}
          libraries={video.libraries}
          onSelectLibrary={(libraryId) => navigate(mediaLibraryVideoDetailPath(libraryId, videoId))}
        />
      )}
    >
      <DetailScrollBody>
        <article className={styles.hero}>
          <div className={titleStyles.heading}>
            <div className={titleStyles.identity}>
              <h1 className={`${titleStyles.title} ${titleStyles.video}`}>
                {codeParts ? (
                  <>
                    <MetaLink
                      onClick={() =>
                        navigateToVideoListSurface(
                          navigate,
                          location,
                          { [LIST_PARAM.prefix]: codeParts.prefix },
                          { libraryId: video.activeLibraryId }
                        )
                      }
                      title={`筛选 ${codeParts.prefix} 系列`}
                    >
                      {codeParts.prefix}
                    </MetaLink>
                    <span className={styles.code}>{codeParts.suffix}</span>
                  </>
                ) : (
                  <span className={styles.code}>{video.code}</span>
                )}
                {video.title ? `  ${video.title}` : ''}
              </h1>
              {!video.personal && (video.scraped_status !== 1 || video.has_pending_scrape) ? (
                <div className={styles.titleBadges}>
                  {video.scraped_status !== 1 ? (
                    <ScrapeStatusBadge status={video.scraped_status}>
                      {getVideoScrapeStatusLabel(video.scraped_status)}
                    </ScrapeStatusBadge>
                  ) : null}
                  {video.has_pending_scrape ? (
                    <PendingScrapeBadge
                      onClick={() => navigate(pendingCenterPath({ type: 'scrape', videoId: video.id }))}
                    >
                      查看待确认候选
                    </PendingScrapeBadge>
                  ) : null}
                  {video.scraped_status === 0 ? (
                    <span className={styles.scrapeHint}>
                      可在
                      <MetaLink
                        className={styles.scrapeHintLink}
                        onClick={() => navigate(settingsPath('overview', 'status'))}
                      >
                        设置 · 概览
                      </MetaLink>
                      一键刮削全局目录中的未刮削影片。
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className={styles.heroBody}>
            <div
              className={`${styles.cover}${cover && coverPreviewEnabled ? ` ${styles.coverPreview}` : ''}`}
              role={cover && coverPreviewEnabled ? 'button' : undefined}
              aria-label={
                cover && coverPreviewEnabled ? `查看封面：${video.code}` : undefined
              }
              tabIndex={cover && coverPreviewEnabled ? 0 : undefined}
              title={cover && coverPreviewEnabled ? '查看封面' : undefined}
              onClick={() => {
                if (cover && coverPreviewEnabled) openCoverPreview()
              }}
              onKeyDown={onCoverKeyDown}
            >
              {cover ? (
                <img
                  src={cover}
                  alt={video.code}
                  className={tallCover ? styles.coverTall : undefined}
                  onLoad={onCoverLoad}
                />
              ) : (
                <CoverPlaceholder>{video.code || video.title}</CoverPlaceholder>
              )}
            </div>

            <div className={styles.info}>
              <VideoDetailRatings
                video={video}
                rating={displayedRating}
                onRatingChange={handleRating}
                onOpenError={() => toast.show('无法在浏览器中打开评分来源页', 'error')}
              />

              <VideoDetailPrimaryMeta video={video} />

              <DetailActionBar
                ariaLabel="影片操作"
                primary={{
                  label: hasPrimaryResource ? '播放' : primaryResource ? '默认首盘不可用' : '无可用资源',
                  icon: <Play {...UI_ICON} aria-hidden />,
                  hint: primaryResource && (
                    <>
                      {primaryName && <ProgressFile name={primaryName} showTitle={false} />}
                      {primaryName !== primaryKindLabel && (
                        <span className={primaryName ? styles.sourceKind : undefined}>{primaryKindLabel}</span>
                      )}
                    </>
                  ),
                  disabled: !hasPrimaryResource,
                  onClick: () => {
                    void handlePlay()
                  }
                }}
                actions={[
                  {
                    key: 'playlist',
                    icon: <ListPlus {...UI_ICON} />,
                    label: '加入清单',
                    onClick: () => setShowAddToPlaylist(true)
                  },
                  {
                    key: 'edit',
                    icon: <Pencil {...UI_ICON} />,
                    label: '编辑',
                    onClick: () => setShowEdit(true)
                  },
                  ...(video.personal ? [] : [{
                    key: 'agent-scrape',
                    icon: <Bot {...UI_ICON} />,
                    label: 'Agent 刮削',
                    onClick: () => agentMetadata.open(
                      { kind: 'video', id: videoId, label: video.code },
                      () => { void load({ silent: true }) }
                    )
                  },
                  {
                    key: 'scrape',
                    icon: <SearchCheck {...UI_ICON} />,
                    label: '修正匹配',
                    title: scraping ? '匹配中…' : '修正匹配',
                    busy: scraping,
                    disabled: scraping,
                    onClick: () => setShowScrapeFields(true)
                  }])
                ]}
                menuItems={[
                  {
                    key: 'correct-code',
                    hidden: video.personal,
                    label: '修正番号',
                    onClick: openCorrectImport
                  },
                  {
                    key: 'maintenance',
                    label: '维护信息',
                    onClick: () => setShowMaintenanceInfo(true)
                  },
                  {
                    key: 'merge-video',
                    hidden: video.personal,
                    label: '合并同番号影片',
                    onClick: () => {
                      void openMergeVideos()
                    }
                  },
                  {
                    key: 'mark-success',
                    label: '标记为刮削成功',
                    hidden: video.personal || video.scraped_status === 1,
                    onClick: () => {
                      void handleMarkScrapeSuccess()
                    }
                  },
                  { key: 'danger-separator', type: 'separator' },
                  {
                    key: 'clear-meta',
                    hidden: video.personal,
                    label: '清除元数据',
                    danger: true,
                    onClick: () => setConfirmClear(true)
                  },
                  {
                    key: 'delete-video',
                    label: '删除影片',
                    danger: true,
                    onClick: () => {
                      void openDeletePreview()
                    }
                  }
                ]}
              />
            </div>
          </div>
        </article>

      {video.actresses.length > 0 && (
        <DetailSection>
          <DetailSectionHead>
            <DetailSectionTitle>演员</DetailSectionTitle>
            <DetailSectionCount>{video.actresses.length} 位</DetailSectionCount>
          </DetailSectionHead>
          <div className={styles.actressRowAvatars}>
            {video.actresses.map((a) => {
              const avatar = assetUrl(a.avatar_path, 320)
              return (
                <button
                  key={a.id}
                  type="button"
                  className={styles.actressMini}
                  onClick={() =>
                    navigateToActressFromVideoDetail(navigate, location, videoId, a.id)
                  }
                >
                  <ActressAvatar src={avatar} name={a.main_name} gender={a.gender} className={styles.actressMiniAvatar} />
                  <ActressName name={a.main_name} gender={a.gender} className={styles.actressMiniName} />
                </button>
              )
            })}
          </div>
        </DetailSection>
      )}

      {video.summary && (
        <DetailSection>
          <DetailSectionHead>
            <DetailSectionTitle>{video.personal ? '简介' : '剧情简介'}</DetailSectionTitle>
          </DetailSectionHead>
          <div className={styles.summaryText}>{video.summary}</div>
        </DetailSection>
      )}

      <VideoTagPanel
        videoId={video.id}
        tags={video.tags}
        expectedVersions={expectedVideoVersion(video)}
        onFilterTag={(tag) =>
          navigateToVideoListSurface(
            navigate,
            location,
            { [LIST_PARAM.tags]: String(tag.id) },
            {
              libraryId: video.activeLibraryId,
              tagLabel: { id: tag.id, name: tag.name }
            }
          )
        }
        onChanged={() => {
          void load({ silent: true })
          invalidateVideos()
        }}
      />

      <PlaybackVersions
        key={`${video.activeLibraryId}-${video.id}`}
        video={video} libraryId={video.activeLibraryId}
        onPlay={id => { void handleOpenResource(id) }}
        onNext={id => { void playNext(video.id, video.activeLibraryId, id) }}
        onDefault={id => { void handleSetPrimaryResource(id) }}
        onChange={() => { void load({ silent: true }); invalidateVideos() }}
      />

      {session.catalogId && <VideoNotes key={`${session.catalogId}-${video.activeLibraryId}-${video.id}`}
        catalogId={session.catalogId} videoId={video.id} libraryId={video.activeLibraryId} />}

      <VideoDetailSecondaryMeta
        video={video}
        onNextResource={id => { void playNext(video.id, video.activeLibraryId, id) }}
        onBuiltinResource={(resourceId) => { void handleBuiltinResource(resourceId) }}
        onOpenResource={(resourceId, player) => {
          void handleOpenResource(resourceId, player)
        }}
        onRevealResource={capabilities.revealLocalFile.allowed ? handleRevealResource : undefined}
        onReadResourceLocator={readResourceLocator}
        onEditResource={(resource) => {
          void openResourceEditor(resource)
        }}
        onSplitResource={video.personal ? undefined : setSplitTarget}
        onMoveResource={canMoveResource ? openResourceMove : undefined}
        onRemoveResource={video.personal && video.resources.length === 1 ? undefined : openResourceRemoval}
        onAddResource={() => setShowResourceImport(true)}
      />

      {(video.links?.length ?? 0) > 0 && (
        <DetailSection>
          <DetailSectionHead>
            <DetailSectionTitle>相关链接</DetailSectionTitle>
          </DetailSectionHead>
          <RelatedLinksList links={video.links ?? []} selectable />
        </DetailSection>
      )}

      <VideoSampleGallery
        videoId={video.id}
        version={video}
        assets={video.assets}
        posterPath={video.poster_path}
        onChanged={() => {
          void load({ silent: true })
          invalidateVideos()
        }}
      />
      </DetailScrollBody>

      {coverPreviewOpen && cover && (
        <ImagePreviewLightbox
          items={[{ id: video.id, src: cover }]}
          index={0}
          onClose={closeCoverPreview}
          onIndexChange={() => {}}
          labels={{
            dialog: '查看影片封面',
            filmstrip: '影片封面',
            thumb: () => `封面：${video.code}`
          }}
        />
      )}

      {showCorrectImport && (
        <Modal
          title="修正导入"
          subtitle={video.code}
          layout="single-field"
          confirmText="保存"
          busy={correcting}
          onConfirm={() => {
            if (!correcting) void doCorrectImport()
          }}
          onCancel={() => {
            if (!correcting) setShowCorrectImport(false)
          }}
        >
          <p className={styles.operationHint}>
            修改该影片的番号（不修改磁盘文件名）。番号格式不限。
          </p>
          <TextInput
            className={styles.fullControl}
            value={correctCode}
            aria-invalid={Boolean(correctError)}
            aria-describedby={correctError ? 'correct-import-error' : undefined}
            onChange={(e) => {
              setCorrectCode(e.target.value)
              setCorrectError('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !correcting) void doCorrectImport()
            }}
            placeholder="输入番号"
            aria-label="番号"
            autoFocus
            disabled={correcting}
          />
          {correctError && <p id="correct-import-error" className={styles.inputError} role="alert">{correctError}</p>}
        </Modal>
      )}

      {confirmDiscardForCorrect && (
        <Modal
          title="丢弃待确认结果并修改番号"
          danger
          confirmText="丢弃并修改"
          busy={correcting}
          onConfirm={() => {
            if (!correcting) void doCorrectImport(true)
          }}
          onCancel={() => {
            if (!correcting) setConfirmDiscardForCorrect(false)
          }}
        >
          这部影片有尚未确认的刮削候选。修改番号会原子地丢弃这些候选和暂存图片；关闭此窗口不会产生任何修改。
        </Modal>
      )}

      {showScrapeFields && (
        <ScrapeFieldsModal
          title="修正匹配"
          hint="先确定站点与更新方式，再勾选要写入的字段。"
          options={VIDEO_SCRAPE_FIELD_OPTIONS}
          scrapers={scrapers}
          pluginDetails={pluginDetails}
          initialScraperName={scraperName}
          scraperTitle="刮削站点"
          initialSelected={ALL_VIDEO_SCRAPE_FIELDS}
          updateModeOptions={VIDEO_SCRAPE_UPDATE_MODE_OPTIONS}
          initialUpdateMode="fillEmpty"
          onCancel={() => setShowScrapeFields(false)}
          onConfirmVideo={(fields, site, _scope, mode, _missing, translation) => {
            handleRescrape(fields, site, mode as VideoScrapeUpdateMode | undefined, translation)
          }}
        />
      )}

      {pendingDirectorChoice && (
        <DirectorScrapeChoiceModal
          choice={pendingDirectorChoice.choice}
          busy={directorChoiceBusy}
          onCancel={closeDirectorChoice}
          onChoose={(directorId) => {
            void executeRescrape(
              pendingDirectorChoice.fields,
              pendingDirectorChoice.site,
              pendingDirectorChoice.mode,
              directorId,
              pendingDirectorChoice.translation
            )
          }}
        />
      )}

      {showEdit && (
        <EditMetadataModal
          video={video}
          onCancel={() => {
            setEditIdentityConflict(null)
            setShowEdit(false)
          }}
          onSave={handleEditSave}
        />
      )}

      {editIdentityConflict && (
        <Modal
          title="影片资料与已有记录重复"
          size="sm"
          hint="发行商、番号和发行日期与另一部影片完全相同，当前编辑尚未保存。"
          confirmText="丢弃编辑并进入合并"
          onCancel={() => setEditIdentityConflict(null)}
          onConfirm={() => {
            setEditIdentityConflict(null)
            setShowEdit(false)
            void openMergeVideos()
          }}
        >
          <p className="copyable-text">{editIdentityConflict}</p>
          <p>进入合并后，需要选择另一部同番号影片和要保留的记录。</p>
        </Modal>
      )}

      {showResourceImport && (
        <VideoResourceImportModal
          libraryId={video.activeLibraryId}
          personal={video.personal}
          fixedCode={video.personal ? video.title ?? '' : video.code}
          fixedVideoId={video.id}
          onCancel={() => setShowResourceImport(false)}
          onImported={() => {
            setShowResourceImport(false)
            toast.show('资源已添加', 'success')
            invalidateVideos()
            void load({ silent: true })
          }}
        />
      )}

      {moveResourceTarget ? (
        <VideoResourceMoveModal
          sourceLibraryId={moveResourceTarget.library_id}
          resource={moveResourceTarget}
          onCancel={() => closeResourceMove()}
          onMoved={resourceMoved}
        />
      ) : null}

      {mergeCandidates.length > 0 && (
        <Modal
          title="合并同番号影片"
          danger
          size="md"
          layout="picker"
          subtitle={video.code}
          actionHint={mergeRetainedId != null ? `将保留影片 #${mergeRetainedId}` : '请选择要保留的影片'}
          confirmText="合并"
          confirmDisabled={mergeTargetId == null || mergeRetainedId == null || mergeBusy}
          busy={mergeBusy}
          onConfirm={() => void doMergeVideos()}
          onCancel={() => {
            if (!mergeBusy) setMergeCandidates([])
          }}
        >
          <div className={styles.mergeForm}>
            <label>
              <span>合并对象</span>
              <SelectControl
                className={styles.fullControl}
                value={mergeTargetId ?? ''}
                disabled={mergeBusy}
                onChange={(event) => {
                  setMergeTargetId(event.target.value ? Number(event.target.value) : null)
                  setMergeRetainedId(null)
                }}
              >
                <option value="">请选择同番号影片</option>
                {mergeCandidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    ID {candidate.id} · {candidate.code}{candidate.title ? ` · ${candidate.title}` : ''}
                  </option>
                ))}
              </SelectControl>
            </label>
            {mergeTargetId != null ? (
              <VideoMergeChoice
                currentId={video.id}
                otherId={mergeTargetId}
                retainedId={mergeRetainedId}
                busy={mergeBusy}
                onSelect={setMergeRetainedId}
              />
            ) : null}
            <p className={styles.operationHint}>优先保留所选影片的单值资料和主资源。合并成功后，另一条影片记录将删除。</p>
          </div>
        </Modal>
      )}

      {splitTarget && (
        <Modal
          title="拆分影片资源"
          size="sm"
          confirmText="拆分"
          busy={splitBusy}
          onConfirm={() => void doSplitResource()}
          onCancel={() => {
            if (!splitBusy) setSplitTarget(null)
          }}
        >
          这条非主资源将移动到一部新的身份待定影片，并成为新影片的主资源。不会复制元数据，也不会移动或重命名本地文件。
          <div className={styles.operationPath}>{splitTarget.display_name || splitTarget.display_locator}</div>
        </Modal>
      )}

      {editResourceTarget && editResourceTarget.kind !== 'local' && (
        <VideoResourceImportModal
          libraryId={video.activeLibraryId}
          personal={video.personal}
          fixedCode={video.personal ? video.title ?? '' : video.code}
          resource={editResourceTarget}
          onCancel={() => closeResourceEditor()}
          onUpdated={resourceUpdated}
        />
      )}

      {editResourceTarget?.kind === 'local' && (
        <Modal
          title="编辑资源名称"
          size="sm"
          layout="short-form"
          key={editResourceTarget.id}
          subtitle="仅修改媒体库中的显示名称，不会重命名本地文件。"
          confirmText="保存"
          busy={savingResource}
          onConfirm={saveLocalResourceLabel}
          onCancel={() => closeResourceEditor()}
        >
          <AppFormField label="资源名称" hint="留空并保存即可恢复显示原文件名。">
            <TextInput
              className={styles.fullControl}
              value={localResourceLabel}
              disabled={savingResource}
              onChange={(event) => setLocalResourceLabel(event.target.value)}
              placeholder={editResourceTarget.locator.split(/[\\/]/).pop()}
              autoFocus
            />
          </AppFormField>
          <div className={styles.operationPath}>{editResourceTarget.locator}</div>
        </Modal>
      )}

      {showAddToPlaylist && (
        <AddToPlaylistModal
          libraryId={video.activeLibraryId}
          videoId={videoId}
          videoCode={video.code || video.title || ''}
          onCancel={() => setShowAddToPlaylist(false)}
        />
      )}

      {showMaintenanceInfo && (
        <Modal
          title="维护信息"
          size="sm"
          hideActions
          onCancel={() => setShowMaintenanceInfo(false)}
        >
          <VideoMaintenanceInfo video={video} />
        </Modal>
      )}

      {confirmClear && (
        <Modal
          title="清除元数据"
          size="sm"
          danger
          confirmText="清除元数据"
          onConfirm={doClearMeta}
          onCancel={() => setConfirmClear(false)}
        >
          <p>将清除「{video.code}」的刮削资料，包括标题、简介、封面、演员、标签和外部评分，并恢复为「未刮削」。</p>
          <p>保留影片资源、自定义评分和相关链接。</p>
        </Modal>
      )}



      {confirmDelete && (
        <Modal
          title="删除影片"
          size="lg"
          layout="picker"
          danger
          busy={deletingVideo}
          confirmText="永久删除"
          confirmDisabled={deletePreviewLoading || !deletePreview}
          onConfirm={() => {
            void doDelete()
          }}
          onCancel={() => {
            if (!deletingVideo) closeDeletePreview()
          }}
        >
          {deletePreviewLoading && !deletePreview ? <p>正在读取完整影响范围…</p> : null}
          <NoteDeletionChoice count={deletePreview?.noteCount} value={deletion.noteAction}
            onChange={deletion.setNoteAction} disabled={deletingVideo} />
          {deletePreview ? <VideoDeleteImpact impact={deletePreview} /> : null}
        </Modal>
      )}

      {removeResourceTarget && (
        <Modal
          title={missingFileTitle ?? removalCopy.title}
          hint={missingFileTitle
            ? '文件可能已移动或改名，磁盘或网络共享也可能暂时离线。可先点「取消」，检查下方路径和连接后重试。'
            : undefined}
          danger
          size="md"
          busy={removingResource}
          confirmText={removalCopy.action}
          confirmDisabled={!removal?.notes}
          onConfirm={() => void doRemoveResource()}
          onCancel={() => {
            if (!removingResource) closeResourceRemoval()
          }}
          actions={
            video.resources.length === 1 ? (
              <>
                <Button
                  type="button"
                  disabled={removingResource}
                  onClick={() => closeResourceRemoval()}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  busy={removingResource}
                  disabled={removingResource || !removal?.notes}
                  onClick={() => void doRemoveResource('retain-video')}
                >
                  {removalCopy.action}
                </Button>
                <Button
                  type="button"
                  disabled={removingResource}
                  onClick={() => {
                    closeResourceRemoval()
                    void openDeletePreview()
                  }}
                >
                  查看删除范围
                </Button>
              </>
            ) : undefined
          }
        >
          <p className={styles.operationPath}>
            {removeResourceTarget.strm_source_path ?? (removeResourceTarget.kind === 'local'
              ? removeResourceTarget.display_locator : removeResourceTarget.display_name || '链接资源')}
          </p>
          <p>{removalCopy.impact}</p>
          {!removal?.notes && <p role="status">{removal?.error || '正在读取受影响的笔记…'}</p>}
          <NoteDeletionChoice count={removal?.notes?.count} value={removalAction} onChange={setRemovalAction} disabled={removingResource} />
          {video.resources.length === 1 && (
            <p>
              这是本片在当前媒体库中的最后一个资源。如要从所有媒体库永久删除整部影片，先选择「查看删除范围」，再确认删除。
              {video.has_pending_scrape ? '确认后也会删除待确认的刮削候选和暂存图片。' : ''}
            </p>
          )}
        </Modal>
      )}

      {actressStackOpen && (
        <DetailPaneOverlay>
          <Outlet />
        </DetailPaneOverlay>
      )}
    </DetailPane>
  )
}
