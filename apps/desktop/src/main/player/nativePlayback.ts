import type { PlaybackControl, PlaybackSnapshot } from '@shared/desktop/playback'

/** Private seam: renderer cannot see this interface or call native commands. */
export interface NativePlaybackState {
  alive: boolean
  /** Private host initialization; excludes cold library/context loading from media deadlines. */
  initializing?: boolean
  playbackMode?: 'gpu' | 'cpu'
  playbackFallback?: boolean
  playbackFallbackReason?: string
  decoderFallback?: boolean
  displayProbe?: 'pending' | 'passed' | 'not-applicable'
  /** Main-owned shared-texture generation, never a media locator or native FD. */
  sharedTextureSurface?: string
  producerBackend?: 'angle-d3d11'
  producerOutput?: 'direct-shared'
  directOutputFrames?: number
  producerSynchronization?: 'gl-finish'
  producerAdapterSelection?: 'system-default' | 'chromium-active-pci' | 'chromium-active-preference' | 'diagnostic-override'
  producerAdapterName?: string
  producerAdapterLuidLow?: number
  producerAdapterLuidHigh?: number
  producerVendorId?: number
  producerDeviceId?: number
  producerGLVendor?: string
  producerGLRenderer?: string
  producerGLVersion?: string
  producerRenderMajor?: number
  producerRenderMinor?: number
  producerEglRenderNodeVerified?: boolean
  producerTimings?: Record<string, { samples: number; totalMs?: number; meanMs: number; maxMs: number; lastMs: number }>
  decoderDeviceIdentitySource?: 'angle-shared-device' | 'decoded-frame'
  decoderVendorId?: number
  decoderDeviceId?: number
  decoderAdapterLuidLow?: number
  decoderAdapterLuidHigh?: number
  hwdownloadSamples?: number
  hwdownloadTotalUs?: number
  hwdownloadMeanMs?: number
  hwdownloadMaxMs?: number
  nativeFrames?: number
  /** New-frame swaps submitted while the surface is visible; not screen capture proof. */
  presentedFrames?: number
  /** Shared Canvas submission only; physical presentation feedback unavailable. */
  submittedFrames?: number
  frameTimeline?: number
  renderBudgetMs?: number
  submissionLatenessMs?: number
  loadedFiles?: number
  subtitleCommandErrors?: number
  generatedSubtitleCommandErrors?: number
  generatedSubtitleCommandsPending?: number
  generatedSubtitleCommandReplies?: number
  generatedSubtitleOverlayVersion?: number
  generatedSubtitleRevision?: number
  subtitleCommandsPending?: number
  subtitleCommandReplies?: number
  error?: string
  errorKind?: 'format' | 'streams' | 'audio' | 'video' | 'load' | 'native'
  pause?: boolean
  mute?: boolean
  seekable?: boolean
  seeking?: boolean
  'paused-for-cache'?: boolean
  'eof-reached'?: boolean
  'time-pos'?: number
  duration?: number
  volume?: number
  speed?: number
  'sub-delay'?: number
  'sub-font-size'?: number
  width?: number
  height?: number
  'video-codec'?: string
  'audio-codec'?: string
  'hwdec-current'?: string
  'current-ao'?: string
  'frame-drop-count'?: number
  'track-list'?: string
  sid?: string
  aid?: string
  'chapter-list'?: string

}
/** Hidden, paused and without a viewport. Activation transfers ownership to the engine. */
export interface PreparedClip {
  activate(): NativePlaybackState | undefined
  dispose(): void
}
export interface NativePlayback {
  /** False only for a self-driven host; normal state/fault observation remains. */
  renderPolling?: boolean
  create(): void
  preloadClip?(locator: string, startMs: number): PreparedClip | undefined
  load(locator: string, options?: { paused: boolean; startMs?: number }): void
  captureCover?(note?: (seconds: number) => void): Promise<Buffer>
  command(command: PlaybackControl): void
  read(): NativePlaybackState
  viewport(rect: { x: number; y: number; width: number; height: number }, visible: boolean, state: PlaybackSnapshot): void
  render(): void
  addSubtitle(file: string, select?: boolean): void
  removeSubtitleFile?(file: string): Promise<void>
  /** Main-owned ASS timeline and logical file identity; native display never reloads that file. */
  updateGeneratedSubtitle?(file: string, select: boolean, signal: AbortSignal | undefined, document: string): void | Promise<void>
  removeGeneratedSubtitle?(file: string, restoreId: number | null): void | Promise<void>
  generatedSubtitleSelected?(file: string): boolean
  selectedAudioStream?(): number | null
  /** Non-consuming optional-command counter; never drains playback input. */
  subtitleCommandErrors?(): number
  generatedSubtitleCommandErrors?(): number
  destroy(): void
}
