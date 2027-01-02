import { randomUUID } from 'node:crypto'
import { FilmPlayback, type FilmHandoff, type FilmOpenOptions, type FilmPlaybackCatalog } from './filmPlayback'
import { DEFAULT_NETWORK_SEEK_PREVIEW } from '@shared/desktop/settings'
import { initialVrView } from '@shared/desktop/playback'
import type {
  NotePlaybackCommand, PlaybackClip, PlaybackControl, PlaybackSnapshot, PlaybackTarget, PlaybackViewport,
  PlaybackTrack, VideoResolution
} from '@shared/desktop/playback'
import { adjacentDisc, discSeekOffset, discSeekPosition, type PlaybackDisc } from '@shared/playbackDiscs'
import { notePosition, NoteQueue } from './notePlayback'
import { createClipPreloader, type ClipPreloadDependencies } from './clipPreloader'
import type { NativePlaybackState, PreparedClip } from './nativePlayback'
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
interface PlaybackOrigin {
  speed: number
  tracks: PlaybackTrack[]
  target: PlaybackTarget
  positionMs: number
  paused: boolean
  identityKey: string
  resumeKey: string
  started: boolean
}
interface DiscSeek {
  offset: number
  paused: boolean
  duration: number | null
}
interface Dependencies extends ClipPreloadDependencies {
  films?: FilmPlaybackCatalog
  prepareNative?(): Promise<void>
  readNoteSource?(catalogId: string, input: NonNullable<NotePlaybackCommand['reference']>):
    Promise<{ target: PlaybackTarget; revision: string } | null>
  discs?(source: PlaybackSource): Promise<PlaybackDisc[]>
  validate(source: PlaybackSource): Promise<void>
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
  let recordingAllowed = false
  let needsQuality = false
  let sample: { position: number; frames: number; video?: ReturnType<typeof videoSample> } | null = null
  let validation: Promise<void> | null = null
  let lastValidation = 0
  let lastProgressSave = 0
  let savedProgress = ''
  let pendingSeek: { target: number; requestedAt: number } | null = null
  let discSeek: DiscSeek | null = null
  let noteSeek: { startMs: number; paused: boolean; restore?: PlaybackOrigin } | undefined
  let origin: PlaybackOrigin | undefined
  let queue: NoteQueue | undefined
  const preloader = createClipPreloader(deps)
  let viewAdjusted = false
  let subtitleRefresh: { id: number; target: number; requestedAt: number } | null = null
  let openedAt = 0
  let initializing = false
  let networkSeekPreview = DEFAULT_NETWORK_SEEK_PREVIEW
  const now = deps.now ?? Date.now
  const publish = (): void => { deps.changed(snapshot ? structuredClone(snapshot) : null) }
  function destroySource(nextDiscSessionId?: string): void {
    preloader.clear()
    discSeek = null
    noteSeek = undefined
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
    films.stopped()
    // Cancel an in-flight open even when there is no player UI to tear down.
    generation++
    opening = false
    origin = undefined
    queue = undefined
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
    const clip = snapshot.clip
    if (!clip && !started && films.failed(snapshot, message)) {
      publish()
      return
    }
    if (queue && clip?.mode === 'queue' && clip.index != null && !opening) {
      queue.failed(clip.index, message)
      clip.ended = true
      clip.failures = queue.skipped()
      if (clip.index + 1 < queue.command.notes.length) {
        void runQueue(queue, clip.index + 1, origin)
        return
      }
    }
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
    recordingAllowed = false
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
      if (choice == null && disc === null && started && discs.some(d => d.id === active.target.resourceId)) {
        void films.ended()
        return
      }
      if (choice == null && !state.autoAdvance) return
      if (typeof disc === 'string' || !disc?.playable) {
        if (typeof disc === 'string') state.discNotice = disc
        else if (resourceId != null) state.discNotice = '所选分盘不可用，请重新选择'
        if (backwards) seek(0)
        else if (offset != null && duration != null) seek(duration)
        return
      }
      const step = offset == null ? undefined : { offset, paused, duration: disc.durationSeconds }
      await open({ ...state.target, resourceId: disc.id }, request, { change: { previous: state, disc, automatic: resourceId == null, step } })
    } catch (error) {
      if (request === generation && snapshot === state) state.discNotice = playbackFailure(error).message
    } finally {
      if (request === generation && snapshot === state) {
        state.switchingDisc = false
        publish()
      }
    }
  }
  async function runQueue(entries: NoteQueue, index: number, previous: PlaybackOrigin | undefined, step: 1 | -1 = 1, pauseOnStart = false) {
    const request = ++generation
    const priorClip = snapshot?.clip
    opening = true
    try {
      if (!deps.readNote) throw new PlaybackFailure('connection')
      const ok = await entries.play(index, step, !!previous, () => generation === request, deps.readNote,
        (target, clip) => open(target, request, { startMs: clip.startMs, clip, pauseOnStart }))
      if (request !== generation) return false
      preloader.clear()
      if (ok) {
        origin = previous
        queue = entries
      } else if (queue === entries && snapshot?.clip) {
        snapshot.clip.failures = entries.skipped()
        publish()
      } else if (entries.skipped().length) {
        // A decoder may throw during load after it has already replaced the old session.
        if (snapshot?.clip && snapshot.clip !== priorClip) {
          origin = previous
          snapshot.clip.failures = entries.skipped()
          publish()
        }
        throw entries.unavailable()
      }
      return ok
    } finally { if (request === generation) opening = false }
  }

  function restoreTracks(previous: PlaybackTrack[], available: PlaybackTrack[]) {
    for (const type of ['audio', 'sub'] as const) {
      const selected = previous.find(t => t.type === type && t.selected)
      const current = available.find(t => t.type === type && t.selected)
      if (selected?.id === current?.id) continue
      if (!selected) {
        if (type === 'sub') commandNative({ kind: 'track', type, id: null })
        continue
      }
      const match = available.find(t => t.type === type && t.id === selected.id && t.language === selected.language &&
        t.codec === selected.codec && t.title === selected.title)
      if (match) commandNative({ kind: 'track', type, id: match.id })
    }
  }

  async function restoreOrigin(state: PlaybackSnapshot, destination: PlaybackOrigin) {
    const request = ++generation
    opening = true
    try {
      await open(destination.target, request, { startMs: destination.positionMs, restore: destination })
    } catch (error) {
      if (request === generation && snapshot === state) {
        state.discNotice = '无法返回原位置 · ' + playbackFailure(error).message
        publish()
      }
    } finally { if (request === generation) opening = false }
  }

  function control(id: string, command: PlaybackControl): void {
    const state = current(id)
    if (command.kind === 'stop') { stop(); return }
    if (command.kind === 'presentation') {
      if (state.resumePosition != null && command.value === 'fullscreen') return
      if (command.value === 'docked' && state.phase === 'ended' && !state.clip && films.queue.ended) return stop()
      if (state.presentation === command.value) return
      state.presentation = command.value
      state.presentationRevision++
      sequence = -1
      // Hide the old rectangle until a geometry from the new presentation arrives.
      deps.native.viewport({ x: 0, y: 0, width: 1, height: 1 }, false, state)
      if (command.value !== 'fullscreen') deps.focusControls?.()
      deps.presentation(command.value); publish(); return
    }
    if (command.kind === 'clip' && command.action === 'return') {
      if (state.clip && origin && !opening) void restoreOrigin(state, origin)
      return
    }
    if (state.phase === 'error') throw new Error('请关闭后重新检查所选资源')
    if (command.kind === 'clip') {
      if (!state.clip) return
      if (command.action === 'move' || command.action === 'remove') {
        if (!queue || opening || state.clip.mode !== 'queue' || queue.id !== command.queueId) return
        const removing = command.action === 'remove' && state.clip.noteId === command.noteId
        const index = state.clip.index ?? 0
        if (!queue.edit(removing ? { ...state.clip } : state.clip, command.noteId,
          command.action === 'move' ? command.beforeId : undefined)) return
        preloader.clear()
        if (!removing) { publish(); return }
        const count = queue.command.notes.length
        if (!count) return stop()
        const last = index === count
        const pause = last || state.paused || state.clip.ended
        const updated = queue
        void runQueue(updated, last ? index - 1 : index, origin, last ? -1 : 1, pause).then(played => {
          if (!played && queue === updated && snapshot === state && !opening) stop()
        })
        return
      }
      if (command.action === 'mode') {
        if (queue && state.clip.mode === 'queue' && !opening) {
          preloader.clear()
          queue.setMode(command.mode, state.clip)
          publish()
        }
        return
      }
      if (command.action === 'pick') {
        if (queue && state.clip.mode === 'queue' && !opening && queue.id === command.queueId) {
          const index = queue.command.notes.findIndex(row => row.id === command.noteId)
          if (index === state.clip.index && !state.clip.ended) {
            if (state.paused) control(id, { kind: 'pause', paused: false })
          } else if (index >= 0) void runQueue(queue, index, origin)
        }
        return
      }
      if (command.action === 'next' || command.action === 'previous') {
        if (queue && state.clip.mode === 'queue' && state.clip.index != null && !opening) {
          const step = command.action === 'next' ? 1 : -1
          void runQueue(queue, state.clip.index + step, origin, step)
        }
        return
      }
      generation++
      opening = false
      leaveReview(state)
      films.normalViewing(state)
      if (command.action === 'continue') commandNative({ kind: 'pause', paused: false })
      publish()
      return
    }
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
      && !state.clip && state.autoAdvance && source?.disc && deps.discs && !opening) {
      const offset = discSeekOffset(position, state.duration, command.seconds)
      if (offset != null && (offset >= 0 || source.disc.number > 1)) {
        // A held arrow key must not cancel and restart the same lookup on every repeat.
        void changeDisc(state, { offset })
        return
      }
    }
    if (command.kind === 'seek' || command.kind === 'restart' || command.kind === 'pause') {
      if (command.kind !== 'pause' || command.paused) preloader.clear()
      films.cancelCountdown()
      cancelDiscChange()
      state.discNotice = null
    }
    if (command.kind === 'seek') {
      if (!state.seekable) throw new Error('此资源暂不能定位')
      const seconds = command.relative ? (position ?? 0) + command.seconds : command.seconds
      if (state.clip) {
        state.clip.ended = false
        seek(Math.max(state.clip.point ? 0 : state.clip.startMs / 1000, Math.min(state.clip.endMs / 1000, seconds)))
      } else seek(Math.max(0, Math.min(state.duration ?? seconds, seconds)))
    } else if (command.kind === 'restart' || (state.clip?.ended && command.kind === 'pause' && !command.paused)) {
      if (state.clip?.mode === 'queue' && state.clip.ended && queue && !opening) {
        const next = queue.restart()
        void runQueue(next, next.start, origin).catch(error => {
          if (snapshot === state && state.clip) {
            state.clip.failures = next.skipped()
            state.discNotice = playbackFailure(error).message
            publish()
          }
        })
        return
      }
      if (state.clip) state.clip.ended = false
      seek(state.clip ? state.clip.startMs / 1000 : 0)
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
  function leaveReview(state: PlaybackSnapshot): void {
    preloader.clear()
    queue = undefined
    origin = undefined
    delete state.clip
    state.recordingProgress = recordingAllowed
    started = false
    sample = null
  }

  function startNote(state: PlaybackSnapshot, raw: NativePlaybackState): boolean {
    if (!noteSeek || !raw.loadedFiles) return true
    const { startMs, paused, restore } = noteSeek
    const seconds = startMs / 1000
    if (!state.seekable || (state.duration != null && (seconds >= state.duration ||
      state.clip && !state.clip.point && state.clip.endMs > state.duration * 1000))) return false
    noteSeek = undefined
    if (restore) restoreTracks(restore.tracks, tracks(parsedList(raw['track-list'])))
    // Compare at note precision so a rounded mpv clock cannot trigger a second seek.
    if (!state.clip || state.position == null || Math.round(state.position * 1000) !== startMs) seek(seconds)
    if (!paused) commandNative({ kind: 'pause', paused: false })
    return true
  }

  async function open(target: PlaybackTarget, request: number, options: {
    change?: { previous: PlaybackSnapshot; disc: PlaybackDisc; automatic: boolean; step?: DiscSeek }
    startMs?: number
    clip?: PlaybackClip
    pauseOnStart?: boolean
    restore?: PlaybackOrigin
    expectedRevision?: string
    filmHandoff?: FilmHandoff
    valid?: () => boolean
  }): Promise<boolean> {
    const { change, startMs, clip, restore, expectedRevision, filmHandoff, valid } = options
    const stale = () => request !== generation || (valid && !valid())
    const queueTransition = snapshot?.clip?.mode === 'queue' && clip?.mode === 'queue'
    if (source && snapshot && snapshot.phase !== 'error' && snapshot.phase !== 'ended' && source.target.resourceId === target.resourceId
      && source.target.libraryId === target.libraryId && source.target.videoId === target.videoId) {
      await deps.validate(source)
      if (stale() || !snapshot) return false
      preloader.clear()
      if (expectedRevision && source.revision !== expectedRevision) throw new PlaybackFailure('reference')
      if (restore && (source.identityKey !== restore.identityKey || source.resumeKey !== restore.resumeKey)) {
        throw new PlaybackFailure('identity')
      }
      if (snapshot.clip && startMs == null) {
        leaveReview(snapshot)
        if (snapshot.paused) commandNative({ kind: 'pause', paused: !!filmHandoff?.paused })
        publish()
      }
      if (startMs != null) {
        if (snapshot.phase !== 'opening' && (!snapshot.seekable || (snapshot.duration != null &&
          (startMs >= snapshot.duration * 1000 || (clip && !clip.point && clip.endMs > snapshot.duration * 1000))))) {
          throw new PlaybackFailure('notePosition')
        }
        snapshot.resumePosition = null
        if (restore) {
          started = restore.started
          if (snapshot.speed !== restore.speed) {
            commandNative({ kind: 'speed', value: restore.speed })
            snapshot.speed = restore.speed
          }
          if (snapshot.phase !== 'opening') restoreTracks(restore.tracks, snapshot.tracks)
        }
        if (!clip) origin = undefined
        if (clip?.point && snapshot.duration != null) clip.endMs = Math.round(snapshot.duration * 1000)
        snapshot.clip = clip
        snapshot.recordingProgress = !clip && recordingAllowed
        if (snapshot.phase === 'opening') noteSeek = { startMs, paused: !!restore?.paused || !!options.pauseOnStart, restore }
        else {
          seek(startMs / 1000)
          commandNative({ kind: 'pause', paused: !!restore?.paused || !!options.pauseOnStart })
        }
        publish()
        if (queueTransition || snapshot.presentation !== 'docked') return true
      }
      control(snapshot.sessionId, { kind: 'presentation', value: 'expanded' }); return true
    }
    if (deps.prepareNative) {
      await deps.prepareNative()
      if (stale()) return false
    }
    let candidate = preloader.match(target, clip)
    if (candidate) {
      try { await deps.validate(candidate.source) }
      catch {
        if (stale()) return false
        preloader.clear()
        candidate = undefined
      }
      if (stale()) return false
    } else preloader.clear()
    const resolved = candidate?.source ?? await deps.resolve(target)
    let prepared: PreparedClip | undefined
    let adopted = false
    try {
      if (stale()) return false
      if (expectedRevision && resolved.revision !== expectedRevision) throw new PlaybackFailure('reference')
      if (restore && (resolved.identityKey !== restore.identityKey || resolved.resumeKey !== restore.resumeKey)) {
        throw new PlaybackFailure('identity')
      }
      if (change && (resolved.identityKey !== source?.identityKey || !resolved.disc ||
        resolved.disc.version !== source.disc?.version || resolved.disc.number !== change.disc.partNumber)) {
        throw new PlaybackFailure('identity')
      }
      const rememberedVolume = change ? null : await deps.readVolume?.()
      if (stale()) return false
      let progress: { enabled: boolean; point: ResumePoint | null } = { enabled: false, point: null }
      let progressError: string | null = null
      if (deps.progress) {
        try { progress = await deps.progress.prepare(resolved) }
        catch { progressError = '无法读取本机续播记录，本次从头播放且不保存进度' }
      }
      if (stale()) return false
      if (!clip) { saveProgress(true); origin = undefined; queue = undefined }
      recordingAllowed = progress.enabled
      const sessionId = randomUUID()
      // The source selector can open a sibling disc without going through changeDisc.
      // Use the same handoff for the view, player controls and subtitle continuation.
      const previousDisc = sourceOwned && source?.disc && resolved.disc
        && source.identityKey === resolved.identityKey && source.target.libraryId === target.libraryId
        && source.target.videoId === target.videoId && source.disc.version === resolved.disc.version
        ? snapshot : null
      const carriedView = viewAdjusted ? previousDisc?.vrView : undefined
      prepared = candidate && preloader.take(candidate)
      if (candidate && !prepared) return false
      destroySource(previousDisc ? sessionId : undefined); deps.awake(false)
      viewAdjusted = !!carriedView
      source = resolved; sequence = -1; started = restore?.started ?? false; initializing = false; sample = null; validation = null; lastValidation = now(); openedAt = now()
      needsQuality = Boolean(resolved.qualityVersion && deps.qualityDetected)
      sourceOwned = true; adopted = true
      lastProgressSave = now(); savedProgress = ''; pendingSeek = null; subtitleRefresh = null
      const previous = change?.previous ?? (queueTransition || filmHandoff ? snapshot : previousDisc)
      const volume = previous?.volume ?? rememberedVolume ?? 50
      const muted = previous?.muted ?? films.audio?.muted ?? false
      const speed = restore?.speed ?? previous?.speed ?? 1
      const presentation = previous?.presentation === 'docked' && startMs != null && !queueTransition
        ? 'expanded' : previous?.presentation ?? filmHandoff?.presentation ?? 'expanded'
      const point = startMs == null && progress.enabled && !change?.automatic ? progress.point?.position ?? null : null
      const resumePosition = !filmHandoff || filmHandoff.start === 'ask' ? point : null
      // Load paused so a backward step cannot briefly play the beginning of the previous disc.
      discSeek = change?.step ?? null
      noteSeek = startMs == null ? undefined : { startMs, paused: !!restore?.paused || !!options.pauseOnStart, restore }
      if (point != null && filmHandoff?.start === 'resume') noteSeek = { startMs: point * 1000, paused: false }
      const paused = resumePosition != null || discSeek != null || noteSeek != null || !!filmHandoff?.paused
      snapshot = {
        sessionId, target: { ...target }, title: resolved.title, source: resolved.mode,
        vrView: carriedView ?? initialVrView(resolved.projection),
        ...(resolved.mode !== 'local' && { networkSeekPreview }),
        ...(previousDisc && { previousDiscSessionId: previousDisc.sessionId }),
        ...(filmHandoff && previous && !previousDisc && { previousFilmSessionId: previous.sessionId }),
        autoAdvance: previous?.autoAdvance ?? true,
        presentation, presentationRevision: 0, phase: 'opening', paused, seeking: false,
        position: null, duration: null, seekable: false, volume, muted, speed,
        subtitleDelay: null, subtitleSize: null,
        tracks: [], chapters: [], error: null,
        ...(clip && { clip }),
        resumePosition, recordingProgress: progress.enabled && !clip, progressError,
        info: { videoCodec: null, audioCodec: null, width: null, height: null, hardwareDecoder: null, audioOutput: null, droppedFrames: null }
      }
      try {
        let initial: NativePlaybackState | undefined
        if (prepared) {
          try { initial = prepared.activate() }
          catch { /* A lost standby must not fail the foreground open. */ }
          if (!initial) prepared.dispose()
        }
        if (!initial) deps.native.create()
        deps.native.command({ kind: 'volume', value: volume })
        // A paused decoder can present a frame before the first session tick.
        if (!initial) deps.native.load(resolved.locator, {
          paused: paused || muted || speed !== 1,
          ...(clip && { startMs: clip.startMs })
        })
        if (snapshot.vrView && snapshot.vrView.mode !== 'flat') deps.native.command({ kind: 'vr-view', view: snapshot.vrView })
        if (muted) deps.native.command({ kind: 'mute', muted })
        if (speed !== 1) deps.native.command({ kind: 'speed', value: speed })
        if (!paused && (muted || speed !== 1)) deps.native.command({ kind: 'pause', paused: false })
        // Synchronous OS/native loading can delay create before the first
        // tick. The async host initialization has its own bounded deadline.
        openedAt = now()
        if (!change) deps.presentation(presentation)
        if (initial && clip) {
          snapshot.sharedTextureSurface = initial.sharedTextureSurface
          if (initial.loadedFiles && !initial.seeking && initial.seekable) {
            snapshot.position = finite(initial['time-pos'])
            snapshot.duration = finite(initial.duration)
            snapshot.seekable = true
            if (startNote(snapshot, initial)) {
              snapshot.paused = false
              snapshot.phase = initial['paused-for-cache'] ? 'buffering' : 'playing'
            }
          }
        }
        publish(); return true
      } catch {
        const error = new PlaybackFailure('runtime')
        fail(error.message)
        throw error
      }
    } finally {
      if (!adopted && (!candidate || prepared)) {
        try { prepared?.dispose() } finally { deps.release?.(resolved) }
      }
    }
  }
  const films = new FilmPlayback({
    now, stop,
    resume: () => { if (snapshot) control(snapshot.sessionId, { kind: 'pause', paused: false }) },
    current: () => snapshot,
    started: () => started,
    async open(target, valid, filmHandoff) {
      cancelDiscChange()
      const request = ++generation
      opening = true
      try { return await open(target, request, { valid, filmHandoff }) }
      finally { if (request === generation) opening = false }
    }
  }, deps.films)
  return {
    films,
    noteQueue(id: string): NotePlaybackCommand | null {
      return current(id).clip?.mode === 'queue' && queue ? queue.snapshot() : null
    },
    snapshot: (): PlaybackSnapshot | null => snapshot ? structuredClone(snapshot) : null,
    setNetworkSeekPreview(enabled = DEFAULT_NETWORK_SEEK_PREVIEW): void {
      networkSeekPreview = enabled
      if (snapshot && snapshot.source !== 'local' && snapshot.networkSeekPreview !== enabled) {
        snapshot.networkSeekPreview = enabled
        publish()
      }
    },
    async playNotes(command: NotePlaybackCommand): Promise<boolean> {
      if (command.markerSessionId) films.cancelCountdown()
      else films.cancel()
      const leavingQueue = command.reference && snapshot?.clip?.mode === 'queue'
      if (leavingQueue && !command.exitQueue) throw new PlaybackFailure('exitQueue')
      preloader.clear()
      cancelDiscChange()
      const request = ++generation
      opening = true
      try {
        const previous = leavingQueue ? undefined : snapshot?.clip ? origin : snapshot && source && snapshot.position != null && sourceOwned &&
          snapshot.resumePosition == null && snapshot.seekable ? {
            target: { ...snapshot.target }, positionMs: Math.round(snapshot.position * 1000), paused: snapshot.paused,
            speed: snapshot.speed, tracks: snapshot.tracks,
            resumeKey: source.resumeKey, identityKey: source.identityKey, started
          } : undefined
        if (command.mode === 'queue') {
          const entries = new NoteQueue(command)
          return await runQueue(entries, entries.start, previous)
        }
        const { selection, reference } = command
        const fixed = reference && await deps.readNoteSource?.(command.catalogId, reference)
        if (reference && !fixed) throw new PlaybackFailure('reference')
        const note = selection || fixed ? null : await deps.readNote?.(command.catalogId, command.notes[0].id)
        if (request !== generation) return false
        const { target, startMs, endMs } = fixed && reference
          ? { target: fixed.target, startMs: reference.startMs, endMs: reference.endMs }
          : selection ? { target: current(selection.sessionId).target, ...selection } : notePosition(note, command.notes[0])
        if (command.mode === 'jump') {
          if (command.markerSessionId) {
            const active = current(command.markerSessionId)
            if (active.target.resourceId !== target.resourceId || active.target.libraryId !== target.libraryId
              || active.target.videoId !== target.videoId) throw new PlaybackFailure('identity')
          }
          const ok = await open(target, request, { startMs, expectedRevision: fixed?.revision })
          if (ok && request === generation) {
            queue = undefined
            if (!command.markerSessionId && snapshot) films.normalViewing(snapshot)
          }
          return ok
        }
        const point = fixed && endMs == null && command.mode === 'once'
        if (!point && (endMs == null || endMs <= startMs)) throw new PlaybackFailure('noteRange')
        const clip: PlaybackClip = { mode: command.mode, ...(fixed && { reference: true }), ...(point && { point: true }),
          ...(selection && { selection: true }), startMs, endMs: endMs ?? Number.MAX_SAFE_INTEGER, ended: false, canReturn: !!previous }
        try { return await open(target, request, { startMs, clip, expectedRevision: fixed?.revision }) }
        finally {
          if (request === generation && snapshot?.clip === clip) {
            origin = previous
            queue = undefined
          }
        }
      } finally { if (request === generation) opening = false }
    },
    open(target: PlaybackTarget, options?: FilmOpenOptions): Promise<boolean> {
      return films.play(target, options)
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
      const previousPosition = state.position
      state.position = finite(raw['time-pos']); state.duration = finite(raw.duration)
      if (state.clip?.point && state.duration != null) state.clip.endMs = Math.round(state.duration * 1000)
      // The normal two-second tolerance includes both boundaries of a short clip.
      const repeatedEnd = state.clip && state.position != null && state.position === previousPosition &&
        state.position * 1000 >= state.clip.endMs && pendingSeek?.target === state.clip.startMs / 1000
      if (pendingSeek != null && !raw.seeking && state.position != null && !repeatedEnd &&
        Math.abs(state.position - pendingSeek.target) < 2) pendingSeek = null
      if (pendingSeek != null && now() - pendingSeek.requestedAt >= 20000) { fail(new PlaybackFailure('seekTimeout').message); return }
      state.seeking = raw.seeking === true || pendingSeek != null
      state.seekable = raw.seekable === true
      if (!startNote(state, raw)) { fail(new PlaybackFailure('notePosition').message); return }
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
      const clip = state.clip
      if (clip && !state.seeking && !clip.ended &&
        (state.phase === 'ended' || state.position != null && state.position * 1000 >= clip.endMs)) {
        if (clip.mode === 'loop' || clip.queueMode === 'one') {
          seek(clip.startMs / 1000)
          commandNative({ kind: 'pause', paused: false })
          state.phase = 'playing'
          state.paused = false
        } else {
          commandNative({ kind: 'pause', paused: true })
          clip.ended = true
          if (clip.mode === 'queue' && queue && clip.index != null && !opening) void runQueue(queue, clip.index + 1, origin)
          if (clip.point && state.duration == null) clip.endMs = Math.round((state.position ?? 0) * 1000)
          if (!clip.point && state.position !== clip.endMs / 1000) seek(clip.endMs / 1000)
        }
      }
      if (clip?.ended) {
        state.phase = 'paused'
        state.paused = true
        state.position = clip.endMs / 1000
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
      if (queue && !opening) preloader.update(queue, state, activeSource)
      deps.awake(state.phase === 'playing')
      // Rendering a paused first frame and jumping the clock cannot prove actual playback.
      const frames = raw.submittedFrames ?? raw.presentedFrames ?? 0
      if ((!started || needsQuality) && state.resumePosition == null && state.phase === 'playing' && !state.seeking && state.position != null) {
        const video = needsQuality && !initializing && !opening && !state.switchingDisc ? videoSample(raw, trackList) : undefined
        if (sample && frames > sample.frames && state.position > sample.position && state.position - sample.position < 2) {
          if (!started && !state.clip) {
            started = true
            films.started(state)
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
      if (started && !state.clip && previousPhase !== 'playing' && state.phase === 'playing') films.resumed(state)
      saveProgress(state.phase === 'ended' || state.phase === 'paused' && previousPhase !== 'paused')
      if (!validation && now() - lastValidation >= 5000) {
        lastValidation = now()
        const check = deps.validate(activeSource).catch(error => {
          if (source === activeSource) fail(playbackFailure(error, 'identity').message)
        }).finally(() => { if (validation === check) validation = null })
        validation = check
      }
      if (!state.clip && state.phase === 'ended' && (previousPhase === 'playing' || previousPhase === 'buffering')
        && !wasSeeking && !state.seeking && state.resumePosition == null) {
        if (activeSource.disc && (state.autoAdvance || started)) void changeDisc(state)
        else if (!activeSource.disc && started && !opening) void films.ended()
      }
      if (state.phase === 'ended') films.tick()
      if (snapshot === state) publish()
    },
    pause(): void { if (snapshot && snapshot.phase !== 'error') control(snapshot.sessionId, { kind: 'pause', paused: true }) },
    stop
  }
}
