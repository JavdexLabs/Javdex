import { prepareNoteRemoval } from './videoNoteProtection'
import { editionForLibraryFile, insertVideoWithDefaults, isPersonalLibrary, isPersonalVideo, versionStart } from './playbackVersions'
import { editionForLink } from '@library/scan/playbackClassification'
import { readEditionRecognition } from './editionRecognitionSettings'
import type { EditionRecognition, OriginalRecognition } from '@shared/editionRecognition'
import type { PlaybackPlan } from '@shared/playbackVersions'
import { BATCH_SCRAPE_ELIGIBLE_SQL } from './videoPredicates'
import { getDb } from './database'
import { DEFAULT_EXTERNAL_RATING_SQL } from './externalRatingSql'
import { editExternalRatings, ensureDefaultExternalRating } from './externalRatings'
import type Database from 'better-sqlite3'
import {
  VIDEO_FIELD_UPDATE_KEYS,
  type Video,
  type VideoCard,
  type LocalVideoResource,
  type VideoResource,
  type VideoResourceImportResult,
  type ExternalVideoResourceKind,
  type VideoAsset,
  type StoredVideoDetail,
  type VideoQuery,
  type VideoListResult,
  type VideoEditInput,
  type VideoFieldUpdateInput,
  type VideoMergeInput,
  type VideoMergeResult,
  type VideoResourceSplitResult
} from '@shared/videoTypes'
import type {
  VideoBatchScrapeFilter,
  VideoBatchScrapeStatus,
  VideoRematchScope,
  VideoScrapeField
} from '@shared/videoScrapeTypes'
import { upsertActressFromScrape } from './actressRepo'
import { actressOwnedNameVideoIdsSql } from './actressSearchSql'
import { ensureTag, pruneTagIfUnused } from './tagRepo'
import { collectVideoLibraryCleanupHints, runLibraryCleanup } from './libraryCleanup'
import {
  hydrateVideoCardRows,
  hydrateVideoListRows,
  videoCardSelect,
  videoClassificationSelectExtras,
  videoListSelectExtras,
  type VideoCardProjectionRow,
  type VideoListProjectionRow
} from './videoListProjection'
import { normalizeVideoCode } from '@shared/videoCode'
import { buildStrmResourceKey } from '@library/strmResource'
import { buildVideoResourceSourceIdentity } from '@library/videoResourceIdentity'
import { ensureVideoMembership, removeVideoMembership, pruneEmptyVideoMembership } from './libraryMembershipRepo'
import { MediaLibraryRepoError } from './mediaLibraryRepo'
import type { RelatedLinkInput } from '@shared/relatedLinkTypes'
import { normalizeRelatedLinkUrl } from '@shared/relatedLinkUrl'
import {
  mergeRelatedLinks,
  prepareRelatedLinks,
  readRelatedLinks,
  readRelatedMergeLinks,
  replaceRelatedLinks,
  writeRelatedLinks
} from './relatedLinkStore'

export interface ScannedVideoInput {
  libraryId: number
  rootId: number
  code: string
  locator: string
  size_bytes: number | null
  duration_seconds?: number | null
  file_mtime_ms?: number | null
}

const PRIMARY_RESOURCE_ORDER = 'ORDER BY is_primary DESC, id ASC'

/**
 * Final write-boundary guard for library-owned resources. Service-level maintenance
 * serialization prevents the normal race, while this check keeps direct repository
 * callers and resumed async probes from committing into an archived scope.
 *
 * A null root remains valid for legacy/global-setting link resources and old local
 * records that predate explicit media-library roots.
 */
function assertActiveResourceTarget(
  database: Database.Database,
  libraryId: number,
  rootId: number | null | undefined
): void {
  const library = database
    .prepare('SELECT status FROM media_libraries WHERE id = ?')
    .get(libraryId) as { status: 'active' | 'archived' } | undefined
  if (!library) {
    throw new MediaLibraryRepoError('LIBRARY_NOT_FOUND', '媒体库不存在。')
  }
  if (library.status !== 'active') {
    throw new MediaLibraryRepoError('LIBRARY_ARCHIVED', '已归档媒体库必须恢复后才能修改。')
  }
  if (rootId == null) return
  const root = database
    .prepare(
      `SELECT state FROM media_library_roots
       WHERE id = ? AND library_id = ?`
    )
    .get(rootId, libraryId) as { state: string } | undefined
  if (!root || root.state !== 'active') {
    throw new MediaLibraryRepoError(
      'ROOT_NOT_FOUND',
      '媒体库根目录不存在、已停用或不属于该媒体库。'
    )
  }
}

function assertActiveStoredResourceTarget(
  database: Database.Database,
  resourceId: number
): void {
  const resource = database
    .prepare('SELECT library_id, root_id FROM video_resources WHERE id = ?')
    .get(resourceId) as { library_id: number; root_id: number | null } | undefined
  if (!resource) return
  assertActiveResourceTarget(database, resource.library_id, resource.root_id)
}

function resourceDefaults(db: Database.Database, libraryId: number, videoId: number) {
  const row = db.prepare(`SELECT CASE WHEN code<>'' THEN original_censorship END AS original,
    EXISTS (SELECT 1 FROM video_resources WHERE library_id=? AND video_id=v.id) AS hasResources
    FROM videos v WHERE v.id=?`).get(libraryId, videoId) as
    { original: PlaybackPlan['original']; hasResources: number } | undefined
  if (!row) throw new Error('影片不存在')
  return row
}

export function insertLocalVideoResource(input: {
  libraryId: number
  videoId: number
  rootId?: number | null
  locator: string
  sizeBytes: number | null
  durationSeconds?: number | null
  fileMtimeMs?: number | null
  displayName?: string | null
  isPrimary?: boolean
  addTime?: string
}, rules?: EditionRecognition): number | null {
  const db = getDb()
  return db.transaction(() => {
    assertActiveResourceTarget(db, input.libraryId, input.rootId)
    const { original, hasResources } = resourceDefaults(db, input.libraryId, input.videoId)
    const isPrimary = input.isPrimary || !hasResources ? 1 : 0
    const addTime = input.addTime ?? nowIso()
    const membershipCreated = ensureVideoMembership(
      {
        libraryId: input.libraryId,
        videoId: input.videoId,
        addedVia: 'scan',
        addedAt: addTime
      },
      db
    )
    const sourceIdentity = buildVideoResourceSourceIdentity({
      kind: 'local',
      locator: input.locator
    })
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO video_resources
           (library_id, video_id, root_id, kind, locator, resource_key, source_identity,
            size_bytes, duration_seconds, file_mtime_ms, display_name, is_primary, add_time, edition)
         VALUES (@libraryId, @videoId, @rootId, 'local', @locator, 'local:' || @locator,
                 @sourceIdentity, @sizeBytes, @durationSeconds, @fileMtimeMs,
                 @displayName, 0, @addTime, @edition)`
      )
      .run({
        libraryId: input.libraryId,
        videoId: input.videoId,
        rootId: input.rootId ?? null,
        locator: input.locator,
        edition: original ? editionForLibraryFile(db, input, original, input.locator, rules) : null,
        sourceIdentity,
        sizeBytes: input.sizeBytes,
        durationSeconds: input.durationSeconds ?? null,
        fileMtimeMs: input.fileMtimeMs ?? null,
        displayName: input.displayName ?? null,
        addTime
      })
    if (info.changes === 0) {
      if (membershipCreated) removeVideoMembership(input.libraryId, input.videoId, db)
      return null
    }

    const resourceId = Number(info.lastInsertRowid)
    if (isPrimary) {
      db.prepare(
        `UPDATE video_resources
         SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
         WHERE library_id = ? AND video_id = ?`
      ).run(resourceId, input.libraryId, input.videoId)
    }
    return resourceId
  })()
}

export function insertStrmVideoResource(input: {
  libraryId: number
  videoId: number
  rootId?: number | null
  sourcePath: string
  kind: ExternalVideoResourceKind
  locator: string
  displayName?: string | null
  isPrimary?: boolean
  addTime?: string
}, rules?: EditionRecognition): number | null {
  const db = getDb()
  return db.transaction(() => {
    assertActiveResourceTarget(db, input.libraryId, input.rootId)
    const { original, hasResources } = resourceDefaults(db, input.libraryId, input.videoId)
    const isPrimary = input.isPrimary || !hasResources ? 1 : 0
    const addTime = input.addTime ?? nowIso()
    const membershipCreated = ensureVideoMembership(
      {
        libraryId: input.libraryId,
        videoId: input.videoId,
        addedVia: 'scan',
        addedAt: addTime
      },
      db
    )
    const sourceIdentity = buildStrmResourceKey(input.sourcePath)
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO video_resources (
           library_id, video_id, root_id, kind, locator, resource_key, source_identity,
           strm_source_path, size_bytes, duration_seconds, file_mtime_ms, display_name,
           is_primary, add_time, edition
         ) VALUES (
           @libraryId, @videoId, @rootId, @kind, @locator, @resourceKey, @sourceIdentity,
           @sourcePath, NULL, NULL, NULL, @displayName, 0, @addTime, @edition
         )`
      )
      .run({
        libraryId: input.libraryId,
        videoId: input.videoId,
        rootId: input.rootId ?? null,
        kind: input.kind,
        locator: input.locator,
        resourceKey: buildStrmResourceKey(input.sourcePath),
        sourceIdentity,
        sourcePath: input.sourcePath,
        edition: original ? editionForLibraryFile(db, input, original, input.sourcePath, rules) : null,
        displayName: input.displayName ?? null,
        addTime
      })
    if (info.changes === 0) {
      if (membershipCreated) removeVideoMembership(input.libraryId, input.videoId, db)
      return null
    }
    const resourceId = Number(info.lastInsertRowid)
    if (isPrimary) {
      db.prepare(
        `UPDATE video_resources
         SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END
         WHERE library_id = ? AND video_id = ?`
      ).run(resourceId, input.libraryId, input.videoId)
    }
    return resourceId
  })()
}

type ScanRecognition = { rules: EditionRecognition; originalRecognition: OriginalRecognition }

export function insertNewScannedStrmVideo(input: {
  libraryId: number
  rootId: number
  code: string
  sourcePath: string
  kind: ExternalVideoResourceKind
  locator: string
  displayName: string
}, recognition?: ScanRecognition): number | null {
  const db = getDb()
  if (getStrmVideoResourceBySourcePath(input.libraryId, input.sourcePath)) return null
  return db.transaction(() => {
    const videoId = insertVideoWithDefaults(db, input.libraryId, input.code, null, recognition?.originalRecognition)
    const resourceId = insertStrmVideoResource({
      libraryId: input.libraryId,
      videoId,
      rootId: input.rootId,
      sourcePath: input.sourcePath,
      kind: input.kind,
      locator: input.locator,
      displayName: input.displayName,
      isPrimary: true
    }, recognition?.rules)
    return resourceId == null ? null : videoId
  })()
}

/**
 * Insert an initial (un-scraped) video record from a scan.
 * Returns the video id, or null if the path already exists.
 */
export function insertScannedVideo(v: ScannedVideoInput, recognition?: ScanRecognition): number | null {
  if (localVideoResourceExistsByLocator(v.libraryId, v.locator)) return null

  const existing = getVideoByCode(v.code)
  if (existing) {
    const resourceId = insertLocalVideoResource({
      libraryId: v.libraryId,
      videoId: existing.id,
      rootId: v.rootId,
      locator: v.locator,
      sizeBytes: v.size_bytes,
      durationSeconds: v.duration_seconds ?? null,
      fileMtimeMs: v.file_mtime_ms ?? null
    }, recognition?.rules)
    return resourceId != null ? existing.id : null
  }

  return insertNewScannedVideo(v, recognition)
}

/** Create a distinct video record even when another video has the same normalized code. */
export function insertNewScannedVideo(v: ScannedVideoInput, recognition?: ScanRecognition): number | null {
  const db = getDb()
  if (localVideoResourceExistsByLocator(v.libraryId, v.locator)) return null
  return db.transaction(() => {
    const videoId = insertVideoWithDefaults(db, v.libraryId, v.code, null, recognition?.originalRecognition)
    const resourceId = insertLocalVideoResource({
      libraryId: v.libraryId,
      videoId,
      rootId: v.rootId,
      locator: v.locator,
      sizeBytes: v.size_bytes,
      durationSeconds: v.duration_seconds ?? null,
      fileMtimeMs: v.file_mtime_ms ?? null,
      isPrimary: true
    }, recognition?.rules)
    return resourceId != null ? videoId : null
  })()
}

export function localVideoResourceExistsByLocator(
  libraryId: number,
  locator: string
): boolean {
  const db = getDb()
  const sourceIdentity = buildVideoResourceSourceIdentity({ kind: 'local', locator })
  const row = db
    .prepare(
      `SELECT 1 FROM video_resources
       WHERE library_id = ? AND kind = 'local' AND source_identity = ?`
    )
    .get(libraryId, sourceIdentity)
  return !!row
}

export function videoExistsByCode(code: string): boolean {
  const db = getDb()
  const row = db.prepare('SELECT 1 FROM videos WHERE code = ? COLLATE NOCASE').get(code)
  return !!row
}

export function getVideoByCode(code: string): Pick<Video, 'id' | 'code'> | null {
  const db = getDb()
  return (
    (db
      .prepare(
        `SELECT id, code
         FROM videos
         WHERE code = ? COLLATE NOCASE
         ORDER BY CASE WHEN code = ? THEN 0 ELSE 1 END, id ASC
         LIMIT 1`
      )
      .get(code, code) as
      | Pick<Video, 'id' | 'code'>
      | undefined) ?? null
  )
}

export function listVideosByCode(code: string): Array<Pick<Video, 'id' | 'code'>> {
  const normalizedCode = normalizeVideoCode(code)
  return getDb()
    .prepare(
      `SELECT id, code
       FROM videos
       WHERE upper(trim(code)) = ?
       ORDER BY id`
    )
    .all(normalizedCode) as Array<Pick<Video, 'id' | 'code'>>
}

export function hasPendingVideoScrape(videoId: number): boolean {
  return Boolean(
    getDb().prepare('SELECT 1 FROM pending_video_scrapes WHERE video_id = ?').get(videoId)
  )
}

export function getLocalVideoResourceById(resourceId: number): LocalVideoResource | null {
  const db = getDb()
  return (
    (db
      .prepare("SELECT * FROM video_resources WHERE id = ? AND kind = 'local'")
      .get(resourceId) as LocalVideoResource | undefined) ?? null
  )
}

export function videoCardsByIds(videoIds: number[], database: Database.Database = getDb()): VideoCard[] {
  if (!videoIds.length) return []
  const rows = database.prepare(`SELECT ${videoCardSelect()} FROM videos v WHERE v.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(videoIds)) as VideoCardProjectionRow[]
  return hydrateVideoCardRows(rows)
}

export function getVideoResourceInLibrary(
  libraryId: number,
  resourceId: number,
  database: Database.Database = getDb()
): VideoResource | null {
  return (
    (database
      .prepare('SELECT * FROM video_resources WHERE id = ? AND library_id = ?')
      .get(resourceId, libraryId) as VideoResource | undefined) ?? null
  )
}

export function updateLocalVideoResourceAfterProbe(
  resourceId: number,
  input: {
    durationSeconds: number | null
    sizeBytes: number | null
    fileMtimeMs: number | null
  }
): void {
  const db = getDb()
  db.transaction(() => {
    assertActiveStoredResourceTarget(db, resourceId)
    db.prepare(
      `UPDATE video_resources
       SET duration_seconds = ?, size_bytes = ?, file_mtime_ms = ?
       WHERE id = ? AND kind = 'local'`
    ).run(input.durationSeconds, input.sizeBytes, input.fileMtimeMs, resourceId)
  })()
}

export function backfillLocalVideoResourceFingerprint(
  resourceId: number,
  input: { sizeBytes: number | null; fileMtimeMs: number | null }
): void {
  const db = getDb()
  db.transaction(() => {
    assertActiveStoredResourceTarget(db, resourceId)
    db.prepare(
      "UPDATE video_resources SET size_bytes = ?, file_mtime_ms = ? WHERE id = ? AND kind = 'local'"
    ).run(input.sizeBytes, input.fileMtimeMs, resourceId)
  })()
}

export function getLocalVideoResourceByLocator(
  libraryId: number,
  locator: string
): LocalVideoResource | null {
  const db = getDb()
  const sourceIdentity = buildVideoResourceSourceIdentity({ kind: 'local', locator })
  return (
    (db
      .prepare(
        `SELECT * FROM video_resources
         WHERE library_id = ? AND kind = 'local' AND source_identity = ?`
      )
      .get(libraryId, sourceIdentity) as LocalVideoResource | undefined) ?? null
  )
}

export function getStrmVideoResourceBySourcePath(
  libraryId: number,
  sourcePath: string
): VideoResource | null {
  return (
    (getDb()
      .prepare(
        `SELECT * FROM video_resources
          WHERE library_id = ? AND resource_key = ? AND strm_source_path IS NOT NULL`
      )
      .get(libraryId, buildStrmResourceKey(sourcePath)) as VideoResource | undefined) ?? null
  )
}

export function updateStrmVideoResourceTarget(
  resourceId: number,
  input: { kind: ExternalVideoResourceKind; locator: string }
): boolean {
  const db = getDb()
  return db.transaction(() => {
    const current = getVideoResourceById(resourceId)
    if (!current || !current.strm_source_path) throw new Error('STRM 影片资源不存在')
    assertActiveResourceTarget(db, current.library_id, current.root_id)
    if (current.kind === input.kind && current.locator === input.locator) return false
    const changed = db
      .prepare(
        `UPDATE video_resources
         SET kind = ?, locator = ?
         WHERE id = ? AND strm_source_path IS NOT NULL`
      )
      .run(input.kind, input.locator, resourceId)
    if (changed.changes === 0) throw new Error('STRM 影片资源更新失败')
    return true
  })()
}

export function relocateStrmVideoResource(
  libraryId: number,
  resourceId: number,
  input: {
    rootId: number
    sourcePath: string
    kind: ExternalVideoResourceKind
    locator: string
  }
): void {
  const db = getDb()
  db.transaction(() => {
    assertActiveResourceTarget(db, libraryId, input.rootId)
    const sourceIdentity = buildStrmResourceKey(input.sourcePath)
    const changed = db
      .prepare(
        `UPDATE video_resources
         SET root_id = ?, kind = ?, locator = ?, resource_key = ?, source_identity = ?,
             strm_source_path = ?
         WHERE id = ? AND library_id = ? AND strm_source_path IS NOT NULL`
      )
      .run(
        input.rootId,
        input.kind,
        input.locator,
        sourceIdentity,
        sourceIdentity,
        input.sourcePath,
        resourceId,
        libraryId
      )
    if (changed.changes === 0) throw new Error('待重定位的 STRM 资源不存在')
  })()
}

export function getPreferredLocalVideoResource(
  libraryId: number,
  videoId: number
): LocalVideoResource | null {
  const db = getDb()
  return (
    (db
      .prepare(
        `SELECT * FROM video_resources
         WHERE library_id = ? AND video_id = ? AND kind = 'local'
         ${PRIMARY_RESOURCE_ORDER} LIMIT 1`
      )
      .get(libraryId, videoId) as LocalVideoResource | undefined) ?? null
  )
}

export function listLocalVideoResources(libraryId: number, videoId: number): LocalVideoResource[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT * FROM video_resources
       WHERE library_id = ? AND video_id = ? AND kind = 'local'
       ${PRIMARY_RESOURCE_ORDER}`
    )
    .all(libraryId, videoId) as LocalVideoResource[]
}

/** Relocate the preferred local resource after a move/rename; keep metadata and relations. */
export function relocateLocalVideoResource(
  libraryId: number,
  id: number,
  rootId: number,
  filePath: string,
  fileSize: number | null,
  fileDurationSeconds: number | null = null,
  fileMtimeMs: number | null = null
): void {
  const db = getDb()
  db.transaction(() => {
    assertActiveResourceTarget(db, libraryId, rootId)
    const resource = getPreferredLocalVideoResource(libraryId, id)
    if (resource) {
      const sourceIdentity = buildVideoResourceSourceIdentity({ kind: 'local', locator: filePath })
      db.prepare(
        `UPDATE video_resources
         SET root_id = ?, locator = ?, resource_key = 'local:' || ?, source_identity = ?,
             size_bytes = ?, duration_seconds = ?, file_mtime_ms = ?
         WHERE id = ? AND library_id = ? AND kind = 'local'`
      ).run(
        rootId,
        filePath,
        filePath,
        sourceIdentity,
        fileSize,
        fileDurationSeconds,
        fileMtimeMs,
        resource.id,
        libraryId
      )
      return
    }
    insertLocalVideoResource({
      libraryId,
      videoId: id,
      rootId,
      locator: filePath,
      sizeBytes: fileSize,
      durationSeconds: fileDurationSeconds,
      fileMtimeMs,
      isPrimary: true
    })
  })()
}

export function relocateLocalVideoResourceById(
  libraryId: number,
  resourceId: number,
  rootId: number,
  filePath: string,
  fileSize: number | null,
  fileDurationSeconds: number | null = null,
  fileMtimeMs: number | null = null
): void {
  const db = getDb()
  db.transaction(() => {
    assertActiveResourceTarget(db, libraryId, rootId)
    const sourceIdentity = buildVideoResourceSourceIdentity({ kind: 'local', locator: filePath })
    const changed = db
      .prepare(
        `UPDATE video_resources
         SET root_id = ?, locator = ?, resource_key = 'local:' || ?, source_identity = ?,
             size_bytes = ?, duration_seconds = ?, file_mtime_ms = ?
         WHERE id = ? AND library_id = ? AND kind = 'local'`
      )
      .run(
        rootId,
        filePath,
        filePath,
        sourceIdentity,
        fileSize,
        fileDurationSeconds,
        fileMtimeMs,
        resourceId,
        libraryId
      )
    if (changed.changes === 0) throw new Error('待重定位的本地资源不存在')
  })()
}

/** Remove a video record and its cover asset (files on disk are already gone). */
export function purgeVideo(id: number): { obsoletePaths: string[] } {
  const hints = collectVideoLibraryCleanupHints(id)
  const video = getVideoById(id)
  if (!video) return { obsoletePaths: [] }
  const db = getDb()
  let obsoletePaths: string[] = []
  db.transaction(() => {
    obsoletePaths = deleteVideoAssetRows(id)
    if (video.cover_path) obsoletePaths.push(video.cover_path)
    deleteVideo(id)
  })()
  try {
    runLibraryCleanup(hints)
  } catch (error) {
    console.error('Post-commit library cleanup failed:', error)
  }
  return { obsoletePaths: Array.from(new Set(obsoletePaths)) }
}

export function purgeResourceLessVideos(): { deleted: number; obsoletePaths: string[] } {
  const db = getDb()
  const result = db.transaction(() => {
    // Select and delete under the same SQLite write transaction so a newly-added
    // resource or playlist reference cannot be lost between the two steps.
    const candidates = db
      .prepare(
        `SELECT id, cover_path
         FROM videos v
         WHERE NOT EXISTS (
           SELECT 1 FROM video_resources vr WHERE vr.video_id = v.id
         )
           AND NOT EXISTS (
             SELECT 1 FROM playlist_video pv WHERE pv.video_id = v.id
           )
           AND NOT EXISTS (SELECT 1 FROM video_notes n WHERE n.video_id = v.id AND n.deleted_at IS NULL)
         ORDER BY id ASC`
      )
      .all() as Array<{ id: number; cover_path: string | null }>
    const hints: ReturnType<typeof collectVideoLibraryCleanupHints>[] = []
    const paths: string[] = []
    let deleted = 0
    const guardedDelete = db.prepare(
      `DELETE FROM videos
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM video_resources WHERE video_id = videos.id)
         AND NOT EXISTS (SELECT 1 FROM playlist_video WHERE video_id = videos.id)
         AND NOT EXISTS (SELECT 1 FROM video_notes WHERE video_id = videos.id AND deleted_at IS NULL)`
    )
    for (const candidate of candidates) {
      const stagedPaths = (
          db
            .prepare(
              `SELECT resource.staged_path
               FROM pending_video_scrape_resources resource
               JOIN pending_video_scrape_candidates scrape_candidate
                 ON scrape_candidate.id = resource.candidate_id
               JOIN pending_video_scrape_sources source
                 ON source.id = scrape_candidate.source_id
               JOIN pending_video_scrapes pending
                 ON pending.id = source.pending_scrape_id
               WHERE pending.video_id = ?`
            )
            .all(candidate.id) as Array<{ staged_path: string }>
        ).map((row) => row.staged_path)
      const assetPaths = (db.prepare(
        'SELECT local_path FROM video_assets WHERE video_id = ? AND local_path IS NOT NULL'
      ).all(candidate.id) as Array<{ local_path: string }>).map((row) => row.local_path)
      const hint = collectVideoLibraryCleanupHints(candidate.id)
      const removed = guardedDelete.run(candidate.id)
      if (removed.changes === 0) continue
      deleted += 1
      hints.push(hint)
      paths.push(...stagedPaths, ...assetPaths)
      if (candidate.cover_path) paths.push(candidate.cover_path)
    }
    return {
      deleted,
      hints,
      obsoletePaths: Array.from(new Set(paths))
    }
  })()

  try {
    runLibraryCleanup({
      actressIds: result.hints.flatMap((hint) => hint.actressIds ?? [])
    })
  } catch (error) {
    console.error('Post-commit library cleanup failed:', error)
  }
  return { deleted: result.deleted, obsoletePaths: result.obsoletePaths }
}

export interface LocalVideoResourceRef {
  library_id: number
  video_id: number
  resource_id: number
  locator: string
}

export interface StrmVideoResourceRef {
  library_id: number
  video_id: number
  resource_id: number
  source_path: string
  kind: ExternalVideoResourceKind
  locator: string
}

export function listLocalVideoResourceRefs(libraryId: number): LocalVideoResourceRef[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT library_id, id AS resource_id, video_id, locator
       FROM video_resources WHERE library_id = ? AND kind = 'local'`
    )
    .all(libraryId) as LocalVideoResourceRef[]
}

/** Resources whose lifecycle is managed by a configured local source path. */
export function listSourceManagedVideoResourceRefs(libraryId: number): LocalVideoResourceRef[] {
  return getDb()
    .prepare(
      `SELECT library_id, id AS resource_id, video_id,
              CASE WHEN kind = 'local' THEN locator ELSE strm_source_path END AS locator
       FROM video_resources
       WHERE library_id = ? AND (kind = 'local' OR strm_source_path IS NOT NULL)
       ORDER BY id`
    )
    .all(libraryId) as LocalVideoResourceRef[]
}

/** Iterate within the caller's cleanup transaction; each query releases its cursor before deletion. */
export function* iterateSourceManagedVideoResourceRefs(libraryId: number): IterableIterator<LocalVideoResourceRef> {
  const db = getDb()
  if (!db.inTransaction) throw new Error('Source resource iteration requires a transaction')
  const highWater = (db.prepare('SELECT MAX(id) AS id FROM video_resources WHERE library_id = ?')
    .get(libraryId) as { id: number | null }).id
  if (highWater === null) return
  // The library indexes require sorting each page; retain the rowid range scan instead.
  const statement = db.prepare(`SELECT library_id, id AS resource_id, video_id,
      CASE WHEN kind = 'local' THEN locator ELSE strm_source_path END AS locator
    FROM video_resources NOT INDEXED
    WHERE library_id = ? AND id > ? AND id <= ?
      AND (kind = 'local' OR strm_source_path IS NOT NULL)
    ORDER BY id LIMIT 256`)
  let afterId = 0
  while (afterId < highWater) {
    if (!db.inTransaction) throw new Error('Source resource iteration requires a transaction')
    const page = statement.all(libraryId, afterId, highWater) as LocalVideoResourceRef[]
    if (page.length === 0) return
    afterId = page[page.length - 1].resource_id
    yield* page
  }
}

export function listStrmVideoResourceRefs(libraryId: number): StrmVideoResourceRef[] {
  return getDb()
    .prepare(
      `SELECT library_id, id AS resource_id, video_id, strm_source_path AS source_path, kind, locator
       FROM video_resources
       WHERE library_id = ? AND strm_source_path IS NOT NULL
       ORDER BY id`
    )
    .all(libraryId) as StrmVideoResourceRef[]
}

export function getVideoResourceById(resourceId: number): VideoResource | null {
  const db = getDb()
  return (
    (db.prepare('SELECT * FROM video_resources WHERE id = ?').get(resourceId) as
      | VideoResource
      | undefined) ?? null
  )
}

export function listVideoResources(libraryId: number, videoId: number): VideoResource[] {
  const db = getDb()
  return db
    .prepare(
      `SELECT * FROM video_resources
       WHERE library_id = ? AND video_id = ? ${PRIMARY_RESOURCE_ORDER}`
    )
    .all(libraryId, videoId) as VideoResource[]
}

/** Canonical/global maintenance only. Scoped UI and playback code must use listVideoResources. */
export function listVideoResourcesAcrossLibraries(
  videoId: number,
  database: Database.Database = getDb()
): VideoResource[] {
  return database
    .prepare(`SELECT * FROM video_resources WHERE video_id = ? ${PRIMARY_RESOURCE_ORDER}`)
    .all(videoId) as VideoResource[]
}

export function getPrimaryVideoResource(libraryId: number, videoId: number): VideoResource | null {
  const db = getDb()
  return (
    (db
      .prepare(
        `SELECT * FROM video_resources
         WHERE library_id = ? AND video_id = ? AND is_primary = 1
         ORDER BY id ASC LIMIT 1`
      )
      .get(libraryId, videoId) as VideoResource | undefined) ?? null
  )
}

export function setPrimaryVideoResource(
  libraryId: number,
  videoId: number,
  resourceId: number
): void {
  const db = getDb()
  const resource = getVideoResourceInLibrary(libraryId, resourceId)
  if (!resource || resource.video_id !== videoId) {
    throw new Error('资源不属于当前影片')
  }
  db.transaction(() => {
    db.prepare(
      'UPDATE video_resources SET is_primary = 0 WHERE library_id = ? AND video_id = ?'
    ).run(libraryId, videoId)
    db.prepare(
      'UPDATE video_resources SET is_primary = 1 WHERE id = ? AND library_id = ?'
    ).run(versionStart(db, resourceId), libraryId)
  })()
}

export function updateLocalVideoResourceLabel(
  libraryId: number,
  videoId: number,
  resourceId: number,
  displayName: string | null
): VideoResource {
  const db = getDb()
  const info = db
    .prepare(
      `UPDATE video_resources
       SET display_name = ?
       WHERE id = ? AND library_id = ? AND video_id = ? AND kind = 'local'`
    )
    .run(displayName, resourceId, libraryId, videoId)
  if (info.changes === 0) throw new Error('本地影片资源不存在')
  const resource = getVideoResourceById(resourceId)
  if (!resource) throw new Error('本地影片资源更新失败')
  return resource
}

export function removeVideoResourceRecord(
  libraryId: number, resourceId: number,
  removal?: { videoId: number; notePlan?: import('@shared/videoNotes').NoteRemovalPlan }
): void {
  if (removal) prepareNoteRemoval(getDb(), { videoId: removal.videoId, resourceId }, removal.notePlan)
  getDb().prepare('DELETE FROM video_resources WHERE id = ? AND library_id = ?').run(
    resourceId,
    libraryId
  )
}

export interface VideoResourceBatchRemovalPlan {
  libraryId: number
  videoId: number
  resourceIds: number[]
  promotedResourceId: number | null
}

export function removeLocalVideoResourcesBatch(
  plans: VideoResourceBatchRemovalPlan[]
): { removed: number; promoted: number } {
  const db = getDb()
  return db.transaction(() => {
    const remove = db.prepare(
      `DELETE FROM video_resources
       WHERE id = ? AND library_id = ? AND video_id = ? AND kind = 'local'`
    )
    const clearPrimary = db.prepare(
      'UPDATE video_resources SET is_primary = 0 WHERE library_id = ? AND video_id = ?'
    )
    const setPrimary = db.prepare(
      `UPDATE video_resources SET is_primary = 1
       WHERE id = ? AND library_id = ? AND video_id = ?`
    )
    let removed = 0
    let promoted = 0

    for (const plan of plans) {
      for (const resourceId of plan.resourceIds) {
        removed += remove.run(resourceId, plan.libraryId, plan.videoId).changes
      }
      if (plan.promotedResourceId === null) continue
      clearPrimary.run(plan.libraryId, plan.videoId)
      if (setPrimary.run(plan.promotedResourceId, plan.libraryId, plan.videoId).changes > 0) {
        promoted += 1
      }
    }
    return { removed, promoted }
  })()
}

export function removeSourceManagedVideoResourcesBatch(
  plans: VideoResourceBatchRemovalPlan[]
): { removed: number; promoted: number } {
  const db = getDb()
  return db.transaction(() => {
    const remove = db.prepare(
      `DELETE FROM video_resources
       WHERE id = ? AND video_id = ?
         AND library_id = ?
         AND (kind = 'local' OR strm_source_path IS NOT NULL)`
    )
    const clearPrimary = db.prepare(
      'UPDATE video_resources SET is_primary = 0 WHERE library_id = ? AND video_id = ?'
    )
    const setPrimary = db.prepare(
      `UPDATE video_resources SET is_primary = 1
       WHERE id = ? AND library_id = ? AND video_id = ?`
    )
    let removed = 0
    let promoted = 0
    for (const plan of plans) {
      for (const resourceId of plan.resourceIds) {
        removed += remove.run(resourceId, plan.videoId, plan.libraryId).changes
      }
      if (plan.promotedResourceId === null) continue
      clearPrimary.run(plan.libraryId, plan.videoId)
      if (setPrimary.run(plan.promotedResourceId, plan.libraryId, plan.videoId).changes > 0) {
        promoted += 1
      }
    }
    return { removed, promoted }
  })()
}

type ImportedLinkResourceFields = {
  kind: ExternalVideoResourceKind
  locator: string
  resourceKey: string
  displayName: string | null
  sizeBytes: number | null
}

function resolveImportedLinkResources(input: {
  kind?: ExternalVideoResourceKind
  locator?: string
  resourceKey?: string
  displayName?: string | null
  sizeBytes?: number | null
  resources?: readonly ImportedLinkResourceFields[]
}): ImportedLinkResourceFields[] {
  if (input.resources?.length) return [...input.resources]
  if (input.kind != null && input.locator != null && input.resourceKey != null) {
    return [
      {
        kind: input.kind,
        locator: input.locator,
        resourceKey: input.resourceKey,
        displayName: input.displayName ?? null,
        sizeBytes: input.sizeBytes ?? null
      }
    ]
  }
  return []
}

export function importVideoLinkResourceRecord(input: {
  title?: string
  libraryId: number
  code: string
  target: { kind: 'new' } | { kind: 'existing'; videoId: number }
  kind?: ExternalVideoResourceKind
  locator?: string
  resourceKey?: string
  displayName?: string | null
  sizeBytes?: number | null
  resources?: readonly ImportedLinkResourceFields[]
  links?: readonly RelatedLinkInput[]
}): VideoResourceImportResult | { duplicateOwnerCode: string } {
  const db = getDb()
  return db.transaction(() => {
    const importedResources = resolveImportedLinkResources(input)
    const personal = isPersonalLibrary(db,input.libraryId)
    if (personal && input.code) throw new Error('个人拍摄影片不使用番号')
    if (personal && input.target.kind === 'new' && (!input.title?.trim() || !importedResources.length)) {
      throw new Error('创建个人拍摄影片需要标题和播放资源')
    }
    const relatedLinks = input.links?.length ? prepareRelatedLinks(input.links) : []
    if (
      importedResources.length === 0 &&
      input.target.kind === 'existing' &&
      relatedLinks.length === 0
    ) {
      throw new Error('请至少添加资源链接或相关链接')
    }

    const duplicateLookup = db.prepare(
      `SELECT v.code
       FROM video_resources vr
       JOIN videos v ON v.id = vr.video_id
       WHERE vr.library_id = ? AND vr.resource_key = ?`
    )
    for (const item of importedResources) {
      const duplicate = duplicateLookup.get(input.libraryId, item.resourceKey) as
        | { code: string }
        | undefined
      if (duplicate) return { duplicateOwnerCode: duplicate.code }
    }

    let video: Pick<Video, 'id' | 'code'> | null = null
    let createdVideo = false
    if (input.target.kind === 'existing') {
      const targetVideoId = input.target.videoId
      video = personal
        ? (db.prepare(`SELECT v.id,v.code FROM videos v JOIN library_video_memberships m
             ON m.video_id=v.id WHERE m.library_id=? AND v.id=?`).get(input.libraryId,targetVideoId) as Pick<Video,'id'|'code'> | undefined) ?? null
        : listVideosByCode(input.code).find((item) => item.id === targetVideoId) ?? null
      if (!video) throw new Error('所选影片不存在或番号已经变化')
    } else {
      const id = insertVideoWithDefaults(db, input.libraryId, input.code, personal ? input.title!.trim() : null)
      video = { id, code: input.code }
      createdVideo = true
    }
    ensureVideoMembership(
      {
        libraryId: input.libraryId,
        videoId: video.id,
        addedVia: createdVideo ? 'manual' : 'shared'
      },
      db
    )
    let resource: VideoResource | null = null
    if (importedResources.length > 0) {
      const { original, hasResources } = resourceDefaults(db, input.libraryId, video.id)
      const rules = readEditionRecognition(db, input.libraryId)
      const insert = db.prepare(
        `INSERT INTO video_resources (
           library_id, video_id, kind, locator, resource_key, source_identity,
           size_bytes, display_name, is_primary, add_time, edition
         ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
      )
      for (const item of importedResources) {
        const info = insert.run(
          input.libraryId,
          video.id,
          item.kind,
          item.locator,
          item.resourceKey,
          item.sizeBytes,
          item.displayName,
          !hasResources && !resource ? 1 : 0,
          nowIso(),
          editionForLink(original, item.kind, item.locator, item.displayName, rules)
        )
        const written = getVideoResourceInLibrary(input.libraryId, Number(info.lastInsertRowid))
        if (!written) throw new Error('影片资源写入失败')
        resource ??= written
      }
    }
    if (relatedLinks.length > 0) {
      writeRelatedLinks(
        db,
        'video_links',
        'video_id',
        video.id,
        createdVideo
          ? relatedLinks
          : mergeRelatedLinks(
              readRelatedMergeLinks(db, 'video_links', 'video_id', video.id),
              relatedLinks.map((link) => ({
                ...link,
                normalized_url: normalizeRelatedLinkUrl(link.url)
              }))
            )
      )
    }
    return { videoId: video.id, resource, createdVideo }
  })()
}

export function updateVideoLinkResourceRecord(input: {
  libraryId: number
  resourceId: number
  videoId: number
  kind: ExternalVideoResourceKind
  locator: string
  resourceKey: string
  displayName: string | null
  sizeBytes: number | null
}): VideoResource | { duplicateOwnerCode: string } {
  const db = getDb()
  return db.transaction(() => {
    const duplicate = db
      .prepare(
        `SELECT v.code
         FROM video_resources vr
         JOIN videos v ON v.id = vr.video_id
         WHERE vr.library_id = ? AND vr.resource_key = ? AND vr.id != ?`
      )
      .get(input.libraryId, input.resourceKey, input.resourceId) as { code: string } | undefined
    if (duplicate) return { duplicateOwnerCode: duplicate.code }
    const info = db
      .prepare(
        `UPDATE video_resources
         SET kind = ?, locator = ?, resource_key = ?, display_name = ?, size_bytes = ?
         WHERE id = ? AND library_id = ? AND video_id = ?
           AND kind != 'local' AND strm_source_path IS NULL`
      )
      .run(
        input.kind,
        input.locator,
        input.resourceKey,
        input.displayName,
        input.sizeBytes,
        input.resourceId,
        input.libraryId,
        input.videoId
      )
    if (info.changes === 0) throw new Error('影片链接资源不存在')
    const resource = getVideoResourceInLibrary(input.libraryId, input.resourceId)
    if (!resource) throw new Error('影片资源更新失败')
    return resource
  })()
}

export function updateStrmVideoResourceMetadata(input: {
  libraryId: number
  resourceId: number
  videoId: number
  displayName: string | null
  sizeBytes: number | null
}): VideoResource {
  const info = getDb()
    .prepare(
      `UPDATE video_resources
       SET display_name = ?, size_bytes = ?
       WHERE id = ? AND library_id = ? AND video_id = ? AND strm_source_path IS NOT NULL`
    )
    .run(input.displayName, input.sizeBytes, input.resourceId, input.libraryId, input.videoId)
  if (info.changes === 0) throw new Error('STRM 影片资源不存在')
  const resource = getVideoResourceInLibrary(input.libraryId, input.resourceId)
  if (!resource) throw new Error('STRM 影片资源更新失败')
  return resource
}

export function getVideoById(
  id: number,
  database: Database.Database = getDb()
): Video | null {
  const db = database
  const row = db
      .prepare(`SELECT v.*${videoClassificationSelectExtras()} FROM videos v WHERE v.id = ?`)
      .get(id) as Video | undefined
  return row ? { ...row, has_pending_scrape: Boolean(row.has_pending_scrape) } : null
}

export function getVideoDetail(
  id: number,
  database: Database.Database = getDb()
): StoredVideoDetail | null {
  const db = database
  const video = getVideoById(id, db)
  if (!video) return null

  const actresses = db
    .prepare(
      `SELECT a.* FROM actresses a
       JOIN video_actress va ON va.actress_id = a.id
       WHERE va.video_id = ?
       ORDER BY CASE WHEN a.gender = 'male' THEN 1 ELSE 0 END, a.main_name`
    )
    .all(id) as StoredVideoDetail['actresses']

  const tags = db
    .prepare(
      `SELECT t.*, vt.origin, vt.source FROM tags t
       JOIN video_tag vt ON vt.tag_id = t.id
       WHERE vt.video_id = ?
       ORDER BY CASE WHEN vt.origin = 'manual' THEN 1 ELSE 0 END, t.name`
    )
    .all(id) as StoredVideoDetail['tags']

  const assets = db
    .prepare(
      `SELECT * FROM video_assets
       WHERE video_id = ?
       ORDER BY type, position, id`
    )
    .all(id) as StoredVideoDetail['assets']

  const external_stats = db
    .prepare(
      `SELECT * FROM video_external_stats
       WHERE video_id = ?
       ORDER BY is_default DESC, fetched_at DESC, source ASC`
    )
    .all(id) as StoredVideoDetail['external_stats']

  const resources = listVideoResourcesAcrossLibraries(id, db)
  const primaryResource = resources.find((resource) => Boolean(resource.is_primary))
  return {
    ...video,
    primary_resource_kind: primaryResource?.kind ?? null,
    resource_count: resources.length,
    actresses,
    tags,
    assets,
    external_stats,
    links: readRelatedLinks(db, 'video_links', 'video_id', id),
    resources
  }
}

export function addVideoSampleAsset(
  videoId: number,
  input: { remoteUrl?: string | null; localPath?: string | null }
): VideoAsset {
  if (!input.remoteUrl && !input.localPath) {
    throw new Error('样张来源不能为空')
  }
  const db = getDb()
  const position = (
    db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) + 1 AS n FROM video_assets WHERE video_id = ? AND type = 'sample'"
      )
      .get(videoId) as { n: number }
  ).n
  const createdAt = nowIso()
  const info = db
    .prepare(
      `INSERT INTO video_assets
         (video_id, type, position, remote_url, local_path, width, height, is_primary, created_at)
       VALUES (@videoId, 'sample', @position, @remoteUrl, @localPath, NULL, NULL, 0, @createdAt)`
    )
    .run({
      videoId,
      position,
      remoteUrl: input.remoteUrl ?? null,
      localPath: input.localPath ?? null,
      createdAt
    })
  return db
    .prepare('SELECT * FROM video_assets WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as VideoAsset
}

export function deleteVideoSampleAsset(
  videoId: number,
  assetId: number
): { obsoletePaths: string[] } {
  const db = getDb()
  const asset = db
    .prepare("SELECT local_path FROM video_assets WHERE id = ? AND video_id = ? AND type = 'sample'")
    .get(assetId, videoId) as { local_path: string | null } | undefined
  if (!asset) throw new Error('样张不存在')
  clearVideoPosterForPaths(videoId, [asset.local_path])
  db.prepare("DELETE FROM video_assets WHERE id = ? AND video_id = ? AND type = 'sample'").run(
    assetId,
    videoId
  )
  return { obsoletePaths: asset.local_path ? [asset.local_path] : [] }
}

/** Build a WHERE clause + bound params from a query object. */
function buildWhere(q: VideoQuery): { sql: string; params: unknown[]; joins: string } {
  const conditions: string[] = []
  const params: unknown[] = []
  let joins = ''

  if (q.exactCode?.trim()) {
    conditions.push('upper(trim(v.code)) = ?')
    params.push(normalizeVideoCode(q.exactCode))
  }
  if (q.search && q.search.trim()) {
    const like = `%${q.search.trim()}%`
    conditions.push(
      `(v.code LIKE ? OR v.title LIKE ? OR v.id IN (
       ${actressOwnedNameVideoIdsSql()}
       ))`
    )
    params.push(like, like, like)
  }

  if (q.scrapedStatus !== undefined && q.scrapedStatus !== 'all') {
    conditions.push('v.scraped_status = ?')
    params.push(q.scrapedStatus)
  }

  if (q.pendingScrape === 'pending') {
    conditions.push('EXISTS (SELECT 1 FROM pending_video_scrapes pvs WHERE pvs.video_id = v.id)')
  } else if (q.pendingScrape === 'none') {
    conditions.push('NOT EXISTS (SELECT 1 FROM pending_video_scrapes pvs WHERE pvs.video_id = v.id)')
  }

  if (q.minRating !== undefined && q.minRating > 0) {
    conditions.push('v.rating >= ?')
    params.push(q.minRating)
  }

  if (q.year !== undefined && q.year !== 'all') {
    conditions.push("strftime('%Y', v.release_date) = ?")
    params.push(String(q.year))
  }

  if (q.actressId !== undefined) {
    joins += ' JOIN video_actress vaf ON vaf.video_id = v.id'
    conditions.push('vaf.actress_id = ?')
    params.push(q.actressId)
  }

  if (q.tagId !== undefined) {
    joins += ' JOIN video_tag vtf ON vtf.video_id = v.id'
    conditions.push('vtf.tag_id = ?')
    params.push(q.tagId)
  }

  // Multi-tag AND filter: the video must carry every selected tag.
  if (q.tagIds && q.tagIds.length > 0) {
    const placeholders = q.tagIds.map(() => '?').join(',')
    conditions.push(
      `v.id IN (
         SELECT video_id FROM video_tag
         WHERE tag_id IN (${placeholders})
         GROUP BY video_id
         HAVING COUNT(DISTINCT tag_id) = ?
       )`
    )
    params.push(...q.tagIds, q.tagIds.length)
  }

  if (q.makerOrganizationId !== undefined) {
    conditions.push('v.maker_organization_id = ?')
    params.push(q.makerOrganizationId)
  }
  if (q.publisherOrganizationId !== undefined) {
    conditions.push('v.publisher_organization_id = ?')
    params.push(q.publisherOrganizationId)
  }
  if (q.seriesId !== undefined) {
    conditions.push('v.series_id = ?')
    params.push(q.seriesId)
  }
  if (q.directorId !== undefined) {
    conditions.push('v.director_id = ?')
    params.push(q.directorId)
  }

  if (q.codePrefix && q.codePrefix.trim()) {
    conditions.push('v.code LIKE ?')
    params.push(`${q.codePrefix.trim().toUpperCase()}-%`)
  }

  if (q.resourceKinds && q.resourceKinds.length > 0) {
    const kinds = Array.from(new Set(q.resourceKinds))
    const includeNone = kinds.includes('none')
    const concreteKinds = kinds.filter((kind) => kind !== 'none')
    const alternatives: string[] = []
    if (concreteKinds.length > 0) {
      alternatives.push(
        `EXISTS (
           SELECT 1 FROM video_resources vrf
           WHERE vrf.video_id = v.id
             AND vrf.kind IN (${concreteKinds.map(() => '?').join(',')})
         )`
      )
      params.push(...concreteKinds)
    }
    if (includeNone) {
      alternatives.push('NOT EXISTS (SELECT 1 FROM video_resources vrf WHERE vrf.video_id = v.id)')
    }
    if (alternatives.length > 0) conditions.push(`(${alternatives.join(' OR ')})`)
  }

  const sql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  return { sql, params, joins }
}

const SORT_COLUMNS: Record<string, string> = {
  add_time: 'v.add_time',
  release_date: 'v.release_date',
  rating: 'v.rating',
  code: 'v.code'
}

function buildVideoListOrderBy(sortBy: string | undefined, sortDir: 'ASC' | 'DESC'): string {
  const key = sortBy ?? 'add_time'
  if (key === 'external_rating') {
    const score = DEFAULT_EXTERNAL_RATING_SQL
    return `${score} IS NULL ASC, ${score} ${sortDir}, v.add_time DESC, v.id ASC`
  }
  if (key === 'release_date') {
    return `(v.release_date IS NULL OR trim(v.release_date) = '') ASC, v.release_date ${sortDir}, v.add_time DESC`
  }
  if (key === 'rating') {
    return `v.rating ${sortDir}, v.add_time DESC`
  }
  const col = SORT_COLUMNS[key] ?? 'v.add_time'
  return `${col} ${sortDir}`
}

export function listVideos(q: VideoQuery = {}): VideoListResult {
  const db = getDb()
  const { sql: where, params, joins } = buildWhere(q)

  const totalRow = db
    .prepare(`SELECT COUNT(DISTINCT v.id) AS c FROM videos v ${joins} ${where}`)
    .get(...params) as { c: number }

  const sortDir = q.sortDir === 'asc' ? 'ASC' : 'DESC'
  const orderBy = buildVideoListOrderBy(q.sortBy, sortDir)
  const limit = q.limit ?? 60
  const offset = q.offset ?? 0

  const rows = db
    .prepare(
      `SELECT DISTINCT v.*${videoListSelectExtras()} FROM videos v ${joins} ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as VideoListProjectionRow[]

  return { items: hydrateVideoListRows(rows), total: totalRow.c }
}

/** Distinct release years present in the library (descending). */
export function listYears(): number[] {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT DISTINCT strftime('%Y', release_date) AS y
       FROM videos WHERE release_date IS NOT NULL AND release_date != ''
       ORDER BY y DESC`
    )
    .all() as { y: string }[]
  return rows.map((r) => Number(r.y)).filter((n) => !Number.isNaN(n))
}

export function setRating(id: number, rating: number): void {
  const db = getDb()
  const clamped = Math.max(0, Math.min(5, Math.round(rating)))
  db.prepare('UPDATE videos SET rating = ?, updated_at = ?, revision = revision + 1 WHERE id = ?').run(
    clamped,
    nowIso(),
    id
  )
}

export function setVideoPosterPath(id: number, posterPath: string | null): void {
  const db = getDb()
  const normalized = posterPath?.trim() || null
  if (normalized) {
    const row = db
      .prepare(
        "SELECT 1 FROM video_assets WHERE video_id = ? AND type = 'sample' AND local_path = ?"
      )
      .get(id, normalized)
    if (!row) throw new Error('海报必须来自当前影片的本地样张')
  }
  db.prepare('UPDATE videos SET poster_path = ?, updated_at = ? WHERE id = ?').run(
    normalized,
    nowIso(),
    id
  )
}

export function deleteVideo(id: number): void {
  const db = getDb()
  db.prepare('DELETE FROM videos WHERE id = ?').run(id)
}

/** Allow editing a subset of user-facing fields manually. */
export function updateVideoFields(
  id: number,
  fields: VideoFieldUpdateInput
): void {
  const db = getDb()
  const allowedKeys = new Set<string>(VIDEO_FIELD_UPDATE_KEYS)
  const keys = Object.keys(fields)
  if (!keys.length) return
  if (keys.some((key) => !allowedKeys.has(key))) {
    throw new Error('影片字段更新参数无效')
  }
  const assignments = keys.map((k) => `${k} = @${k}`).join(', ')
  db.prepare(`UPDATE videos SET ${assignments} WHERE id = @id`).run({ ...fields, id })
}

/** Replace tag relations for one origin only; callers run post-commit library cleanup. */
export function replaceVideoTagsByOrigin(
  videoId: number,
  names: string[],
  origin: 'manual' | 'scraped',
  source: string | null,
  createdAt?: string
): void {
  const db = getDb()
  db.prepare('DELETE FROM video_tag WHERE video_id = ? AND origin = ?').run(videoId, origin)
  const stampedAt = createdAt ?? nowIso()
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    const tagId = ensureTag(name)
    db.prepare(
      `INSERT OR IGNORE INTO video_tag
         (video_id, tag_id, origin, source, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(videoId, tagId, origin, source, stampedAt)
  }
}

/** Read-only snapshot used by the scan audit before optional destructive cleanup. */
export function listResourceLessVideos(): Array<Pick<Video, 'id' | 'code' | 'title'>> {
  return getDb()
    .prepare(
      `SELECT id, code, title
       FROM videos v
       WHERE NOT EXISTS (
         SELECT 1 FROM video_resources vr WHERE vr.video_id = v.id
       )
       ORDER BY id ASC`
    )
    .all() as Array<Pick<Video, 'id' | 'code' | 'title'>>
}

export function addManualVideoTag(videoId: number, name: string): void {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('标签名称不能为空')
  const db = getDb()
  db.transaction(() => setManualVideoTag(videoId, ensureTag(trimmed)))()
}

/** Attach the exact selected tag even when its display label is truncated. */
export function addExistingManualVideoTag(videoId: number, tagId: number): void {
  const db = getDb()
  db.transaction(() => {
    const tag = db.prepare('SELECT name FROM tags WHERE id = ?').get(tagId) as { name: string } | undefined
    if (!tag) throw new Error('标签已不存在，请重新选择')
    if (!tag.name.trim()) throw new Error('标签名称不能为空')
    setManualVideoTag(videoId, tagId)
  })()
}

function setManualVideoTag(videoId: number, tagId: number): void {
  const db = getDb()
  const existing = db
    .prepare('SELECT origin FROM video_tag WHERE video_id = ? AND tag_id = ?')
    .get(videoId, tagId) as { origin: string } | undefined

  if (existing?.origin === 'manual') return

  if (existing) {
    db.prepare(
      `UPDATE video_tag
       SET origin = 'manual', source = NULL, created_at = ?
       WHERE video_id = ? AND tag_id = ?`
    ).run(nowIso(), videoId, tagId)
  } else {
    db.prepare(
      `INSERT INTO video_tag
         (video_id, tag_id, origin, source, created_at)
       VALUES (?, ?, 'manual', NULL, ?)`
    ).run(videoId, tagId, nowIso())
  }

  db.prepare('UPDATE videos SET updated_at = ? WHERE id = ?').run(nowIso(), videoId)
}

export function removeManualVideoTag(videoId: number, tagId: number): void {
  const db = getDb()
  const removed = db
    .prepare('DELETE FROM video_tag WHERE video_id = ? AND tag_id = ? AND origin = ?')
    .run(videoId, tagId, 'manual')
  if (removed.changes > 0) {
    pruneTagIfUnused(tagId)
    db.prepare('UPDATE videos SET updated_at = ? WHERE id = ?').run(nowIso(), videoId)
  }
}


function listVideoAssetPaths(videoId: number, type: string): Array<string | null> {
  return getDb()
    .prepare(
      'SELECT local_path FROM video_assets WHERE video_id = ? AND type = ? ORDER BY position, id'
    )
    .all(videoId, type)
    .map((row) => (row as { local_path: string | null }).local_path)
}

export function getVideoImageCandidatePaths(videoId: number): {
  coverPath: string | null
  samplePaths: Array<string | null>
} {
  const coverPath = (getDb().prepare('SELECT cover_path FROM videos WHERE id = ?').get(videoId) as
    | { cover_path: string | null }
    | undefined)?.cover_path ?? null
  return { coverPath, samplePaths: listVideoAssetPaths(videoId, 'sample') }
}


/** Replace a video's cast from manual edit lists. */
function replaceVideoCast(
  videoId: number,
  femaleNames: string[],
  maleNames: string[]
): void {
  const db = getDb()
  db.prepare('DELETE FROM video_actress WHERE video_id = ?').run(videoId)
  for (const raw of femaleNames) {
    const name = raw.trim()
    if (!name) continue
    const actressId = upsertActressFromScrape(name, null, 'female')
    db.prepare('INSERT OR IGNORE INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(
      videoId,
      actressId
    )
  }
  for (const raw of maleNames) {
    const name = raw.trim()
    if (!name) continue
    const actressId = upsertActressFromScrape(name, null, 'male')
    db.prepare('INSERT OR IGNORE INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(
      videoId,
      actressId
    )
  }
}

/**
 * Manually edit metadata. Scalar fields are updated when present; scraped tags and
 * actresses, when supplied, fully replace existing relations for that origin.
 */
export function editVideoRecord(
  id: number,
  input: VideoEditInput,
  coverRelPath?: string
): { obsoletePaths: string[] } {
  const db = getDb()
  const cleanupHints = collectVideoLibraryCleanupHints(id)
  const previousCover = (db.prepare('SELECT cover_path FROM videos WHERE id = ?').get(id) as
    | { cover_path: string | null }
    | undefined)?.cover_path ?? null

  const scalarKeys = [
    'title',
    'summary',
    'release_date',
    'duration_seconds',
    'rating'
  ] as const

  const txn = db.transaction(() => {
    const assignments: string[] = []
    const bind: Record<string, unknown> = { id }
    if (input.externalRatings) {
      editExternalRatings(db, id, input.externalRatings)
    }
    for (const key of scalarKeys) {
      if (key in input && input[key] !== undefined) {
        assignments.push(`${key} = @${key}`)
        bind[key] = input[key]
      }
    }
    if (assignments.length) {
      db.prepare(`UPDATE videos SET ${assignments.join(', ')} WHERE id = @id`).run(bind)
    }

    if ('tags' in input) replaceVideoTagsByOrigin(id, input.tags ?? [], 'scraped', null)
    if ('actressesFemale' in input || 'actressesMale' in input) {
      replaceVideoCast(id, input.actressesFemale ?? [], input.actressesMale ?? [])
    }

    if (coverRelPath) {
      db.prepare('UPDATE videos SET cover_path = ? WHERE id = ?').run(coverRelPath, id)
    }

    if ('links' in input && input.links !== undefined) {
      replaceRelatedLinks(db, 'video_links', 'video_id', id, input.links)
    }

    db.prepare('UPDATE videos SET updated_at = ?, revision = revision + 1 WHERE id = ?').run(nowIso(), id)

    // Personal recordings have a title from import and do not participate in scraping.
    const row = db.prepare('SELECT title FROM videos WHERE id = ?').get(id) as
      | { title: string | null }
      | undefined
    if (row?.title?.trim() && !isPersonalVideo(db, id)) {
      db.prepare('UPDATE videos SET scraped_status = 1 WHERE id = ?').run(id)
    }

  })
  txn()
  try {
    runLibraryCleanup(cleanupHints)
  } catch (error) {
    console.error('Post-commit library cleanup failed:', error)
  }
  return {
    obsoletePaths:
      coverRelPath && previousCover && previousCover !== coverRelPath ? [previousCover] : []
  }
}

/**
 * Clear all scraped metadata for a video, resetting it to the un-scraped state.
 * Keeps the code, file path, custom rating and play stats; deletes the local cover
 * file, external site links/ratings, and removes actress/scraped-tag relations.
 */
export function clearVideoMetadataRecord(id: number): { obsoletePaths: string[] } {
  const db = getDb()
  const cleanupHints = collectVideoLibraryCleanupHints(id)

  let obsoletePaths: string[] = []
  const txn = db.transaction(() => {
    obsoletePaths = deleteVideoAssetRows(id)
    db.prepare(
      `UPDATE videos SET
         title = NULL, summary = NULL, cover_path = NULL, poster_path = NULL,
         original_title = NULL, release_date = NULL,
         maker_organization_id = NULL, publisher_organization_id = NULL,
         series_id = NULL, director_id = NULL,
         duration_seconds = NULL, last_scraped_at = NULL, updated_at = NULL,
         scraped_status = 0
       WHERE id = ?`
    ).run(id)
    db.prepare('DELETE FROM video_actress WHERE video_id = ?').run(id)
    db.prepare("DELETE FROM video_tag WHERE video_id = ? AND origin = 'scraped'").run(id)
    db.prepare('DELETE FROM video_sources WHERE video_id = ?').run(id)
    db.prepare('DELETE FROM video_external_stats WHERE video_id = ?').run(id)
  })
  txn()
  try {
    runLibraryCleanup(cleanupHints)
  } catch (error) {
    console.error('Post-commit library cleanup failed:', error)
  }
  return { obsoletePaths }
}

export function renameVideoCode(id: number, code: string): void {
  const db = getDb()
  db.prepare('UPDATE videos SET code = ? WHERE id = ?').run(code, id)
}

function strongerScrapedStatus(left: number, right: number): number {
  const strength = (status: number): number => (status === 1 ? 3 : status === 2 ? 2 : 1)
  return strength(left) >= strength(right) ? left : right
}

function newerTimestamp(left: string | null, right: string | null): string | null {
  const normalizedLeft = left?.trim() || null
  const normalizedRight = right?.trim() || null
  if (!normalizedLeft) return normalizedRight
  if (!normalizedRight) return normalizedLeft
  return normalizedLeft >= normalizedRight ? normalizedLeft : normalizedRight
}

export function mergeVideoRecords(
  input: VideoMergeInput,
  options?: {
    allowPendingVideoId?: number
    /** Deterministic fallback chosen with storage-availability knowledge. */
    fallbackPrimaryResourceId?: number | null
  }
): VideoMergeResult & { obsoletePaths: string[] } {
  const db = getDb()
  if (input.retainedVideoId === input.sourceVideoId) throw new Error('不能合并同一部影片')
  if (isPersonalVideo(getDb(),input.retainedVideoId) || isPersonalVideo(getDb(),input.sourceVideoId)) {
    throw new Error('个人拍摄影片不支持合并')
  }
  const retained = getVideoById(input.retainedVideoId)
  const source = getVideoById(input.sourceVideoId)
  if (!retained || !source) throw new Error('影片不存在')
  const retainedCode = normalizeVideoCode(retained.code)
  const sourceCode = normalizeVideoCode(source.code)
  if (retainedCode !== sourceCode) throw new Error('只能合并番号相同的影片')
  const blockedByPending = [retained.id, source.id].some(
    (id) => hasPendingVideoScrape(id) && id !== options?.allowPendingVideoId
  )
  if (blockedByPending) {
    throw new Error('影片存在待确认刮削结果，处理后才能合并')
  }

  const finalPublisherId = retained.publisher_organization_id ?? source.publisher_organization_id
  const finalReleaseDate = retained.release_date?.trim() || source.release_date?.trim() || null
  if (finalPublisherId != null && finalReleaseDate) {
    const conflict = db
      .prepare(
        `SELECT id FROM videos
         WHERE publisher_organization_id = ?
           AND upper(trim(code)) = ?
           AND release_date = ?
           AND id NOT IN (?, ?)
         ORDER BY id LIMIT 1`
      )
      .get(
        finalPublisherId,
        retainedCode,
        finalReleaseDate,
        retained.id,
        source.id
      ) as { id: number } | undefined
    if (conflict) throw new Error(`影片业务身份与影片 ID ${conflict.id} 冲突`)
  }

  const cleanupHints = collectVideoLibraryCleanupHints(source.id)
  const retainedCoverPath = retained.cover_path?.trim() ? retained.cover_path : null
  const retainedPosterPath = retained.poster_path?.trim() ? retained.poster_path : null
  const sourceCoverPath = source.cover_path?.trim() ? source.cover_path : null
  const sourcePosterPath = source.poster_path?.trim() ? source.poster_path : null
  const finalCoverPath = retainedCoverPath ?? sourceCoverPath
  const finalPosterPath = retainedPosterPath ?? sourcePosterPath
  const isRetainedMediaPath = (storedPath: string): boolean =>
    storedPath === finalCoverPath || storedPath === finalPosterPath
  const obsoletePaths: string[] = []
  if (sourceCoverPath && !isRetainedMediaPath(sourceCoverPath)) {
    obsoletePaths.push(sourceCoverPath)
  }
  if (sourcePosterPath && !isRetainedMediaPath(sourcePosterPath)) {
    obsoletePaths.push(sourcePosterPath)
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO library_video_memberships (
         library_id, video_id, added_at, updated_at, added_via,
         is_pinned, is_hidden, discovery_key
       )
       SELECT
         library_id, ?, added_at, updated_at, 'shared',
         is_pinned, is_hidden, discovery_key
       FROM library_video_memberships
       WHERE video_id = ?
       ON CONFLICT(library_id, video_id) DO UPDATE SET
         added_at = MIN(library_video_memberships.added_at, excluded.added_at),
         updated_at = MAX(library_video_memberships.updated_at, excluded.updated_at),
         is_pinned = MAX(library_video_memberships.is_pinned, excluded.is_pinned),
         is_hidden = MIN(library_video_memberships.is_hidden, excluded.is_hidden)`
    ).run(retained.id, source.id)

    const affectedLibraryIds = (
      db
        .prepare(
          `SELECT DISTINCT library_id
           FROM library_video_memberships
           WHERE video_id IN (?, ?)
           ORDER BY library_id`
        )
        .all(retained.id, source.id) as Array<{ library_id: number }>
    ).map((row) => row.library_id)
    for (const libraryId of affectedLibraryIds) {
      const retainedHasPrimary = Boolean(
        db
          .prepare(
            `SELECT 1 FROM video_resources
             WHERE library_id = ? AND video_id = ? AND is_primary = 1`
          )
          .get(libraryId, retained.id)
      )
      if (retainedHasPrimary) {
        db.prepare(
          `UPDATE video_resources SET is_primary = 0
           WHERE library_id = ? AND video_id = ?`
        ).run(libraryId, source.id)
      }
    }

    db.prepare(
      `INSERT INTO video_actress (video_id, actress_id)
       SELECT ?, actress_id FROM video_actress WHERE video_id = ?
       ON CONFLICT(video_id, actress_id) DO NOTHING`
    ).run(retained.id, source.id)
    const retainedHasScrapedTags = Boolean(
      db
        .prepare(
          "SELECT 1 FROM video_tag WHERE video_id = ? AND origin = 'scraped' LIMIT 1"
        )
        .get(retained.id)
    )
    db.prepare(
      `INSERT INTO video_tag (video_id, tag_id, origin, source, created_at)
       SELECT ?, tag_id, 'manual', NULL, created_at
       FROM video_tag WHERE video_id = ? AND origin = 'manual'
       ON CONFLICT(video_id, tag_id) DO UPDATE SET origin = 'manual', source = NULL`
    ).run(retained.id, source.id)
    if (!retainedHasScrapedTags) {
      db.prepare(
        `INSERT INTO video_tag (video_id, tag_id, origin, source, created_at)
         SELECT ?, tag_id, origin, source, created_at
         FROM video_tag WHERE video_id = ? AND origin = 'scraped'
         ON CONFLICT(video_id, tag_id) DO NOTHING`
      ).run(retained.id, source.id)
    }
    db.prepare(
      `INSERT INTO playlist_video (playlist_id, video_id, position, added_at)
       SELECT playlist_id, ?, position, added_at
       FROM playlist_video WHERE video_id = ? AND 1
       ON CONFLICT(playlist_id, video_id) DO NOTHING`
    ).run(retained.id, source.id)
    db.prepare(
      `INSERT INTO video_sources (video_id, source, external_code, url, title, fetched_at)
       SELECT ?, source, external_code, url, title, fetched_at
       FROM video_sources WHERE video_id = ? AND 1
       ON CONFLICT(video_id, source) DO NOTHING`
    ).run(retained.id, source.id)
    db.prepare(
      `INSERT INTO video_external_stats (
         video_id, source, rating_average, rating_count, fetched_at, source_url
       )
       SELECT ?, source, rating_average, rating_count, fetched_at, source_url
       FROM video_external_stats WHERE video_id = ? AND 1
       ON CONFLICT(video_id, source) DO NOTHING`
    ).run(retained.id, source.id)
    ensureDefaultExternalRating(db, retained.id)

    writeRelatedLinks(
      db,
      'video_links',
      'video_id',
      retained.id,
      mergeRelatedLinks(
        readRelatedMergeLinks(db, 'video_links', 'video_id', retained.id),
        readRelatedMergeLinks(db, 'video_links', 'video_id', source.id)
      )
    )

    const sourceAssets = db
      .prepare(
        `SELECT id, type, local_path
         FROM video_assets WHERE video_id = ? ORDER BY type, position, id`
      )
      .all(source.id) as Array<{ id: number; type: string; local_path: string | null }>
    for (const type of new Set(sourceAssets.map((asset) => asset.type))) {
      const retainedHasType = Boolean(
        db
          .prepare('SELECT 1 FROM video_assets WHERE video_id = ? AND type = ? LIMIT 1')
          .get(retained.id, type)
      )
      const assets = sourceAssets.filter((asset) => asset.type === type)
      if (retainedHasType) {
        obsoletePaths.push(
          ...assets.flatMap((asset) =>
            asset.local_path && !isRetainedMediaPath(asset.local_path)
              ? [asset.local_path]
              : []
          )
        )
      } else {
        db.prepare('UPDATE video_assets SET video_id = ? WHERE video_id = ? AND type = ?').run(
          retained.id,
          source.id,
          type
        )
      }
    }

    db.prepare('UPDATE video_resources SET video_id = ? WHERE video_id = ?').run(
      retained.id,
      source.id
    )
    for (const libraryId of affectedLibraryIds) {
      const primaryAfterMove = getPrimaryVideoResource(libraryId, retained.id)
      if (primaryAfterMove) continue
      const explicitFallback =
        options != null && 'fallbackPrimaryResourceId' in options
          ? options.fallbackPrimaryResourceId
          : undefined
      const fallback =
        explicitFallback != null
          ? (db
              .prepare(
                `SELECT id FROM video_resources
                 WHERE id = ? AND library_id = ? AND video_id = ?`
              )
              .get(explicitFallback, libraryId, retained.id) as { id: number } | undefined)
          : (db
              .prepare(
                `SELECT id FROM video_resources
                 WHERE library_id = ? AND video_id = ? ORDER BY id LIMIT 1`
              )
              .get(libraryId, retained.id) as { id: number } | undefined)
      if (explicitFallback != null && !fallback) {
        const belongsToAnotherLibrary = Boolean(
          db
            .prepare('SELECT 1 FROM video_resources WHERE id = ? AND video_id = ?')
            .get(explicitFallback, retained.id)
        )
        if (!belongsToAnotherLibrary) throw new Error('合并主资源候选不属于参与影片')
      }
      if (fallback) {
        db.prepare('UPDATE video_resources SET is_primary = 1 WHERE id = ?').run(fallback.id)
      }
    }

    db.prepare(
      `UPDATE videos SET
         publisher_organization_id = NULL,
         release_date = NULL
       WHERE id = ?`
    ).run(source.id)
    db.prepare(
      `UPDATE videos SET
         code = @code,
         title = COALESCE(NULLIF(trim(title), ''), @sourceTitle),
         summary = COALESCE(NULLIF(trim(summary), ''), @sourceSummary),
         cover_path = COALESCE(NULLIF(trim(cover_path), ''), @sourceCoverPath),
         poster_path = COALESCE(NULLIF(trim(poster_path), ''), @sourcePosterPath),
         original_title = COALESCE(NULLIF(trim(original_title), ''), @sourceOriginalTitle),
         rating = CASE WHEN rating = 0 THEN @sourceRating ELSE rating END,
         release_date = COALESCE(NULLIF(trim(release_date), ''), @sourceReleaseDate),
         maker_organization_id = COALESCE(maker_organization_id, @sourceMakerId),
         publisher_organization_id = COALESCE(publisher_organization_id, @sourcePublisherId),
         series_id = COALESCE(series_id, @sourceSeriesId),
         director_id = COALESCE(director_id, @sourceDirectorId),
         duration_seconds = COALESCE(duration_seconds, @sourceDuration),
         scraped_status = @scrapedStatus,
         last_scraped_at = @lastScrapedAt,
         updated_at = @updatedAt
       WHERE id = @retainedId`
    ).run({
      retainedId: retained.id,
      code: retainedCode,
      sourceTitle: source.title,
      sourceSummary: source.summary,
      sourceCoverPath: source.cover_path,
      sourcePosterPath: source.poster_path,
      sourceOriginalTitle: source.original_title,
      sourceRating: source.rating,
      sourceReleaseDate: source.release_date,
      sourceMakerId: source.maker_organization_id,
      sourcePublisherId: source.publisher_organization_id,
      sourceSeriesId: source.series_id,
      sourceDirectorId: source.director_id,
      sourceDuration: source.duration_seconds,
      scrapedStatus: strongerScrapedStatus(retained.scraped_status, source.scraped_status),
      lastScrapedAt: newerTimestamp(retained.last_scraped_at, source.last_scraped_at),
      updatedAt: newerTimestamp(retained.updated_at, source.updated_at)
    })
    db.prepare('UPDATE video_notes SET video_id = ?, revision = revision + 1 WHERE video_id = ?')
      .run(retained.id, source.id)
    db.prepare('DELETE FROM videos WHERE id = ?').run(source.id)
  })()
  try {
    runLibraryCleanup(cleanupHints)
  } catch (error) {
    console.error('Post-commit library cleanup failed:', error)
  }
  return {
    retainedVideoId: retained.id,
    deletedVideoId: source.id,
    obsoletePaths: Array.from(new Set(obsoletePaths))
  }
}

export function splitVideoResourceRecord(
  libraryId: number,
  videoId: number,
  resourceId: number
): VideoResourceSplitResult {
  const db = getDb()
  return db.transaction(() => {
    const video = getVideoById(videoId)
    if (!video) throw new Error('影片不存在')
    const resource = getVideoResourceInLibrary(libraryId, resourceId)
    if (!resource || resource.video_id !== videoId) throw new Error('资源不属于当前影片')
    if (resource.is_primary) throw new Error('请先将另一条资源设为主资源，再拆分当前主资源')
    const created = db
      .prepare('INSERT INTO videos (code, scraped_status, original_censorship) VALUES (?, 0, ?)')
      .run(normalizeVideoCode(video.code), video.original_censorship ?? null)
    const createdVideoId = Number(created.lastInsertRowid)
    ensureVideoMembership(
      { libraryId, videoId: createdVideoId, addedVia: 'shared', addedAt: resource.add_time },
      db
    )
    db.prepare(
      `UPDATE video_resources SET video_id = ?, is_primary = 1,
         version_key = NULL, part_number = NULL, grouping_locked = 1
       WHERE id = ? AND library_id = ?`
    ).run(createdVideoId, resourceId, libraryId)
    db.prepare('UPDATE video_notes SET video_id = ?, revision = revision + 1 WHERE resource_id = ?')
      .run(createdVideoId, resourceId)
    pruneEmptyVideoMembership(libraryId, videoId, db)
    return { videoId: createdVideoId, resourceId }
  })()
}

export function mergeVideoIntoExistingCode(sourceId: number, targetId: number): void {
  const db = getDb()
  const cleanupHints = collectVideoLibraryCleanupHints(sourceId)
  db.transaction(() => {
    const libraryIds = (
      db
        .prepare(
          `SELECT DISTINCT library_id FROM library_video_memberships
           WHERE video_id = ? ORDER BY library_id`
        )
        .all(sourceId) as Array<{ library_id: number }>
    ).map((row) => row.library_id)
    for (const libraryId of libraryIds) {
      ensureVideoMembership({ libraryId, videoId: targetId, addedVia: 'shared' }, db)
      const targetPrimary = getPrimaryVideoResource(libraryId, targetId)
      const resources = listVideoResources(libraryId, sourceId)
      for (const resource of resources) {
        const isPrimary = !targetPrimary && resource.is_primary ? 1 : 0
        db.prepare(
          `UPDATE video_resources SET video_id = ?, is_primary = ?
           WHERE id = ? AND library_id = ?`
        ).run(targetId, isPrimary, resource.id, libraryId)
      }
    }
    db.prepare('UPDATE video_notes SET video_id = ?, revision = revision + 1 WHERE video_id = ?')
      .run(targetId, sourceId)
    deleteVideo(sourceId)
  })()
  runLibraryCleanup(cleanupHints)
}

/** Codes of all videos with scraped_status = 0 (used for batch scraping). */
export function listUnscrapedCodes(): { id: number; code: string }[] {
  return listVideosForBatchScrape({ status: 0 })
}

type VideoBatchTarget = { id: number; code: string }

function rematchScopeToBatchStatus(scope: VideoRematchScope): VideoBatchScrapeStatus {
  if (scope === 'scraped') return 1
  if (scope === 'failed') return 2
  return 'all'
}

function videoMissingFieldCondition(
  field: VideoScrapeField,
  params: unknown[],
  sourceName?: string,
  ratingSourceName?: string,
  ratingLinkSupported = false
): string {
  switch (field) {
    case 'title':
      return "(v.title IS NULL OR trim(v.title) = '')"
    case 'summary':
      return "(v.summary IS NULL OR trim(v.summary) = '')"
    case 'cover':
      return "(v.cover_path IS NULL OR trim(v.cover_path) = '')"
    case 'releaseDate':
      return "(v.release_date IS NULL OR trim(v.release_date) = '')"
    case 'maker':
      return 'v.maker_organization_id IS NULL'
    case 'publisher':
      return 'v.publisher_organization_id IS NULL'
    case 'series':
      return 'v.series_id IS NULL'
    case 'director':
      return 'v.director_id IS NULL'
    case 'duration':
      return 'v.duration_seconds IS NULL'
    case 'actressesFemale':
      return `NOT EXISTS (
        SELECT 1 FROM video_actress va
        JOIN actresses a ON a.id = va.actress_id
        WHERE va.video_id = v.id AND (a.gender = 'female' OR a.gender IS NULL)
      )`
    case 'actressesMale':
      return `NOT EXISTS (
        SELECT 1 FROM video_actress va
        JOIN actresses a ON a.id = va.actress_id
        WHERE va.video_id = v.id AND a.gender = 'male'
      )`
    case 'tags':
      return `NOT EXISTS (
        SELECT 1 FROM video_tag vt WHERE vt.video_id = v.id AND vt.origin = 'scraped'
      )`
    case 'source':
      if (sourceName) {
        params.push(sourceName)
        return `NOT EXISTS (
          SELECT 1 FROM video_sources vs
          WHERE vs.video_id = v.id AND vs.source = ?
            AND vs.url IS NOT NULL AND trim(vs.url) != ''
        )`
      }
      return `NOT EXISTS (
        SELECT 1 FROM video_sources vs
        WHERE vs.video_id = v.id AND vs.url IS NOT NULL AND trim(vs.url) != ''
      )`
    case 'rating':
      if (ratingSourceName) {
        params.push(ratingSourceName)
        return `NOT EXISTS (
          SELECT 1 FROM video_external_stats ves
          WHERE ves.video_id = v.id AND ves.source = ? AND ves.rating_average IS NOT NULL
            ${ratingLinkSupported ? 'AND ves.source_url IS NOT NULL' : ''}
        )`
      }
      return `NOT EXISTS (
        SELECT 1 FROM video_external_stats ves
        WHERE ves.video_id = v.id AND ves.rating_average IS NOT NULL
      )`
    case 'samples':
      return `NOT EXISTS (
        SELECT 1 FROM video_assets va
        WHERE va.video_id = v.id AND va.type = 'sample'
          AND (
            (va.local_path IS NOT NULL AND trim(va.local_path) != '')
            OR (va.remote_url IS NOT NULL AND trim(va.remote_url) != '')
          )
      )`
    default:
      return '0'
  }
}

function buildBatchScrapeWhere(filter: VideoBatchScrapeFilter): {
  sql: string
  params: unknown[]
} {
  const conditions: string[] = [BATCH_SCRAPE_ELIGIBLE_SQL]
  const params: unknown[] = []

  if (filter.libraryId !== undefined) {
    if (!Number.isSafeInteger(filter.libraryId) || filter.libraryId <= 0) {
      throw new Error('媒体库 ID 必须是正整数')
    }
    conditions.push(
      `EXISTS (
        SELECT 1
          FROM library_video_memberships membership
          JOIN media_libraries library ON library.id = membership.library_id
         WHERE membership.library_id = ?
           AND membership.video_id = v.id
           AND membership.is_hidden = 0
           AND library.status = 'active'
      )`
    )
    params.push(filter.libraryId)
  }

  if (filter.videoIds) {
    const videoIds = Array.from(
      new Set(filter.videoIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)))
    )
    if (videoIds.length === 0) {
      conditions.push('0')
    } else {
      conditions.push(`v.id IN (${videoIds.map(() => '?').join(', ')})`)
      params.push(...videoIds)
    }
  }

  if (filter.status !== 'all') {
    conditions.push('v.scraped_status = ?')
    params.push(filter.status)
  }

  const missingFields = Array.from(new Set(filter.missingFields ?? []))
  if (missingFields.length > 0) {
    conditions.push(
      `(${missingFields
        .map((field) =>
          videoMissingFieldCondition(field, params, filter.sourceName, filter.ratingSourceName, filter.ratingLinkSupported)
        )
        .join(' OR ')})`
    )
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params
  }
}

/** Videos eligible for unified batch scraping/updating. */
export function listVideosForBatchScrape(
  filter: VideoBatchScrapeFilter
): VideoBatchTarget[] {
  const db = getDb()
  const { sql: where, params } = buildBatchScrapeWhere(filter)
  return db
    .prepare(`SELECT v.id, v.code FROM videos v ${where} ORDER BY v.add_time`)
    .all(...params) as VideoBatchTarget[]
}

export function countVideosForBatchScrape(
  filter: VideoBatchScrapeFilter
): number {
  return listVideosForBatchScrape(filter).length
}

/** Videos eligible for batch rematch (re-scrape selected fields from a chosen site). */
export function listVideosForRematch(scope: VideoRematchScope): VideoBatchTarget[] {
  return listVideosForBatchScrape({ status: rematchScopeToBatchStatus(scope) })
}

export function countVideosForRematch(scope: VideoRematchScope): number {
  return countVideosForBatchScrape({ status: rematchScopeToBatchStatus(scope) })
}

export function markScrapeFailed(id: number): void {
  const db = getDb()
  db.prepare('UPDATE videos SET scraped_status = 2 WHERE id = ? AND scraped_status != 1').run(id)
}

export function markScrapeSucceeded(id: number): void {
  const db = getDb()
  const scrapedAt = nowIso()
  db.prepare(
    `UPDATE videos
        SET scraped_status = 1,
            last_scraped_at = COALESCE(last_scraped_at, @scrapedAt),
            updated_at = @scrapedAt
      WHERE id = @id`
  ).run({ id, scrapedAt })
}


/** Update stored relative asset paths after encrypt/decrypt migration. */
export function remapAssetPath(oldRel: string, newRel: string): void {
  const db = getDb()
  db.prepare('UPDATE videos SET cover_path = ? WHERE cover_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE videos SET poster_path = ? WHERE poster_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE actresses SET avatar_path = ? WHERE avatar_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE actresses SET avatar_source_path = ? WHERE avatar_source_path = ?').run(
    newRel,
    oldRel
  )
  db.prepare('UPDATE actresses SET poster_path = ? WHERE poster_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE clip_playlists SET cover_path = ? WHERE cover_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE video_note_screenshots SET image_path = ? WHERE image_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE playlists SET cover_path = ? WHERE cover_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE video_assets SET local_path = ? WHERE local_path = ?').run(newRel, oldRel)
  db.prepare('UPDATE actress_gallery_assets SET local_path = ? WHERE local_path = ?').run(
    newRel,
    oldRel
  )
}



function deleteVideoAssetRows(videoId: number): string[] {
  const db = getDb()
  const rows = db
    .prepare('SELECT local_path FROM video_assets WHERE video_id = ?')
    .all(videoId) as { local_path: string | null }[]
  db.prepare('UPDATE videos SET poster_path = NULL WHERE id = ?').run(videoId)
  db.prepare('DELETE FROM video_assets WHERE video_id = ?').run(videoId)
  return rows.flatMap((row) => row.local_path ? [row.local_path] : [])
}

function clearVideoPosterForPaths(videoId: number, paths: Array<string | null>): void {
  const db = getDb()
  const clear = db.prepare('UPDATE videos SET poster_path = NULL WHERE id = ? AND poster_path = ?')
  for (const path of paths) {
    if (path) clear.run(videoId, path)
  }
}

function nowIso(): string {
  return new Date().toISOString()
}
