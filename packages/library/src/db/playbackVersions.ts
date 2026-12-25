import type Database from 'better-sqlite3'
import { localFileStem } from '@library/localPathIdentity'
import { playbackPlanSchema, playbackSnapshot, type PlaybackPlan } from '@shared/playbackVersions'
import { isVrProjection, type VideoResource } from '@shared/videoTypes'
import { editionForFile, editionForLink, originalForCode } from '@library/scan/playbackClassification'
import type { OriginalRecognition } from '@shared/editionRecognition'
import { readEditionRecognition, readOriginalRecognition } from './editionRecognitionSettings'

// New imports get defaults immediately. Only a scan may fill gaps on an existing video.
export function insertVideoWithDefaults(
  db: Database.Database, libraryId: number, code: string, title: string | null = null,
  originalRecognition: OriginalRecognition = readOriginalRecognition(db, libraryId)
): number {
  return Number(db.prepare(
    'INSERT INTO videos (code, title, scraped_status, original_censorship) VALUES (?, ?, 0, ?)'
  ).run(code, title, originalForCode(code, originalRecognition)).lastInsertRowid)
}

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
export function fileHints(file: string, detectDiscs = true) {
  const { name, directory } = localFileStem(file)
  const part = detectDiscs && /(?:^|[ ._-])(?:cd|part|disc)[ ._-]*0*([1-9]\d{0,2})(?=$|[ ._-])/i.exec(name)
  const base = part ? (name.slice(0, part.index) + name.slice(part.index + part[0].length)).trim() : name
  const quality = /(?:^|[ ._-])(720p|1080p|2160p|4k|8k)(?=$|[ ._-])/i.exec(name)?.[1]
  const projection = /(?:^|[ ._-])(vr180|vr360|vr)(?=$|[ ._-])/i.exec(name)?.[1].toLowerCase()
  return {
    name: base || name,
    part: part ? Number(part[1]) : null,
    stem: base ? JSON.stringify([directory, base]) : null,
    quality: quality ? (/k$/i.test(quality) ? quality.toUpperCase() : quality.toLowerCase()) : null,
    projection: isVrProjection(projection) ? projection : null
  }
}

type Disc = { part: number; key: string | null }

function canGroupDiscs(group: Disc[]): boolean {
  const keys = new Set(group.map(item => item.key).filter(Boolean))
  return keys.size <= 1 && new Set(group.map(item => item.part)).size === group.length
}

// A later scan can discover CD1 after CD2 has already been classified under different rules.
// Only inherit from unambiguous, automatically grouped peers of this exact cut.
export function editionForLibraryFile(
  db: Database.Database, target: { libraryId: number; videoId: number; resourceId?: number },
  original: PlaybackPlan['original'], file: string, rules = readEditionRecognition(db, target.libraryId)
): VideoResource['edition'] {
  const inferred = editionForFile(original, file, rules)
  if (original !== 'censored' || !rules.enabled) return inferred
  const hint = fileHints(file)
  if (!hint.part || !hint.stem) return inferred
  const rows = db.prepare(`SELECT id,version_key,edition,coalesce(strm_source_path, locator) AS file
    FROM video_resources WHERE library_id=? AND video_id=? AND grouping_locked=0
      AND (kind='local' OR strm_source_path IS NOT NULL)`).all(target.libraryId, target.videoId) as
    Array<{ id: number; version_key: string | null; edition: VideoResource['edition']; file: string }>
  const group: Disc[] = []
  const editions = new Set<VideoResource['edition']>()
  if (target.resourceId == null) group.push({ part: hint.part, key: null })
  for (const row of rows) {
    const peer = row.id === target.resourceId ? hint : fileHints(row.file)
    if (!peer.part || peer.stem !== hint.stem) continue
    group.push({ part: peer.part, key: row.version_key })
    if (row.edition) editions.add(row.edition)
  }
  return editions.size === 1 && canGroupDiscs(group) ? [...editions][0] : inferred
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
  { upgrading = false, detectDiscs = true } = {}
): void {
  const rows = db
    .prepare('SELECT * FROM video_resources WHERE library_id=? AND video_id=? ORDER BY id')
    .all(libraryId, videoId) as VideoResource[]
  const groups = new Map<string, Array<Disc & { id: number }>>()
  const stamp = db.prepare(
    `UPDATE video_resources SET part_number=?, projection=? WHERE id=?`
  )
  for (const row of rows) {
    const file = row.strm_source_path ?? (row.kind === 'local' ? row.locator : null)
    if (!file) continue
    const h = fileHints(file, detectDiscs)
    if (h.quality) fillMissingQuality(db, row, h.quality)
    if (row.grouping_locked) continue
    if (!row.version_key && (h.part || h.quality || h.projection)) {
      stamp.run(h.part, h.projection, row.id)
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
    if (!canGroupDiscs(group)) continue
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
      inferPlaybackVersions(db, libraryId, videoId, { upgrading: true })
    }
  }
}

type ClassificationRow = {
  video_id: number
  code: string
  original_censorship: PlaybackPlan['original']
} & (Pick<VideoResource, 'id' | 'kind' | 'locator' | 'strm_source_path' | 'display_name' | 'edition' | 'grouping_locked'>
  | { id: null })

// Reuse statements across the scan. File-backed rows are eligible only when the
// scanner encounters that specific file, even if its fingerprint is unchanged.
export function createScanPlaybackClassifier(
  db: Database.Database, libraryId: number, rules = readEditionRecognition(db, libraryId),
  originalRecognition: OriginalRecognition = readOriginalRecognition(db, libraryId)
) {
  const fields = `v.code,v.original_censorship,r.id,r.edition,r.grouping_locked,
    r.kind,r.locator,r.strm_source_path,r.display_name`
  const read = db.prepare(`SELECT r.video_id,${fields}
    FROM video_resources r JOIN videos v ON v.id=r.video_id
    WHERE r.library_id=? AND r.video_id=? AND r.id=?`)
  const locked = db.prepare('SELECT 1 FROM video_resources WHERE video_id=? AND grouping_locked=1 LIMIT 1')
  const setEdition = db.prepare(`UPDATE video_resources SET edition=?
    WHERE library_id=? AND video_id=? AND id=? AND edition IS NULL AND grouping_locked=0`)
  const setOriginal = db.prepare(`UPDATE videos SET original_censorship=?,revision=revision+1
    WHERE id=? AND original_censorship IS NULL`)
  const bumpRevision = db.prepare('UPDATE videos SET revision=revision+1 WHERE id=?')

  function write(row: ClassificationRow, original: NonNullable<PlaybackPlan['original']>, edition: VideoResource['edition']) {
    const editionChanged = !!edition && setEdition.run(edition, libraryId, row.video_id, row.id).changes > 0
    if (!row.original_censorship && setOriginal.run(original, row.video_id).changes) return true
    if (editionChanged) bumpRevision.run(row.video_id)
    return editionChanged
  }

  const writeAtomic = db.transaction(write)
  function fill(row: ClassificationRow, authorize?: () => void) {
    if (!row.code || (row.id !== null && row.grouping_locked)) return false
    if (row.original_censorship && (row.id === null || row.edition)) return false
    const original = row.original_censorship ?? originalForCode(row.code, originalRecognition)
    // Saving a plan locks its resources. A cleared shared release applies across libraries.
    if (!original || (!row.original_censorship && locked.get(row.video_id))) return false
    let edition: VideoResource['edition'] = null
    if (row.id !== null && !row.edition) {
      const file = row.strm_source_path ?? (row.kind === 'local' ? row.locator : null)
      edition = file
        ? editionForLibraryFile(db, { libraryId, videoId: row.video_id, resourceId: row.id }, original, file, rules)
        : editionForLink(original, row.kind, row.locator, row.display_name, rules)
    }
    if (row.original_censorship && !edition) return false
    authorize?.()
    return db.inTransaction ? write(row, original, edition) : writeAtomic(row, original, edition)
  }

  function resource(videoId: number, resourceId: number, authorize?: () => void) {
    const row = read.get(libraryId, videoId, resourceId) as ClassificationRow | undefined
    return { videoCode: row?.code ?? '', changed: row ? fill(row, authorize) : false }
  }

  // Links and playlist-only records have no file to encounter. Only full scans
  // visit them. The membership key scopes the page to the selected library.
  function* nonFilePages() {
    const page = db.prepare(`SELECT m.video_id,${fields}
      FROM library_video_memberships m JOIN videos v ON v.id=m.video_id
      LEFT JOIN video_resources r ON r.library_id=m.library_id AND r.video_id=m.video_id
      WHERE m.library_id=? AND (m.video_id,coalesce(r.id,0))>(?,?) AND r.source_identity IS NULL
        AND (v.original_censorship IS NULL OR (r.id IS NOT NULL AND r.edition IS NULL))
      ORDER BY m.video_id,coalesce(r.id,0) LIMIT 500`)
    let videoId = 0
    let resourceId = 0
    for (;;) {
      const rows = page.all(libraryId, videoId, resourceId) as ClassificationRow[]
      if (!rows.length) return
      db.transaction(() => {
        for (const row of rows) fill(row)
      })()
      const last = rows[rows.length - 1]
      videoId = last.video_id
      resourceId = last.id ?? 0
      yield
    }
  }
  return { resource, nonFilePages, rules, originalRecognition }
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
          plan.original === 'uncensored' ? 'original' : version.edition,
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
