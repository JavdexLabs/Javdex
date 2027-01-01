import type { NotePlaybackCommand, PlaybackClip, PlaybackTarget } from '@shared/desktop/playback'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import { PlaybackFailure, playbackFailure } from './playbackFailure'

export function notePosition(note: VideoNote | null | undefined, ref: VideoNoteVersion) {
  if (!note || note.deletedAt) throw new PlaybackFailure('noteDeleted')
  if (note.status === 'detached') throw new PlaybackFailure('noteDetached')
  if (note.status === 'review') throw new PlaybackFailure('noteReview')
  if (note.status === 'missing') throw new PlaybackFailure('noteMissing')
  if (note.id !== ref.id || note.revision !== ref.revision || note.generation !== ref.generation) {
    throw new PlaybackFailure('noteChanged')
  }
  const { videoId, libraryId, resourceId, startMs } = note
  if (!videoId || !libraryId || !resourceId || startMs == null) throw new PlaybackFailure('resource')
  return { target: { videoId, libraryId, resourceId }, startMs, endMs: note.endMs }
}

export class NoteQueue {
  readonly command: NotePlaybackCommand
  private failures = new Map<number, string>()
  constructor(command: NotePlaybackCommand) {
    this.command = structuredClone(command)
  }

  failed(index: number, reason: string) {
    this.failures.set(index, reason)
  }

  skipped() {
    return Array.from(this.failures, ([index, reason]) => ({ index, reason }))
  }

  unavailable() {
    const error = new PlaybackFailure('noteQueue')
    const reasons = this.skipped().map(item => '第 ' + (item.index + 1) + ' 段 ' + item.reason)
    error.message += '，已跳过 ' + reasons.length + ' 段 · ' + reasons.join('，')
    return error
  }

  async play(from: number, step: 1 | -1, canReturn: boolean, current: () => boolean,
    read: (catalogId: string, id: string) => Promise<VideoNote | null>,
    open: (target: PlaybackTarget, clip: PlaybackClip) => Promise<boolean>) {
    const { notes, catalogId } = this.command
    for (let index = from; current() && index >= 0 && index < notes.length; index += step) {
      const ref = notes[index]
      try {
        const note = await read(catalogId, ref.id)
        if (!current()) return false
        const { target, startMs, endMs } = notePosition(note, ref)
        if (endMs == null || endMs <= startMs) throw new PlaybackFailure('noteRange')
        this.failures.delete(index)
        return await open(target, {
          mode: 'queue', index, total: notes.length, startMs, endMs, ended: false, canReturn, failures: this.skipped()
        })
      } catch (error) {
        if (!current()) return false
        this.failures.set(index, playbackFailure(error).message)
      }
    }
    return false
  }
}
