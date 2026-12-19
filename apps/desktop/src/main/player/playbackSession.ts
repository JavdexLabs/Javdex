import { randomUUID } from 'node:crypto'
import { DEFAULT_NETWORK_SEEK_PREVIEW } from '@shared/desktop/settings'
import { initialVrView } from '@shared/desktop/playback'
import { adjacentDisc, discSeekOffset, discSeekPosition, type PlaybackDisc } from '@shared/playbackDiscs'
import type { PlaybackControl, PlaybackSnapshot, PlaybackTarget, PlaybackViewport, PlaybackTrack, VideoResolution } from '@shared/desktop/playback'
import type { NativePlayback, NativePlaybackState } from './nativePlayback'
import type { PlaybackSource } from './playbackSource'
import type { ResumePoint } from './playbackResumeStore'
import { PlaybackFailure, playbackFailure } from './playbackFailure'

const finite = (value: number | undefined): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null
function parsedList(value: string | undefined): Array<Record<string, unknown>> {
  try { const list: unknown = JSON.parse(value ?? '[]'); return Array.isArray(list) ? list.filter(item => item && typeof item === 'object').slice(0, 256) : [] }
  catch { return [] }
}
type TrackList = Array<Record<string, unknown>>
function videoSample(raw: NativePlaybackState, list: TrackList) {
  const { width, height } = raw
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height)
    || width < 1 || height < 1 || width > 65535 || height > 65535) return
  const video = list.find(item => item.type === 'video' && item.selected === true)
  if (!video || video.albumart || video.image) return
  return { width, height, track: video.id }
}
function tracks(list: TrackList): PlaybackTrack[] {
  return list.flatMap(item => {
    if ((item.type !== 'audio' && item.type !== 'sub') || typeof item.id !== 'number') return []
    const count = item['demux-channel-count']
    return [{ id: item.id, type: item.type, title: typeof item.title === 'string' ? item.title.slice(0, 256) : null,
      language: typeof item.lang === 'string' ? item.lang.slice(0, 64) : null,
      codec: typeof item.codec === 'string' ? item.codec.slice(0, 64) : null,
      channelCountHint: item.type === 'audio' && typeof count === 'number' && Number.isInteger(count) && count > 0 && count <= 64 ? count : null,
      selected: item.selected === true }]
  })
}
interface DiscSeek {
  offset: number
  paused: boolean
  duration: number | null
}
interface Dependencies {
  native: NativePlayback
  prepareNative?(): Promise<void>
  resolve(target: PlaybackTarget): Promise<PlaybackSource>
  discs?(source: PlaybackSource): Promise<PlaybackDisc[]>
  validate(source: PlaybackSource): Promise<void>
  release?(source: PlaybackSource): void
  ending?(nextDiscSessionId?: string): void
  changed(state: PlaybackSnapshot | null): void
  presentation(value: PlaybackSnapshot['presentation']): void
  started(source: PlaybackSource): Promise<void>
  qualityDetected?(source: PlaybackSource, size: VideoResolution, current: () => boolean): Promise<void>
  awake(playing: boolean): void
  windowSize(): { width: number; height: number }
  focusControls?(): void
  readVolume?(): Promise<number>
  volumeChanged?(value: number): void
  progress?: {
    prepare(source: PlaybackSource): Promise<{ enabled: boolean; point: ResumePoint | null }>
    save(source: PlaybackSource, point: ResumePoint | null): void
    clear(source: PlaybackSource): void
  }
  now?(): number
}

/** One stable owner. Neither React teardown nor presentation changes owns the decoder. */
export function createPlaybackSession(deps: Dependencies) {
  let source: PlaybackSource | null = null
  let sourceOwned = false
  let snapshot: PlaybackSnapshot | null = null
  let generation = 0
  let opening = false
  let sequence = -1
  let started = false
  let needsQuality = false
  let sample: { position: number; frames: number; video?: ReturnType<typeof videoSample> } | null = null
  let validation: Promise<void> | null = null
  let lastValidation = 0
  let lastProgressSave = 0
  let savedProgress = ''
  let pendingSeek: { target: number; requestedAt: number } | null = null
  let discSeek: DiscSeek | null = null
  let viewAdjusted = false
  let subtitleRefresh: { id: number; target: number; requestedAt: number } | null = null
  let openedAt = 0
  let initializing = false
  let networkSeekPreview = DEFAULT_NETWORK_SEEK_PREVIEW
  const now = deps.now ?? Date.now
  const publish = (): void => { deps.changed(snapshot ? structuredClone(snapshot) : null) }
  function destroySource(nextDiscSessionId?: string): void {
    discSeek = null
    if (!source || !sourceOwned) { deps.native.destroy(); return }
    const previous = source
    sourceOwned = false
    try { deps.ending?.(nextDiscSessionId) }
    finally { try { deps.native.destroy() } finally { deps.release?.(previous) } }
  }
  function saveProgress(force = false): void {
    if (!source || !snapshot || !started || !snapshot.recordingProgress || snapshot.resumePosition != null
      || snapshot.seeking || snapshot.phase === 'error' || snapshot.position == null) return
    if (!force && now() - lastProgressSave < 10000) return
    const point = snapshot.phase === 'ended' ? null : { position: snapshot.position, duration: snapshot.duration }
    const signature = JSON.stringify(point)
    if (signature === savedProgress) return
    lastProgressSave = now()
    try {
      deps.progress?.save(source, point)
      savedProgress = signature
      snapshot.progressError = null
    } catch { snapshot.progressError = '无法保存本机续播进度；播放不受影响' }
  }
  function stop(): void {
    // Cancel an in-flight open even when there is no player UI to tear down.
    generation++
    opening = false
    if (!snapshot) return
    saveProgress(true)
    destroySource()
    deps.focusControls?.()
    deps.awake(false)
    deps.presentation('expanded')
    source = null; snapshot = null; sample = null; started = false; initializing = false; sequence = -1; pendingSeek = null; subtitleRefresh = null; validation = null
    publish()
  }
  function fail(message: string): void {
    if (!snapshot) return
    cancelDiscChange()
    destroySource(); deps.awake(false)
    deps.focusControls?.()
    snapshot.phase = 'error'; snapshot.error = message; snapshot.paused = true
    snapshot.seeking = false; snapshot.resumePosition = null; pendingSeek = null; subtitleRefresh = null; sample = null
    if (snapshot.presentation !== 'expanded') {
      snapshot.presentation = 'expanded'; snapshot.presentationRevision++; sequence = -1
      deps.presentation('expanded')
    }
    publish()
  }
  function commandNative(command: PlaybackControl): void {
    try { deps.native.command(command) }
    catch { const error = new PlaybackFailure('native'); fail(error.message); throw error }
  }
  function seek(seconds: number): void {
    pendingSeek = { target: seconds, requestedAt: now() }
    if (subtitleRefresh) subtitleRefresh.target = seconds
    commandNative({ kind: 'seek', seconds })
    if (snapshot) snapshot.seeking = true
    sample = null
  }
  function current(id: string): PlaybackSnapshot {
    if (!snapshot || snapshot.sessionId !== id) throw new Error('播放会话已结束或被替换')
    return snapshot
  }
  function stopRecording(): void {
    if (!snapshot) return
    snapshot.recordingProgress = false; snapshot.resumePosition = null; snapshot.progressError = null
    publish()
  }
  function cancelDiscChange(): void {
    if (!snapshot?.switchingDisc) return
    generation++
    snapshot.switchingDisc = false
  }
  async function changeDisc(state: PlaybackSnapshot, choice?: { resourceId: number } | { offset: number }): Promise<void> {
    const resourceId = choice && 'resourceId' in choice ? choice.resourceId : undefined
    const offset = choice && 'offset' in choice ? choice.offset : undefined
    if (!source?.disc || !deps.discs || opening || state.switchingDisc || resourceId === state.target.resourceId) return
    const request = ++generation
    const active = source
    const { paused, duration } = state
    state.switchingDisc = true
    state.discNotice = null
    publish()
    try {
      // Re-read the version: it may have been reorganized while this disc was playing.
      const discs = await deps.discs(active)
      if (request !== generation) return
      const backwards = offset != null && offset < 0
      const disc = resourceId == null ? adjacentDisc(discs, active.target.resourceId, backwards ? -1 : 1) : discs.find(d => d.id === resourceId)
      if (typeof disc === 'string' || !disc?.playable) {
        if (typeof disc === 'string') state.discNotice = disc
        else if (resourceId != null) state.discNotice = '所选分盘不可用，请重新选择'
        if (backwards) seek(0)
        else if (offset != null && duration != null) seek(duration)
        return
      }
      const step = offset == null ? undefined : { offset, paused, duration: disc.durationSeconds }
      await open({ ...state.target, resourceId: disc.id }, request, { previous: state, disc, automatic: resourceId == null, step })
    } catch (error) {
      if (request === generation && snapshot === state) state.discNotice = playbackFailure(error).message
    } finally {
      if (request === generation && snapshot === state) {
        state.switchingDisc = false
        publish()
      }
    }
  }
  function control(id: string, command: PlaybackControl): void {
    const state = current(id)
    if (command.kind === 'stop') { stop(); return }
    if (command.kind === 'presentation') {
      if (state.resumePosition != null && command.value === 'fullscreen') return
      if (state.presentation === command.value) return
      state.presentation = command.value
      state.presentationRevision++
      sequence = -1
      // Hide the old rectangle until a geometry from the new presentation arrives.
      deps.native.viewport({ x: 0, y: 0, width: 1, height: 1 }, false, state)
      if (command.value !== 'fullscreen') deps.focusControls?.()
      deps.presentation(command.value); publish(); return
    }
    if (state.phase === 'error') throw new Error('请关闭后重新检查所选资源')
    if (command.kind === 'vr-view') {
      if (state.presentation === 'docked' || state.switchingDisc) return
      const changed = state.vrView?.mode !== command.view.mode || state.vrView.layout !== command.view.layout
      commandNative(command)
      state.vrView = { ...command.view }
      viewAdjusted = true
      // Dragging uses the normal observation cadence, without publishing the entire session per pointer event.
      if (changed) publish()
      return
    }
    if (command.kind === 'autoAdvance') {
      state.autoAdvance = command.enabled
      if (!command.enabled) cancelDiscChange()
      publish(); return
    }
    if (command.kind === 'disc') {
      if (state.phase !== 'opening') void changeDisc(state, command)
      return
    }
    if (command.kind === 'resume') {
      if (state.resumePosition == null || state.phase === 'opening') return
      if (command.choice === 'continue' && !state.seekable) throw new Error('此资源暂不能续播，可选择从头播放')
      if (command.choice === 'continue' && state.duration != null && state.duration - state.resumePosition <= 30) {
        throw new Error('续播位置已不可用，请从头播放')
      }
      if (state.seekable) {
        seek(command.choice === 'continue' ? Math.min(state.resumePosition, state.duration ?? state.resumePosition) : 0)
      }
      commandNative({ kind: 'pause', paused: false })
      state.resumePosition = null; sample = null
      publish(); return
    }
    // Native hotkeys and transport buttons must not bypass the explicit resume decision.
    if (state.resumePosition != null && (command.kind === 'seek' || command.kind === 'restart'
      || command.kind === 'pause' && !command.paused)) return
    if (command.kind === 'track' && command.id !== null && !state.tracks.some(track => track.id === command.id && track.type === command.type)) {
      throw new Error('所选轨道已不可用')
    }
    const position = pendingSeek?.target ?? state.position
    if (command.kind === 'seek' && command.relative && state.seekable && position != null
      && state.autoAdvance && source?.disc && deps.discs && !opening) {
      const offset = discSeekOffset(position, state.duration, command.seconds)
      if (offset != null && (offset >= 0 || source.disc.number > 1)) {
        // A held arrow key must not cancel and restart the same lookup on every repeat.
        void changeDisc(state, { offset })
        return
      }
    }
    if (command.kind === 'seek' || command.kind === 'restart' || command.kind === 'pause') {
      cancelDiscChange()
      state.discNotice = null
    }
    if (command.kind === 'seek') {
      if (!state.seekable) throw new Error('此资源暂不能定位')
      const seconds = command.relative ? (position ?? 0) + command.seconds : command.seconds
      seek(Math.max(0, Math.min(state.duration ?? seconds, seconds)))
    } else if (command.kind === 'restart') {
      seek(0)
      commandNative({ kind: 'pause', paused: false })
    } else {
      commandNative(command)
      // Paused subtitle re-selection can leave an empty decoder even after
      // track selection succeeds (ASS/text as well as PGS). Refresh the same
      // time only after selection feedback, preserving the intended position
      // rather than an intermediate clock from decoder reinit.
      if (command.kind === 'track' && command.type === 'sub') {
        subtitleRefresh = null
        if (command.id !== null && state.paused && state.seekable && state.position != null && state.resumePosition == null
          && state.phase !== 'opening' && state.phase !== 'ended') {
          const track = state.tracks.find(track => track.type === 'sub' && track.id === command.id)
          if (track && !track.selected) {
            subtitleRefresh = { id: command.id, target: pendingSeek?.target ?? state.position, requestedAt: now() }
            state.seeking = true; sample = null
          }
        }
      }
      if (command.kind === 'pause' && !command.paused) subtitleRefresh = null
      if (command.kind === 'volume') deps.volumeChanged?.(command.value)
      if (command.kind === 'pause' && command.paused) saveProgress(true)
    }
  }
  async function open(target: PlaybackTarget, request: number, change?: {
    previous: PlaybackSnapshot; disc: PlaybackDisc; automatic: boolean; step?: DiscSeek
  }): Promise<boolean> {
    if (source && snapshot && snapshot.phase !== 'error' && source.target.resourceId === target.resourceId
      && source.target.libraryId === target.libraryId && source.target.videoId === target.videoId) {
      await deps.validate(source)
      if (request !== generation || !snapshot) return false
      control(snapshot.sessionId, { kind: 'presentation', value: 'expanded' }); return true
    }
    if (deps.prepareNative) {
      await deps.prepareNative()
      if (request !== generation) return false
    }
    const resolved = await deps.resolve(target)
    let adopted = false
    try {
      if (request !== generation) return false
      if (change && (resolved.identityKey !== source?.identityKey || !resolved.disc ||
        resolved.disc.version !== source.disc?.version || resolved.disc.number !== change.disc.partNumber)) {
        throw new PlaybackFailure('identity')
      }
      const rememberedVolume = change ? null : await deps.readVolume?.()
      if (request !== generation) return false
      let progress: { enabled: boolean; point: ResumePoint | null } = { enabled: false, point: null }
      let progressError: string | null = null
      if (deps.progress) {
        try { progress = await deps.progress.prepare(resolved) }
        catch { progressError = '无法读取本机续播记录，本次从头播放且不保存进度' }
      }
      if (request !== generation) return false
      saveProgress(true)
      const sessionId = randomUUID()
      // The source selector can open a sibling disc without going through changeDisc.
      // Use the same handoff for the view, player controls and subtitle continuation.
      const previousDisc = sourceOwned && source?.disc && resolved.disc
        && source.identityKey === resolved.identityKey && source.target.libraryId === target.libraryId
        && source.target.videoId === target.videoId && source.disc.version === resolved.disc.version
        ? snapshot : null
      const carriedView = viewAdjusted ? previousDisc?.vrView : undefined
      destroySource(previousDisc ? sessionId : undefined); deps.awake(false)
      viewAdjusted = !!carriedView
      source = resolved; sequence = -1; started = false; initializing = false; sample = null; validation = null; lastValidation = now(); openedAt = now()
      needsQuality = Boolean(resolved.qualityVersion && deps.qualityDetected)
      sourceOwned = true; adopted = true
      lastProgressSave = now(); savedProgress = ''; pendingSeek = null; subtitleRefresh = null
      const previous = change?.previous ?? previousDisc
      const volume = previous?.volume ?? rememberedVolume ?? 50
      const muted = previous?.muted ?? false
      const speed = previous?.speed ?? 1
      const presentation = previous?.presentation ?? 'expanded'
      const resumePosition = progress.enabled && !change?.automatic ? progress.point?.position ?? null : null
      // Load paused so a backward step cannot briefly play the beginning of the previous disc.
      discSeek = change?.step ?? null
      const paused = resumePosition != null || discSeek != null
      snapshot = {
        sessionId, target: { ...target }, title: resolved.title, source: resolved.mode,
        vrView: carriedView ?? initialVrView(resolved.projection),
        ...(resolved.mode !== 'local' && { networkSeekPreview }),
        ...(previousDisc && { previousDiscSessionId: previousDisc.sessionId }),
        autoAdvance: previous?.autoAdvance ?? true,
        presentation, presentationRevision: 0, phase: 'opening', paused, seeking: false,
        position: null, duration: null, seekable: false, volume, muted, speed,
        subtitleDelay: null, subtitleSize: null,
        tracks: [], chapters: [], error: null,
        resumePosition, recordingProgress: progress.enabled, progressError,
        info: { videoCodec: null, audioCodec: null, width: null, height: null, hardwareDecoder: null, audioOutput: null, droppedFrames: null }
      }
      try {
        deps.native.create()
        deps.native.command({ kind: 'volume', value: volume })
        deps.native.load(resolved.locator, { paused: paused || muted || speed !== 1 })
        if (snapshot.vrView && snapshot.vrView.mode !== 'flat') deps.native.command({ kind: 'vr-view', view: snapshot.vrView })
        if (muted) deps.native.command({ kind: 'mute', muted })
        if (speed !== 1) deps.native.command({ kind: 'speed', value: speed })
        if (!paused && (muted || speed !== 1)) deps.native.command({ kind: 'pause', paused: false })
        // Synchronous OS/native loading can delay create before the first
        // tick. The async host initialization has its own bounded deadline.
        openedAt = now()
        if (!change) deps.presentation(presentation)
        publish(); return true
      } catch {
        const error = new PlaybackFailure('runtime')
        fail(error.message)
        throw error
      }
    } finally { if (!adopted) deps.release?.(resolved) }
  }
  return {
    snapshot: (): PlaybackSnapshot | null => snapshot ? structuredClone(snapshot) : null,
    setNetworkSeekPreview(enabled = DEFAULT_NETWORK_SEEK_PREVIEW): void {
      networkSeekPreview = enabled
      if (snapshot && snapshot.source !== 'local' && snapshot.networkSeekPreview !== enabled) {
        snapshot.networkSeekPreview = enabled
        publish()
      }
    },
    async open(target: PlaybackTarget): Promise<boolean> {
      cancelDiscChange()
      const request = ++generation
      opening = true
      try { return await open(target, request) }
      finally { if (request === generation) opening = false }
    },
    control,
    fail,
    stopRecording,
    clearProgress(id: string): void {
      current(id)
      if (!source) throw new Error('播放会话已结束')
      deps.progress?.clear(source)
      stopRecording()
    },
    viewport(viewport: PlaybackViewport): void {
      if (!snapshot || viewport.sessionId !== snapshot.sessionId || viewport.presentation !== snapshot.presentation
        || viewport.presentationRevision !== snapshot.presentationRevision
        || viewport.sequence <= sequence) return
      sequence = viewport.sequence
      const { width, height } = deps.windowSize()
      const rect = viewport.rect
      const valid = rect.width >= 1 && rect.height >= 1 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height + 1
      deps.native.viewport(valid ? rect : { x: 0, y: 0, width: 1, height: 1 }, viewport.visible && valid, snapshot)
    },
    addSubtitle(id: string, file: string, select = true): void { current(id); deps.native.addSubtitle(file, select) },
    subtitleNotice(value: string | null): void {
      if (snapshot && (snapshot.subtitleNotice ?? null) !== value) { snapshot.subtitleNotice = value; publish() }
    },
    currentSource(id: string): PlaybackSource {
      current(id)
      if (!source) throw new Error('播放会话已结束')
      return structuredClone(source)
    },
    tick(): void {
      if (!snapshot || !source || snapshot.phase === 'error') return
      const state = snapshot
      const activeSource = source
      const previousPhase = state.phase
      const wasSeeking = state.seeking
      const raw = deps.native.read()
      if (!raw.alive) { fail(new PlaybackFailure('native').message); return }
      if (raw.error) {
        const reason = raw.errorKind ?? 'load'
        const streamError = activeSource.mode === 'strm' ? 'strmLoad' : activeSource.mode === 'direct' ? 'directLoad' : null
        const loadFailed = reason === 'load' || reason === 'format' || reason === 'streams'
        fail(new PlaybackFailure(streamError && loadFailed ? streamError : reason).message)
        return
      }
      // A replacement decoder can report loadedFiles=0 until its load replies.
      // Give that one backend transition a fresh deadline, not the old movie's.
      if (raw.playbackMode === 'cpu' && raw.playbackFallback && state.info.playbackMode !== 'cpu') openedAt = now()
      if (initializing && !raw.initializing) openedAt = now()
      initializing = raw.initializing === true
      state.paused = raw.pause ?? state.paused
      state.phase = raw['eof-reached'] ? 'ended' : raw.loadedFiles ? raw['paused-for-cache'] ? 'buffering' : state.paused ? 'paused' : 'playing' : 'opening'
      if (state.phase === 'opening' && !initializing && now() - openedAt >= 30000) { fail(new PlaybackFailure('openingTimeout').message); return }
      state.position = finite(raw['time-pos']); state.duration = finite(raw.duration)
      if (pendingSeek != null && !raw.seeking && state.position != null && Math.abs(state.position - pendingSeek.target) < 2) pendingSeek = null
      if (pendingSeek != null && now() - pendingSeek.requestedAt >= 20000) { fail(new PlaybackFailure('seekTimeout').message); return }
      state.seeking = raw.seeking === true || pendingSeek != null
      state.seekable = raw.seekable === true
      if (discSeek && raw.loadedFiles) {
        const step = discSeek
        discSeek = null
        const target = discSeekPosition(step.offset, state.duration ?? step.duration)
        if (target == null || (target > 0 && !state.seekable)) {
          state.discNotice = '此分盘暂不能定位，已暂停在开头'
        } else {
          if (target > 0) seek(target)
          if (!step.paused) commandNative({ kind: 'pause', paused: false })
        }
      }
      state.volume = finite(raw.volume) ?? state.volume; state.muted = raw.mute ?? false; state.speed = finite(raw.speed) ?? state.speed
      state.subtitleDelay = finite(raw['sub-delay']); state.subtitleSize = finite(raw['sub-font-size'])
      const trackList = parsedList(raw['track-list'])
      state.tracks = tracks(trackList)
      const refresh = subtitleRefresh
      if (refresh) {
        if (!state.paused || !state.seekable || state.phase === 'ended' || state.resumePosition != null) subtitleRefresh = null
        else if (state.tracks.some(track => track.type === 'sub' && track.id === refresh.id && track.selected)) {
          const target = pendingSeek?.target ?? refresh.target
          subtitleRefresh = null
          seek(target)
        } else if (now() - refresh.requestedAt >= 20000) { fail(new PlaybackFailure('seekTimeout').message); return }
      }
      state.seeking ||= subtitleRefresh != null
      state.chapters = parsedList(raw['chapter-list']).flatMap((chapter, index) => typeof chapter.time === 'number'
        ? [{ title: typeof chapter.title === 'string' ? chapter.title.slice(0, 256) : `章节 ${index + 1}`, time: chapter.time }] : [])
      state.info = { videoCodec: raw['video-codec'] ?? null, audioCodec: raw['audio-codec'] ?? null,
        width: finite(raw.width), height: finite(raw.height), hardwareDecoder: raw['hwdec-current'] ?? null,
        playbackMode: raw.playbackMode, playbackFallback: raw.playbackFallback,
        ...(raw.playbackMode ? { playbackDiagnostics: {
          decoding: raw['hwdec-current'] ? raw['hwdec-current'] === 'no' ? 'software' as const : 'hardware' as const : 'unknown' as const,
          decoderFallback: raw.decoderFallback ?? false, displayProbe: raw.displayProbe ?? 'not-applicable' as const,
          fallbackReason: raw.playbackFallbackReason ?? null
        } } : {}),
        audioOutput: raw['current-ao'] ?? null, droppedFrames: finite(raw['frame-drop-count']) }
      state.sharedTextureSurface = raw.sharedTextureSurface
      deps.awake(state.phase === 'playing')
      // Rendering a paused first frame and jumping the clock cannot prove actual playback.
      const frames = raw.submittedFrames ?? raw.presentedFrames ?? 0
      if ((!started || needsQuality) && state.resumePosition == null && state.phase === 'playing' && !state.seeking && state.position != null) {
        const video = needsQuality && !initializing && !opening && !state.switchingDisc ? videoSample(raw, trackList) : undefined
        if (sample && frames > sample.frames && state.position > sample.position && state.position - sample.position < 2) {
          if (!started) {
            started = true
            void deps.started(activeSource).catch(() => { /* Playback must remain usable if optional business work fails. */ })
          }
          // Dimensions may arrive later than playback start. Require two matching observations on the same video track.
          if (video && sample.video && video.track === sample.video.track
            && video.width === sample.video.width && video.height === sample.video.height) {
            needsQuality = false
            const request = generation
            const current = (): boolean => request === generation && sourceOwned && source === activeSource && snapshot === state
            const size = { width: video.width, height: video.height }
            void Promise.resolve().then(() => current() ? deps.qualityDetected?.(activeSource, size, current) : undefined)
              .catch(() => { /* Optional metadata can retry on the next playback. */ })
          }
        }
        sample = { frames, position: state.position, video }
      } else sample = null
      saveProgress(state.phase === 'ended' || state.phase === 'paused' && previousPhase !== 'paused')
      if (!validation && now() - lastValidation >= 5000) {
        lastValidation = now()
        const check = deps.validate(activeSource).catch(error => {
          if (source === activeSource) fail(playbackFailure(error, 'identity').message)
        }).finally(() => { if (validation === check) validation = null })
        validation = check
      }
      if (state.phase === 'ended' && (previousPhase === 'playing' || previousPhase === 'buffering')
        && !wasSeeking && !state.seeking && state.resumePosition == null && state.autoAdvance && activeSource.disc) {
        void changeDisc(state)
      }
      if (snapshot === state) publish()
    },
    pause(): void { if (snapshot && snapshot.phase !== 'error') control(snapshot.sessionId, { kind: 'pause', paused: true }) },
    stop
  }
}
