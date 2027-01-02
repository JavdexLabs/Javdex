import type { PlaybackClip, PlaybackSnapshot, PlaybackTarget } from '@shared/desktop/playback'
import type { VideoNote } from '@shared/videoNotes'
import type { NativePlayback, PreparedClip } from './nativePlayback'
import { notePosition, type NoteQueue } from './notePlayback'
import type { PlaybackSource } from './playbackSource'

export interface ClipPreloadDependencies {
  native: NativePlayback
  canPreloadClip?(): boolean
  readNote?(catalogId: string, id: string): Promise<VideoNote | null>
  resolve(target: PlaybackTarget): Promise<PlaybackSource>
  release?(source: PlaybackSource): void
}

interface Candidate {
  source: PlaybackSource
  player: PreparedClip
  startMs: number
  endMs: number
}
interface Attempt {
  queueId: string
  index: number
  candidate?: Candidate
}

/** Speculation owns at most one grant and never advances the queue or records a failure. */
export function createClipPreloader(deps: ClipPreloadDependencies) {
  let attempt: Attempt | undefined
  function clear(): void {
    const candidate = attempt?.candidate
    attempt = undefined
    if (candidate) {
      try { candidate.player.dispose() } finally { deps.release?.(candidate.source) }
    }
  }
  async function prepare(request: Attempt, queue: NoteQueue, active: PlaybackSource) {
    const ref = queue.command.notes[request.index]
    if ('resourceId' in ref && ref.resourceId === active.target.resourceId) return
    const note = await deps.readNote?.(queue.command.catalogId, ref.id)
    if (request !== attempt) return
    const { target, startMs, endMs } = notePosition(note, ref)
    if (endMs == null || endMs <= startMs || target.resourceId === active.target.resourceId) return
    const source = await deps.resolve(target)
    try {
      if (request !== attempt || source.identityKey !== active.identityKey) return
      const player = deps.native.preloadClip?.(source.locator, startMs)
      if (player) request.candidate = { player, source, startMs, endMs }
    } finally { if (!request.candidate) deps.release?.(source) }
  }
  return {
    clear,
    update(queue: NoteQueue, state: PlaybackSnapshot, source: PlaybackSource) {
      const clip = state.clip
      if (!deps.native.preloadClip || !deps.readNote || !clip || clip.index == null || clip.queueMode === 'one'
        || clip.queueId !== queue.id || clip.ended || state.phase !== 'playing' || state.seeking || state.position == null
        || clip.endMs - state.position * 1000 > 3000 * state.speed || deps.canPreloadClip?.() === false) {
        clear()
        return
      }
      const count = queue.command.notes.length
      const index = clip.queueMode === 'all' ? (clip.index + 1) % count : clip.index + 1
      if (index >= count || index === clip.index || attempt) return
      attempt = { queueId: queue.id, index }
      void prepare(attempt, queue, source).catch(() => { /* The foreground open will retry normally. */ })
    },
    match(target: PlaybackTarget, clip?: PlaybackClip) {
      const candidate = attempt?.candidate
      if (!candidate || !clip || clip.queueId !== attempt?.queueId || clip.index !== attempt?.index
        || clip.startMs !== candidate.startMs || clip.endMs !== candidate.endMs) return
      const previous = candidate.source.target
      if (target.libraryId === previous.libraryId && target.videoId === previous.videoId && target.resourceId === previous.resourceId)
        return candidate
    },
    take(candidate: Candidate) {
      if (attempt?.candidate !== candidate) return
      attempt = undefined
      return candidate.player
    }
  }
}
