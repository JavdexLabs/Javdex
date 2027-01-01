import { z } from 'zod'
import { DIRECT_ID_BATCH_MAX } from './protocol/limits'
import { noteTagsSchema, videoNoteSchema, videoNoteVersionSchema } from './videoNotes'

export const exportNotesSchema = z.strictObject({
  notes: z.array(videoNoteVersionSchema).min(1).max(DIRECT_ID_BATCH_MAX)
})
export type ExportNotes = z.infer<typeof exportNotesSchema>

const recordSchema = videoNoteSchema.pick({
  id: true, videoId: true, resourceId: true, videoTitle: true, code: true, versionLabel: true,
  partNumber: true, startMs: true, endMs: true, title: true, body: true, tags: true,
  favorite: true, createdAt: true, updatedAt: true
}).extend({
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  tags: noteTagsSchema,
  origin: z.string().length(64).nullable(),
  needsReview: z.boolean()
}).refine(row => {
  if (row.resourceId !== null && (row.videoId === null || row.startMs === null)) return false
  if (row.startMs === null) return row.endMs === null && !!(row.title.trim() || row.body.trim() || row.tags.length)
  if (row.videoId !== null && row.resourceId === null) return false
  return row.endMs === null || row.endMs > row.startMs
}, '无效的笔记时间或内容')

export const videoNoteFileSchema = z.strictObject({
  format: z.literal('javdex-video-notes'), version: z.literal(1), catalogId: z.uuid(),
  notes: z.array(recordSchema).min(1).refine(rows => new Set(rows.map(row => row.id)).size === rows.length, '笔记标识重复')
})
export type VideoNoteFile = z.infer<typeof videoNoteFileSchema>
export type VideoNoteRecord = z.infer<typeof recordSchema>

export const previewNoteImportSchema = z.strictObject({ file: videoNoteFileSchema })
export const importNotesSchema = previewNoteImportSchema.extend({
  token: z.string().length(64), conflict: z.enum(['skip', 'copy'])
})
export type ImportNotes = z.infer<typeof importNotesSchema>

export const noteImportPreviewSchema = z.strictObject({
  counts: z.strictObject({
    added: z.int().nonnegative(), duplicate: z.int().nonnegative(), conflict: z.int().nonnegative(), unmatched: z.int().nonnegative()
  }),
  token: z.string().length(64)
})
export type NoteImportPreview = z.infer<typeof noteImportPreviewSchema>
