import { z } from 'zod'
import { isVrProjection, PLAYBACK_EDITIONS, VR_PROJECTIONS, type VideoDetail } from './videoTypes'

export const playbackEditionSchema = z.enum(PLAYBACK_EDITIONS)
export const playbackProjectionSchema = z.enum(['flat', ...VR_PROJECTIONS])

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
            edition: playbackEditionSchema.nullable(),
            projection: playbackProjectionSchema.nullable(),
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

// Orientation is irrelevant. Keep standard width labels on cropped widescreen releases.
export function resolutionQuality(width: number, height: number): string {
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  if (long === 7680 || long === 8192 || short === 4320) return '8K'
  if (long === 3840 || long === 4096 || short === 2160) return '4K'
  if (long === 2560 || long === 2048 || short === 1440) return '2K'
  if (long === 1920 && short < 1080) return '1080p'
  if (long === 1280 && short < 720) return '720p'
  return short + 'p'
}

export function playbackTitle(rows: readonly PlaybackRow[], index: number): string {
  return rows[0].version_label?.trim() || '版本 ' + (index + 1)
}

export function playbackEditionLabel(
  video: Pick<VideoDetail, 'original_censorship' | 'personal'>,
  edition: string | null | undefined
): string | undefined {
  if (video.personal) return
  if (video.original_censorship === 'uncensored') return '无码'
  if (edition === 'leaked') return '流出'
  if (edition === 'decensored') return '破解无码'
  if (edition === 'original' && video.original_censorship === 'censored') return '有码'
}

export function vrProjectionLabel(projection: string | null | undefined): string | undefined {
  return isVrProjection(projection) ? projection.toUpperCase() : undefined
}

export function playbackTags(
  video: Pick<VideoDetail, 'original_censorship' | 'personal'>,
  row: PlaybackRow,
  quality = row.quality?.trim()
): string[] {
  const tags: string[] = []
  const edition = playbackEditionLabel(video, row.edition)
  if (edition) tags.push(edition)
  if (quality) tags.push(quality)
  const vr = vrProjectionLabel(row.projection)
  if (vr) tags.push(vr)
  return tags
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
