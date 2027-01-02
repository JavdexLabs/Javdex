import { channel } from 'node:diagnostics_channel'
import { screenshotOrigin, type NoteCapture } from '@shared/videoNotes'
import type { CatalogBackend } from '../application/catalogBackend'
import { draftShots } from '../application/noteDraftShots'
import type { createPlaybackSession } from './playbackSession'
import { validPreviewSource } from './seekPreview'
import type { createPlaybackSourceResolver, PlaybackSource } from './playbackSource'
import type { NativePlayback } from './nativePlayback'
import { createCoverPickerClient } from './coverPickerClient'
import { encodePersonalCover } from './personalCoverCapture'

const captures = channel('javdex.playback.note-capture')

async function decode(source: PlaybackSource, seconds: number) {
  const stream = source.mode === 'strm' || source.mode === 'direct'
  const decoder = createCoverPickerClient(source.locator, stream ? 'streamPicker' : 'picker', true)
  try { return await decoder.read('note ' + seconds) }
  finally { decoder.close() }
}

export function createNoteCapture(backend: CatalogBackend, resolver: ReturnType<typeof createPlaybackSourceResolver>,
  session: ReturnType<typeof createPlaybackSession>, native: NativePlayback) {
  return async (command: NoteCapture) => {
    const { catalogId, draftId } = command
    const drafts = draftShots(backend, catalogId)
    drafts.check(true)
    if ('timeMs' in command) {
      const { videoId, resourceId, key, timeMs } = command
      const origin = await backend.notes.source({ videoId, resourceId, key })
      if (!origin) throw new Error('图片来源已变化，请重新选择')
      if (origin.durationMs != null && timeMs >= origin.durationMs) throw new Error('画面时间超出分盘时长')
      drafts.check(true)
      const source = await resolver.resolve({ videoId, resourceId, libraryId: origin.libraryId })
      try {
        drafts.check(true)
        if (!validPreviewSource(source) || source.revision !== origin.revision) throw new Error('无法从该资源读取画面')
        const frame = await decode(source, timeMs / 1000)
        await resolver.validate(source)
        const saved = drafts.save(draftId, screenshotOrigin(origin, catalogId, Math.round(frame.seconds * 1000)), frame.bytes)
        captures.publish('independent')
        return saved
      } finally { resolver.release(source) }
    }
    const { sessionId } = command
    const state = session.snapshot()
    if (!state || state.sessionId !== sessionId || state.seeking || state.position == null ||
      !['paused', 'playing'].includes(state.phase)) throw new Error('请等待画面加载完毕再截图')
    const source = session.currentSource(sessionId)
    if (state.vrView && state.vrView.mode !== 'flat') throw new Error('当前 VR 视角无法准确截图')
    const { libraryId, resourceId, videoId } = state.target
    // Ask the live decoder immediately. A private decoder can seek without disturbing playback.
    let seconds = state.position
    const pixels = await native.captureCover?.(time => { seconds = time }).catch(() => null)
    const check = () => {
      drafts.check(true)
      if (session.snapshot()?.sessionId !== sessionId) throw new Error('播放来源已切换，请重新截图')
    }
    check()
    let jpeg = pixels && await encodePersonalCover(pixels, false, true)
    const route = jpeg ? 'live' : 'independent'
    let timeMs = Math.round(seconds * 1000)
    if (!jpeg) {
      if (!state.seekable) throw new Error('此来源无法取到当前帧，请稍后重试')
      const result = await decode(source, seconds)
      jpeg = result.bytes
      timeMs = Math.round(result.seconds * 1000)
    }
    const origin = await backend.notes.source({ videoId, resourceId })
    if (!origin || origin.libraryId !== libraryId || origin.revision !== source.revision) throw new Error('截图来源已变化，请重试')
    await resolver.validate(source)
    check()
    const frame = screenshotOrigin(origin, catalogId, timeMs)
    if (!frame.videoTitle) frame.videoTitle = state.title
    const saved = drafts.save(draftId, frame, jpeg)
    captures.publish(route)
    return saved
  }
}
