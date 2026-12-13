import type { PlaybackDisc } from '../playbackDiscs'
import { isHttpStrmResource } from '../videoResourceLinks'
import type { VideoResourceDetail } from '../videoTypes'

/** Desktop only. Locators, grants and arbitrary mpv commands never cross this interface. */
export type PlaybackPresentation = 'expanded' | 'docked' | 'fullscreen'
/** Drawing path; GPU output may still use software video decoding. */
export type PlaybackRenderMode = 'auto' | 'gpu' | 'cpu'
export interface PlaybackTarget {
  libraryId: number
  videoId: number
  resourceId: number
}
export function canPlayBuiltinResource(resource: Pick<VideoResourceDetail, 'kind' | 'strm_source_path'>): boolean {
  return resource.kind === 'local' || resource.kind === 'direct' || isHttpStrmResource(resource)
}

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
  return !resource.is_missing && resource.projection !== 'vr' &&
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
export type PlaybackControl =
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
export interface PlaybackSnapshot {
  sessionId: string
  target: PlaybackTarget
  title: string
  source: 'local' | 'remote' | 'strm' | 'direct'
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
