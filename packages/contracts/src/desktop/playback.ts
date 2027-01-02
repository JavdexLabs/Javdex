import type { PlaybackDisc } from '../playbackDiscs'
import { canPlayBuiltinResource } from '../videoResourceLinks'
import { isVrProjection, type VideoResourceDetail } from '../videoTypes'

/** Desktop only. Locators, grants and arbitrary mpv commands never cross this interface. */
export type PlaybackPresentation = 'expanded' | 'docked' | 'fullscreen'
/** Drawing path; GPU output may still use software video decoding. */
export type PlaybackRenderMode = 'auto' | 'gpu' | 'cpu'
export interface PlaybackTarget {
  libraryId: number
  videoId: number
  resourceId: number
}
export { canPlayBuiltinResource }

export function playbackDiscs(resources: VideoResourceDetail[], target: PlaybackTarget): PlaybackDisc[] {
  const rows = resources.filter(r => r.library_id === target.libraryId && r.video_id === target.videoId)
  const current = rows.find(r => r.id === target.resourceId)
  if (!current?.version_key || !current.part_number) return []
  return rows.flatMap(r => r.version_key === current.version_key && r.part_number ? [{
    id: r.id, partNumber: r.part_number, durationSeconds: r.duration_seconds,
    playable: !r.is_missing && canPlayBuiltinResource(r)
  }] : []).sort((a, b) => a.partNumber - b.partNumber)
}

export type ResolutionProbeCommand =
  | { id: string; action: 'probe'; target: PlaybackTarget }
  | { id: string; action: 'cancel' }
export interface VideoResolution {
  width: number
  height: number
}

type VideoSource = Pick<import('../videoTypes').VideoResourceDetail, 'kind' | 'strm_source_path' | 'is_missing'>

export function isAvailableVideoFile(resource: VideoSource): boolean {
  return resource.kind === 'local' && !resource.strm_source_path && !resource.is_missing
}

// Both STRM targets and manually added HTTP endpoints can lack a video extension.
export function canProbeResolution(resource: VideoSource): boolean {
  return isAvailableVideoFile(resource) || (!resource.is_missing && (resource.kind === 'direct' || resource.kind === 'web'))
}

export function canPickCover(resource: VideoSource & Pick<VideoResourceDetail, 'projection'>): boolean {
  return !resource.is_missing && !isVrProjection(resource.projection) &&
    (resource.kind === 'local' ? !resource.strm_source_path : canPlayBuiltinResource(resource))
}
export type CoverFrameCommand =
  | { id: string; action: 'open'; target: PlaybackTarget }
  | { id: string; action: 'current'; sessionId: string }
  | { id: string; action: 'seek' | 'sample'; seconds: number }
  | { id: string; action: 'play' | 'pause' | 'read' | 'previous' | 'next' | 'pin' | 'close' | 'discard' }
export interface CoverFrame {
  image: string
  seconds: number
  duration: number
  version: import('../protocol/versions').AggregateVersion
}
export type PlaybackClearProgress = { scope: 'all' } | { scope: 'current'; sessionId: string }
export interface PlaybackViewport {
  sessionId: string
  presentationRevision: number
  sequence: number
  presentation: PlaybackPresentation
  rect: { x: number; y: number; width: number; height: number }
  visible: boolean
}
export interface VrView {
  mode: 'flat' | 'vr180' | 'vr360'
  layout: 'mono' | 'sbs' | 'tb'
  yaw: number
  pitch: number
}
export function initialVrView(projection: VideoResourceDetail['projection']): VrView {
  const mode = projection === 'vr180' || projection === 'vr360' ? projection : 'flat'
  return { mode, layout: mode === 'vr180' ? 'sbs' : 'mono', yaw: 0, pitch: 0 }
}
export type PlaybackControl =
  | { kind: 'vr-view'; view: VrView }
  | { kind: 'pause'; paused: boolean }
  | { kind: 'seek'; seconds: number; relative?: boolean }
  | { kind: 'volume'; value: number }
  | { kind: 'mute'; muted: boolean }
  | { kind: 'speed'; value: number }
  | { kind: 'track'; type: 'audio' | 'sub'; id: number | null }
  | { kind: 'subtitle-delay'; seconds: number }
  | { kind: 'subtitle-size'; value: number }
  | { kind: 'presentation'; value: PlaybackPresentation }
  | { kind: 'disc'; resourceId: number }
  | { kind: 'autoAdvance'; enabled: boolean }
  | { kind: 'clip'; action: 'move'; queueId: string; noteId: string; beforeId: string | null }
  | { kind: 'clip'; action: 'remove'; queueId: string; noteId: string }
  | { kind: 'clip'; action: 'mode'; mode: ClipQueueMode }
  | { kind: 'clip'; action: 'pick'; queueId: string; noteId: string }
  | { kind: 'clip'; action: 'continue' | 'return' | 'next' | 'previous' | 'exit' }
  | { kind: 'restart' }
  | { kind: 'resume'; choice: 'continue' | 'start' }
  | { kind: 'stop' }
export interface PlaybackTrack {
  id: number
  type: 'audio' | 'sub'
  title: string | null
  language: string | null
  codec: string | null
  /** Container metadata hint, not decoded channels or the device output layout. */
  channelCountHint: number | null
  selected: boolean
}
export type ClipQueueMode = 'sequential' | 'all' | 'one' | 'shuffle'
export interface PlaybackClip {
  reference?: boolean
  point?: boolean
  selection?: boolean
  queueId?: string
  queueMode?: ClipQueueMode
  playlistId?: string
  noteId?: string
  remainingMs?: number
  nextTitle?: string
  canReturn: boolean
  index?: number
  total?: number
  failures?: { index: number; reason: string }[]
  mode: Exclude<NotePlaybackCommand['mode'], 'jump'>
  startMs: number
  endMs: number
  ended: boolean
}
export interface PlaybackSnapshot {
  clip?: PlaybackClip
  sessionId: string
  target: PlaybackTarget
  title: string
  source: 'local' | 'remote' | 'strm' | 'direct'
  /** Session-local projection for any video. Missing values mean the original frame. */
  vrView?: VrView
  networkSeekPreview?: boolean
  presentation: PlaybackPresentation
  presentationRevision: number
  phase: 'opening' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error'
  /** Shared display generation. Never a locator or platform GPU handle. */
  sharedTextureSurface?: string
  paused: boolean
  seeking: boolean
  position: number | null
  duration: number | null
  seekable: boolean
  volume: number
  muted: boolean
  speed: number
  subtitleDelay: number | null
  /** Disc changes replace the decoder but share one viewing history entry. */
  previousDiscSessionId?: string
  /** Preserve the viewing surface across films, without inheriting disc-specific settings. */
  previousFilmSessionId?: string
  autoAdvance?: boolean
  switchingDisc?: boolean
  discNotice?: string | null
  subtitleNotice?: string | null
  subtitleSize: number | null
  tracks: PlaybackTrack[]
  chapters: Array<{ title: string; time: number }>
  error: string | null
  resumePosition: number | null
  recordingProgress: boolean
  progressError: string | null
  info: {
    videoCodec: string | null
    audioCodec: string | null
    width: number | null
    height: number | null
    playbackMode?: 'gpu' | 'cpu'
    playbackFallback?: boolean
    playbackDiagnostics?: {
      decoding: 'hardware' | 'software' | 'unknown'
      /** Observed hardware-to-software transition, not a diagnosis of its cause. */
      decoderFallback: boolean
      displayProbe: 'pending' | 'passed' | 'not-applicable'
      fallbackReason: string | null
    }
    hardwareDecoder: string | null
    audioOutput: string | null
    droppedFrames: number | null
  }
}
/** Main-process publication order, including stopped/null states and replacement sessions. */
export interface PlaybackObservation { revision: number; snapshot: PlaybackSnapshot | null }
export interface PlaybackAvailability { available: boolean; reason: string | null }

export type NoteMotionCommand =
  | { action: 'start'; requestId: string; catalogId: string; ref: import('../videoNotes').VideoNoteVersion; manual?: boolean }
  | { action: 'next' | 'stop'; requestId: string }

export interface NoteMotionFrame { image: string; positionMs: number; startMs: number; endMs: number }

export type NotePreviewCommand =
  | { action: 'cover'; requestId: string; catalogId: string; videoId: number; resourceId: number; timeMs: number }
  | { action: 'read'; requestId: string; catalogId: string; ref: import('../videoNotes').VideoNoteVersion; regenerate?: boolean }
  | { action: 'cancel'; requestId: string }
  | { action: 'clear' }

export interface NotePlaybackCommand {
  /** Populated only on queue readback, in the latest manual arrangement. */
  originalIds?: string[]
  markerSessionId?: string
  exitQueue?: boolean
  reference?: import('../noteTimeReference').TimeReference
  selection?: { sessionId: string; startMs: number; endMs: number }
  catalogId: string
  mode: 'jump' | 'once' | 'loop' | 'queue'
  queueMode?: ClipQueueMode
  playlistId?: string
  startId?: string
  notes: (import('../videoNotes').VideoNoteVersion | import('../clipPlaylists').ClipQueueEntry)[]
}
