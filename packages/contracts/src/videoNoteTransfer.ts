import { z } from 'zod'
import { DIRECT_ID_BATCH_MAX } from './protocol/limits'
import { noteBatchResultSchema, clipPlaylistRefSchema, noteScreenshotSchema, noteTagsSchema, validNoteCover, validNoteFields, videoNoteQuerySchema, videoNoteSchema, videoNoteVersionSchema } from './videoNotes'

export const exportNotesSchema = z.strictObject({
  notes: z.array(videoNoteVersionSchema).min(1).max(DIRECT_ID_BATCH_MAX)
})
export type ExportNotes = z.infer<typeof exportNotesSchema>

const playlistSchema = z.strictObject({
  id: z.uuid(), name: z.string().trim().min(1), description: z.string(),
  ids: z.array(z.uuid()).refine(ids => new Set(ids).size === ids.length, '清单成员重复')
})
export type TransferPlaylist = z.infer<typeof playlistSchema>

export const noteExportSelectionSchema = z.union([
  z.array(videoNoteVersionSchema).min(1),
  z.strictObject({
    query: videoNoteQuerySchema.omit({ limit: true, offset: true, playlistId: true }),
    range: z.strictObject({ startMs: z.int().nonnegative(), endMs: z.int().positive() })
      .refine(range => range.startMs < range.endMs).optional()
  }),
  z.strictObject({ playlists: z.array(clipPlaylistRefSchema).min(1) })
])
export type NoteExportSelection = z.infer<typeof noteExportSelectionSchema>

export interface NoteExportSummary {
  notes: number
  images: number
  bytes: number
  playlists: number
  encrypted: false
  token: string
}

const transferShot = noteScreenshotSchema.omit({ imagePath: true }).extend({
  // Verified at upload and checked against the original again at export.
  sha256: z.string().regex(/^[a-f0-9]{64}$/)
})

const recordSchema = videoNoteSchema.pick({
  id: true, videoId: true, resourceId: true, videoTitle: true, code: true, versionLabel: true,
  partNumber: true, startMs: true, endMs: true, coverMs: true, title: true, body: true, tags: true,
  favorite: true, createdAt: true, updatedAt: true
}).extend({
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  tags: noteTagsSchema,
  origin: z.string().length(64).nullable(),
  screenshots: z.array(transferShot).refine(rows => new Set(rows.map(row => row.id)).size === rows.length &&
    rows.filter(row => row.display).length <= 1).optional(),
  needsReview: z.boolean()
}).refine(row => {
  if (!validNoteCover(row) || !validNoteFields(row)) return false
  if (row.resourceId !== null && (row.videoId === null || row.startMs === null)) return false
  if (row.startMs === null) return row.endMs === null && !!(row.title.trim() || row.body.trim() || row.screenshots?.length)
  if (row.videoId !== null && row.resourceId === null) return false
  return row.endMs === null || row.endMs > row.startMs
}, '无效的笔记时间或内容')

export const noteFileHeader = { format: 'javdex-video-notes', version: 1 } as const
export const videoNoteFileSchema = z.strictObject({
  format: z.literal(noteFileHeader.format), version: z.literal(noteFileHeader.version), catalogId: z.uuid(),
  playlists: z.array(playlistSchema).refine(rows => new Set(rows.map(item => item.id)).size === rows.length).optional(),
  notes: z.array(recordSchema).refine(rows => new Set(rows.map(row => row.id)).size === rows.length, '笔记标识重复')
}).refine(file => file.notes.length || file.playlists?.length, '文件中没有笔记或清单')
export type VideoNoteFile = z.infer<typeof videoNoteFileSchema>
export type VideoNoteRecord = z.infer<typeof recordSchema>

// Copy destinations align with the first occurrence of each ID on this page.
// Sending the original UUIDs a second time would exceed the 1 MiB manage limit on a 10k playlist.
export function noteImportIds(file: VideoNoteFile): string[] {
  return [...new Set([...file.notes.map(note => note.id), ...(file.playlists ?? []).flatMap(list => list.ids)])]
}

export const previewNoteImportSchema = z.strictObject({ file: videoNoteFileSchema })
export const importNotesSchema = previewNoteImportSchema.extend({
  copies: z.array(z.uuid().nullable()).optional(),
  uploads: z.array(z.strictObject({ noteId: z.uuid(), id: z.uuid(), uploadId: z.uuid() })).optional(),
  token: z.string().length(64), conflict: z.enum(['skip', 'copy'])
})
export type ImportNotes = z.infer<typeof importNotesSchema>

export const noteImportResultSchema = noteBatchResultSchema.extend({ playlists: z.int().nonnegative().optional() })
export type NoteImportResult = z.infer<typeof noteImportResultSchema>

export const noteImportPreviewSchema = z.strictObject({
  conflicts: z.array(z.uuid()).optional(),
  duplicates: z.array(z.uuid()).optional(),
  duplicateLists: z.array(z.uuid()).optional(),
  playlists: z.strictObject({
    added: z.int().nonnegative(), duplicate: z.int().nonnegative(), conflict: z.int().nonnegative()
  }).optional(),
  counts: z.strictObject({
    added: z.int().nonnegative(), duplicate: z.int().nonnegative(), conflict: z.int().nonnegative(), unmatched: z.int().nonnegative()
  }),
  token: z.string().length(64)
})
export type NoteImportPreview = z.infer<typeof noteImportPreviewSchema>
