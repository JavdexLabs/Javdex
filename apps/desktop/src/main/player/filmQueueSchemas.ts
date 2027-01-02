import { z } from 'zod'
import type { FilmListSource } from '@shared/desktop/filmQueue'
import { videoSelectionSourceSchema } from '@shared/manage/inputs'
import { followsSource } from './filmQueueSources'

const id = z.int().positive()
export const filmEntrySchema = z.object({ videoId: id, libraryId: id.nullable(), resourceId: id.optional() })
const recentAdded = z.strictObject({ kind: z.literal('recentAdded'), limit: id.max(60) })
export const filmSourceSchema = z.union([
  videoSelectionSourceSchema.refine(source => source.kind !== 'ids'),
  recentAdded,
  z.strictObject({ kind: z.literal('recent'), resourceKinds: z.array(z.enum(['local', 'direct', 'web', 'magnet', 'ed2k', 'none'])).max(6).optional() }),
  z.strictObject({ kind: z.literal('snapshot'), entries: z.array(filmEntrySchema.strict()) })
])
const selection = z.strictObject({ source: filmSourceSchema, selection: z.array(id).optional() })
const catalogId = z.string().min(1)
export const filmRangeSchema = z.strictObject({ catalogId, source: filmSourceSchema.optional(), anchor: id, end: id })
export const filmQueuePageSchema = z.strictObject({
  catalogId, offset: z.int().nonnegative().optional(), limit: id.max(200).optional(),
  search: z.string().max(500).optional(), videoId: id.optional(), waiting: z.boolean().optional(), next: z.boolean().optional()
})
const presentation = z.enum(['expanded', 'docked']).optional()
const videoIds = z.array(id).min(1)
export const filmQueueSaveSchema = z.strictObject({
  catalogId, videoIds: videoIds.optional(),
  destination: z.union([
    z.strictObject({ name: z.string().trim().min(1).max(500) }),
    z.strictObject({ playlistId: id, generation: id, revision: id })
  ])
})
export const filmQueueCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ catalogId, action: z.literal('audio'), volume: z.number().min(0).max(100), muted: z.boolean() }),
  z.strictObject({ catalogId, action: z.literal('schedule'), selection }),
  z.strictObject({ catalogId, action: z.literal('move'), videoIds, beforeId: z.union([id, z.literal('start')]).nullable() }),
  z.strictObject({ catalogId, action: z.enum(['remove', 'playNext']), videoIds }),
  z.strictObject({ catalogId, action: z.literal('version'), entry: filmEntrySchema.strict() }),
  z.strictObject({ catalogId, action: z.literal('mode'), repeat: z.enum(['off', 'all', 'one']).optional(), shuffle: z.boolean().optional() }),
  z.strictObject({ catalogId, action: z.literal('start'), selection }),
  z.strictObject({ catalogId, action: z.literal('pick'), videoId: id, presentation }),
  z.strictObject({ catalogId, action: z.literal('restart'), presentation }),
  z.strictObject({ catalogId, action: z.enum(['clear', 'next', 'previous', 'recheck', 'refresh', 'cancelBuild', 'cancelCountdown', 'playNow']) })
])
const restorable = z.union([
  videoSelectionSourceSchema, recentAdded
]).transform((source): FilmListSource | undefined =>
  source.kind === 'ids' || !followsSource(source) ? undefined : source)

const savedQueue = z.object({
  entries: z.array(filmEntrySchema),
  currentId: id.nullable(), nextTail: id.nullable(), ended: z.boolean(),
  round: z.array(id).optional(), source: restorable.optional().catch(undefined)
})
export const filmStoreSchema = z.object({
  mode: z.object({ repeat: z.enum(['off', 'one', 'all']), shuffle: z.boolean() }),
  catalogs: z.record(z.string().regex(/^[a-f0-9]{64}$/), savedQueue)
})

export function storedQueue(value: unknown) {
  return savedQueue.parse(value)
}
