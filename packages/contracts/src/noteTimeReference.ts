import { formatNoteTime, noteTimes, parseNoteTime } from './videoNoteTime'
import { z } from 'zod'

export const noteSourceQuerySchema = z.strictObject({
  videoId: z.int().positive(), resourceId: z.int().positive(), key: z.string().regex(/^[0-9a-f]{32}$/).optional()
})
export type NoteSourceQuery = z.infer<typeof noteSourceQuerySchema>

export const noteSourceSchema = noteSourceQuerySchema.required().extend({
  libraryId: z.int().positive(), videoTitle: z.string(), code: z.string(), versionLabel: z.string().nullable(),
  partNumber: z.int().positive().nullable(), durationMs: z.int().positive().nullable(),
  offsetMs: z.int(), revision: z.string().regex(/^[0-9a-f]{64}$/)
})
export type NoteSource = z.infer<typeof noteSourceSchema>

export const timeReferenceSchema = noteSourceQuerySchema.required().extend({
  startMs: z.int().nonnegative(), endMs: z.int().positive().optional()
}).refine(value => value.endMs === undefined || value.endMs > value.startMs)
export type TimeReference = z.infer<typeof timeReferenceSchema>

export function parseTimeReference(url?: string): TimeReference | undefined {
  const match = /^javdex-note:([a-f0-9]{32})\/(\d+)\/(\d+)\/([\d.:]+)(?:-([\d.:]+))?$/.exec(url ?? '')
  if (!match) return
  return timeReferenceSchema.safeParse({
    key: match[1], videoId: Number(match[2]), resourceId: Number(match[3]), startMs: parseNoteTime(match[4]),
    endMs: match[5] && parseNoteTime(match[5])
  }).data
}

export function sourceLabel(source: NoteSource) {
  return [source.videoTitle || source.code, source.versionLabel, source.partNumber && 'CD' + source.partNumber]
    .filter(Boolean).join(' · ')
}

export function timeLabel(value: TimeReference) {
  return noteTimes({ startMs: value.startMs, endMs: value.endMs ?? null })
}

export function referenceLabel(source: NoteSource, time: string, videoId?: number, resourceId?: number) {
  if (source.resourceId === resourceId && source.videoId === videoId) return time
  return [source.videoId !== videoId && (source.videoTitle || source.code), source.versionLabel,
    source.partNumber && 'CD' + source.partNumber, time].filter(Boolean).join(' · ')
}

export function timeMarkup(value: TimeReference, label = timeLabel(value)) {
  const text = label.replace(/[\r\n]+/g, ' ').replace(/([\\[\]*_`<>])/g, '\\$1')
  const time = formatNoteTime(value.startMs) + (value.endMs == null ? '' : '-' + formatNoteTime(value.endMs))
  return `[${text}](javdex-note:${value.key}/${value.videoId}/${value.resourceId}/${time})`
}
