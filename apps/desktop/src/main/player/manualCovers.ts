import { canPickCover, type CoverFrameCommand, type CoverFrame, type PlaybackTarget } from '@shared/desktop/playback'
import { expectedVideoVersion, type AggregateVersion } from '@shared/protocol/versions'
import type { CatalogBackend } from '../application/catalogBackend'
import type { createPlaybackSession } from './playbackSession'
import type { createPlaybackSourceResolver, PlaybackSource } from './playbackSource'
import type { NativePlayback } from './nativePlayback'
import { createCoverPickerClient } from './coverPickerClient'
import { discardCoverDraft, pinCoverDraft } from './coverDrafts'
import { encodePersonalCover } from './personalCoverCapture'

type Decoder = ReturnType<typeof createCoverPickerClient>
type Image = Awaited<ReturnType<Decoder['read']>>

function openPicker(source: PlaybackSource): Decoder {
  const stream = source.mode === 'strm' || source.mode === 'direct'
  return createCoverPickerClient(source.locator, stream ? 'streamPicker' : 'picker')
}

interface Picker {
  id: string
  decoder: Decoder
  source: PlaybackSource
  version: AggregateVersion
  selected?: Image
  sampled: boolean
  pending?: 'sample' | 'selection'
}

function preview({ bytes, seconds, duration }: Image, version: AggregateVersion): CoverFrame {
  return { image: 'data:image/jpeg;base64,' + bytes.toString('base64'), seconds, duration, version }
}

export function createManualCovers(backend: CatalogBackend, resolver: ReturnType<typeof createPlaybackSourceResolver>,
  session: ReturnType<typeof createPlaybackSession>, native: NativePlayback) {
  let picker: Picker | undefined
  let opening: string | undefined
  let capturing: { id: string; decoder?: Decoder } | undefined
  function cancelCapture(): void {
    capturing?.decoder?.close()
    capturing = undefined
  }
  let timer: NodeJS.Timeout | undefined

  function close(): void {
    clearTimeout(timer)
    opening = undefined
    const old = picker
    picker = undefined
    old?.decoder.close()
    if (old) resolver.release(old.source)
  }
  function dispose(): void {
    close()
    cancelCapture()
    discardCoverDraft(backend)
  }
  async function inspect({ videoId, libraryId, resourceId }: PlaybackTarget) {
    const detail = await backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId })
    const resource = detail?.resources.find(row => row.id === resourceId)
    if (!detail?.personal || detail.id !== videoId || detail.activeLibraryId !== libraryId || detail.has_pending_scrape ||
        !resource || resource.video_id !== videoId || resource.library_id !== libraryId || !canPickCover(resource))
      throw new Error('请选择个人拍摄影片中可用的非 VR 视频来源')
    return expectedVideoVersion(detail).V!
  }

  function pin(id: string, source: PlaybackSource, version: AggregateVersion, bytes: Buffer): void {
    pinCoverDraft(backend, id, {
      videoId: source.target.videoId, bytes, version,
      async validate() {
        const current = await inspect(source.target)
        if (version.generation !== current.generation || version.revision !== current.revision)
          throw new Error('影片已修改，请刷新后重新选取')
        await resolver.validate(source, 'cover')
      }
    })
  }

  async function capture(id: string, sessionId: string): Promise<CoverFrame> {
    const state = session.snapshot()
    if (!state || state.sessionId !== sessionId || state.seeking || !['paused', 'playing'].includes(state.phase) ||
        !native.captureCover) throw new Error('请等待画面加载完毕再取帧')
    const source = session.aiSubtitleSource(sessionId)
    cancelCapture()
    const job: NonNullable<typeof capturing> = { id }
    capturing = job
    try {
      // Submit before any catalog round-trip. The player owns this source and its grant.
      const pixels = await native.captureCover().catch(() => null)
      const version = await inspect(state.target)
      await resolver.validate(source, 'cover')
      const check = () => {
        if (capturing !== job || session.snapshot()?.sessionId !== sessionId) throw new Error('播放画面已变化')
      }
      check()
      let frame: Image
      if (pixels) {
        const bytes = await encodePersonalCover(pixels)
        if (!bytes) throw new Error('无法读取画面')
        frame = { bytes, seconds: state.position ?? 0, duration: state.duration ?? 0 }
      } else {
        // Some zero-copy hardware decoders cannot export screenshot-raw.
        // Seek privately to the position at click time, never move the player.
        if (state.position == null || !state.seekable) throw new Error('当前画面不可读取')
        job.decoder = openPicker(source)
        frame = await job.decoder.read('seek ' + state.position)
      }
      check()
      pin(id, source, version, frame.bytes)
      return preview(frame, version)
    } finally {
      if (capturing === job) cancelCapture()
    }
  }

  async function open(id: string, target: PlaybackTarget): Promise<void> {
    close()
    opening = id
    let source: PlaybackSource | undefined
    try {
      const version = await inspect(target)
      if (opening !== id) throw new Error('已取消选帧')
      source = await resolver.resolve(target, 'media', () => {
        if (opening === id || picker?.id === id) close()
      })
      if (opening !== id) throw new Error('来源已变化')
      const decoder = openPicker(source)
      picker = { id, decoder, source, version, sampled: false }
    } catch (error) {
      if (source) resolver.release(source)
      throw error
    } finally {
      if (opening === id) opening = undefined
    }
  }

  async function run(command: CoverFrameCommand): Promise<CoverFrame | null> {
    const { id, action } = command
    if (action === 'close' || action === 'discard') {
      if (opening === id || picker?.id === id) close()
      if (capturing?.id === id) cancelCapture()
      if (action === 'discard') discardCoverDraft(backend, id)
      return null
    }
    if (action === 'current') return capture(id, command.sessionId)
    if (action === 'open') await open(id, command.target)
    const active = picker
    if (!active || active.id !== id) throw new Error('请重新打开选帧窗口')
    // Pin the displayed JPEG immediately even on slow network storage.
    if (active.pending && !(active.pending === 'sample' && action === 'pin')) throw new Error('正在读取画面')
    if (action === 'pin') {
      if (!active.selected) throw new Error('请先选择画面')
      pin(id, active.source, active.version, active.selected.bytes)
      close()
      return null
    }
    clearTimeout(timer)
    active.pending = action === 'sample' ? 'sample' : 'selection'
    try {
      // A background suggestion may move the decoder, never the selection.
      if (action === 'play' && active.selected && active.selected.seconds >= active.selected.duration)
        await active.decoder.read('seek 0')
      else if (active.sampled && active.selected && action !== 'sample' && action !== 'seek')
        await active.decoder.read('seek ' + active.selected.seconds)
      const request = action === 'seek' || action === 'sample' ? 'seek ' + command.seconds
        : action === 'open' ? 'read' : action
      const frame = await active.decoder.read(request, action === 'sample')
      if (active !== picker) throw new Error('已取消选帧')
      active.sampled = action === 'sample'
      if (!active.sampled) active.selected = frame
      timer = setTimeout(close, 10 * 60_000)
      return preview(frame, active.version)
    } catch (error) {
      if (active === picker) close()
      throw error
    } finally {
      active.pending = undefined
    }
  }
  return { run, dispose }
}
