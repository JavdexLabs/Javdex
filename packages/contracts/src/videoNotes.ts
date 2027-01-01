import { noteSourceSchema, type NoteSource } from './noteTimeReference'
import { SEARCH_STRING_MAX, DIRECT_ID_BATCH_MAX, TAG_NAME_MAX, PAGE_SIZE_MAX } from './protocol/limits'
import { z } from 'zod'

export const noteTagsSchema = z.array(z.string().trim().min(1).max(TAG_NAME_MAX))

export const clipPlaylistRefSchema = z.strictObject({ id: z.uuid(), revision: z.int().positive() })

export const noteScreenshotOriginSchema = noteSourceSchema.omit({ durationMs: true, revision: true }).extend({
  catalogId: z.uuid(),
  timeMs: z.int().nonnegative()
})
export type NoteScreenshotOrigin = z.infer<typeof noteScreenshotOriginSchema>

export function screenshotOrigin(source: NoteSource, catalogId: string, timeMs: number): NoteScreenshotOrigin {
  const { durationMs: _duration, revision: _revision, ...origin } = source
  return { ...origin, catalogId, timeMs }
}

export interface NoteDraftShot {
  id: string
  draftId: string
  origin: NoteScreenshotOrigin
  bytes: number
  createdAt: string
}

export interface NoteCapture {
  sessionId: string
  catalogId: string
  draftId: string
}

export const noteScreenshotSchema = z.strictObject({
  id: z.uuid(), caption: z.string(), origin: noteScreenshotOriginSchema,
  display: z.boolean().optional(), imagePath: z.string().nullable(), bytes: z.int().positive()
})
export type NoteScreenshot = z.infer<typeof noteScreenshotSchema>

export const noteScreenshotInputSchema = z.union([
  noteScreenshotSchema.omit({ imagePath: true, bytes: true }).extend({ uploadId: z.uuid() }),
  noteScreenshotSchema.pick({ id: true, caption: true, display: true }).extend({ fromNoteId: z.uuid() })
])
const screenshotsSchema = z.array(noteScreenshotInputSchema)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length && rows.filter(row => row.display).length <= 1,
    '截图标识不得重复，只能选择一张展示图')
export type NoteScreenshotInput = z.infer<typeof noteScreenshotInputSchema>

export function validNoteCover({ startMs, endMs, coverMs }: {
  startMs?: number | null; endMs?: number | null; coverMs?: number | null
}) {
  return coverMs == null || startMs != null && endMs != null && coverMs >= startMs && coverMs < endMs
}

export function validNoteFields(input: {
  startMs?: number | null; endMs?: number | null; title?: string; tags?: string[]; screenshots?: unknown[]; favorite?: boolean
}) {
  if (input.startMs == null) return !input.tags?.length
  if (input.screenshots?.length) return false
  return input.endMs != null || (!input.title && !input.tags?.length && !input.favorite)
}

export const videoNoteInputSchema = z.strictObject({
  videoId: z.int().positive(),
  resourceId: z.int().positive().optional(),
  startMs: z.int().nonnegative().optional(),
  endMs: z.int().nonnegative().optional(),
  coverMs: z.int().nonnegative().optional(),
  title: z.string().trim().optional(),
  tags: noteTagsSchema.optional(),
  body: z.string().optional(),
  screenshots: screenshotsSchema.optional(),
  playlists: z.array(clipPlaylistRefSchema).optional()
}).refine(input => input.resourceId === undefined
  ? input.startMs === undefined && input.endMs === undefined && !!(input.title || input.body?.trim() || input.screenshots?.length)
  : input.startMs !== undefined && (input.endMs === undefined || input.endMs > input.startMs),
'请填写全片感想，或为书签、片段设置有效时间')
  .refine(validNoteCover, '封面位置须在片段内')
  .refine(validNoteFields, '书签只支持备注，标签只用于片段，截图只用于全片感想')

export type VideoNoteInput = z.infer<typeof videoNoteInputSchema>

export const videoNoteSchema = z.strictObject({
  id: z.uuid(),
  videoId: z.int().positive().nullable(),
  resourceId: z.int().positive().nullable(),
  startMs: z.int().nonnegative().nullable(),
  endMs: z.int().positive().nullable(),
  coverMs: z.int().nonnegative().nullable().optional(),
  status: z.enum(['available', 'missing', 'detached', 'review']),
  detachedSource: z.string().nullable().optional(),
  reviewOffsetMs: z.int().nullable().optional(),
  videoTitle: z.string().nullable(),
  code: z.string(),
  libraryId: z.int().positive().nullable(),
  versionKey: z.string().nullable(),
  versionLabel: z.string().nullable(),
  partNumber: z.int().positive().nullable(),
  title: z.string(),
  tags: z.array(z.string()),
  body: z.string(),
  revision: z.int().positive(),
  generation: z.int().positive(),
  favorite: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  screenshots: z.array(noteScreenshotSchema).optional(),
  deletedAt: z.string().nullable()
})

export type VideoNote = z.infer<typeof videoNoteSchema>

export const videoNoteQuerySchema = z.strictObject({
  search: z.string().trim().max(SEARCH_STRING_MAX).optional(),
  global: z.boolean().optional(),
  playlistId: z.uuid().optional(),
  kind: z.enum(['film', 'point', 'range', 'clip']).optional(),
  sort: z.enum(['created', 'updated', 'video', 'duration', 'position']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
  tags: z.array(z.string().trim().min(1).max(TAG_NAME_MAX)).max(DIRECT_ID_BATCH_MAX).optional(),
  favorite: z.boolean().optional(),
  hasText: z.boolean().optional(),
  status: z.enum(['available', 'review', 'missing']).optional(),
  hasScreenshots: z.boolean().optional(),
  minDurationMs: z.int().nonnegative().optional(),
  maxDurationMs: z.int().positive().optional(),
  createdFrom: z.iso.datetime().optional(),
  createdBefore: z.iso.datetime().optional(),
  section: z.enum(['active', 'trash', 'detached', 'attention']).optional(),
  limit: z.int().positive().max(PAGE_SIZE_MAX).optional(),
  offset: z.int().nonnegative().optional(),
  libraryIds: z.array(z.int().positive()).optional(),
  videoId: z.int().positive().optional(),
  resourceId: z.int().positive().optional()
})

export type VideoNoteQuery = z.infer<typeof videoNoteQuerySchema>

export const videoNotePageSchema = z.strictObject({
  items: z.array(videoNoteSchema), total: z.int().nonnegative()
})
export type VideoNotePage = z.infer<typeof videoNotePageSchema>

export const videoNoteUpdateSchema = z.strictObject({
  id: z.uuid(),
  revision: z.int().positive(),
  patch: z.strictObject({
    title: z.string().trim().optional(),
    body: z.string().optional(),
    startMs: z.int().nonnegative().optional(),
    endMs: z.int().nonnegative().nullable().optional(),
    coverMs: z.int().nonnegative().nullable().optional(),
    favorite: z.boolean().optional(),
    playlists: z.array(clipPlaylistRefSchema).optional(),
    screenshots: screenshotsSchema.optional(),
    confirmPosition: z.literal(true).optional(),
    relink: z.strictObject({
      videoId: z.int().positive(),
      resourceId: z.int().positive().optional(),
      startMs: z.int().nonnegative().optional(),
      endMs: z.int().positive().optional()
    }).optional(),
    tags: noteTagsSchema.optional()
  })
})

export type VideoNoteUpdate = z.infer<typeof videoNoteUpdateSchema>

export const videoNoteRefSchema = videoNoteUpdateSchema.pick({ id: true, revision: true })
export type VideoNoteRef = z.infer<typeof videoNoteRefSchema>

export const videoNoteVersionSchema = videoNoteSchema.pick({ id: true, generation: true, revision: true })
export type VideoNoteVersion = z.infer<typeof videoNoteVersionSchema>

export const videoNoteTagsSchema = z.strictObject({
  items: z.array(z.strictObject({
    id: z.int().positive(), name: z.string(), videoCount: z.int().nonnegative(), noteCount: z.int().nonnegative()
  })),
  hasMore: z.boolean()
})
export type VideoNoteTags = z.infer<typeof videoNoteTagsSchema>

export const noteShiftSchema = z.strictObject({
  resourceId: z.int().positive(), offsetMs: z.int().refine(n => n !== 0)
})
export type NoteShift = z.infer<typeof noteShiftSchema>

export const noteShiftCommitSchema = noteShiftSchema.extend({ token: z.string().length(64) })
export type NoteShiftCommit = z.infer<typeof noteShiftCommitSchema>

export const noteShiftPreviewSchema = z.strictObject({
  token: z.string(), durationMs: z.int().nullable(),
  items: z.array(videoNoteVersionSchema.extend({
    startMs: z.int(), endMs: z.int().nullable(), nextStartMs: z.int(), nextEndMs: z.int().nullable(), outOfBounds: z.boolean()
  }))
})
export type NoteShiftPreview = z.infer<typeof noteShiftPreviewSchema>
export const noteBatchResultSchema = z.strictObject({ changed: z.int().nonnegative(), skipped: z.int().nonnegative() })
export type NoteBatchResult = z.infer<typeof noteBatchResultSchema>

const batchNotes = z.array(videoNoteVersionSchema).min(1).max(DIRECT_ID_BATCH_MAX)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)
export const videoNoteBulkSchema = z.discriminatedUnion('action', [
  z.strictObject({ notes: batchNotes, action: z.enum(['addTags', 'removeTags']),
    tags: z.array(z.string().trim().min(1).max(TAG_NAME_MAX)).min(1) }),
  z.strictObject({ notes: batchNotes, action: z.literal('favorite'), favorite: z.boolean() }),
  z.strictObject({ notes: batchNotes, action: z.literal('relink'), videoId: z.int().positive(),
    resourceId: z.int().positive().optional() }),
  z.strictObject({ notes: batchNotes, action: z.literal('trash') })
])
export type VideoNoteBulk = z.infer<typeof videoNoteBulkSchema>

export const noteRemovalTargetSchema = z.strictObject({ videoId: z.int().positive(), resourceId: z.int().positive() })
export type NoteRemovalTarget = z.infer<typeof noteRemovalTargetSchema>
export const noteRemovalPreviewSchema = z.strictObject({ count: z.int().nonnegative(), token: z.string().length(64) })
export type NoteRemovalPreview = z.infer<typeof noteRemovalPreviewSchema>
export const noteRemovalPlanSchema = z.strictObject({ token: z.string().length(64), action: z.enum(['keep', 'trash']) })
export type NoteRemovalPlan = z.infer<typeof noteRemovalPlanSchema>

export const noteStorageSchema = z.strictObject({
  files: z.int().nonnegative(), bytes: z.int().nonnegative(), attachments: z.int().nonnegative(),
  trend: z.array(z.strictObject({ date: z.string(), bytes: z.int() })),
  largest: z.array(z.strictObject({
    noteId: z.uuid(), name: z.string(), timeMs: z.int().nonnegative(), bytes: z.int()
  }))
})
export type NoteStorage = z.infer<typeof noteStorageSchema>
