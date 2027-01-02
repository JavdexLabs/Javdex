import { attachmentUses, editSpans, imageUses } from '../../../noteMarkdown'
import { formatNoteTime } from '@shared/videoNoteTime'
import { hashKey } from '@tanstack/react-query'
import { z } from 'zod'
import { clipPlaylistRefSchema, type ClipPlaylistRef } from '@shared/clipPlaylists'
import { noteScreenshotSchema, videoNoteVersionSchema, type NoteDraftShot, type NoteScreenshotInput, type VideoNote } from '@shared/videoNotes'
import { api } from '../api'

const attachmentSchema = noteScreenshotSchema.extend({
  fromNoteId: z.uuid().optional(), draftId: z.uuid().optional()
})
export type Attachment = z.infer<typeof attachmentSchema>

export const draftPrefix = 'video-note:v1:'

const draftSchema = z.strictObject({
  basis: z.object({ resourceId: z.int(), key: z.string(), offsetMs: z.int() }).optional(),
  removed: z.array(attachmentSchema),
  shots: z.array(attachmentSchema),
  ref: videoNoteVersionSchema.optional(),
  range: z.boolean().optional(),
  coverMs: z.int().nonnegative().nullable().optional(),
  updatedAt: z.iso.datetime(),
  disc: z.int().positive().optional(), start: z.string(), end: z.string(), title: z.string(), body: z.string(),
  tags: z.object({ input: z.string(), values: z.array(z.string()) })
})

export function readDraft(key: string) {
  try {
    return draftSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null')).data
  } catch { return undefined }
}

export function writeDraft(key: string, fields: Omit<z.infer<typeof draftSchema>, 'updatedAt'>) {
  localStorage.setItem(key, JSON.stringify({ ...fields, updatedAt: new Date().toISOString() }))
}

export function frameDraftKey(catalogId: string, videoId: number, id: string) {
  return draftPrefix + JSON.stringify([catalogId, videoId, null, null, null, id])
}

export function fromFrame({ id, draftId, origin, bytes }: NoteDraftShot): Attachment {
  return { id, draftId, origin, bytes, imagePath: null, caption: '' }
}

export function fromSaved(note?: VideoNote): Attachment[] {
  return note?.screenshots?.map(shot => ({ ...shot, fromNoteId: note.id })) ?? []
}

export async function prepareShots(catalogId: string, shots: Attachment[], op: string): Promise<NoteScreenshotInput[]> {
  const ids = shots.filter(shot => shot.draftId).map(shot => shot.id)
  const uploads = ids.length ? await api.notes.stageDraftShots(catalogId, ids, op) : []
  const ready = new Map(uploads.map(item => [item.id, item]))
  return shots.map(({ id, caption, display, fromNoteId }) => {
    if (fromNoteId) return { id, caption, display, fromNoteId }
    const uploaded = ready.get(id)
    if (!uploaded) throw new Error('截图尚未上传完成，请重试')
    return { ...uploaded, caption, display }
  })
}

const attemptSchema = z.object({
  signature: z.string(), operationId: z.uuid(), playlists: z.array(clipPlaylistRefSchema).optional()
})
export type SaveAttempt = z.infer<typeof attemptSchema>

export async function saveAttempt(key: string, input: unknown, pending: { current?: SaveAttempt }, playlists?: ClipPlaylistRef[]) {
  // The original write may itself have advanced the chosen playlists. Replay its exact revisions
  // when the user resubmits the same draft and destinations after an unknown outcome.
  const destinations = playlists?.map(row => row.id).sort()
  const bytes = new TextEncoder().encode(hashKey([input, destinations]))
  const signature = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.')
  if (pending.current?.signature === signature) return pending.current
  try {
    const previous = attemptSchema.safeParse(JSON.parse(localStorage.getItem(key + ':attempt') ?? 'null')).data
    if (previous?.signature === signature) {
      pending.current = previous
      return previous
    }
  } catch { /* A full or unavailable draft store must not block explicit saves. */ }
  pending.current = { signature, operationId: crypto.randomUUID(), playlists }
  try { localStorage.setItem(key + ':attempt', JSON.stringify(pending.current)) }
  catch { /* The editor retains the operation id for manual retry. */ }
  return pending.current
}

export async function discardFrames(catalogId: string, shots: Attachment[]) {
  const ids = shots.filter(shot => shot.draftId).map(shot => shot.id)
  if (ids.length) await api.notes.discardDraftShots(catalogId, ids)
}

export function imageMarkup(shot: Attachment, index: number) {
  return `![画面 ${formatNoteTime(shot.origin.timeMs)}](#${index + 1})`
}

// Keep short image numbers stable for the lifetime of the editor, including cut/paste and undo.
// Drafts and saved notes always use the actual Markdown image destinations.
export function editorText(body: string, frames: Attachment[]) {
  if (!frames.length) return body
  const numbers = new Map(frames.map((frame, i) => [frame.id, '#' + (i + 1)]))
  return editSpans(body, attachmentUses(body).flatMap(({ id, destination }) => {
    const value = numbers.get(id)
    return value ? [{ ...destination, value }] : []
  }))
}

export function inlineFrames(text: string, frames: Attachment[]) {
  const used = new Map<string, Attachment>()
  const uses = frames.length ? imageUses(text, /^#([1-9]\d*)$/).filter(use => frames[Number(use.id) - 1]) : []
  const body = editSpans(text, uses.map(({ id, destination }) => {
    const frame = frames[Number(id) - 1]
    used.set(frame.id, frame)
    return { ...destination, value: 'attachments/' + frame.id + '.jpg' }
  }))
  return { body, uses, shots: [...used.values()], removed: frames.filter(frame => !used.has(frame.id) && frame.draftId) }
}
