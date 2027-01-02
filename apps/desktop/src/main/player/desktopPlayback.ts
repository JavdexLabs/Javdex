import { performance } from 'node:perf_hooks'
import { createNoteCapture } from './captureNote'
import { createNotePreview } from './notePreview'
import { streamAccess } from './streamAccess'
import { createSubtitleInspections } from './aiSubtitles/subtitleInspections'
import { createResolutionProbe } from './resolutionProbe'
import { createManualCovers } from './manualCovers'
import { createSeekPreview } from './seekPreview'
import { createCoverPickerClient } from './coverPickerClient'
import { createPlaybackEngine } from './playbackEngine'
import { app, dialog, shell, powerSaveBlocker, powerMonitor, type BrowserWindow, type Event } from 'electron'
import path from 'node:path'
import type { CatalogBackend } from '../application/catalogBackend'
import { createPlaybackSession } from './playbackSession'
import { filmPlaybackTarget } from './filmQueueSources'
import { FilmQueueStore } from './filmQueueStore'
import { createPlaybackSourceResolver, playbackCatalogKey, type PlaybackSource } from './playbackSource'
import { builtinPlaybackAvailability, createLibmpvPlayback } from './libmpvPlayback'
import { appCommandAdapter, appEventAdapter } from '../ipc/appContractAdapter'
import { IPC } from '@shared/ipc-channels'
import type { NotePlaybackCommand, PlaybackRenderMode, PlaybackSnapshot, PlaybackTarget } from '@shared/desktop/playback'
import type { PlayResult } from '@shared/libraryTypes'
import type { DesktopSettingsStore } from '../application/desktopPorts'
import { createPlaybackVolume } from './playbackVolume'
import { createPlaybackResumeStore } from './playbackResumeStore'
import { PlaybackFailure, playbackFailure, playbackOpenError } from './playbackFailure'
import fs from 'node:fs/promises'
import { localAiDirectories } from '../services/localModels/modelStorage'
import { createAiSubtitleController } from './aiSubtitles/aiSubtitleController'
import { getLocalModels } from '../services/localModels/desktopLocalModels'
import { LocalModelSetupRequired } from '../services/localModels/localModelManager'
import { softwareStartupRequested } from '../bootstrap/startupGraphicsRecovery'
import { waitForLinuxPlaybackCompositing } from './linuxPlaybackDevice'
import { retireMacCpuSurface } from './macCpuShutdown'
import { schedulePlaybackRuntimePreload } from './playbackRuntimePreload'
import { preloadBuiltinPlaybackRuntime } from './playbackHostFactory'
import { disposeWindowsPlaybackInterop } from './windowsPlaybackInterop'
import { createSubtitleTasks } from './aiSubtitles/subtitleTasks'
import { createBatchSubtitles } from './aiSubtitles/batchSubtitles'
import { createSubtitleStorage } from './aiSubtitles/subtitleStorage'
import { inspectSubtitleMedia, subtitleProbeKey } from './aiSubtitles/subtitleProbe'
import { createSubtitleDiscovery } from './subtitleDiscovery'
import { createOnlineSubtitles } from './onlineSubtitles/service'
import { createSubtitleProviders } from './onlineSubtitles/providers'
import { networkProxyRoute, networkProxySettings } from '@shared/networkProxy'
import { fetchWithNetworkProxy, networkProxySession, proxyCandidates } from '../utils/networkProxyTransport'
import { getSettings } from '../settings/settingsStore'
import { publishSubtitleFile } from '@library/sidecarSubtitles'
import { createSubtitleFileManagement } from './subtitleFileManagement'

let active: ReturnType<typeof createPlaybackSession> | null = null
let dispose: (() => Promise<void>) | null = null
function playbackBusy(phase: PlaybackSnapshot['phase'] | undefined): boolean {
  return phase === 'playing' || phase === 'opening' || phase === 'buffering'
}
export function builtinPlaybackBusy(): boolean {
  return playbackBusy(active?.snapshot()?.phase)
}
export function pauseBuiltinPlayback(): void { active?.pause() }
export function stopBuiltinPlayback(): void { active?.stop() }

/** The expanded player owns Close. A docked player leaves it to the main window. */
export function handlePlaybackWindowClose(event: Pick<Event, 'preventDefault'>): boolean {
  const session = active
  const state = session?.snapshot()
  if (!session || !state || state.presentation === 'docked') return false
  event.preventDefault()
  session.stop()
  return true
}

export function disposeBuiltinPlayback(): Promise<void> {
  try { return dispose?.() ?? Promise.resolve() }
  finally { disposeWindowsPlaybackInterop(); dispose = null; active = null }
}

export function registerBuiltinPlayback(backend: CatalogBackend, getWindow: () => BrowserWindow | null, settings: DesktopSettingsStore,
  recentStarted?: (videoId: number) => Promise<void>, recent?: import('./filmPlayback').FilmPlaybackCatalog['recent']
) {
  const forceCpu = softwareStartupRequested(process.argv)
    || process.argv.slice(1, process.argv.indexOf('--') < 0 ? undefined : process.argv.indexOf('--')).includes('--javdex-cpu')
  const runtimePreload = schedulePlaybackRuntimePreload(getWindow, settings, forceCpu, preloadBuiltinPlaybackRuntime)
  let renderMode: PlaybackRenderMode = forceCpu ? 'cpu' : 'auto'
  const createPlayer = (mode: 'gpu' | 'cpu') => createLibmpvPlayback(getWindow, mode === 'cpu' ? 'software' : undefined)
  const native = createPlaybackEngine(createPlayer('gpu'), createPlayer('cpu'), {
    standby: createPlayer,
    mode: () => renderMode,
    gpuAvailable: () => app.isHardwareAccelerationEnabled() && builtinPlaybackAvailability().available,
    gpuUnavailableReason: () => app.isHardwareAccelerationEnabled() ? 'GPU_INITIALIZATION_FAILED' : 'GPU_DISABLED'
  }, process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux')
  const resolver = createPlaybackSourceResolver(backend)
  const resolveSubtitleFileSource = (target: PlaybackTarget) => resolver.resolve(target, 'metadata')
  const volume = createPlaybackVolume(settings)
  let recordingEnabled = false
  const progress = createPlaybackResumeStore(path.join(app.getPath('userData'), 'playback-progress.json'), () => recordingEnabled)
  let blocker: number | null = null
  let bound: BrowserWindow | null = null
  let returnFromFullscreen = false
  const onClosed = (): void => { disposeReaders(); active?.stop(); bound = null }
  // macOS emits hide during a fullscreen transition while the window remains visible.
  const onHidden = (): void => { if (bound && !bound.isDestroyed() && !bound.isVisible()) active?.pause() }
  const onMinimized = (): void => { active?.pause() }
  const onFullscreenExit = (): void => {
    const state = active?.snapshot()
    if (state?.presentation === 'fullscreen') active?.control(state.sessionId, { kind: 'presentation', value: 'expanded' })
    if (returnFromFullscreen) {
      // AppKit may reset first responder after React already restored DOM focus.
      // Complete the native -> HTML handoff when the fullscreen animation finishes.
      returnFromFullscreen = false
      if (bound && !bound.isDestroyed() && bound.isFocused()) bound.webContents.focus()
    }
  }
  const bind = (): void => {
    const window = getWindow()
    if (!window || bound === window) return
    bound?.off('closed', onClosed); bound?.off('hide', onHidden); bound?.off('leave-full-screen', onFullscreenExit)
    bound?.off('minimize', onMinimized)
    bound = window
    window.on('closed', onClosed); window.on('hide', onHidden); window.on('leave-full-screen', onFullscreenExit)
    window.on('minimize', onMinimized)
    window.webContents.once('render-process-gone', onClosed)
    // Same-document list and view changes keep their visible thumbnails mounted.
    window.webContents.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) disposeReaders()
    })
  }
  let previousDropped = 0
  let easeUntil = 0
  let boundaryTimer: ReturnType<typeof setInterval> | undefined
  let observationRevision = 0
  const session = createPlaybackSession({
    films: { backend, recent, changed(state) {
      const window = getWindow()
      if (window && !window.isDestroyed()) appEventAdapter.send(window.webContents, IPC.FILM_QUEUE_CHANGED, state)
    } },
    native, ...resolver,
    canPreloadClip: () => performance.now() >= easeUntil,
    readNoteSource: async (catalogId, { videoId, resourceId, key }) => {
      if (catalogId !== backend.identity.catalogId) throw new PlaybackFailure('identity')
      const source = await backend.notes.source({ videoId, resourceId, key })
      if (catalogId !== backend.identity.catalogId) throw new PlaybackFailure('identity')
      return source && { target: { videoId, resourceId, libraryId: source.libraryId }, revision: source.revision }
    },
    readNote: async (catalogId, id) => {
      if (catalogId !== backend.identity.catalogId) throw new PlaybackFailure('identity')
      const note = await backend.notes.get({ id })
      if (catalogId !== backend.identity.catalogId) throw new PlaybackFailure('identity')
      return note
    },
    ...(process.platform === 'linux' ? { prepareNative: async () => {
      if (renderMode !== 'cpu') await waitForLinuxPlaybackCompositing()
    } } : {}),
    ending: nextDiscSessionId => {
      preview.dispose()
      void stopSubtitles(nextDiscSessionId).catch(() => { console.warn('[playback] unable to finish subtitle cleanup') })
    },
    readVolume: volume.read,
    volumeChanged: volume.remember,
    progress: {
      prepare: async source => {
        recordingEnabled = (await settings.read()).resumePlayback === true
        return { enabled: recordingEnabled, point: progress.get(source.resumeKey) }
      },
      save: (source, point) => progress.save(source.resumeKey, point),
      clear: source => progress.clearConfirmed(source.resumeKey)
    },
    changed: state => {
      // A whole observation interval is noticeable on short cuts. Keep subtitle
      // work at its normal cadence and use the actual decoder clock at the cut.
      const nearCut = state?.clip?.mode === 'queue' && !state.clip.ended && !state.seeking &&
        state.phase === 'playing' && state.position != null && state.clip.endMs - state.position * 1000 <= 300 * state.speed
      if (nearCut && !boundaryTimer) {
        boundaryTimer = setInterval(observePlayback, 40)
        boundaryTimer.unref()
      } else if (!nearCut && boundaryTimer) {
        clearInterval(boundaryTimer)
        boundaryTimer = undefined
      }
      preview.update(state)
      const dropped = state?.info.droppedFrames ?? 0
      if (dropped - previousDropped >= 2) easeUntil = performance.now() + 2000
      previousDropped = dropped
      notePreview.pressure(!!state && (state.seeking || state.phase === 'opening' ||
        state.phase === 'buffering' || state.switchingDisc || performance.now() < easeUntil))
      streamAccess.playback(playbackBusy(state?.phase))
      observationRevision++
      if (!state) void volume.flush()
      const window = getWindow()
      if (window && !window.isDestroyed()) appEventAdapter.send(window.webContents, IPC.PLAYBACK_CHANGED, { revision: observationRevision, snapshot: state })
    },
    presentation: value => {
      if (value === 'docked') preview.dispose()
      const window = getWindow()
      if (!window || window.isDestroyed()) return
      if (value === 'fullscreen') returnFromFullscreen = false
      else if (window.isFullScreen()) returnFromFullscreen = true
      window.setFullScreen(value === 'fullscreen')
    },
    focusControls: () => {
      const window = getWindow()
      // Focusing web contents on macOS also activates their window.
      if (window && !window.isDestroyed() && window.isFocused()) {
        if (process.platform === 'win32') window.focusOnWebView()
        else window.webContents.focus()
      }
    },
    qualityDetected: async (source, size, current) => {
      if (!await resolver.fillQuality(source, size, current) || source.identityKey !== playbackCatalogKey(backend)) return
      const window = getWindow()
      if (window && !window.isDestroyed()) appEventAdapter.send(window.webContents, IPC.PLAYBACK_QUALITY_CHANGED, source.target.videoId)
    },
    started: async source => {
      const current = (): boolean => source.identityKey === playbackCatalogKey(backend)
      if (!current()) return
      await recentStarted?.(source.target.videoId)
    },
    awake: playing => {
      if (playing && blocker == null) blocker = powerSaveBlocker.start('prevent-display-sleep')
      if (!playing && blocker != null) { powerSaveBlocker.stop(blocker); blocker = null }
    },
    windowSize: () => {
      const window = getWindow()
      const [width, height] = window?.getContentSize() ?? [0, 0]
      const zoom = window?.webContents.getZoomFactor() ?? 1
      return { width: width / zoom, height: height / zoom }
    }
  })
  active = session
  const aiPaths = localAiDirectories(app.getPath('userData'))
  const subtitleStorage = createSubtitleStorage(backend)
  const subtitleDiscovery = createSubtitleDiscovery({ filename: path.join(app.getPath('userData'), 'subtitle-selection.json'),
    native, playback: session.snapshot, source: session.currentSource, validate: resolver.validate,
    readSidecars: subtitleStorage.readSaved,
    sidecarRemoved: async (file): Promise<boolean> => await aiSubtitles.fileRemoved(file, []) ?? false,
    localStrm: { enabled: () => backend.mode === 'local', anchor: subtitleStorage.localSubtitleAnchor },
    add: session.addSubtitle, select: (id, track) => session.control(id, { kind: 'track', type: 'sub', id: track }) })
  const subtitleTasks = createSubtitleTasks({ root: path.join(app.getPath('userData'), 'subtitle-tasks'), cacheRoot: path.join(aiPaths.cache, 'cache'),
    resolve: resolver.resolve, release: resolver.release, validate: resolver.validate, storage: subtitleStorage,
    runtime: getLocalModels().subtitleRuntime(), acquireRuntime: () => getLocalModels().acquireSubtitleRuntime(),
    deleted: async (filename, jobs) => {
      try { await aiSubtitles.fileRemoved(filename, jobs) }
      finally { await subtitleDiscovery.fileRemoved(filename) }
    },
    saved: (source, filename) => {
      const associate = source.mode === 'local' ? subtitleDiscovery.associate(source, filename) : Promise.resolve()
      void associate.then(() => {
        const playback = session.snapshot()
        if (playback && session.currentSource(playback.sessionId).resumeKey === source.resumeKey) {
          return subtitleDiscovery.refreshSaved(playback.sessionId, path.isAbsolute(filename) ? filename : undefined)
        }
      }).catch(() => { console.warn('[subtitles] saved subtitle association could not be refreshed') })
    }
  })
  const aiSubtitles = createAiSubtitleController({
    background: subtitleTasks,
    savedFiles: subtitleDiscovery,
    root: aiPaths.cache, workRoot: aiPaths.work, native,
    runtime: getLocalModels().subtitleRuntime(),
    acquireRuntime: () => getLocalModels().acquireSubtitleRuntime(),
    onRuntimeChanged: listener => getLocalModels().onChanged(listener),
    playback: session.snapshot, source: session.currentSource,
    resolve: async source => {
      await resolver.validate(source)
      // The session-owned local route renews its upstream grant when necessary.
      // Probe, recognition chunks and the decoder all share this same route.
      return source
    },
    changed: state => {
      const window = getWindow()
      if (window && !window.isDestroyed()) appEventAdapter.send(window.webContents, IPC.PLAYBACK_AI_SUBTITLE_CHANGED, state)
    },
    exportFile: async content => {
      const window = getWindow()
      if (!window || window.isDestroyed()) return
      const selected = await dialog.showSaveDialog(window, { title: '导出 AI 字幕', defaultPath: 'AI-日中字幕.ass',
        filters: [{ name: 'ASS 字幕', extensions: ['ass'] }, { name: 'SRT 字幕', extensions: ['srt'] }] })
      if (!selected.canceled && selected.filePath) await fs.writeFile(selected.filePath, path.extname(selected.filePath).toLowerCase() === '.srt' ? content.srt : content.ass, 'utf8')
    },
    openLog: async content => {
      const directory = aiPaths.work
      await fs.mkdir(directory, { recursive: true })
      const filename = path.join(directory, 'AI-subtitle-log.html')
      await fs.writeFile(filename, content, 'utf8')
      const error = await shell.openPath(filename)
      if (error) throw new Error('无法打开日志，请检查系统的默认浏览器')
    }
  })
  const stopSubtitles = aiSubtitles.stop
  const renderTimer = native.renderPolling === false ? null : setInterval(() => {
    try { native.render() } catch (error) { session.fail(playbackFailure(error, 'video').message) }
  }, 16)
  function observePlayback() {
    try { session.tick() } catch (error) { session.fail(playbackFailure(error, 'native').message) }
  }
  const stateTimer = setInterval(() => {
    observePlayback()
    try { aiSubtitles.tick(session.snapshot()) } catch { /* Optional subtitles cannot fail the video decoder. */ }
    try { subtitleDiscovery.tick(session.snapshot()); session.subtitleNotice(subtitleDiscovery.notice()) } catch { /* Discovery cannot interrupt media playback. */ }
  }, 200)
  renderTimer?.unref(); stateTimer.unref()
  const onSuspend = (): void => { runtimePreload.dispose(); session.pause() }
  powerMonitor.on('suspend', onSuspend)
  const covers = createManualCovers(backend, resolver, session, native)
  let previewSettings: Awaited<ReturnType<typeof settings.read>> | undefined
  const notePreview = createNotePreview(backend, async () => {
    const { networkSeekPreview, noteMotion, noteNetworkHover } = previewSettings ??= await settings.read()
    return { networkSeekPreview, noteMotion, noteNetworkHover, privacyModeEnabled: getSettings().privacyModeEnabled }
  }, createCoverPickerClient)
  const preview = createSeekPreview(session, (source, signal) => resolver.validate(source, 'media', signal), createCoverPickerClient)
  const resolution = createResolutionProbe(resolver)
  const inspections = createSubtitleInspections()
  const matchingPlayback = (source: PlaybackSource) => {
    const state = session.snapshot()
    if (!state || state.phase === 'error' || state.phase === 'opening') return null
    const current = session.currentSource(state.sessionId)
    return current.identityKey === source.identityKey && current.resumeKey === source.resumeKey
      && current.target.libraryId === source.target.libraryId && current.target.videoId === source.target.videoId ? state : null
  }
  const online = createOnlineSubtitles({
    backend, settings, storage: subtitleStorage, resolve: resolveSubtitleFileSource, validate: resolver.validate,
    providers: createSubtitleProviders({
      route: () => networkProxyRoute(networkProxySettings(getSettings()), 'subtitles'),
      async systemProxies(url) {
        const network = await networkProxySession('subtitles', { mode: 'system' })
        return proxyCandidates(await network.resolveProxy(url.href))
      },
      fetch: (url, init, route) => fetchWithNetworkProxy('subtitles', route, url, init)
    }),
    async exportFile(name, bytes, validate) {
      const window = getWindow()
      if (!window || window.isDestroyed()) return false
      const ext = path.extname(name).slice(1)
      const selected = await dialog.showSaveDialog(window, { title: '另存字幕到本机', defaultPath: name,
        filters: [{ name: ext.toUpperCase() + ' 字幕', extensions: [ext] }] })
      if (selected.canceled || !selected.filePath) return false
      if (path.extname(selected.filePath).toLowerCase() !== '.' + ext) throw new Error('请保留原字幕扩展名')
      await validate()
      try { await publishSubtitleFile(selected.filePath, bytes, false, validate) }
      catch (error) {
        if (!(error as NodeJS.ErrnoException).code) throw error
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('同名文件已存在，请选择其他名称')
        throw new Error('无法另存字幕，请检查目录权限和剩余空间')
      }
      return true
    },
    async refresh(source) {
      const current = matchingPlayback(source)
      if (current) await subtitleDiscovery.refreshOnline(current.sessionId)
    },
    playback(source, media) {
      const current = matchingPlayback(source)
      if (!current) return null
      const ai = aiSubtitles.snapshot().enabled
      return { sessionId: current.sessionId, ai, selected: ai ? null : subtitleDiscovery.selectedSidecar(media) }
    },
    async use({ source, name, session: id, media, validate }) {
      if (matchingPlayback(source)?.sessionId !== id) throw new Error('播放会话已变化')
      await subtitleDiscovery.selectOnlineSidecar(id, name, media, validate)
      aiSubtitles.selectionChanged()
      // Older servers can fall back to live inference instead of a durable job.
      if (aiSubtitles.snapshot().enabled) await aiSubtitles.command(id, { action: 'stop' })
    }
  })
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_OPEN, target => { bind(); return online.open(target) })
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_SEARCH, online.search)
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_LANGUAGES, online.languages)
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_SAVE, online.save)
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_PLAYBACK, online.playback)
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_USE, online.use)
  appCommandAdapter.register(IPC.SUBTITLE_ONLINE_CLOSE, online.close)
  function disposeReaders(): void {
    online.dispose()
    notePreview.dispose()
    preview.dispose()
    inspections.clear()
    resolution.dispose()
    covers.dispose()
  }
  const queues = new FilmQueueStore(path.join(app.getPath('userData'), 'film-queues.json'))
  const configureFilms = (value: import('@shared/desktop/settings').FilmQueueSettings) => {
    queues.remember(value.rememberFilmQueue !== false)
    session.films.configure({ autoQueue: value.filmAutoQueue, countdown: value.filmCountdown, automaticStart: value.filmAutomaticStart })
  }
  let pairingForgotten = false
  const connectFilms = (reconnect = false) => {
    session.films.connect(queues, backend.identity, pairingForgotten ? 'authInvalid' : backend.session().state)
    if (!pairingForgotten && backend.session().state === 'available' &&
      (session.films.queue.source || reconnect && session.films.queue.entries.length)) void session.films.refresh()
  }
  const queueReady = settings.read().then(value => {
    configureFilms(value)
    recordingEnabled = value.resumePlayback === true
    session.films.audio = { volume: value.playbackVolume ?? 50, muted: false }
    connectFilms()
  })
  appCommandAdapter.register(IPC.FILM_QUEUE_STATE, async () => { await queueReady; return session.films.state() })
  const checkQueue = async (id: string) => {
    await queueReady
    if (pairingForgotten) throw new PlaybackFailure('authorization')
    if (id !== backend.identity.catalogId || id !== session.films.state().catalogId) throw new PlaybackFailure('identity')
    if (backend.session().state !== 'available') throw new PlaybackFailure('connection')
  }
  appCommandAdapter.register(IPC.FILM_QUEUE_RANGE, async input => {
    await checkQueue(input.catalogId)
    return session.films.range(input.source, input.anchor, input.end)
  })
  appCommandAdapter.register(IPC.FILM_QUEUE_SAVE, async input => {
    await checkQueue(input.catalogId)
    return session.films.saveSelection(input.destination, input.videoIds)
  })
  appCommandAdapter.register(IPC.FILM_QUEUE_PAGE, async query => {
    await checkQueue(query.catalogId)
    const page = await session.films.page(query)
    const row = page.items[0]
    if (query.waiting && row && row.videoId === session.films.queue.current?.videoId) {
      if (!row.cover_path && row.libraryId) {
        const detail = await backend.queries.getVideo({ scope: { kind: 'library', libraryId: row.libraryId }, videoId: row.videoId })
        row.posterPath = detail?.poster_path
      }
      if (!row.unavailable && recordingEnabled) {
        try {
          const target = await filmPlaybackTarget(backend, row)
          const point = progress.get(await resolver.resumeKey(target))
          if (point) {
            row.resumeSeconds = point.position
            row.durationSeconds ??= point.duration
          }
        } catch { /* A missing progress point never blocks the waiting bar. */ }
      }
      await checkQueue(query.catalogId)
    }
    return page
  })
  appCommandAdapter.register(IPC.FILM_QUEUE_COMMAND, async command => {
    try {
      await checkQueue(command.catalogId)
      const { films } = session
      switch (command.action) {
        case 'audio':
          if (!session.snapshot()) {
            volume.remember(command.volume)
            films.setAudio(command.volume, command.muted)
          }
          break
        case 'start': return open(() => films.start(command.selection, undefined, !!command.selection.selection))
        case 'pick': return open(() => films.pick(command.videoId, command.presentation))
        case 'next':
        case 'previous': {
          const direction = command.action === 'next' ? 1 : -1
          if (session.snapshot()) return open(() => films.step(direction))
          return { ok: await films.step(direction) }
        }
        case 'restart': return open(() => films.restart(command.presentation))
        case 'recheck': await films.recheck(); break
        case 'refresh': await films.refresh(); break
        case 'playNow': await films.playNow(); break
        case 'cancelCountdown': films.cancelCountdown(); break
        case 'cancelBuild': films.cancelBuild(); break
        case 'schedule':
          if (!await films.schedule(command.selection)) return { ok: false, error: '没有可安排的影片' }
          break
        case 'playNext': films.scheduleMembers(command.videoIds); break
        case 'move': films.move(command.videoIds, command.beforeId); break
        case 'remove': await films.remove(command.videoIds); break
        case 'mode': films.mode(command); break
        case 'version': await films.version(command.entry); break
        case 'clear': films.clear(); break
      }
      return { ok: true }
    } catch (error) { return playbackOpenError(playbackFailure(error)) }
  })
  const unsubscribe = backend.onSessionChanged?.(() => { disposeReaders(); session.stop(); connectFilms(true) })
  const unsubscribeSettings = settings.onChanged?.(value => {
    configureFilms(value)
    previewSettings = value
    notePreview.dispose()
    runtimePreload.settingsChanged(value)
    session.setNetworkSeekPreview(value.networkSeekPreview)
    recordingEnabled = value.resumePlayback === true
    if (!recordingEnabled) session.stopRecording()
  })
  dispose = () => {
    disposeReaders()
    runtimePreload.dispose()
    const snapshot = session.snapshot()
    let surface = snapshot?.sharedTextureSurface
    // Recovery can switch to CPU between state samples. Only inspect an
    // already-active CPU producer; a GPU read could itself start recovery.
    if (process.platform === 'darwin' && snapshot && bound && !bound.isDestroyed()) {
      try {
        surface = native.currentCpuSurface() ?? surface
      } catch { /* Keep the last published surface if the producer has gone. */ }
    }
    const contents = process.platform === 'darwin' && surface?.startsWith('cpu:') && bound && !bound.isDestroyed()
      ? bound.webContents : undefined
    if (renderTimer) clearInterval(renderTimer)
    clearInterval(stateTimer); unsubscribe?.(); unsubscribeSettings?.()
    powerMonitor.off('suspend', onSuspend)
    bound?.off('closed', onClosed); bound?.off('hide', onHidden); bound?.off('leave-full-screen', onFullscreenExit)
    bound?.off('minimize', onMinimized)
    session.stop()
    streamAccess.playback(false)
    return Promise.all([aiSubtitles.close(), subtitleTasks.close(), subtitleDiscovery.close(), contents && surface ? retireMacCpuSurface(contents, surface) : Promise.resolve()]).then(() => {})
  }
  const availability = () => {
    const gpu = builtinPlaybackAvailability(renderMode === 'cpu' ? 'software' : undefined)
    return renderMode === 'auto' && !gpu.available ? builtinPlaybackAvailability('software') : gpu
  }
  appCommandAdapter.register(IPC.PLAYBACK_AVAILABILITY, availability)
  appCommandAdapter.register(IPC.PLAYBACK_SNAPSHOT, () => ({ revision: observationRevision, snapshot: session.snapshot() }))
  appCommandAdapter.register(IPC.PLAYBACK_AI_SUBTITLE_SNAPSHOT, aiSubtitles.snapshot)
  appCommandAdapter.register(IPC.PLAYBACK_AI_SUBTITLE_COMMAND, aiSubtitles.command)
  appCommandAdapter.register(IPC.SUBTITLE_TASKS_SNAPSHOT, subtitleTasks.snapshot)
  const batch = createBatchSubtitles({ backend, resolver, queue: subtitleTasks,
    storage: subtitleStorage,
    paths: () => getLocalModels().subtitleRuntime().paths(), acquire: () => getLocalModels().acquireSubtitleRuntime() })
  appCommandAdapter.register(IPC.SUBTITLE_BATCH_CONTEXT, batch.start)
  appCommandAdapter.register(IPC.SUBTITLE_INSPECTION_CANCEL, inspections.cancel)
  appCommandAdapter.register(IPC.SUBTITLE_BATCH_PREVIEW, (context, libraryId, videoId, resourceId, requestId) =>
    inspections.run(requestId, signal => batch.preview(context, libraryId, videoId, resourceId, signal)))
  appCommandAdapter.register(IPC.SUBTITLE_BATCH_SUBMIT, batch.submit)
  const listSubtitleFiles = async (source: PlaybackSource) => {
    await resolver.validate(source)
    return backend.mode === 'remote' ? subtitleStorage.listRemoteFiles(source) : subtitleDiscovery.files(source)
  }
  const refreshSubtitleFiles = (source: PlaybackSource): void => {
    const playback = session.snapshot()
    if (playback && playback.phase !== 'error' && session.currentSource(playback.sessionId).resumeKey === source.resumeKey) {
      void subtitleDiscovery.refreshSaved(playback.sessionId).catch(() => { console.warn('[subtitles] cannot refresh sidecars') })
    }
  }
  const subtitleFiles = createSubtitleFileManagement({
    resolve: resolveSubtitleFileSource,
    validate: resolver.validate,
    files: listSubtitleFiles,
    associate: async (source, paths) => {
      if (backend.mode === 'local') return subtitleDiscovery.associateFiles(source, paths)
      try { return await subtitleStorage.associateRemoteFiles(source, paths, () => resolver.validate(source)) }
      finally { refreshSubtitleFiles(source) }
    },
    remove: async (source, revision) => {
      if (backend.mode === 'local') return subtitleDiscovery.deleteFile(source, revision, subtitleTasks.deleteFile)
      const { files } = await listSubtitleFiles(source)
      const selected = files.find(file => file.deleteRevision === revision)
      if (!selected) throw new Error('字幕或片源已变化，请刷新列表')
      const affected = await subtitleTasks.deleteRemoteFile(source, selected.name, async () => {
        await resolver.validate(source)
        await subtitleStorage.removeRemoteFile(source, selected.name, revision)
      })
      await aiSubtitles.fileRemoved(selected.name, affected)
      refreshSubtitleFiles(source)
    },
    choose: async () => {
      const window = getWindow()
      if (!window || window.isDestroyed()) throw new Error('应用窗口已关闭')
      const result = await dialog.showOpenDialog(window, { title: '关联字幕文件', properties: ['openFile', 'multiSelections'],
        filters: [{ name: '字幕文件', extensions: ['srt', 'ass'] }] })
      return result.canceled ? null : result.filePaths
    },
    changed: source => { if (backend.mode === 'local') refreshSubtitleFiles(source) }
  })
  appCommandAdapter.register(IPC.SUBTITLE_FILES_LIST, subtitleFiles.list)
  appCommandAdapter.register(IPC.SUBTITLE_FILES_ADD, subtitleFiles.add)
  appCommandAdapter.register(IPC.SUBTITLE_FILES_DELETE, subtitleFiles.remove)
  const prepareSubtitles = async (target: PlaybackTarget, signal = new AbortController().signal) => {
    const source = await resolveSubtitleFileSource(target)
    let subtitles: string[] = []
    let release: (() => void) | undefined
    let media: PlaybackSource | undefined
    try {
      const inspection = await subtitleStorage.inspect(source, signal)
      signal.throwIfAborted()
      subtitles = (await listSubtitleFiles(source)).files.map(file => file.name)
      signal.throwIfAborted()
      release = await getLocalModels().acquireSubtitleRuntime()
      signal.throwIfAborted()
      media = await resolver.resolve(target)
      if (source.resumeKey !== media.resumeKey) throw new Error('影片资源已变化，请刷新音轨')
      const metadata = await inspectSubtitleMedia(getLocalModels().subtitleRuntime().paths(), media.locator, AbortSignal.any([signal, AbortSignal.timeout(35000)]), media.mode === 'strm', subtitleProbeKey(media, inspection.anchorRevision))
      await resolver.validate(source)
      const latest = await subtitleStorage.inspect(source, signal)
      if (latest.anchorRevision !== inspection.anchorRevision) throw new Error('片源已变化，请刷新音轨')
      return { source, ...metadata, subtitles, existingFiles: latest.files, anchorRevision: latest.anchorRevision, error: null }
    } catch (cause) {
      return { source, streamRevision: undefined, duration: null, audio: [], subtitles, existingFiles: {}, anchorRevision: undefined,
        error: cause instanceof Error ? cause.message : '无法读取音轨，请检查模型运行环境',
        requiresModelSetup: cause instanceof LocalModelSetupRequired }
    } finally { if (media) resolver.release(media); release?.() }
  }
  appCommandAdapter.register(IPC.SUBTITLE_TASKS_PREPARE, (target, requestId) => inspections.run(requestId, async signal => {
    const { duration, audio, subtitles, existingFiles, error, requiresModelSetup, streamRevision } = await prepareSubtitles(target, signal)
    return { duration, audio, subtitles, existingFiles, error, streamRevision, ...(requiresModelSetup ? { requiresModelSetup } : {}) }
  }))
  appCommandAdapter.register(IPC.SUBTITLE_TASKS_COMMAND, async command => {
    if (command.action === 'enqueue') {
      const prepared = await prepareSubtitles(command.target)
      if (prepared.duration == null) throw new Error(prepared.error ?? '无法读取影片时长')
      if (command.streamRevision !== prepared.streamRevision) throw new Error('视频流内容已变化，请刷新音轨')
      if (!prepared.audio.some(audio => audio.index === command.audioIndex)) throw new Error('所选音轨已变化，请刷新后重试')
      if (!command.replaceRevision && prepared.existingFiles[command.output]) throw new Error('同名字幕已存在，请刷新后选择是否覆盖')
      await subtitleTasks.enqueue(prepared.source, command.audioIndex, prepared.duration, command.output, {
        replaceRevision: command.replaceRevision, anchorRevision: prepared.anchorRevision, streamRevision: prepared.streamRevision
      })
    } else if (command.action === 'bulk') {
      await subtitleTasks.bulkAction(command.operation, command.ids)
    } else if (command.action === 'resolve-conflict') {
      await subtitleTasks.resolveConflict(command.id, command.decision, command.revision)
    } else if (command.action === 'save-as' || command.action === 'export-srt') {
      const job = (await subtitleTasks.snapshot()).tasks.find(job => job.id === command.id)
      if (!job) throw new Error('字幕任务不存在')
      const window = getWindow()
      if (!window || window.isDestroyed()) throw new Error('应用窗口已关闭')
      const srt = command.action === 'export-srt'
      const destination = await subtitleTasks.destination(job.id)
      const selected = await dialog.showSaveDialog(window, { title: srt ? '导出 SRT 字幕' : '保存 AI 字幕（同名文件将替换）',
        defaultPath: srt ? destination.replace(/\.ass$/i, '.srt') : destination,
        filters: [{ name: srt ? 'SRT 字幕' : 'ASS 字幕', extensions: [srt ? 'srt' : 'ass'] }], properties: ['showOverwriteConfirmation'] })
      if (!selected.canceled && selected.filePath) await subtitleTasks.action(job.id, 'retry-save', { filename: selected.filePath, replace: true, srt })
    } else await subtitleTasks.action(command.id, command.action)
    return subtitleTasks.snapshot()
  })
  appCommandAdapter.register(IPC.PLAYBACK_SUBTITLE_REFRESH, async id => {
    if (session.snapshot()?.sessionId !== id) throw new Error('播放会话已变化')
    await subtitleDiscovery.refresh()
    return subtitleDiscovery.notice()
  })
  let openRequest = 0
  function beginOpen() {
    const request = ++openRequest
    session.films.cancelBuild()
    return () => request === openRequest
  }
  const open = async (target: PlaybackTarget | NotePlaybackCommand | (() => Promise<boolean>),
    options?: import('./filmPlayback').FilmOpenOptions, current = beginOpen()): Promise<PlayResult> => {
    runtimePreload.beginPlayback()
    // Stop and newer playback requests also supersede the asynchronous settings read.
    const prior = session.snapshot()?.sessionId
    const catalog = playbackCatalogKey(backend)
    const preferences = await settings.read()
    if (pairingForgotten) return playbackOpenError(new PlaybackFailure('authorization'))
    if (!current() || active !== session || prior !== session.snapshot()?.sessionId ||
      catalog !== playbackCatalogKey(backend)) return { ok: false, error: '播放请求已更新或取消' }
    session.setNetworkSeekPreview(preferences.networkSeekPreview)
    renderMode = forceCpu ? 'cpu' : preferences.playbackRenderMode ?? 'auto'
    const available = availability()
    if (!available.available) return { ok: false, error: available.reason ?? '内置播放不可用' }
    try {
      bind()
      if ('notes' in target && target.catalogId !== backend.identity.catalogId) throw new PlaybackFailure('identity')
      const opened = typeof target === 'function' ? await target()
        : 'notes' in target ? await session.playNotes(target) : await session.open(target, options)
      if (!opened) return { ok: false, error: '播放请求已更新或取消' }
      return { ok: true }
    }
    catch (error) {
      const failure = playbackFailure(error)
      console.warn('[playback] open failed', failure.code)
      return 'notes' in target ? { ok: false, error: failure.message } : playbackOpenError(failure)
    }
  }
  appCommandAdapter.register(IPC.PLAYBACK_OPEN, (target, source) => open(target, { explicitVersion: true, source }))
  appCommandAdapter.register(IPC.PLAYBACK_PROBE_RESOLUTION, command => {
    bind()
    return resolution.run(command)
  })
  appCommandAdapter.register(IPC.PLAYBACK_COVER_FRAME, command => {
    bind()
    return covers.run(command)
  })
  appCommandAdapter.register(IPC.PLAYBACK_NOTE_MOTION, notePreview.motion)
  appCommandAdapter.register(IPC.PLAYBACK_NOTE_PREVIEW, notePreview.run)
  const captureNote = createNoteCapture(backend, resolver, session, native)
  let pendingCapture: ReturnType<typeof captureNote> | undefined
  appCommandAdapter.register(IPC.PLAYBACK_NOTE_CAPTURE, async command => {
    if (pendingCapture) throw new Error('正在保存上一张截图')
    pendingCapture = captureNote(command)
    try { return await pendingCapture }
    finally { pendingCapture = undefined }
  })
  appCommandAdapter.register(IPC.PLAYBACK_NOTE_QUEUE, id => session.noteQueue(id))
  appCommandAdapter.register(IPC.PLAYBACK_NOTES, open)
  appCommandAdapter.register(IPC.PLAYBACK_SEEK_PREVIEW, preview.read)
  appCommandAdapter.register(IPC.PLAYBACK_CONTROL, async (id, command) => {
    if (pendingCapture && (command.kind === 'stop' || command.kind === 'disc')) {
      // Do not tear down the decoder while its last requested frame is being persisted.
      await pendingCapture.catch(() => {})
    }
    if (command.kind === 'seek' || command.kind === 'restart') preview.cancel(id)
    if (session.snapshot()?.sessionId === id && command.kind === 'track' && command.type === 'sub') {
      subtitleDiscovery.selected(command.id)
      if (command.id !== Number.MAX_SAFE_INTEGER) aiSubtitles.selectionChanged()
    }
    return session.control(id, command)
  })
  appCommandAdapter.register(IPC.PLAYBACK_VIEWPORT, viewport => session.viewport(viewport))
  appCommandAdapter.register(IPC.PLAYBACK_CLEAR_PROGRESS, input => {
    if (input.scope === 'current') session.clearProgress(input.sessionId)
    else { progress.clearConfirmed(); session.stopRecording() }
  })
  appCommandAdapter.register(IPC.PLAYBACK_SUBTITLE, async id => {
    if (session.snapshot()?.sessionId !== id) throw new Error('播放会话已变化')
    const window = getWindow()
    if (!window || window.isDestroyed()) return
    const selected = await dialog.showOpenDialog(window, { title: '选择本机外挂字幕', properties: ['openFile'], filters: [{ name: '字幕', extensions: ['srt', 'ass'] }] })
    if (selected.canceled || !selected.filePaths[0]) return
    const file = selected.filePaths[0]
    if (!['.srt', '.ass'].includes(path.extname(file).toLowerCase())) throw new Error('仅支持 SRT / ASS 字幕')
    if (await subtitleDiscovery.manual(id, file)) aiSubtitles.selectionChanged()
  })
  const forgetQueue = (identity: import('@shared/protocol/identity').CatalogIdentity) => {
    if (backend.mode === 'remote' && backend.identity.serverId === identity.serverId && backend.identity.catalogId === identity.catalogId) {
      pairingForgotten = true
      session.stop()
      connectFilms()
    } else queues.forget(identity)
  }
  return { open, beginOpen, forgetQueue }
}
