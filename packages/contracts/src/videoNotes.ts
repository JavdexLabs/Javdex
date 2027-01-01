import { SEARCH_STRING_MAX, DIRECT_ID_BATCH_MAX, TAG_NAME_MAX, PAGE_SIZE_MAX } from './protocol/limits'
import { z } from 'zod'

export const noteTagsSchema = z.array(z.string().trim().min(1).max(TAG_NAME_MAX))

export const videoNoteInputSchema = z.strictObject({
  videoId: z.int().positive(),
  resourceId: z.int().positive().optional(),
  startMs: z.int().nonnegative().optional(),
  endMs: z.int().nonnegative().optional(),
  title: z.string().trim().optional(),
  tags: noteTagsSchema.optional(),
  body: z.string().optional()
}).refine(input => input.resourceId === undefined
  ? input.startMs === undefined && input.endMs === undefined && !!(input.title || input.body?.trim() || input.tags?.length)
  : input.startMs !== undefined && (input.endMs === undefined || input.endMs > input.startMs),
'请填写影片笔记内容或指定有效的片段时间')

export type VideoNoteInput = z.infer<typeof videoNoteInputSchema>

export const videoNoteSchema = z.strictObject({
  id: z.uuid(),
  videoId: z.int().positive().nullable(),
  resourceId: z.int().positive().nullable(),
  startMs: z.int().nonnegative().nullable(),
  endMs: z.int().positive().nullable(),
  status: z.enum(['available', 'missing', 'detached', 'review']),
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
  deletedAt: z.string().nullable()
})

export type VideoNote = z.infer<typeof videoNoteSchema>

export const videoNoteQuerySchema = z.strictObject({
  search: z.string().trim().max(SEARCH_STRING_MAX).optional(),
  global: z.boolean().optional(),
  kind: z.enum(['film', 'point', 'range', 'clip']).optional(),
  sort: z.enum(['created', 'updated', 'video', 'duration', 'position']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
  tags: z.array(z.string().trim().min(1).max(TAG_NAME_MAX)).max(DIRECT_ID_BATCH_MAX).optional(),
  favorite: z.boolean().optional(),
  hasText: z.boolean().optional(),
  status: z.enum(['available', 'review', 'missing']).optional(),
  createdFrom: z.iso.datetime().optional(),
  createdBefore: z.iso.datetime().optional(),
  section: z.enum(['active', 'trash', 'detached']).optional(),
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
    favorite: z.boolean().optional(),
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
  z.strictObject({ notes: batchNotes, action: z.literal('trash') })
])
export type VideoNoteBulk = z.infer<typeof videoNoteBulkSchema>

export const noteRemovalTargetSchema = z.strictObject({ videoId: z.int().positive(), resourceId: z.int().positive() })
export type NoteRemovalTarget = z.infer<typeof noteRemovalTargetSchema>
export const noteRemovalPreviewSchema = z.strictObject({ count: z.int().nonnegative(), token: z.string().length(64) })
export type NoteRemovalPreview = z.infer<typeof noteRemovalPreviewSchema>
export const noteRemovalPlanSchema = z.strictObject({ token: z.string().length(64), action: z.enum(['keep', 'trash']) })
export type NoteRemovalPlan = z.infer<typeof noteRemovalPlanSchema>
