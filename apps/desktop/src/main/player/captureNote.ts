import { channel } from 'node:diagnostics_channel'
import { screenshotOrigin, type NoteCapture } from '@shared/videoNotes'
import type { CatalogBackend } from '../application/catalogBackend'
import { draftShots } from '../application/noteDraftShots'
import type { createPlaybackSession } from './playbackSession'
import type { createPlaybackSourceResolver } from './playbackSource'
import type { NativePlayback } from './nativePlayback'
import { createCoverPickerClient } from './coverPickerClient'
import { encodePersonalCover } from './personalCoverCapture'

const captures = channel('javdex.playback.note-capture')

export function createNoteCapture(backend: CatalogBackend, resolver: ReturnType<typeof createPlaybackSourceResolver>,
  session: ReturnType<typeof createPlaybackSession>, native: NativePlayback) {
  return async ({ catalogId, sessionId, draftId, selectionStartMs }: NoteCapture) => {
    const drafts = draftShots(backend, catalogId)
    drafts.check(true)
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
      const stream = source.mode === 'strm' || source.mode === 'direct'
      const decoder = createCoverPickerClient(source.locator, stream ? 'streamPicker' : 'picker', true)
      try {
        const result = await decoder.read('note ' + seconds)
        jpeg = result.bytes
        timeMs = Math.round(result.seconds * 1000)
      } finally { decoder.close() }
    }
    const origin = await backend.notes.source({ videoId, resourceId })
    if (!origin || origin.libraryId !== libraryId || origin.revision !== source.revision) throw new Error('截图来源已变化，请重试')
    await resolver.validate(source)
    check()
    const frame = screenshotOrigin(origin, catalogId, timeMs)
    if (!frame.videoTitle) frame.videoTitle = state.title
    const saved = drafts.save(draftId, frame, jpeg, selectionStartMs)
    captures.publish(route)
    return saved
  }
}
