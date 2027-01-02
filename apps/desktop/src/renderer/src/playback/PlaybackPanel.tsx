import { noteTimes } from '@shared/videoNoteTime'
import { NextFilmButton, QueueButton, useWaitingDock, WaitingBar } from './WaitingBar'
import { SkipBack, SkipForward } from 'lucide-react'
import { useFilmQueue } from '../filmQueue/useFilmQueue'
import FilmQueuePanel from '../filmQueue/FilmQueuePanel'
import { FilmFeedback, QueueProgress } from '../filmQueue/FilmFeedback'
import { useFilmCommand } from '../filmQueue/useFilmCommand'
import ClipQueuePanel from './ClipQueuePanel'
import ClipControls, { SkippedClips } from './ClipControls'
import { holdClipFrame, releaseOnPlayback } from './clipTransition'
import type { VideoResourceDetail } from '@shared/videoTypes'
import { usePlaybackNotes } from './usePlaybackNotes'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AudioLines, Camera, ChevronLeft, ExternalLink, FileVideo, Gauge, Globe, Layers, Maximize, Minimize,
  Bookmark, PanelTop, Pause, Play, RotateCcw, RotateCw, SlidersHorizontal, Volume2, VolumeX, X
} from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { RowActionMenu } from '../components/RowActionMenu'
import { CurrentFrameCover } from '../components/VideoCoverPicker'
import { useTheme } from '../components/ThemeProvider'
import PlaybackDiscMenu from './PlaybackDiscMenu'
import SeekPreview, { SeekPreviewProvider } from './SeekPreview'
import { canPickCover, canPlayBuiltinResource, initialVrView, playbackDiscs, type PlaybackControl, type VrView } from '@shared/desktop/playback'
import { discSeekOffset } from '@shared/playbackDiscs'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import SelectControl from '../components/SelectControl'
import { ControlSurfaceContext } from '../components/ControlSurfaceContext'
import { clipTimes, playbackTime } from './playbackTime'
import { useToast } from '../components/Toast'
import { InteractionLayerOwner, useInteractionLayer } from '../interaction/useInteractionLayer'
import { interactionLayers } from '../interaction/interactionLayers'
import { useOverlayHistory } from '../interaction/OverlayHistoryContext'
import type { OverlayTraversalResult } from '../interaction/overlayHistory'
import { createPlaybackHistory, type PlaybackSidePanel, type PlaybackViewState } from './playbackHistory'
import { usePlaybackPointerGestures } from './usePlaybackPointerGestures'
import { useVrView } from './useVrView'
import { playbackTrackLabel } from './playbackTrackLabel'
import { UI_ICON_MD } from '../components/iconDefaults'
import PlaybackSettingsSection from './PlaybackSettingsSection'
import PlaybackInfo from './PlaybackInfo'
import settingsStyles from './PlaybackSettings.module.css'
import styles from './PlaybackPanel.module.css'
import AiSubtitleSettings from './AiSubtitleSettings'
import SubtitleTrackSettings from './SubtitleTrackSettings'
import AiSubtitleToggle from './AiSubtitleToggle'
import { useAiSubtitles } from './useAiSubtitles'
import { settingsPath } from '../settings/settingsRoutes'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { mediaLibraryVideoDetailPath, parseMediaLibraryRoute } from '../listView/mediaLibraryRoutes'

let viewportSequence = 0

export default function PlaybackPanel(): JSX.Element | null {
  const navigate = useNavigate()
  const location = useLocation()
  function viewFilm({ videoId, libraryId }: { videoId: number; libraryId?: number | null }) {
    const library = parseMediaLibraryRoute(location.pathname)
    if (libraryId && library && library.libraryId !== libraryId) {
      navigate(mediaLibraryVideoDetailPath(libraryId, videoId))
      return
    }
    navigateToVideoDetail(navigate, location, videoId, { libraryId: libraryId ?? undefined })
  }
  const [view, setView] = useState<PlaybackViewState>()
  const state = view?.snapshot ?? null
  const films = useFilmQueue()
  const waiting = useWaitingDock(films, !!view && !state)
  const filmCommand = useFilmCommand()
  const queue = !state?.clip && films?.total ? films : null
  const [queueOpen, setQueueOpen] = useState(false)
  const clipQueue = state?.clip?.mode === 'queue' ? state.clip : undefined
  const queueKind = clipQueue ? 'clips' : queue && !queue.offline ? 'films' : null
  useEffect(() => { setQueueOpen(false) }, [queueKind, films?.catalogId])
  const aiSubtitles = useAiSubtitles(state?.sessionId ?? null, state?.previousDiscSessionId)
  const [seekDraft, setSeekDraft] = useState<number | null>(null)
  const seekDraftRef = useRef<number | null>(null)
  const seekRange = useRef<HTMLInputElement>(null)
  const pendingSeekRef = useRef<{ sessionId: string; seconds: number } | null>(null)
  const [remaining, setRemaining] = useState(false)
  const [panel, setPanel] = useState<PlaybackSidePanel>(null)
  const options = panel === 'settings'
  const [optionTab, setOptionTab] = useState<'playback' | 'subtitle' | 'info'>('playback')
  const settingsId = useId()
  const notesId = useId()
  const selectionId = useId()
  const [chromeVisible, setChromeVisible] = useState(true)
  const [htmlControlsFocused, setControlsFocused] = useState(false)
  const controlsFocused = htmlControlsFocused
  const [hoveredChrome, setHoveredChrome] = useState<'header' | 'controls' | null>(null)
  const [childLayerActive, setChildLayerActive] = useState(false)
  const keyboardChrome = useRef(false)
  const [adjusting, setAdjusting] = useState(false)
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null)
  const pendingVolume = useRef<{ sessionId: string; value: number } | null>(null)
  const [recoverySession, setRecoverySession] = useState<string | null>(null)
  const recoveryRef = useRef<string | null>(null)
  const [captureSession, setCaptureSession] = useState<string | null>(null)
  const { privacyMode } = useTheme()
  const hideCover = privacyMode.privacyModeEnabled && privacyMode.privacyModeScopes.includes('mediaEditors')
  useEffect(() => {
    if (hideCover || state?.presentation === 'docked' || state?.sessionId !== captureSession) setCaptureSession(null)
  }, [captureSession, hideCover, state?.presentation, state?.sessionId])
  const [sources, setSources] = useState<{ coverResource?: number; resources?: VideoResourceDetail[]; discs?: ReturnType<typeof playbackDiscs>; sessionId: string; items: Array<{ id: number; label: string }>; error: string | null } | null>(null)
  const [sourceRefresh, setSourceRefresh] = useState(0)
  const [videoTitle, setVideoTitle] = useState<{ sessionId: string; label: string } | null>(null)
  const [chromeActivity, setChromeActivity] = useState(0)
  const revealChrome = useCallback(() => { setChromeVisible(true); setChromeActivity(value => value + 1) }, [])
  const stateRef = useRef(state)
  stateRef.current = state
  const root = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLButtonElement>(null)
  const settingsToggle = useRef<HTMLButtonElement>(null)
  const notesToggle = useRef<HTMLButtonElement>(null)
  const previousPanel = useRef(panel)
  const { cancel: cancelVideoClick, onMouseDown: videoMouseDown, click: videoClick } = usePlaybackPointerGestures(state)
  const header = useRef<HTMLElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const history = useOverlayHistory()
  const send = useRef((id: string, command: PlaybackControl): void => { void api.playback.control(id, command).catch(error => toast.show((error as Error).message, 'error')) })
  send.current = (id, command) => {
    cancelVideoClick()
    void api.playback.control(id, command).catch(error => toast.show((error as Error).message, 'error'))
  }
  const viewingHistory = useRef<ReturnType<typeof createPlaybackHistory>>()
  if (!viewingHistory.current) {
    viewingHistory.current = createPlaybackHistory(history, (id, command) => send.current(id, command), (value) => {
      setPanel(value)
      if (value === 'settings') setSourceRefresh((revision) => revision + 1)
    })
  }
  const presentationHistory = viewingHistory.current
  const control = useCallback((command: PlaybackControl): void => {
    const id = stateRef.current?.sessionId
    if (id) void api.playback.control(id, command).catch(error => toast.show((error as Error).message, 'error'))
  }, [toast])
  const changeVolume = useCallback((sessionId: string, value: number): void => {
    const pending = { sessionId, value }
    pendingVolume.current = pending; setVolumeDraft(value)
    void api.playback.control(sessionId, { kind: 'volume', value }).catch(error => {
      if (pendingVolume.current !== pending) return
      pendingVolume.current = null; setVolumeDraft(null); toast.show((error as Error).message, 'error')
    })
  }, [toast])
  const transport = (command: Extract<PlaybackControl, { kind: 'clip' | 'pause' | 'restart' | 'resume' | 'stop' | 'presentation' | 'disc' | 'autoAdvance' }>): void => {
    cancelVideoClick()
    control(command)
  }
  const openSubtitleSettings = async (sessionId: string, tab: 'usage' | 'local' | 'player' = 'usage'): Promise<void> => {
    // Docking unmounts the subtitle controls before IPC can acknowledge it.
    // Keep navigation in the stable panel and reject acknowledgements for old sessions.
    cancelVideoClick()
    await api.playback.control(sessionId, { kind: 'presentation', value: 'docked' })
    if (stateRef.current?.sessionId !== sessionId) return
    presentationHistory.closeForNavigation()
    // Overlay history.go is asynchronous and would otherwise undo the settings route.
    const result = await new Promise<OverlayTraversalResult>(resolve => { history.afterTraversal(resolve) })
    if (result === 'failed') { toast.show('观看窗口收起失败，请重试跳转', 'error'); return }
    if (result !== 'completed') return
    if (stateRef.current?.sessionId !== sessionId) return
    navigate(tab === 'player'
      ? { pathname: settingsPath('storage', 'player'), hash: '#online-subtitles' }
      : { pathname: settingsPath('models', tab), hash: tab === 'usage' ? '#ai-subtitles' : '' })
  }
  const availableSources = sources?.sessionId === state?.sessionId ? sources : null
  const notes = usePlaybackNotes(state, {
    open: panel === 'notes', blocked: options || queueOpen, pendingSeek: seekDraft != null,
    setOpen: open => presentationHistory.setPanel(open ? 'notes' : null)
  }, availableSources?.discs?.find(disc => disc.id === state?.target.resourceId)?.partNumber, availableSources?.resources)
  const sidePanelOpen = options || !!notes.panel
  const panelOpen = sidePanelOpen || queueOpen
  const { enabled: vrEnabled, reset: resetVrView, handlers: vrHandlers, suppressClick: suppressVrClick } =
    useVrView(state, sidePanelOpen, cancelVideoClick, control)
  const togglePanel = (value: NonNullable<PlaybackSidePanel>) => {
    setQueueOpen(false)
    presentationHistory.setPanel(panel === value ? null : value)
  }
  const canStep = !!queue && queue.total > 1
  const canGoBack = canStep && (queue.repeat === 'all' || queue.index > 0)
  const canGoForward = canStep && (queue.repeat === 'all' || queue.index < queue.total - 1)
  const toggleQueue = useCallback(() => {
    cancelVideoClick()
    presentationHistory.setPanel(null)
    setQueueOpen(open => !open)
    revealChrome()
  }, [cancelVideoClick, presentationHistory, revealChrome])
  useEffect(() => {
    if (!queueOpen) return
    const dismiss = (event: MouseEvent) => {
      const target = event.target
      if (typeof Element !== 'undefined' && target instanceof Element) {
        if (target.closest('[data-queue-panel],[data-queue-toggle],[data-modal-id],[data-queue-video]')) return
        // Floating menus are portaled beside the player. Let their owner finish the action.
        if (!root.current?.contains(target) && target.closest('[data-playback-overlay-surface]')) return
      }
      setQueueOpen(false)
    }
    window.addEventListener('click', dismiss, true)
    return () => window.removeEventListener('click', dismiss, true)
  }, [queueOpen])
  const stepFilm = useCallback((action: 'previous' | 'next') => {
    cancelVideoClick()
    void filmCommand({ action })
    revealChrome()
  }, [cancelVideoClick, filmCommand, revealChrome])
  const layer = useInteractionLayer({
    enabled: Boolean(state && state.presentation !== 'docked'), rootRef: root, modal: true, restoring: view?.activation?.restoring ?? true,
    restorationKey: history, activationKey: view?.activation?.key,
    onDismiss: () => {
      if (queueOpen) setQueueOpen(false)
      else if (stateRef.current?.phase === 'error') transport({ kind: 'stop' })
      else if (!options && notes.dismiss()) return
      else if (sidePanelOpen) presentationHistory.setPanel(null)
      else transport({ kind: 'presentation', value: stateRef.current?.presentation === 'fullscreen' ? 'expanded' : 'docked' })
    }
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const key = event.key
      const seek = key === 'ArrowLeft' || key === 'ArrowRight'
      const volumeKey = key === 'ArrowUp' || key === 'ArrowDown'
      const letter = key.toLowerCase()
      const resetView = letter === 'r' && vrEnabled && !event.repeat && !event.shiftKey
      const noteShortcut = ['n', 'i', 'o'].includes(letter) && !event.repeat && !event.shiftKey
      const queueShortcut = (queue && !queue.offline || clipQueue && !event.shiftKey) && !notes.composing && !event.repeat && (letter === 'p' || letter === 'n' && event.shiftKey)
      if (!queueShortcut && !noteShortcut && !seek && !volumeKey && key !== ' ' && letter !== 'm' && letter !== 'f' && !resetView) return
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey
        || !document.hasFocus() || event.repeat && (key === ' ' || letter === 'm' || letter === 'f')) return
      const current = stateRef.current
      const panelKey = queueShortcut && !event.shiftKey
      if (!current && !queueShortcut || current?.phase === 'error' && !queueShortcut) return
      const target = event.target
      const insidePlayer = typeof Node !== 'undefined' && target instanceof Node && Boolean(root.current?.contains(target))
      const page = target === window || target === document || target === document.body || target === document.documentElement
      if (!current || current.presentation === 'docked') {
        if ((!panelKey && !insidePlayer) || interactionLayers.hasModal()) return
      } else if (!layer.isTop() || (!panelKey && !insidePlayer && !page)) return
      const focusedPlayerSlider = (seek || volumeKey) && typeof Element !== 'undefined' && target instanceof Element && (
        target.matches('input[type="range"][aria-label="音量"]')
        || volumeKey && target.matches('input[type="range"][aria-label="播放进度"]'))
      if (typeof Element !== 'undefined' && target instanceof Element) {
        const allowsSeek = seek && target.closest('[data-playback-seek-shortcuts]')
        const noteControl = noteShortcut && (target.matches('[data-note-actions] input[role="switch"]')
          || (target === seekRange.current || target.id === selectionId) && (letter === 'i' || letter === 'o'))
        if (!focusedPlayerSlider && !allowsSeek && !noteControl && target.closest('input,select,textarea,[contenteditable]:not([contenteditable="false"]),[role="combobox"],[role="listbox"],[role="slider"],[aria-haspopup="listbox"]')) return
        if (key === ' ' && target.closest('button,[role="button"],a[href],summary')) return
      }
      if (queueShortcut) {
        if (!event.shiftKey) toggleQueue()
        else if (letter === 'p' ? canGoBack : canGoForward) stepFilm(letter === 'p' ? 'previous' : 'next')
        else return
        event.preventDefault()
        return
      }
      if (!current) return
      if (noteShortcut) {
        if (notes.shortcut(letter)) { event.preventDefault(); revealChrome() }
        return
      }
      if (seek && (current.phase === 'opening' || current.resumePosition != null || !current.seekable)) {
        if (focusedPlayerSlider) event.preventDefault()
        return
      }
      if (key === ' ' && (current.phase === 'opening' || current.resumePosition != null)) return
      if (letter === 'f' && current.resumePosition != null) return
      event.preventDefault()
      if (current.presentation === 'fullscreen') revealChrome()
      if (resetView) resetVrView()
      else if (seek) control({ kind: 'seek', relative: true, seconds: (key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 30 : 5) })
      else if (volumeKey) {
        const from = pendingVolume.current?.sessionId === current.sessionId ? pendingVolume.current.value : current.volume
        const value = Math.max(0, Math.min(100, from + (key === 'ArrowUp' ? 5 : -5)))
        if (value !== from) changeVolume(current.sessionId, value)
      } else if (key === ' ') {
        cancelVideoClick()
        control(current.phase === 'ended' ? { kind: 'restart' } : { kind: 'pause', paused: !current.paused })
      } else if (letter === 'm') control({ kind: 'mute', muted: !current.muted })
      else {
        cancelVideoClick()
        control({ kind: 'presentation', value: current.presentation === 'fullscreen' ? 'expanded' : 'fullscreen' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cancelVideoClick, changeVolume, control, layer, revealChrome, vrEnabled, resetVrView, notes, queue,
    canGoBack, canGoForward, stepFilm, toggleQueue, clipQueue, selectionId])
  const locatePointer = useCallback((y: number): void => {
    const bounds = root.current?.getBoundingClientRect()
    const top = bounds?.top ?? 0, height = bounds?.height ?? window.innerHeight
    const headerHeight = header.current?.getBoundingClientRect().height || 64
    const toolbarHeight = toolbar.current?.getBoundingClientRect().height || 96
    setHoveredChrome(y < top || y >= top + height ? null : y < top + headerHeight ? 'header'
      : y >= top + height - toolbarHeight ? 'controls' : null)
    setChildLayerActive(!layer.isTop() && interactionLayers.isActiveModal(layer.id))
  }, [layer])
  useEffect(() => {
    if (!api.playback) return
    const disconnect = presentationHistory.connect(api.playback, setView)
    return () => { stateRef.current = null; disconnect() }
  }, [presentationHistory])
  useEffect(() => {
    seekDraftRef.current = null; pendingSeekRef.current = null; setSeekDraft(null)
    pendingVolume.current = null; setVolumeDraft(null); setAdjusting(false); setChromeVisible(state?.presentation !== 'fullscreen'); setHoveredChrome(null)
  }, [state?.sessionId, state?.presentation])
  useEffect(() => {
    const pending = pendingVolume.current
    if (pending && state && (state.phase === 'error' || Math.abs(state.volume - pending.value) < 0.5)) {
      pendingVolume.current = null; setVolumeDraft(null)
    }
  }, [state])
  useEffect(() => {
    const pending = pendingSeekRef.current
    if (!pending || !state || state.sessionId !== pending.sessionId) return
    // IPC completion only accepts the command. Keep its thumb until the native
    // clock confirms the seek, rather than redisplaying the pre-seek snapshot.
    if (state.phase === 'error' || !state.seeking && state.position != null && Math.abs(state.position - pending.seconds) < 2) {
      pendingSeekRef.current = null
      if (seekDraftRef.current == null) setSeekDraft(null)
    }
  }, [state])
  useEffect(() => { setRecoverySession(null); recoveryRef.current = null }, [state?.sessionId])
  const sessionId = state?.sessionId
  const libraryId = state?.target.libraryId
  const videoId = state?.target.videoId
  const resourceId = state?.target.resourceId
  const source = state?.source
  const presentation = state?.presentation
  useEffect(() => {
    if (!sessionId || libraryId == null || videoId == null || resourceId == null) {
      setSources(null)
      return
    }
    let disposed = false
    void api.videos.get({ kind: 'library', libraryId }, videoId).then(detail => {
      if (disposed) return
      if (!detail || detail.activeLibraryId !== libraryId) throw new Error('Video no longer belongs to this library')
      const code = detail.code?.trim()
      const title = detail.title?.trim()
      setVideoTitle({ sessionId, label: [code, title !== code ? title : null].filter(Boolean).join(' ') })
      const items = detail.resources.filter(resource => resource.library_id === libraryId && resource.video_id === videoId
        && canPlayBuiltinResource(resource))
        .map(resource => ({ id: resource.id, label: resource.display_name?.trim()
          || (resource.kind === 'local' ? resource.display_locator.split(/[\\/]/).pop() : resource.display_locator) || '当前资源' }))
      const coverResource = detail.personal && !detail.has_pending_scrape
        ? detail.resources.find(row => row.id === resourceId && canPickCover(row))?.id : undefined
      setSources({ sessionId, items, error: null, coverResource, resources: detail.resources, discs: playbackDiscs(detail.resources, { libraryId, videoId, resourceId }) })
    }).catch(() => {
      if (!disposed) setSources({ sessionId, items: [], error: '无法读取播放来源，请关闭再打开播放选项重试。' })
    })
    return () => { disposed = true }
  }, [sessionId, libraryId, videoId, resourceId, source, sourceRefresh])
  const sharedTextureSurface = state?.phase === 'error' ? undefined : state?.sharedTextureSurface
  const clipQueueId = state?.clip?.queueId
  const clipFrame = useRef<HTMLCanvasElement>(null)
  const videoElement = useRef<HTMLVideoElement>(null)
  // Capture once before the old receiver detaches its stream. The canvas belongs
  // to this queue only and never participates in normal frame delivery.
  useLayoutEffect(() => {
    const frame = clipFrame.current, element = videoElement.current
    if (!frame || !element || !sharedTextureSurface || !clipQueueId) return
    const clear = releaseOnPlayback(frame, element)
    return () => {
      clear?.()
      const next = stateRef.current
      if (next?.clip?.queueId === clipQueueId && next.sharedTextureSurface && next.sessionId !== sessionId)
        holdClipFrame(frame, element)
    }
  }, [clipQueueId, sessionId, sharedTextureSurface])
  useLayoutEffect(() => {
    if (!sharedTextureSurface) return
    return api.playback.bindSharedTextureSurface(sharedTextureSurface)
  }, [sharedTextureSurface])
  const presentationRevision = state?.presentationRevision
  const rendererFullscreen = presentation === 'fullscreen'
  useEffect(() => {
    if (!rendererFullscreen) { setChildLayerActive(false); return }
    const sync = (): void => setChildLayerActive(!layer.isTop() && interactionLayers.isActiveModal(layer.id))
    const timer = window.setInterval(sync, 100)
    return () => window.clearInterval(timer)
  }, [rendererFullscreen, layer])
  useEffect(() => {
    const blur = (): void => setControlsFocused(false)
    window.addEventListener('blur', blur)
    return () => window.removeEventListener('blur', blur)
  }, [])
  useEffect(() => {
    if (!rendererFullscreen) { setChromeVisible(true); return }
    if (panelOpen || adjusting || controlsFocused) return
    const hide = (): void => {
      // Portaled quick menus keep their anchor visible even while focus remains
      // on the mouse-clicked trigger. Retry after the child layer is dismissed.
      if (!layer.isTop()) { timer = window.setTimeout(hide, 3000); return }
      setChromeVisible(false)
    }
    let timer = window.setTimeout(hide, 3000)
    return () => window.clearTimeout(timer)
  }, [rendererFullscreen, panelOpen, adjusting, controlsFocused, chromeActivity, layer])
  const previousPresentation = useRef(presentation)
  useLayoutEffect(() => {
    const previous = previousPresentation.current
    previousPresentation.current = presentation
    if (previous === 'fullscreen' && presentation === 'expanded' && layer.isTop()) video.current?.focus()
  }, [presentation, layer])
  useLayoutEffect(() => {
    const previous = previousPanel.current
    previousPanel.current = panel
    const toggle = previous === 'settings' ? settingsToggle : notesToggle
    if (previous && !panel && state?.presentation !== 'docked' && state?.phase !== 'error'
      && (!document.activeElement || document.activeElement === document.body || document.activeElement === toggle.current)) {
      video.current?.focus({ preventScroll: true })
    }
  }, [panel, state?.presentation, state?.phase])
  useLayoutEffect(() => {
    if (!sessionId || !presentation || presentationRevision == null) return
    let last = ''
    let disposed = false
    const report = (): void => {
      const current = stateRef.current
      const element = video.current
      if (!current || current.sessionId !== sessionId || !element || disposed) return
      const bounds = element.getBoundingClientRect()
      const visible = current.phase !== 'error' && bounds.width > 0 && bounds.height > 0
        && document.visibilityState !== 'hidden'
      const rect = { x: Math.max(0, bounds.x), y: Math.max(0, bounds.y), width: bounds.width, height: bounds.height }
      const key = JSON.stringify([rect, visible, window.devicePixelRatio])
      if (key === last) return
      last = key
      void api.playback.viewport({ sessionId, sequence: ++viewportSequence, presentation, presentationRevision, rect, visible }).catch(() => { /* Old session geometry is disposable. */ })
    }
    report()
    const observer = new ResizeObserver(report)
    if (video.current) observer.observe(video.current)
    // Also follows portal/modal ownership, visual occluders and full-screen transitions.
    const timer = window.setInterval(report, 100)
    window.addEventListener('resize', report)
    return () => { disposed = true; observer.disconnect(); window.clearInterval(timer); window.removeEventListener('resize', report) }
  }, [sessionId, presentation, presentationRevision, layer])
  const progress = films?.build && <QueueProgress build={films.build} />
  const dockQueue = queueOpen && queue && (!state || state.presentation === 'docked') &&
    <FilmQueuePanel key={queue.catalogId} state={queue} phase={state?.phase} docked fullscreen={false}
      close={() => setQueueOpen(false)} showDetail={row => {
        setQueueOpen(false)
        viewFilm(row)
      }} />
  if (!state) return waiting.queue ? <InteractionLayerOwner.Provider value={layer.owner}>
    <ControlSurfaceContext.Provider value={undefined}>
      <div ref={root} className={styles.root} role="region" aria-label="内置播放器" data-presentation="docked"
        data-dock-motion={waiting.leaving ? 'leave' : waiting.entering ? 'enter' : undefined}
        onAnimationEnd={event => { if (event.target === event.currentTarget) waiting.finish() }}
        {...(waiting.leaving ? { inert: '', 'aria-hidden': true } : {})}>
        {progress}
        <WaitingBar key={JSON.stringify([waiting.queue.serverId, waiting.queue.catalogId])} queue={waiting.queue} open={queueOpen} toggle={toggleQueue} />
        {dockQueue}
      </div>
    </ControlSurfaceContext.Provider>
  </InteractionLayerOwner.Provider> : progress ?? null
  const docked = state.presentation === 'docked'
  const vrView = state.vrView ?? initialVrView('flat')
  const fullscreen = state.presentation === 'fullscreen'
  const headerShown = !rendererFullscreen || chromeVisible || hoveredChrome === 'header' || panelOpen
  const chromeShown = !!notes.pendingStart || !!notes.handles || !!state.clip?.ended || state.resumePosition != null || Boolean(state.discNotice) || !rendererFullscreen || chromeVisible || hoveredChrome === 'controls' || panelOpen || adjusting || controlsFocused || childLayerActive
  const disabled = state.phase === 'opening' || state.phase === 'error'
  const waitingResume = state.resumePosition != null
  const seekDisabled = disabled || waitingResume || !state.seekable
  const commitSeek = (): void => {
    const seconds = seekDraftRef.current
    seekDraftRef.current = null
    if (seconds == null) return
    const pending = { sessionId: state.sessionId, seconds }
    pendingSeekRef.current = pending
    void api.playback.control(pending.sessionId, { kind: 'seek', seconds }).catch(error => {
      if (pendingSeekRef.current !== pending) return
      pendingSeekRef.current = null
      if (seekDraftRef.current == null) setSeekDraft(null)
      toast.show((error as Error).message, 'error')
    })
  }
  const sourceLabel = { local: '本机文件', remote: '远程原文件', strm: 'STRM 视频流', direct: '视频直链' }[state.source]
  const currentSource = availableSources?.items.find(item => item.id === state.target.resourceId)
  const canSwitchSource = availableSources?.items.some(item => item.id !== state.target.resourceId) ?? false
  const audioTracks = state.tracks.filter(track => track.type === 'audio')
  const selectedAudio = audioTracks.find(track => track.selected)
  const trackSelect = (type: 'audio' | 'sub'): JSX.Element => <SelectControl aria-label={type === 'audio' ? '音轨' : '字幕'}
    title={type === 'audio' && selectedAudio ? playbackTrackLabel(selectedAudio) : undefined}
    displayLabel={type === 'audio' && !audioTracks.length ? '暂无音轨' : undefined}
    disabled={disabled || (type === 'audio' && !audioTracks.length)}
    value={state.tracks.find(track => track.type === type && track.selected)?.id ?? 'no'}
    onChange={event => control({ kind: 'track', type, id: event.target.value === 'no' ? null : Number(event.target.value) })}>
    <option value="no">{type === 'audio' ? '关闭音轨' : '关闭字幕'}</option>
    {state.tracks.filter(track => track.type === type).map(track => <option key={track.id} value={track.id}>{playbackTrackLabel(track)}</option>)}
  </SelectControl>
  const speedSelect = (quick = false): JSX.Element => <SelectControl aria-label={quick ? '快捷倍速' : '倍速'}
    className={quick ? styles.quickSelect : undefined} displayLabel={quick ? `${state.speed}×` : undefined}
    value={state.speed} disabled={disabled} onChange={event => control({ kind: 'speed', value: Number(event.target.value) })}>
    {[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(value => <option key={value} value={value}>{value}×</option>)}
  </SelectControl>
  const volume = volumeDraft ?? state.volume
  const clip = state.clip
  const dockClip = docked && !clip?.point ? clip : undefined
  const replay = state.phase === 'ended' || !!dockClip?.ended
  const displayedRange = dockClip || notes.pendingStart ? null : notes.selection ?? clip
  const clampSeek = (value: number) => clip ? Math.max(clip.point ? 0 : clip.startMs / 1000, Math.min(value, clip.endMs / 1000)) : value
  const position = clampSeek(seekDraft ?? state.position ?? 0)
  const start = dockClip ? dockClip.startMs / 1000 : 0
  const duration = dockClip ? (dockClip.endMs - dockClip.startMs) / 1000 : state.duration
  const elapsed = dockClip ? position - start : seekDraft ?? state.position
  const playbackTitle = (videoTitle?.sessionId === state.sessionId && videoTitle.label) || state.title
  const rangeFill = (value: number, max: number): CSSProperties => ({ '--playback-fill': `${Math.max(0, Math.min(100, value / Math.max(0.001, max) * 100))}%` } as CSSProperties)
  const status = state.error ?? state.discNotice ?? state.progressError ?? (state.switchingDisc ? '正在切换分盘…' : waitingResume ? '等待续播选择' : { opening: '打开中…', buffering: '缓冲中…', paused: '', ended: '播放结束', playing: '', error: '播放错误' }[state.phase])
  const recover = async (external: boolean, resourceId?: number): Promise<void> => {
    const current = stateRef.current
    if (!current || recoveryRef.current === current.sessionId) return
    if (!external && resourceId == null && current.phase !== 'error') return
    if (resourceId != null && (disabled || resourceId === current.target.resourceId || sources?.sessionId !== current.sessionId
      || !sources.items.some(item => item.id === resourceId))) return
    recoveryRef.current = current.sessionId
    setRecoverySession(current.sessionId)
    try {
      if (!external && resourceId != null && queue?.current?.videoId === current.target.videoId) {
        await filmCommand({ action: 'version', entry: { ...current.target, resourceId } })
        return
      }
      const result = external
        ? await api.player.openResource(current.target.libraryId, current.target.resourceId, current.target.videoId, 'external')
        : await api.playback.open({ ...current.target, resourceId: resourceId ?? current.target.resourceId })
      if (stateRef.current?.sessionId !== current.sessionId) return
      if (!result.ok) toast.show(result.error ?? '无法打开所选资源', 'error')
      else if (external) await api.playback.control(current.sessionId, { kind: 'stop' })
    } catch (error) {
      if (stateRef.current?.sessionId === current.sessionId) toast.show((error as Error).message, 'error')
    } finally {
      if (recoveryRef.current === current.sessionId) recoveryRef.current = null
      setRecoverySession(value => value === current.sessionId ? null : value)
    }
  }
  // Keep the control in place while the new disc's detail is being fetched.
  const discs = sources && (sources.sessionId === state.sessionId || sources.sessionId === state.previousDiscSessionId)
    ? sources.discs : undefined
  const canCapture = !docked && !hideCover && sources?.sessionId === state.sessionId &&
    sources.coverResource === state.target.resourceId
  const controlSurface = docked ? undefined : 'playback'
  return <InteractionLayerOwner.Provider value={layer.owner}><ControlSurfaceContext.Provider value={controlSurface}>
    <div ref={root} className={styles.root} data-presentation={state.presentation} data-playback-session={state.sessionId} data-control-surface={controlSurface}
      data-controls-visible={chromeShown} data-header-visible={headerShown} data-renderer-fullscreen={rendererFullscreen || undefined}
      role={docked ? 'region' : 'dialog'} aria-modal={docked ? undefined : true} aria-label="内置播放器" tabIndex={-1}
      onPointerMove={rendererFullscreen ? event => locatePointer(event.clientY) : undefined}
      onPointerLeave={rendererFullscreen ? () => locatePointer(-1) : undefined}
      onPointerDownCapture={() => { keyboardChrome.current = false; setControlsFocused(false) }}
      onKeyDownCapture={event => { if (event.key === 'Tab') keyboardChrome.current = true }}
      onFocusCapture={event => {
        const target = event.target as HTMLElement
        if (keyboardChrome.current && target !== root.current) revealChrome()
        setControlsFocused(Boolean(target.closest?.('[data-playback-overlay-surface]') && !root.current?.contains(target))
          || keyboardChrome.current && target !== root.current && target !== video.current)
      }}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget) && !(event.relatedTarget as HTMLElement | null)?.closest?.('[data-playback-overlay-surface]')) setControlsFocused(false)
      }}>
      <SeekPreviewProvider sessionId={state.sessionId} resourceId={state.target.resourceId}
        suspended={state.source !== 'local' && (state.seeking || state.phase === 'buffering')}
        images={docked || hideCover || vrView.mode !== 'flat' ? null : state.source === 'local' ? 'local' : state.networkSeekPreview ? 'network' : null}>
      {!docked && <header ref={header} className={styles.header} hidden={!headerShown && !rendererFullscreen}
        data-chrome-visible={headerShown} aria-hidden={rendererFullscreen && !headerShown || undefined} data-playback-overlay-surface={rendererFullscreen || undefined}>
        <IconButton className={styles.back} size="control" icon={<ChevronLeft size={18} />} label="返回"
          title={state.phase === 'error' ? '返回并关闭播放器' : '返回并收起到底栏'} onClick={presentationHistory.returnToPage} />
        <div className={styles.heading}><span className={styles.title} title={playbackTitle}>{playbackTitle}</span><span className={styles.caption}>{sourceLabel}</span></div>
      </header>}
      {progress}
      {notes.notice}
      <div className={styles.middle}>
        {state.phase === 'error' ? <div className={styles.failure}>
          <p className={styles.failureMessage} role="alert">{state.error}</p>
          {state.info.videoCodec && <p className={styles.note}>{state.info.videoCodec} · {state.info.width ?? '?'}×{state.info.height ?? '?'}</p>}
          {clip ? <>
            <SkippedClips failures={clip.failures} />
            {state.discNotice && <p role="status">{state.discNotice}</p>}
            <div className={styles.adjustment}>
              {clip.canReturn && <Button size="sm" variant="primary" onClick={() => transport({ kind: 'clip', action: 'return' })}>返回原位置</Button>}
              <Button size="sm" onClick={() => transport({ kind: 'stop' })}>关闭播放器</Button>
            </div>
          </> : <><div className={styles.adjustment}>
            <Button size="sm" variant="primary" disabled={recoverySession === state.sessionId} onClick={() => void recover(false)}>重试所选资源</Button>
            <Button size="sm" disabled={recoverySession === state.sessionId} onClick={() => void recover(true)}>使用外部播放器打开</Button>
            {!!queue?.total && <Button size="sm" data-queue-toggle="" aria-expanded={queueOpen} onClick={toggleQueue}>正在播放</Button>}
            <Button size="sm" onClick={() => transport({ kind: 'stop' })}>关闭播放器</Button>
          </div>
          <p className={styles.note}>重试会重新检查同一资源，不自动切换资源或播放器。</p></>}
        </div> : <button ref={video} data-queue-video={!docked || undefined} className={styles.video} tabIndex={0} data-vr-pan={vrEnabled || undefined} {...vrHandlers}
          aria-label={docked ? '恢复展开播放器' : options ? '视频画面，关闭播放设置'
            : notes.panel ? '视频画面，关闭书签面板'
            : vrEnabled ? '视频画面，拖动调整视角，按 R 回正，单击播放或暂停，双击全屏' : '视频画面，单击播放或暂停，双击全屏'}
          onMouseDown={event => { if (panelOpen && !docked) cancelVideoClick(); else videoMouseDown(event) }}
          onClick={event => {
            if (event?.detail && suppressVrClick()) return
            if (queueOpen && !docked) { cancelVideoClick(); setQueueOpen(false); return }
            if (sidePanelOpen) {
              cancelVideoClick()
              if (!notes.locked) presentationHistory.setPanel(null)
              return
            }
            const activate = (): void => {
              const current = stateRef.current
              if (!current || current.sessionId !== state.sessionId || current.presentation !== state.presentation || current.phase === 'error') return
              control(current.presentation === 'docked' ? { kind: 'presentation', value: 'expanded' }
                : current.phase === 'ended' ? { kind: 'restart' } : { kind: 'pause', paused: !current.paused })
            }
            videoClick(event?.detail ?? 0, Boolean(sharedTextureSurface && !docked), activate)
          }}
          onDoubleClick={sharedTextureSurface && !docked ? () => {
            if (suppressVrClick()) return
            transport({ kind: 'presentation', value: fullscreen ? 'expanded' : 'fullscreen' })
          } : undefined}>
          {sharedTextureSurface && <video ref={videoElement} key={sharedTextureSurface} className={styles.sharedTexture} data-playback-surface={sharedTextureSurface}
              muted playsInline disablePictureInPicture disableRemotePlayback tabIndex={-1} aria-hidden="true" />}
          {clipQueueId && <canvas key={clipQueueId} ref={clipFrame} className={styles.sharedTexture} hidden aria-hidden="true" />}
        </button>}
        {queue && (state.phase === 'ended' || state.phase === 'error' || queue.blocked || !!queue.failures.length) &&
          <FilmFeedback state={queue} docked={docked} fullscreen={rendererFullscreen}
          panel={panelOpen} />}
        {notes.panel && <aside className={styles.notes} aria-label={notes.editing ? '编辑书签或片段' : '书签与片段'} id={notesId}
          data-playback-overlay-surface={rendererFullscreen || undefined}>{notes.panel}</aside>}
        {queueOpen && clipQueue && notes.catalogId && <ClipQueuePanel catalogId={notes.catalogId}
          clip={clipQueue} sessionId={state.sessionId} docked={docked} fullscreen={fullscreen} phase={state.phase}
          close={() => setQueueOpen(false)} />}
        {!docked && queueOpen && queue && <FilmQueuePanel key={queue.catalogId} phase={state.phase} state={queue} docked={false} fullscreen={rendererFullscreen}
          close={() => setQueueOpen(false)} showDetail={row => {
            setQueueOpen(false)
            void api.playback.control(state.sessionId, { kind: 'presentation', value: 'docked' }).then(() => {
              if (stateRef.current?.sessionId !== state.sessionId) return
              presentationHistory.closeForNavigation()
              history.afterTraversal(result => {
                if (result === 'completed' && stateRef.current?.sessionId === state.sessionId) viewFilm(row)
              })
            }).catch(() => toast.show('无法打开影片详情', 'error'))
          }} />}
        {options && !docked && state.phase !== 'error' && <aside className={styles.options} aria-label="播放设置" id={settingsId} data-playback-overlay-surface={rendererFullscreen || undefined}>
          <div className={styles.optionsHeader}><span>播放设置</span><IconButton size="sm" icon={<X size={16} />} label="关闭播放设置" onClick={() => presentationHistory.setPanel(null)} /></div>
          <div className={styles.tabs} role="tablist" aria-label="播放设置分类">
            {(['playback', 'subtitle', 'info'] as const).map(tab => <button type="button" role="tab" key={tab}
              id={`${settingsId}-${tab}-tab`} aria-controls={`${settingsId}-${tab}`} aria-selected={optionTab === tab} tabIndex={optionTab === tab ? 0 : -1}
              onClick={() => setOptionTab(tab)} onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault(); event.stopPropagation()
                const tabs = ['playback', 'subtitle', 'info'] as const
                const next = tabs[(tabs.indexOf(tab) + (event.key === 'ArrowLeft' ? 2 : 1)) % tabs.length]
                setOptionTab(next); document.getElementById(`${settingsId}-${next}-tab`)?.focus()
              }}>{({ playback: '播放', subtitle: '字幕', info: '信息' })[tab]}</button>)}
          </div>
          <div className={styles.optionBody} role="tabpanel" id={`${settingsId}-playback`} aria-labelledby={`${settingsId}-playback-tab`} hidden={optionTab !== 'playback'}>
            <PlaybackSettingsSection icon={Layers} title="播放来源" trailing={
              availableSources && !availableSources.error && <span>{availableSources.items.length} 个</span>
            }>
              {currentSource && !canSwitchSource
                ? <div className={settingsStyles.source} title={currentSource.label}>
                  <FileVideo {...UI_ICON_MD} /><span>{currentSource.label}</span>
                </div>
                : <SelectControl aria-label="播放来源" value={state.target.resourceId} title={currentSource?.label}
                  aria-describedby={canSwitchSource ? `${settingsId}-source-hint` : undefined}
                  disabled={disabled || recoverySession === state.sessionId || !canSwitchSource}
                  onChange={event => void recover(false, Number(event.target.value))}>
                  {!currentSource && <option value={state.target.resourceId}>当前来源</option>}
                  {availableSources?.items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </SelectControl>}
              {!availableSources ? <p role="status">正在读取播放来源…</p>
                : availableSources.error ? <p className={settingsStyles.error} role="alert">{availableSources.error}</p>
                : canSwitchSource && <p id={`${settingsId}-source-hint`} title="仅列出本媒体库内当前影片的可播放资源">切换会重开影片，默认版本不变。</p>}
              <div className={settingsStyles.actions}>
                <Button size="sm" disabled={recoverySession === state.sessionId} onClick={() => void recover(true)}>
                  <ExternalLink {...UI_ICON_MD} />使用外部播放器打开
                </Button>
              </div>
            </PlaybackSettingsSection>
            <PlaybackSettingsSection icon={Globe} title="VR 视角" trailing={vrView.mode !== 'flat' &&
              <Button size="sm" disabled={disabled} title="回正视角 (R)" onClick={resetVrView}><RotateCcw {...UI_ICON_MD} />回正</Button>}>
              <label className={settingsStyles.row}>投影方式
                <SelectControl aria-label="投影方式" value={vrView.mode} disabled={disabled}
                  onChange={event => control({ kind: 'vr-view', view: initialVrView(event.target.value as VrView['mode']) })}>
                  <option value="flat">原始画面</option>
                  <option value="vr180">VR180 · 前方半球</option>
                  <option value="vr360">VR360 · 全景</option>
                </SelectControl>
              </label>
              {vrView.mode !== 'flat' && <label className={settingsStyles.row}>画面布局
                <SelectControl aria-label="画面布局" value={vrView.layout} disabled={disabled}
                  onChange={event => control({ kind: 'vr-view', view: { ...vrView, layout: event.target.value as VrView['layout'] } })}>
                  <option value="mono">单目</option>
                  <option value="sbs">左右分屏 · 取左眼</option>
                  <option value="tb">上下分屏 · 取上半幅</option>
                </SelectControl>
              </label>}
              <p>{vrView.mode === 'flat' ? '选择 VR180 或 VR360 后可拖动画面调整视角。' : '拖动画面调整视角，按 R 回正。'}</p>
            </PlaybackSettingsSection>
            <PlaybackSettingsSection icon={AudioLines} title="音轨" trailing={<span>{audioTracks.length} 条</span>}>
              {trackSelect('audio')}
              {selectedAudio?.channelCountHint != null && <p>文件声道数可能与实际输出不同。</p>}
            </PlaybackSettingsSection>
            <PlaybackSettingsSection icon={Gauge} title="播放控制">
              <label className={settingsStyles.row} data-playback-seek-shortcuts>倍速{speedSelect()}</label>
              {state.chapters.length > 0 && <label className={settingsStyles.row}>章节
                <SelectControl aria-label="章节" value="none" disabled={seekDisabled}
                  onChange={event => control({ kind: 'seek', seconds: Number(event.target.value) })}>
                  <option value="none">跳到章节…</option>
                  {state.chapters.map((chapter, index) => <option key={index} value={chapter.time}>{chapter.title}</option>)}
                </SelectControl>
              </label>}
            </PlaybackSettingsSection>
          </div>
          <div className={styles.optionBody} role="tabpanel" id={`${settingsId}-subtitle`} aria-labelledby={`${settingsId}-subtitle-tab`} hidden={optionTab !== 'subtitle'}>
            <AiSubtitleSettings playback={state} onOpenModels={openSubtitleSettings} controller={aiSubtitles} />
            <SubtitleTrackSettings playback={state} selector={trackSelect('sub')} control={control} disabled={disabled}
              onOpenSources={() => void openSubtitleSettings(state.sessionId, 'player')
                .catch(() => toast.show('无法打开字幕来源设置，请先收起播放器后打开设置', 'error'))}
              onOpenLocalModels={() => void openSubtitleSettings(state.sessionId, 'local')
                .catch(() => toast.show('无法打开模型设置，请先收起播放器后打开设置', 'error'))} />
          </div>
          <div className={styles.optionBody} role="tabpanel" id={`${settingsId}-info`} aria-labelledby={`${settingsId}-info-tab`} hidden={optionTab !== 'info'}>
            <PlaybackInfo info={state.info} sourceLabel={sourceLabel} />
          </div>
        </aside>}
      </div>
      {waitingResume && <div className={styles.resume} data-playback-overlay-surface={fullscreen || undefined} role="group" aria-label="选择续播方式">
        <span>上次播放到 {playbackTime(state.resumePosition)}</span>
        <Button size="sm" variant="primary" disabled={disabled || !state.seekable || state.duration != null && state.duration - state.resumePosition! <= 30}
          onClick={() => transport({ kind: 'resume', choice: 'continue' })}>继续 {playbackTime(state.resumePosition)}</Button>
        <Button size="sm" disabled={disabled} onClick={() => transport({ kind: 'resume', choice: 'start' })}>从头播放</Button>
      </div>}
      {state.phase !== 'error' && <div ref={toolbar} className={docked ? styles.controls + ' ' + styles.dockControls : styles.controls} hidden={!chromeShown && !rendererFullscreen}
        data-chrome-visible={chromeShown} aria-hidden={rendererFullscreen && !chromeShown || undefined} data-playback-overlay-surface={rendererFullscreen || undefined}>
        {!docked && state.clip && <ClipControls clip={state.clip} control={transport} />}
        <div className={styles.progress} data-markers={!!notes.track || !!notes.pendingStart || undefined}>
          <span className={styles.currentTime}>{playbackTime(elapsed)}</span>
          <div className={styles.timeline}>
          {notes.track}
          {displayedRange && !!state.duration && <div className={styles.clipBounds}>
            <span className={styles.clipRange} role="img" aria-label={notes.selection ? '片段选区' : '当前片段区间'}
              title={notes.selection ? clipTimes(notes.selection) : noteTimes(displayedRange)}
              style={{ left: Math.min(100, 100 * displayedRange.startMs / 1000 / state.duration) + '%',
                right: Math.max(0, 100 - 100 * displayedRange.endMs / 1000 / state.duration) + '%' }} />
          </div>}
          <input ref={seekRange} className={styles.range} aria-label="播放进度" type="range" min={start} max={dockClip ? dockClip.endMs / 1000 : state.duration || 1} step={clip ? 0.001 : 0.1} disabled={seekDisabled || !state.duration}
            style={rangeFill(position - start, duration || 1)} value={position} onChange={event => { if (notes.dragging) return; seekDraftRef.current = clampSeek(Number(event.target.value)); setSeekDraft(seekDraftRef.current) }}
            onKeyDown={event => {
              if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || !document.hasFocus()
                || seekDisabled || !state.duration || (docked ? interactionLayers.hasModal() : !layer.isTop())) return
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault(); event.stopPropagation()
              keyboardChrome.current = true; setControlsFocused(true); revealChrome()
              const pending = pendingSeekRef.current
              const from = seekDraftRef.current ?? (pending?.sessionId === state.sessionId ? pending.seconds : null) ?? state.position ?? 0
              const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 30 : 5)
              if (!clip && state.autoAdvance && seekDraftRef.current == null && discSeekOffset(from, state.duration, delta) != null) {
                // Let the session resolve the adjacent disc before the slider clamps the target.
                pendingSeekRef.current = null
                setSeekDraft(null)
                control({ kind: 'seek', relative: true, seconds: delta })
                return
              }
              const seconds = clampSeek(Math.max(0, Math.min(state.duration, from + delta)))
              seekDraftRef.current = seconds; setSeekDraft(seconds); commitSeek()
            }}
            onPointerDown={event => { setAdjusting(true); event.currentTarget.setPointerCapture(event.pointerId); notes.pointerDown(event) }}
            onPointerMove={notes.pointerMove}
            onPointerUp={event => { setAdjusting(false); if (!notes.pointerUp(event)) commitSeek() }} onKeyUp={commitSeek} onBlur={() => { setAdjusting(false); commitSeek() }} onPointerCancel={() => { notes.cancelDrag(); setAdjusting(false); seekDraftRef.current = null; setSeekDraft(null) }}
            aria-describedby={notes.pendingStart ? selectionId : undefined}
            aria-valuetext={`${playbackTime(elapsed)} / ${playbackTime(duration)}`} />
          {!docked && <SeekPreview key={state.sessionId} range={seekRange} handles={notes.handles} duration={state.duration}
            pending={notes.pendingStart && { id: selectionId, start: notes.pendingStart, position, showShortcuts: !notes.panel }}
            presentation={chromeShown && !notes.dragging && !seekDisabled && state.duration && !state.switchingDisc
              ? rendererFullscreen ? 'fullscreen' : 'expanded' : null} />}
          </div>
          <Button className={styles.time} size="sm" variant="ghost" aria-label={remaining ? '切换显示总时长' : '切换显示剩余时间'} onClick={() => setRemaining(value => !value)}>
            {remaining ? `−${playbackTime(duration == null || elapsed == null ? null : duration - elapsed)}` : playbackTime(duration)}
          </Button>
        </div>
        <div className={styles.transport} aria-label="播放控制">
          {docked && <div className={styles.dockMeta}>
            <Link className={`${styles.title} ${styles.titleLink}`} draggable={false}
              to={mediaLibraryVideoDetailPath(state.target.libraryId, state.target.videoId)}
              title={playbackTitle} aria-label={`查看影片详情：${playbackTitle}`}>{playbackTitle}</Link>
            <span className={styles.status} role="status" title={status}>{status}</span>
          </div>}
          {docked && clipQueue && <IconButton size="control" label="上一段" icon={<SkipBack size={17} />}
            disabled={!clipQueue.index && clipQueue.queueMode !== 'all'} onClick={() => transport({ kind: 'clip', action: 'previous' })} />}
          {canStep && <IconButton size="control" label="上一部" title="上一部 (Shift + P)" icon={<SkipBack size={17} />}
            disabled={!canGoBack || notes.composing} onClick={() => stepFilm('previous')} />}
          <IconButton className={docked ? styles.mainButton : undefined} size="control" tone="accent"
            icon={replay ? <RotateCcw size={18} /> : state.paused ? <Play size={18} fill={docked ? 'currentColor' : 'none'} /> : <Pause size={18} fill={docked ? 'currentColor' : 'none'} />}
            label={dockClip?.ended ? '重新播放' : replay ? '从头重播' : state.paused ? '播放' : '暂停'} disabled={disabled || waitingResume}
            onClick={() => transport(replay ? { kind: 'restart' } : { kind: 'pause', paused: !state.paused })} />
          {docked && clipQueue && <IconButton size="control" label="下一段" icon={<SkipForward size={17} />}
            title={clipQueue.nextTitle && '下一段 · ' + clipQueue.nextTitle}
            disabled={(clipQueue.index ?? 0) + 1 >= (clipQueue.total ?? 1) && clipQueue.queueMode !== 'all'}
            onClick={() => transport({ kind: 'clip', action: 'next' })} />}
          {canStep && <NextFilmButton queue={queue}
            disabled={!canGoForward || notes.composing} onClick={() => stepFilm('next')} />}
          {!docked && <><Button size="sm" variant="ghost" className={styles.skip} aria-label="后退 5 秒" disabled={seekDisabled} onClick={() => control({ kind: 'seek', relative: true, seconds: -5 })}><RotateCcw size={16} />5</Button>
            <Button size="sm" variant="ghost" className={styles.skip} aria-label="前进 5 秒" disabled={seekDisabled} onClick={() => control({ kind: 'seek', relative: true, seconds: 5 })}><RotateCw size={16} />5</Button></>}
          <div className={styles.volumeGroup}>
            <IconButton size="control" icon={state.muted ? <VolumeX size={18} /> : <Volume2 size={18} />} label={state.muted ? '取消静音' : '静音'} onClick={() => control({ kind: 'mute', muted: !state.muted })} />
            <input className={`${styles.range} ${styles.volume}`} aria-label="音量" type="range" min={0} max={100} style={rangeFill(volume, 100)} value={volume}
              onPointerDown={() => setAdjusting(true)} onPointerUp={() => {
                setAdjusting(false)
                if (!docked && layer.isTop()) video.current?.focus({ preventScroll: true })
              }} onPointerCancel={() => setAdjusting(false)} onBlur={() => setAdjusting(false)}
              onChange={event => changeVolume(state.sessionId, Number(event.target.value))} aria-valuetext={`${volume}%`} />
            <span className={styles.volumeValue}>{volume}%</span>
          </div>
          {!docked && <><span className={styles.spacer}><span className={styles.status} role="status">{status}</span></span>
            <AiSubtitleToggle key={`${state.sessionId}-${state.presentation}`} playback={state} controller={aiSubtitles} onOpenModels={openSubtitleSettings}
              focusPlayback={() => video.current?.focus({ preventScroll: true })} /><span className={styles.separator} />
            <div className={styles.quickControls} data-playback-seek-shortcuts>
              {discs && discs.length > 1 &&
                <PlaybackDiscMenu key={state.sessionId} discs={discs} playback={state} control={transport} />}
              {speedSelect(true)}
            </div>
            {notes.supported && <IconButton ref={notesToggle} size="control" icon={<Bookmark size={17} />} label="书签面板"
              aria-expanded={!!notes.panel} aria-controls={notesId} aria-pressed={!!notes.panel}
              disabled={notes.locked || !!state.clip?.selection} onClick={() => togglePanel('notes')} />}
            {canCapture && <IconButton size="control" icon={<Camera size={18} />} label="将当前画面设为封面"
              disabled={disabled || waitingResume || state.seeking || !['playing', 'paused'].includes(state.phase)}
              onClick={() => setCaptureSession(state.sessionId)} />}
            <span className={styles.separator} /><IconButton ref={settingsToggle} size="control" icon={<SlidersHorizontal size={18} />} label="播放设置"
              aria-expanded={options} aria-controls={settingsId} aria-pressed={options} disabled={notes.locked} onClick={() => togglePanel('settings')} /></>}
          {clipQueue && <QueueButton clips total={clipQueue.total ?? 1} index={clipQueue.index ?? 0}
            open={queueOpen} toggle={toggleQueue} disabled={notes.composing} />}
          {queue && <QueueButton total={queue.total} index={queue.index} open={queueOpen} toggle={toggleQueue} disabled={notes.composing} />}
          <IconButton size="control" icon={docked ? <PanelTop size={18} /> : fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
            label={docked ? '恢复展开' : fullscreen ? '退出全屏' : '全屏'} disabled={waitingResume && !docked}
            onClick={() => transport({ kind: 'presentation', value: docked || fullscreen ? 'expanded' : 'fullscreen' })} />
          {docked && <RowActionMenu identity="播放" items={clip ? [
            ...(clip.canReturn ? [{ label: '返回原位置', run: () => transport({ kind: 'clip', action: 'return' }) }] : []),
            { label: clip.reference ? '退出回看' : '退出片段模式', run: () => transport({ kind: 'clip', action: 'exit' }) },
            { label: '停止回看', run: () => transport({ kind: 'stop' }) }
          ] : [{ label: '停止播放', run: () => transport({ kind: 'stop' }) }]} />}
        </div>
      </div>}
      </SeekPreviewProvider>
      {dockQueue}
    </div>
  </ControlSurfaceContext.Provider>
  {notes.dialog}
  {canCapture && captureSession === state.sessionId &&
    <CurrentFrameCover sessionId={state.sessionId} videoId={state.target.videoId} onClose={() => setCaptureSession(null)} />}
  </InteractionLayerOwner.Provider>
}
