import { z } from 'zod'
import { clipPlaylistRefSchema, videoNoteQuerySchema, videoNoteSchema, videoNoteVersionSchema } from './videoNotes'

export const clipRuleSchema = videoNoteQuerySchema.omit({
  playlistId: true, limit: true, offset: true, global: true, section: true, kind: true, hasScreenshots: true
})
export type ClipRule = z.infer<typeof clipRuleSchema>

export const clipQueueQuerySchema = clipRuleSchema.extend({ playlistId: z.uuid().optional() })
export type ClipQueueQuery = z.infer<typeof clipQueueQuerySchema>
export const clipQueueEntrySchema = videoNoteSchema.pick({
  id: true, generation: true, revision: true, videoId: true, resourceId: true, libraryId: true,
  title: true, videoTitle: true, startMs: true, endMs: true
})
export type ClipQueueEntry = z.infer<typeof clipQueueEntrySchema>

export const clipPlaylistSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1),
  description: z.string(),
  revision: z.int().positive(),
  updatedAt: z.string(),
  rule: clipRuleSchema.nullable(),
  invalidRule: z.boolean(),
  coverPath: z.string().nullable(),
  coverFrame: videoNoteVersionSchema.optional(),
  pinned: z.boolean(),
  included: z.array(z.uuid()).optional(),
  sameRange: z.boolean().optional(),
  total: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  unavailable: z.int().nonnegative()
})
export type ClipPlaylist = z.infer<typeof clipPlaylistSchema>

export { clipPlaylistRefSchema }
export type ClipPlaylistRef = z.infer<typeof clipPlaylistRefSchema>

const noteIds = z.array(z.uuid()).min(1)
export const clipPlaylistQuerySchema = z.strictObject({
  ids: noteIds.optional(),
  range: z.strictObject({ resourceId: z.int().positive(), startMs: z.int().nonnegative(), endMs: z.int().positive() }).optional()
})
export type ClipPlaylistQuery = z.infer<typeof clipPlaylistQuerySchema>

const cover = z.union([
  z.strictObject({ noteId: z.uuid(), screenshotId: z.uuid() }),
  z.strictObject({ uploadId: z.uuid() })
]).nullable().optional()

export const clipPlaylistChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    name: clipPlaylistSchema.shape.name,
    description: z.string().optional(),
    ids: noteIds.optional(), cover,
    rule: clipRuleSchema.optional()
  }),
  z.strictObject({
    action: z.literal('edit'), playlist: clipPlaylistRefSchema, name: clipPlaylistSchema.shape.name,
    description: z.string().optional(), rule: clipRuleSchema.optional(),
    cover
  }),
  z.strictObject({
    action: z.literal('copy'), playlist: clipPlaylistRefSchema, name: clipPlaylistSchema.shape.name,
    snapshot: z.boolean().optional()
  }),
  z.strictObject({
    action: z.literal('move'), playlist: clipPlaylistRefSchema, ids: noteIds,
    target: clipPlaylistRefSchema, removeExisting: z.boolean().optional()
  }),
  z.strictObject({
    action: z.literal('collect'), ids: noteIds,
    changes: z.array(z.strictObject({ playlist: clipPlaylistRefSchema, remove: z.boolean().optional() })).min(1)
  }),
  z.strictObject({ action: z.literal('delete'), playlist: clipPlaylistRefSchema }),
  z.strictObject({ action: z.enum(['add', 'remove', 'reorder']), playlist: clipPlaylistRefSchema, ids: noteIds })
])
export type ClipPlaylistChange = z.infer<typeof clipPlaylistChangeSchema>
