import { z } from 'zod'
import { MAX_SUBTITLE_TASKS, subtitleBulkOperations } from '@shared/desktop/subtitleTasks'
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const presentation = z.enum(['expanded', 'docked', 'fullscreen'])
export const playbackTargetSchema = z.object({ libraryId: id, videoId: id, resourceId: id }).strict()
const signature = z.string().regex(/^[a-f0-9]{64}$/)
export const batchSubtitlePreviewArgs = z.tuple([signature, id, id, id.nullable(), z.string().uuid()])
export const batchSubtitleSubmitArgs = z.tuple([signature, id, z.enum(['bilingual', 'japanese']), z.array(
  z.object({ videoId: id, resourceId: id, signature, audioIndex: z.number().int().min(0).max(10000),
    resumeId: z.string().uuid().optional(), replaceRevision: signature.optional(),
    existingPolicy: z.enum(['skip', 'overwrite']).optional() }).strict()
    .refine(item => !(item.replaceRevision && (item.resumeId || item.existingPolicy)))
).min(1).max(16)])
export const playbackClearProgressSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('all') }).strict(),
  z.object({ scope: z.literal('current'), sessionId: z.string().uuid() }).strict()
])
export const playbackSessionIdSchema = z.string().uuid()
export const subtitleTaskCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('bulk'), operation: z.enum(subtitleBulkOperations), ids: z.array(z.string().uuid()).min(1).max(MAX_SUBTITLE_TASKS) }).strict(),
  z.object({ action: z.literal('enqueue'), streamRevision: signature.optional(), target: playbackTargetSchema, audioIndex: z.number().int().min(0).max(10000), output: z.enum(['bilingual', 'japanese']), replaceRevision: signature.optional() }).strict(),
  z.object({ action: z.literal('resolve-conflict'), id: z.string().uuid(), decision: z.enum(['overwrite', 'discard']), revision: signature }).strict(),
  z.object({ action: z.enum(['resume', 'pause', 'mark-success', 'retry-save', 'save-as', 'export-srt', 'remove', 'delete-output']), id: z.string().uuid() }).strict()
])
export const aiSubtitleCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['start', 'stop', 'retry', 'clear-cache', 'export', 'view-log']) }).strict(),
  z.object({ action: z.literal('display'), value: z.enum(['bilingual', 'chinese', 'japanese']) }).strict(),
  z.object({ action: z.literal('font-size'), value: z.number().int().min(20).max(72) }).strict()
])
export const playbackControlSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('vr-view'), view: z.object({
    mode: z.enum(['flat', 'vr180', 'vr360']), layout: z.enum(['mono', 'sbs', 'tb']),
    yaw: z.number().finite().min(-180).max(180), pitch: z.number().finite().min(-90).max(90)
  }).strict() }).strict(),
  z.object({ kind: z.literal('pause'), paused: z.boolean() }).strict(),
  z.object({ kind: z.literal('seek'), seconds: z.number().finite().min(-604800).max(604800), relative: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('volume'), value: z.number().finite().min(0).max(100) }).strict(),
  z.object({ kind: z.literal('mute'), muted: z.boolean() }).strict(),
  z.object({ kind: z.literal('speed'), value: z.union([z.literal(0.5), z.literal(0.75), z.literal(1), z.literal(1.25), z.literal(1.5), z.literal(2), z.literal(3)]) }).strict(),
  z.object({ kind: z.literal('track'), type: z.enum(['audio', 'sub']), id: id.nullable() }).strict(),
  z.object({ kind: z.literal('subtitle-delay'), seconds: z.number().finite().min(-60).max(60) }).strict(),
  z.object({ kind: z.literal('subtitle-size'), value: z.number().finite().min(10).max(100) }).strict(),
  z.object({ kind: z.literal('presentation'), value: presentation }).strict(),
  z.object({ kind: z.literal('disc'), resourceId: id }).strict(),
  z.object({ kind: z.literal('autoAdvance'), enabled: z.boolean() }).strict(),
  z.discriminatedUnion('action', [
    z.strictObject({ kind: z.literal('clip'), action: z.literal('move'), queueId: z.uuid(), noteId: z.uuid(), beforeId: z.uuid().nullable() }),
    z.strictObject({ kind: z.literal('clip'), action: z.literal('remove'), queueId: z.uuid(), noteId: z.uuid() }),
    z.strictObject({ kind: z.literal('clip'), action: z.literal('mode'), mode: z.enum(['sequential', 'all', 'one', 'shuffle']) }),
    z.strictObject({ kind: z.literal('clip'), action: z.literal('pick'), queueId: z.uuid(), noteId: z.uuid() }),
    z.strictObject({ kind: z.literal('clip'), action: z.enum(['continue', 'return', 'next', 'previous', 'exit']) })
  ]),
  z.object({ kind: z.literal('restart') }).strict(),
  z.object({ kind: z.literal('resume'), choice: z.enum(['continue', 'start']) }).strict(),
  z.object({ kind: z.literal('stop') }).strict()
])
const coordinate = z.number().finite().min(0).max(32768)
export const playbackViewportSchema = z.object({
  sessionId: playbackSessionIdSchema,
  presentationRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  presentation,
  rect: z.object({ x: coordinate, y: coordinate, width: coordinate, height: coordinate }).strict(),
  visible: z.boolean()
}).strict()
