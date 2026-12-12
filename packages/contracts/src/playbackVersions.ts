import { DIRECT_ID_BATCH_MAX } from './protocol/limits'
import { z } from 'zod'

export const playbackPlanSchema = z
  .object({
    libraryId: z.number().int().positive(),
    videoId: z.number().int().positive(),
    snapshot: z.string().min(1).max(500000),
    original: z.enum(['censored', 'uncensored']).nullable(),
    versions: z
      .array(
        z
          .object({
            label: z.string().trim().max(120),
            edition: z.enum(['original', 'decensored']).nullable(),
            projection: z.enum(['flat', 'vr']).nullable(),
            parts: z
              .array(
                z
                  .object({
                    id: z.number().int().positive(),
                    number: z.number().int().min(1).max(999).nullable(),
                    quality: z.string().trim().max(30)
                  })
                  .strict()
              )
              .min(1)
              .max(999)
          })
          .strict()
      )
      .min(1)
      .max(1000)
  })
  .strict()

export type PlaybackPlan = z.infer<typeof playbackPlanSchema>
export type PlaybackVersion = PlaybackPlan['versions'][number]

export interface PlaybackRow {
  id: number
  is_primary: number
  version_key?: string | null
  version_label?: string | null
  edition?: PlaybackVersion['edition']
  projection?: PlaybackVersion['projection']
  part_number?: number | null
  quality?: string | null
  is_missing?: number
}

export function groupPlayback<T extends PlaybackRow>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = row.version_key ?? 'single:' + row.id
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return Array.from(groups.values(), (group) =>
    group.sort((a, b) => (a.part_number ?? 1) - (b.part_number ?? 1) || a.id - b.id)
  ).sort(
    (a, b) => Number(b.some((r) => r.is_primary)) - Number(a.some((r) => r.is_primary)) || a[0].id - b[0].id
  )
}

export function playbackTitle(rows: readonly PlaybackRow[], index: number): string {
  const first = rows[0]
  const qualities = new Set(rows.map((r) => r.quality).filter(Boolean))
  const labels = [
    first.version_label,
    first.edition === 'original' ? '原版' : first.edition === 'decensored' ? '破解无码' : null,
    first.projection === 'flat' ? '平面' : first.projection === 'vr' ? 'VR' : null,
    qualities.size > 1 ? '混合清晰度' : first.quality
  ]
  return labels.filter(Boolean).join(' · ') || '版本 ' + (index + 1)
}

export function missingParts(rows: readonly PlaybackRow[]): number[] {
  const seen = new Set(rows.map((r) => r.part_number ?? 1))
  const max = Math.min(999, Math.max(...seen, 0))
  return Array.from({ length: max }, (_, i) => i + 1).filter((n) => !seen.has(n))
}

export function playbackDraft(rows: readonly PlaybackRow[]): PlaybackVersion[] {
  return groupPlayback(rows).map((group) => ({
    label: group[0].version_label ?? '',
    edition: group[0].edition ?? null,
    projection: group[0].projection ?? null,
    parts: group.map((r) => ({ id: r.id, number: r.part_number ?? null, quality: r.quality ?? '' }))
  }))
}

export function playbackSnapshot(rows: readonly PlaybackRow[], original?: PlaybackPlan['original']): string {
  return JSON.stringify([original ?? null, rows.find((r) => r.is_primary)?.id, playbackDraft(rows)])
}

export const personalReviewSchema = z
  .object({
    libraryId: z.number().int().positive(),
    fileIds: z.array(z.number().int().positive()).min(1).max(DIRECT_ID_BATCH_MAX),
    action: z.enum(['create', 'attach', 'relocate']),
    videoId: z.number().int().positive().optional()
  })
  .strict()
