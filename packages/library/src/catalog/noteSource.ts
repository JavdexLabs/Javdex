import { canPlayBuiltinResource } from '@shared/videoResourceLinks'
import type { VideoResource } from '@shared/videoTypes'
import { noteSourceQuerySchema, type NoteSource, type NoteSourceQuery } from '@shared/noteTimeReference'
import { getDb } from '@library/db/database'
import { resourceLocatorRevision } from './catalogPlay'

/** Never return a media path or URL. A copied time can be checked without loading the original note. */
export function source(input: NoteSourceQuery): NoteSource | null {
  const { videoId, resourceId, key } = noteSourceQuerySchema.parse(input)
  const row = getDb().prepare<[number, number], VideoResource & { source_key: string; offset_ms: number; title: string; code: string }>(`
    SELECT r.*, v.title, v.code, s.source_key, s.offset_ms FROM video_resources r
      JOIN videos v ON v.id = r.video_id JOIN video_note_sources s ON s.resource_id = r.id
      WHERE r.video_id = ? AND r.id = ? AND r.is_missing = 0
  `).get(videoId, resourceId)
  if (!row || !canPlayBuiltinResource(row) || key !== undefined && key !== row.source_key) return null
  return {
    videoId, resourceId, libraryId: row.library_id, key: row.source_key, videoTitle: row.title || row.code || '',
    code: row.code || '', versionLabel: row.version_label ?? null, partNumber: row.part_number ?? null,
    durationMs: row.duration_seconds ? Math.round(row.duration_seconds * 1000) : null,
    offsetMs: row.offset_ms, revision: resourceLocatorRevision(row)
  }
}
