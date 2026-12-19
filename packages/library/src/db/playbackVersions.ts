import type Database from 'better-sqlite3'
import { localFileStem } from '@library/localPathIdentity'
import { playbackPlanSchema, playbackSnapshot, type PlaybackPlan } from '@shared/playbackVersions'
import { isVrProjection, type VideoResource } from '@shared/videoTypes'

export function isPersonalLibrary(db: Database.Database, libraryId: number): boolean {
  return Boolean(
    db.prepare("SELECT 1 FROM media_libraries WHERE id=? AND production_type='personal'").get(libraryId)
  )
}

export function isPersonalVideo(db: Database.Database, videoId: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM library_video_memberships m
    JOIN media_libraries l ON l.id=m.library_id WHERE m.video_id=? AND l.production_type='personal'`
      )
      .get(videoId)
  )
}

// Keep the full directory and every non-disc token in the identity. A different
// cut, projection or quality with the same part number is not a replacement.
export function fileHints(file: string) {
  const { name, directory } = localFileStem(file)
  const part = /(?:^|[ ._-])(?:cd|part|disc)[ ._-]*0*([1-9]\d{0,2})(?=$|[ ._-])/i.exec(name)
  const base = part ? (name.slice(0, part.index) + name.slice(part.index + part[0].length)).trim() : name
  const quality = /(?:^|[ ._-])(720p|1080p|2160p|4k|8k)(?=$|[ ._-])/i.exec(name)?.[1]
  const projection = /(?:^|[ ._-])(vr180|vr360|vr)(?=$|[ ._-])/i.exec(name)?.[1].toLowerCase()
  return {
    name: base || name,
    part: part ? Number(part[1]) : null,
    stem: base ? JSON.stringify([directory, base]) : null,
    quality: quality ? (/k$/i.test(quality) ? quality.toUpperCase() : quality.toLowerCase()) : null,
    edition: /(?:^|[ ._-])(?:破解无码|破解)(?:$|[ ._-])/i.test(name) ? 'decensored' : null,
    projection: isVrProjection(projection) ? projection : null
  }
}

export function versionStart(db: Database.Database, resourceId: number): number {
  const row = db
    .prepare(
      `SELECT p.id FROM video_resources r JOIN video_resources p
    ON p.library_id=r.library_id AND p.video_id=r.video_id AND p.version_key=r.version_key
    WHERE r.id=? ORDER BY p.part_number,p.id LIMIT 1`
    )
    .get(resourceId) as { id: number } | undefined
  return row?.id ?? resourceId
}

function normalizePrimary(db: Database.Database, rows: VideoResource[]): void {
  const primary = rows.find((row) => row.is_primary)
  if (!primary) return
  const start = versionStart(db, primary.id)
  if (start === primary.id) return
  db.prepare('UPDATE video_resources SET is_primary=0 WHERE id=?').run(primary.id)
  db.prepare('UPDATE video_resources SET is_primary=1 WHERE id=?').run(start)
}

// Compare against the exact blank value read, including NULL and legacy whitespace.
export function fillMissingQuality(db: Database.Database, row: VideoResource, quality: string): boolean {
  if (row.quality?.trim() || !quality.trim()) return false
  return db.prepare(
    'UPDATE video_resources SET quality=? WHERE id=? AND library_id=? AND video_id=? AND quality IS ?'
  ).run(quality, row.id, row.library_id, row.video_id, row.quality ?? null).changes === 1
}

export function inferPlaybackVersions(
  db: Database.Database,
  libraryId: number,
  videoId: number,
  upgrading = false
): void {
  const rows = db
    .prepare('SELECT * FROM video_resources WHERE library_id=? AND video_id=? ORDER BY id')
    .all(libraryId, videoId) as VideoResource[]
  const groups = new Map<string, Array<{ id: number; part: number; key: string | null }>>()
  const stamp = db.prepare(
    `UPDATE video_resources SET part_number=?, edition=?, projection=? WHERE id=?`
  )
  for (const row of rows) {
    const file = row.strm_source_path ?? (row.kind === 'local' ? row.locator : null)
    if (!file) continue
    const h = fileHints(file)
    if (h.quality) fillMissingQuality(db, row, h.quality)
    if (row.grouping_locked) continue
    if (!row.version_key && (h.part || h.quality || h.edition || h.projection)) {
      stamp.run(h.part, h.edition, h.projection, row.id)
    }
    if (!h.part || !h.stem) continue
    const group = groups.get(h.stem) ?? []
    group.push({ id: row.id, part: h.part, key: row.version_key ?? null })
    groups.set(h.stem, group)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    if (
      upgrading &&
      (Math.min(...group.map((r) => r.part)) !== 1 || Math.max(...group.map((r) => r.part)) !== group.length)
    )
      continue
    const keys = new Set(group.map((r) => r.key).filter(Boolean))
    if (keys.size > 1 || new Set(group.map((r) => r.part)).size !== group.length) continue
    const key = group.find((r) => r.key)?.key ?? 'scan:' + group[0].id
    const set = db.prepare('UPDATE video_resources SET version_key=? WHERE id=? AND version_key IS NULL')
    for (const item of group) if (!item.key) set.run(key, item.id)
  }
  normalizePrimary(db, rows)
}

export function upgradePlaybackVersions(db: Database.Database): void {
  // Page before updating. Never keep an active SQLite iterator across writes.
  let libraryId = 0
  let videoId = 0
  const read = db.prepare(
    'SELECT DISTINCT library_id,video_id FROM video_resources WHERE (library_id,video_id)>(?,?) ORDER BY library_id,video_id LIMIT 500'
  )
  for (;;) {
    const batch = read.all(libraryId, videoId) as { library_id: number; video_id: number }[]
    if (!batch.length) return
    for (const row of batch) {
      libraryId = row.library_id
      videoId = row.video_id
      inferPlaybackVersions(db, libraryId, videoId, true)
    }
  }
}

export function savePlaybackPlan(db: Database.Database, input: PlaybackPlan): boolean {
  const plan = playbackPlanSchema.parse(input)
  return db.transaction(() => {
    const { libraryId, videoId } = plan
    const video = db
      .prepare(
        `SELECT original_censorship FROM videos v JOIN library_video_memberships m ON m.video_id=v.id
      JOIN media_libraries l ON l.id=m.library_id WHERE v.id=? AND l.id=? AND l.status='active'`
      )
      .get(videoId, libraryId) as { original_censorship: PlaybackPlan['original'] } | undefined
    if (!video) throw new Error('影片不属于当前媒体库')
    const rows = db
      .prepare('SELECT * FROM video_resources WHERE library_id=? AND video_id=?')
      .all(libraryId, videoId) as VideoResource[]
    if (playbackSnapshot(rows, video.original_censorship) !== plan.snapshot)
      throw new Error('播放资源已变化，请刷新后再整理')
    const remaining = new Set(rows.map((r) => r.id))
    const write = db.prepare(`UPDATE video_resources SET version_key=?,version_label=?,edition=?,projection=?,
        part_number=?,quality=?,grouping_locked=1 WHERE id=? AND library_id=? AND video_id=?`)
    for (const version of plan.versions) {
      const numbers = new Set<number>()
      const key = 'manual:' + version.parts[0].id
      for (const part of version.parts) {
        if (!remaining.delete(part.id)) throw new Error('资源重复或不属于当前影片')
        if (version.parts.length > 1 && (!part.number || numbers.has(part.number)))
          throw new Error('分盘序号必须填写且不能重复')
        if (part.number) numbers.add(part.number)
        write.run(
          key,
          version.label || null,
          version.edition,
          version.projection,
          part.number,
          part.quality || null,
          part.id,
          libraryId,
          videoId
        )
      }
    }
    if (remaining.size) throw new Error('整理版本必须保留每一条资源')
    normalizePrimary(db, rows)
    db.prepare('UPDATE videos SET original_censorship=?, revision=revision+1 WHERE id=?').run(
      plan.original,
      videoId
    )
    return true
  })()
}
