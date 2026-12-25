import { actressFiltersSchema, femaleProfileField, type ActressFilters, type ActressRange } from '@shared/actressFilters'
import { NATIONALITY_OPTIONS, ZODIAC_OPTIONS } from '@shared/actressProfileOptions'
import { listActressGalleryPage } from './actressGalleryPageRepo'
import type { ActressProfile } from '@shared/actressTypes'
import type { ActressMetadata } from '@shared/actressTypes'
import type { ActressAvatarAutoCropTarget } from '@shared/actressAvatarCropTypes'
import type { ActressMergeCandidatePage, ActressMergeCandidateQuery } from '@shared/actressTypes'
import type { ActressPickerIdentity, ActressPickerItem, ActressPickerPage, ActressPickerQuery } from '@shared/actressTypes'
import type { Database as SqliteDatabase } from 'better-sqlite3'
import { getDb } from './database'
import { createRevisionReadCache } from './revisionReadCache'
import { normalizeActressName } from './actressNameNormalization'
import type { Actress, ActressDetail, ActressGalleryAsset, ActressEditInput, ActressGender, ActressGenderFilter, ActressListItem, ActressListPage, ActressListQuery, ActressListSortBy, ActressListStatusCounts, ActressListStatusFilter, ActressAvatarFilter, ActressMergeMainNameFrom } from '@shared/actressTypes'
import type { ActressScrapeResult, ActressScrapeFieldImpact, ActressScrapeField, ActressScrapeUpdateMode, ActressBatchScrapeFilter, ActressBatchScrapeStatus } from '@shared/actressScrapeTypes'
import type { ScrapedStatus, SortDir } from '@shared/commonTypes'
import type { ActressDeleteImpact, ActressDeleteMode } from '@shared/actressIpcContract'
import { ALL_ACTRESS_SCRAPE_FIELDS, ACTRESS_BATCH_DEFAULT_MISSING_FIELDS } from '@shared/actressScrapeTypes'
import { ACTRESS_LIST_STATUS_SCRAPED_STATUS, actressStatusFilterOf } from '@shared/actressTypes'
import { actressMergeGenderGroup, canMergeActressGenders } from '@shared/actressProfileOptions'
import { normalizeCupSize } from '@shared/cupSizeUtils'
import { actressSearchLikeParams, actressTextSearchSql } from './actressSearchSql'
import {
  hydrateVideoListRows,
  videoListSelectExtras,
  type VideoListProjectionRow
} from './videoListProjection'
import {
  findActressIdByOwnedName,
  isActressNameOwnershipAvailable as isActressNameAvailable,
  validateAndReleaseActressNameOwnershipForMerge,
  synchronizeActressNameOwnership
} from './actressNameOwnership'
import { assertNoPendingVideoMetadataMutation } from './videoPendingMetadataLock'
import {
  mergeRelatedLinks,
  readRelatedLinks,
  readRelatedMergeLinks,
  replaceRelatedLinks,
  writeRelatedLinks
} from './relatedLinkStore'

interface ActressGalleryAssetWriteInput {
  remoteUrl?: string | null
  localPath?: string | null
  width?: number | null
  height?: number | null
}
import {
  ACTRESS_NAME_TYPE,
  getActressTypedName,
  listActressAliasNames,
  listActressNameRows,
  setActressTypedName,
  setActressTypedNameIfEmpty,
  upsertActressName
} from './actressNames'

/**
 * Resolve an actress by main name OR alias. Returns the *main* actress id,
 * so renamed/alias performers are merged under one identity.
 */
export function findActressByNameOrAlias(name: string): number | null {
  return findActressIdByOwnedName(name)
}

export interface ActressAvatarRecord {
  id: number
  main_name: string
  avatar_path: string | null
  avatar_source_path: string | null
  avatar_crop_json: string | null
}

/** Pure database view used by the application-layer avatar workflow. */
export function getActressAvatarRecord(id: number): ActressAvatarRecord | null {
  return (getDb()
    .prepare(
      `SELECT id, main_name, avatar_path, avatar_source_path, avatar_crop_json
       FROM actresses WHERE id = ?`
    )
    .get(id) as ActressAvatarRecord | undefined) ?? null
}

export interface ActressAvatarBundleRecord {
  displayPath: string | null
  sourcePath: string | null
  cropJson: string | null
}

/** Persist only stored resource references; resource creation and cleanup stay outside the Repo. */
export function updateActressAvatarRecord(
  id: number,
  bundle: ActressAvatarBundleRecord
): { obsoletePaths: string[] } {
  const current = getActressAvatarRecord(id)
  if (!current) throw new Error('演员不存在')
  getDb().prepare(
    `UPDATE actresses SET
       avatar_path = ?, avatar_source_path = ?, avatar_crop_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(bundle.displayPath, bundle.sourcePath, bundle.cropJson, nowIso(), id)
  const retained = new Set([bundle.displayPath, bundle.sourcePath].filter(Boolean))
  return {
    obsoletePaths: [current.avatar_path, current.avatar_source_path].filter(
      (storedPath): storedPath is string => Boolean(storedPath) && !retained.has(storedPath)
    )
  }
}

/**
 * Find an existing actress (by name/alias) or create a new one.
 * Returns the main actress id. Must be called inside a transaction by the caller
 * when used as part of a larger unit of work.
 */
export function upsertActressFromScrape(
  name: string,
  _avatarRelPath: string | null,
  gender?: ActressGender
): number {
  const db = getDb()
  const trimmed = name.trim()

  const existingId = findActressByNameOrAlias(trimmed)
  if (existingId !== null) {
    if (gender) {
      db.prepare('UPDATE actresses SET gender = ? WHERE id = ?').run(gender, existingId)
    }
    return existingId
  }

  assertActressNameAvailable(trimmed, 0)
  const id = db.transaction(() => {
    const info = db
      .prepare('INSERT INTO actresses (main_name, avatar_path, gender) VALUES (?, ?, ?)')
      .run(trimmed, null, gender ?? 'female')
    const createdId = Number(info.lastInsertRowid)
    upsertActressName(createdId, trimmed, 'main', null, null, 1)
    synchronizeActressNameOwnership(createdId)
    return createdId
  })()
  return id
}

export function addAlias(actressId: number, aliasName: string): void {
  const db = getDb()
  db.transaction(() => {
    const trimmed = aliasName.trim()
    assertActressNameAvailable(trimmed, actressId)
    upsertActressName(actressId, trimmed, ACTRESS_NAME_TYPE.ALIAS, null, null, 0)
    synchronizeActressNameOwnership(actressId)
  })()
}

export type ActressBatchTarget = { id: number; main_name: string }

function actressMissingFieldCondition(field: ActressScrapeField): string {
  switch (field) {
    case 'avatar':
      return "(a.avatar_path IS NULL OR trim(a.avatar_path) = '')"
    case 'gallery':
      return `NOT EXISTS (
        SELECT 1 FROM actress_gallery_assets aga WHERE aga.actress_id = a.id
      )`
    case 'birthDate':
      return "(a.birth_date IS NULL OR trim(a.birth_date) = '')"
    case 'nameZh':
      return `NOT EXISTS (
        SELECT 1 FROM actress_names an
        WHERE an.actress_id = a.id AND an.type = 'zh'
      )`
    case 'nameEn':
      return `NOT EXISTS (
        SELECT 1 FROM actress_names an
        WHERE an.actress_id = a.id AND an.type = 'en'
      )`
    case 'debutDate':
      return "(a.debut_date IS NULL OR trim(a.debut_date) = '')"
    case 'heightCm':
      return 'a.height_cm IS NULL'
    case 'measurements':
      return '(a.bust_cm IS NULL OR a.waist_cm IS NULL OR a.hip_cm IS NULL)'
    case 'cupSize':
      return "(a.cup_size IS NULL OR trim(a.cup_size) = '')"
    case 'bloodType':
      return "(a.blood_type IS NULL OR trim(a.blood_type) = '')"
    case 'zodiac':
      return "(a.zodiac IS NULL OR trim(a.zodiac) = '')"
    case 'nationality':
      return "(a.nationality IS NULL OR trim(a.nationality) = '')"
    case 'profileSummary':
      return "(a.profile_summary IS NULL OR trim(a.profile_summary) = '')"
    case 'aliases':
      return `NOT EXISTS (
        SELECT 1 FROM actress_names an
        WHERE an.actress_id = a.id AND an.type = 'alias'
      )`
    default:
      return '0'
  }
}

/**
 * Append a cumulative scrape-status condition. The list filter and the batch scope share the
 * same status vocabulary and column mapping, so both go through one place.
 */
function pushScrapeStatusCondition(
  conditions: string[],
  params: unknown[],
  status: ActressListStatusFilter | ActressBatchScrapeStatus
): void {
  if (status === 'all') return
  conditions.push('a.scraped_status = ?')
  params.push(ACTRESS_LIST_STATUS_SCRAPED_STATUS[status])
}

function buildActressBatchConditions(
  filter: Pick<ActressBatchScrapeFilter, 'actressIds' | 'scope' | 'scrapeStatus'>
): { conditions: string[]; params: unknown[] } {
  const conditions: string[] = []
  const params: unknown[] = []

  if (filter.actressIds) {
    const actressIds = Array.from(
      new Set(filter.actressIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)))
    )
    if (actressIds.length === 0) {
      conditions.push('0')
    } else {
      conditions.push(`a.id IN (${actressIds.map(() => '?').join(', ')})`)
      params.push(...actressIds)
    }
  }

  if (filter.scope === 'female') {
    conditions.push("(a.gender IS NULL OR a.gender = 'female')")
  } else if (filter.scope === 'male') {
    conditions.push("a.gender = 'male'")
  }

  pushScrapeStatusCondition(conditions, params, filter.scrapeStatus ?? 'all')

  return { conditions, params }
}

function buildBatchActressWhere(filter: ActressBatchScrapeFilter): {
  sql: string
  params: unknown[]
} {
  const { conditions, params } = buildActressBatchConditions(filter)

  const missingFields = Array.from(new Set(filter.missingFields ?? []))
  if (missingFields.length > 0) {
    conditions.push(`(${missingFields.map(actressMissingFieldCondition).join(' OR ')})`)
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params
  }
}

/** Clear selected stored avatar references and return the paths the application may remove. */
export function clearActressAvatarRecord(
  actressId: number,
  input: { display: boolean; source: boolean; crop: boolean }
): { changed: boolean; obsoletePaths: string[] } {
  const row = getActressAvatarRecord(actressId)
  if (!row) return { changed: false, obsoletePaths: [] }
  if (!input.display && !input.source && !input.crop) {
    return { changed: false, obsoletePaths: [] }
  }
  getDb().prepare(
    `UPDATE actresses SET
       avatar_path = CASE WHEN @clear_display = 1 THEN NULL ELSE avatar_path END,
       avatar_source_path = CASE WHEN @clear_source = 1 THEN NULL ELSE avatar_source_path END,
       avatar_crop_json = CASE WHEN @clear_source = 1 OR @clear_crop = 1 THEN NULL ELSE avatar_crop_json END,
       updated_at = @updated_at
     WHERE id = @id`
  ).run({
    id: actressId,
    clear_display: input.display ? 1 : 0,
    clear_source: input.source ? 1 : 0,
    clear_crop: input.crop ? 1 : 0,
    updated_at: nowIso()
  })
  return {
    changed: true,
    obsoletePaths: [input.display ? row.avatar_path : null, input.source ? row.avatar_source_path : null]
      .filter((storedPath): storedPath is string => Boolean(storedPath))
  }
}

export function listActressesForBatchScrape(
  filter: ActressBatchScrapeFilter
): ActressBatchTarget[] {
  const db = getDb()
  const { sql: where, params } = buildBatchActressWhere(filter)
  const targets = db
    .prepare(`SELECT a.id, a.main_name FROM actresses a ${where} ORDER BY a.main_name`)
    .all(...params) as ActressBatchTarget[]
  return targets
}

export function countActressesForBatchScrape(
  filter: ActressBatchScrapeFilter
): number {
  const db = getDb()
  const { sql: where, params } = buildBatchActressWhere(filter)
  return (
    db.prepare(`SELECT COUNT(*) AS n FROM actresses a ${where}`).get(...params) as { n: number }
  ).n
}

/** Actresses missing avatar, birth date, or structured measurements (batch profile scrape targets). */
export function listIncompleteProfileActresses(
  gender: ActressGenderFilter = 'female'
): { id: number; main_name: string }[] {
  return listActressesForBatchScrape({
    scope: gender,
    missingFields: [...ACTRESS_BATCH_DEFAULT_MISSING_FIELDS]
  })
}

// These predicates must run before ordering and pagination, including for avatar snapshots.
function appendProfileFilters(filters: ActressFilters, conditions: string[], params: unknown[]) {
  const range = (value: ActressRange | undefined, expression: string) => {
    if (value?.min != null && value.max != null) {
      conditions.push(`(${expression}) BETWEEN ? AND ?`)
      params.push(value.min, value.max)
    } else if (value?.min != null || value?.max != null) {
      conditions.push(`(${expression}) ${value.min != null ? '>=' : '<='} ?`)
      params.push(value.min ?? value.max)
    }
  }
  const multi = (values: string[] | undefined, column: string, labels?: { value: string; label: string }[]) => {
    if (!values?.length) return
    const aliases = labels?.filter(option => values.includes(option.value)).map(option => option.label) ?? []
    conditions.push(`trim(${column}) COLLATE NOCASE IN (SELECT value FROM json_each(?))`)
    params.push(JSON.stringify([...values, ...aliases]))
  }
  range(filters.age, `CASE WHEN date(a.birth_date, '+0 days') = a.birth_date
    AND a.birth_date BETWEEN '0001-01-01' AND date('now','localtime') THEN
    CAST(strftime('%Y','now','localtime') AS INTEGER) - CAST(substr(a.birth_date,1,4) AS INTEGER)
    - (strftime('%m-%d','now','localtime') < substr(a.birth_date,6)) END`)
  range(filters.debutYear, `CASE WHEN a.debut_date GLOB '[1-9][0-9][0-9][0-9]*'
    THEN CAST(substr(a.debut_date,1,4) AS INTEGER) END`)
  range(filters.height, 'a.height_cm')
  range(filters.bust, 'a.bust_cm')
  range(filters.waist, 'a.waist_cm')
  range(filters.hip, 'a.hip_cm')
  if (filters.bust || filters.waist || filters.hip || filters.cup?.length) conditions.push("a.gender = 'female'")
  range(filters.gallery, 'SELECT COUNT(*) FROM actress_gallery_assets ag WHERE ag.actress_id=a.id')
  range(filters.works, `SELECT COUNT(*) FROM video_actress va WHERE va.actress_id=a.id AND EXISTS (
    SELECT 1 FROM library_video_memberships m JOIN media_libraries l ON l.id=m.library_id
    WHERE m.video_id=va.video_id AND m.is_hidden=0 AND l.status='active')`)
  multi(filters.blood, 'a.blood_type')
  multi(filters.nationality, 'a.nationality', NATIONALITY_OPTIONS)
  multi(filters.zodiac, 'a.zodiac', ZODIAC_OPTIONS)
  multi(filters.cup, 'a.cup_size')
  if (filters.missing?.length) {
    const missing = filters.missing.map(field => {
      const clause = actressMissingFieldCondition(field)
      return femaleProfileField(field) ? `(a.gender='female' AND ${clause})` : clause
    })
    conditions.push(`(${missing.join(' OR ')})`)
  }
}

function buildActressListWhere(
  search: string | undefined,
  gender: ActressGenderFilter,
  status: ActressListStatusFilter,
  actressIds?: number[],
  filters?: ActressFilters
): { sql: string; params: unknown[] } {
  const conditions: string[] = []
  const params: unknown[] = []

  if (search?.trim()) {
    conditions.push(actressTextSearchSql('a'))
    params.push(...actressSearchLikeParams(search))
  }
  if (gender !== 'all') {
    conditions.push('a.gender = ?')
    params.push(gender)
  }
  pushScrapeStatusCondition(conditions, params, status)
  if (filters) appendProfileFilters(filters, conditions, params)
  if (actressIds) {
    const ids = [...new Set(actressIds.filter((id) => Number.isInteger(id) && id > 0))]
    conditions.push(ids.length > 0 ? 'a.id IN (SELECT value FROM json_each(?))' : '0 = 1')
    if (ids.length > 0) params.push(JSON.stringify(ids))
  }

  return { sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params }
}

function queryActressListRows(
  search?: string,
  gender: ActressGenderFilter = 'female',
  sortBy: ActressListSortBy = 'video_count',
  sortDir: SortDir = 'desc',
  status: ActressListStatusFilter = 'all',
  limit?: number,
  offset = 0,
  actressIds?: number[],
  filters?: ActressFilters
): ActressListItem[] {
  const db = getDb()
  const { sql: where, params } = buildActressListWhere(search, gender, status, actressIds, filters)
  const orderBy = buildActressListOrderBy(sortBy, sortDir)
  const pagination = limit == null ? '' : 'LIMIT ? OFFSET ?'
  const queryParams = limit == null ? params : [...params, limit, offset]
  return db
    .prepare(
      `WITH eligible AS MATERIALIZED (
         SELECT a.* FROM actresses a ${where}
       ), members AS MATERIALIZED (
         SELECT DISTINCT membership.video_id
         FROM library_video_memberships membership
         JOIN media_libraries library ON library.id = membership.library_id
         WHERE membership.is_hidden = 0 AND library.status = 'active'
       ), counts AS (
         SELECT va.actress_id, COUNT(*) AS video_count
         FROM video_actress va
         JOIN eligible ON eligible.id = va.actress_id
         JOIN members ON members.video_id = va.video_id
         GROUP BY va.actress_id
       )
       SELECT a.*, COALESCE(counts.video_count, 0) AS video_count,
              (SELECT COUNT(*) FROM actress_gallery_assets ag WHERE ag.actress_id = a.id) AS gallery_count
       FROM eligible a LEFT JOIN counts ON counts.actress_id = a.id
       ORDER BY ${orderBy}
       ${pagination}`
    )
    .all(...queryParams) as ActressListItem[]
}

export interface ActressAvatarCandidate {
  id: number
  main_name: string
  avatar_path: string
}

const AVATAR_CROP_TARGET_PREDICATE = `length(CAST(avatar_source_path AS BLOB)) > 0
  OR length(CAST(avatar_path AS BLOB)) > 0`

export function listActressAvatarCropTargets(): ActressAvatarAutoCropTarget[] {
  return getDb().prepare(`SELECT id AS actressId, main_name AS mainName
    FROM actresses WHERE ${AVATAR_CROP_TARGET_PREDICATE}
    ORDER BY id ASC`).all() as ActressAvatarAutoCropTarget[]
}

/** Matches the crop queue's truthy path test, including whitespace and embedded NUL. */
export function countActressAvatarCropTargets(): number {
  return (getDb().prepare(`SELECT COUNT(*) AS count FROM actresses
    WHERE ${AVATAR_CROP_TARGET_PREDICATE}`).get() as { count: number }).count
}

/** Pure database candidates for application-layer avatar inspection. */
export function listActressAvatarCandidates(): ActressAvatarCandidate[] {
  return getDb()
    .prepare(
      `SELECT id, main_name, avatar_path
       FROM actresses
       WHERE avatar_path IS NOT NULL AND trim(avatar_path) != ''
       ORDER BY id ASC`
    )
    .all() as ActressAvatarCandidate[]
}

export function listActresses(
  search?: string,
  gender: ActressGenderFilter = 'female',
  sortBy: ActressListSortBy = 'video_count',
  sortDir: SortDir = 'desc',
  status: ActressListStatusFilter = 'all',
  _avatar: ActressAvatarFilter = 'all'
): ActressListItem[] {
  return queryActressListRows(search, gender, sortBy, sortDir, status)
}

function buildActressListOrderBy(sortBy: ActressListSortBy, sortDir: SortDir): string {
  const dir = sortDir === 'asc' ? 'ASC' : 'DESC'
  const tie = 'a.main_name ASC, a.id ASC'
  switch (sortBy) {
    case 'gallery':
      return `gallery_count ${dir}, ${tie}`
    case 'age':
      if (sortDir === 'asc') {
        return `(a.birth_date IS NULL OR trim(a.birth_date) = ''), a.birth_date DESC, ${tie}`
      }
      return `(a.birth_date IS NULL OR trim(a.birth_date) = ''), a.birth_date ASC, ${tie}`
    case 'cup_size': {
      const cupLetter = "UPPER(SUBSTR(TRIM(a.cup_size), 1, 1))"
      return `(a.cup_size IS NULL OR trim(a.cup_size) = ''), ${cupLetter} ${dir}, ${tie}`
    }
    case 'video_count':
    default:
      return `video_count ${dir}, ${tie}`
  }
}

/** Actresses per cumulative status, scoped by search and gender but not by the status filter. */
function countActressListStatuses(
  search: string | undefined,
  gender: ActressGenderFilter,
  actressIds?: number[],
  filters?: ActressFilters
): ActressListStatusCounts {
  const db = getDb()
  const { sql: where, params } = buildActressListWhere(search, gender, 'all', actressIds, filters)
  const rows = db
    .prepare(
      `SELECT a.scraped_status AS status, COUNT(*) AS n
       FROM actresses a
       ${where}
       GROUP BY a.scraped_status`
    )
    .all(...params) as Array<{ status: ScrapedStatus; n: number }>

  const counts: ActressListStatusCounts = { all: 0, success: 0, unscraped: 0, failed: 0 }
  for (const row of rows) {
    counts[actressStatusFilterOf(row.status)] += row.n
    counts.all += row.n
  }
  return counts
}

/** Actress list read contract: filtered rows plus the status counts the toolbar shows. */
export function listActressPage(query: ActressListQuery = {}): ActressListPage {
  // Empty budgets provide a pinned read transaction/revision without caching list payloads.
  return createRevisionReadCache(getDb(), {}).read((memo) => ({
    ...readActressPage(query), readRevision: memo.revision
  }))
}

function readActressPage(query: ActressListQuery): ActressListPage {
  const gender = query.gender ?? 'female'
  const status = query.status ?? 'all'
  const requestedAvatar = query.avatar ?? 'all'
  // Local face results are renderer-session state. The main process only pages
  // the explicit classified ID subset and never infers "without-face" itself.
  const actressIds = requestedAvatar === 'without-face'
    ? query.actressIds ?? []
    : query.actressIds
  const offset = Math.max(0, Math.trunc(query.offset ?? 0))
  const limit = query.limit == null
    ? undefined
    : Math.max(1, Math.min(1000, Math.trunc(query.limit)))

  const filters = query.filters && actressFiltersSchema.parse(query.filters)
  const actresses = queryActressListRows(
    query.search,
    gender,
    query.sortBy,
    query.sortDir,
    status,
    limit,
    offset,
    actressIds,
    filters
  )
  const statusCounts = countActressListStatuses(query.search, gender, actressIds, filters)
  return { items: actresses, total: statusCounts[status], statusCounts }
}

/** Fill missing width/height for gallery assets by probing stored local files. */
export function backfillActressGalleryAssetDimensions(
  database?: SqliteDatabase,
  actressId?: number,
  resolveDimensions: (assetPath: string) => { width: number; height: number } | null = () => null
): number {
  const db = database ?? getDb()
  const params: unknown[] = []
  let actressFilter = ''
  if (actressId != null) {
    actressFilter = 'AND actress_id = ?'
    params.push(actressId)
  }

  const rows = db
    .prepare(
      `SELECT id, local_path FROM actress_gallery_assets
       WHERE local_path IS NOT NULL AND trim(local_path) != ''
         AND (width IS NULL OR height IS NULL OR width <= 0 OR height <= 0)
         ${actressFilter}`
    )
    .all(...params) as Array<{ id: number; local_path: string }>

  if (!rows.length) return 0

  const update = db.prepare(
    'UPDATE actress_gallery_assets SET width = ?, height = ? WHERE id = ?'
  )
  let updated = 0
  for (const row of rows) {
    const dims = resolveDimensions(row.local_path)
    if (!dims) continue
    update.run(dims.width, dims.height, row.id)
    updated += 1
  }
  return updated
}

function readActressProfileFields(id: number): Omit<ActressMetadata, 'gallery'> | null {
  const db = getDb()
  const actress = db.prepare('SELECT * FROM actresses WHERE id = ?').get(id) as
    | Actress
    | undefined
  if (!actress) return null

  const names = listActressNameRows(id)


  return {
    ...actress,
    name_zh: getActressTypedName(id, 'zh', names),
    name_en: getActressTypedName(id, 'en', names),
    aliases: listActressAliasNames(id, names),
    names,
    links: readRelatedLinks(db, 'actress_links', 'actress_id', id)
  }
}

export function getActressMetadata(id: number): ActressMetadata | null {
  const fields = readActressProfileFields(id)
  if (!fields) return null
  const gallery = getDb().prepare(`SELECT * FROM actress_gallery_assets
    WHERE actress_id = ? ORDER BY position, id`).all(id) as ActressGalleryAsset[]
  return { ...fields, gallery }
}

export function getActressProfile(id: number): ActressProfile | null {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid actress ID')
  const db = getDb()
  return db.transaction(() => {
    const fields = readActressProfileFields(id)
    if (!fields) return null
    const page = listActressGalleryPage(id, { limit: 1 })!
    const count = (db.prepare('SELECT COUNT(*) AS n FROM actress_gallery_assets WHERE actress_id = ?').get(id) as { n: number }).n
    return { ...fields, gallery_count: count, display_gallery_count: page.total, first_gallery: page.items[0] ?? null }
  })()
}

export function getActressDetail(id: number): ActressDetail | null {
  const metadata = getActressMetadata(id)
  if (!metadata) return null
  const db = getDb()
  const videos = db
    .prepare(
      `SELECT v.*${videoListSelectExtras()} FROM videos v
       JOIN video_actress va ON va.video_id = v.id
       WHERE va.actress_id = ?
         AND EXISTS (
           SELECT 1
           FROM library_video_memberships membership
           JOIN media_libraries library ON library.id = membership.library_id
           WHERE membership.video_id = v.id
             AND membership.is_hidden = 0
             AND library.status = 'active'
         )
       ORDER BY v.release_date DESC, v.add_time DESC`
    )
    .all(id) as VideoListProjectionRow[]

  return { ...metadata, videos: hydrateVideoListRows(videos) }
}

export function addActressGalleryAsset(
  actressId: number,
  input: ActressGalleryAssetWriteInput
): ActressGalleryAsset {
  if (!input.remoteUrl && !input.localPath) throw new Error('写真来源不能为空')
  const db = getDb()
  const position = (
    db
      .prepare(
        'SELECT COALESCE(MAX(position), -1) + 1 AS n FROM actress_gallery_assets WHERE actress_id = ?'
      )
      .get(actressId) as { n: number }
  ).n
  const createdAt = nowIso()
  const info = db
    .prepare(
      `INSERT INTO actress_gallery_assets
         (actress_id, type, position, remote_url, local_path, width, height, created_at)
       VALUES (@actressId, 'gallery', @position, @remoteUrl, @localPath, @width, @height, @createdAt)`
    )
    .run({
      actressId,
      position,
      remoteUrl: input.remoteUrl ?? null,
      localPath: input.localPath ?? null,
      width: input.width ?? null,
      height: input.height ?? null,
      createdAt
    })
  return db
    .prepare('SELECT * FROM actress_gallery_assets WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as ActressGalleryAsset
}

export function replaceActressGalleryAssets(
  actressId: number,
  assets: ActressGalleryAssetWriteInput[]
): string[] {
  const db = getDb()
  return db.transaction(() =>
    replaceActressGalleryAssetRows(actressId, assets)
  )()
}

function replaceActressGalleryAssetRows(
  actressId: number,
  assets: ActressGalleryAssetWriteInput[]
): string[] {
  const db = getDb()
  const existing = db
    .prepare('SELECT local_path FROM actress_gallery_assets WHERE actress_id = ?')
    .all(actressId) as { local_path: string | null }[]
  const createdAt = nowIso()

  clearActressPosterForPaths(
    actressId,
    existing.map((row) => row.local_path)
  )
  db.prepare('DELETE FROM actress_gallery_assets WHERE actress_id = ?').run(actressId)
  const insert = db.prepare(
    `INSERT INTO actress_gallery_assets
       (actress_id, type, position, remote_url, local_path, width, height, created_at)
     VALUES (@actressId, 'gallery', @position, @remoteUrl, @localPath, @width, @height, @createdAt)`
  )
  assets.forEach((asset, position) => {
    if (!asset.remoteUrl && !asset.localPath) return
    insert.run({
      actressId,
      position,
      remoteUrl: asset.remoteUrl ?? null,
      localPath: asset.localPath ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      createdAt
    })
  })

  const retainedLocalPaths = new Set(
    assets.map((asset) => asset.localPath).filter((localPath): localPath is string => !!localPath)
  )
  return existing
    .map((row) => row.local_path)
    .filter(
      (localPath): localPath is string =>
        Boolean(localPath) && !retainedLocalPaths.has(localPath as string)
    )
}

export function deleteActressGalleryAsset(actressId: number, assetId: number): string | null {
  const db = getDb()
  const asset = db
    .prepare('SELECT local_path FROM actress_gallery_assets WHERE id = ? AND actress_id = ?')
    .get(assetId, actressId) as { local_path: string | null } | undefined
  if (!asset) throw new Error('写真不存在')
  clearActressPosterForPaths(actressId, [asset.local_path])
  db.prepare('DELETE FROM actress_gallery_assets WHERE id = ? AND actress_id = ?').run(
    assetId,
    actressId
  )
  return asset.local_path
}

export function setActressPosterPath(id: number, posterPath: string | null): void {
  const db = getDb()
  const normalized = posterPath?.trim() || null
  if (normalized) {
    const row = db
      .prepare(
        "SELECT 1 FROM actress_gallery_assets WHERE actress_id = ? AND type = 'gallery' AND local_path = ?"
      )
      .get(id, normalized)
    if (!row) throw new Error('海报必须来自当前演员的本地写真')
  }
  db.prepare('UPDATE actresses SET poster_path = ?, updated_at = ? WHERE id = ?').run(
    normalized,
    nowIso(),
    id
  )
}

/** Merge mergeId into keepId as one database transaction. */
export function mergeActresses(
  keepId: number,
  mergeId: number,
  mainNameFrom: ActressMergeMainNameFrom = 'keep',
  options?: {
    avatar?: {
      ownerId: number | null
      sourceUsable: boolean
      cropJson: string | null
    }
  }
): { fileChanges: { obsoletePaths: string[] } } {
  if (keepId === mergeId) throw new Error('不能合并同一演员')

  const db = getDb()
  const cleanup = db.transaction(() => {
    assertNoPendingVideoMetadataMutation(
      db,
      'EXISTS (SELECT 1 FROM video_actress va WHERE va.video_id = v.id AND va.actress_id = ?)',
      [mergeId]
    )
    const keep = db.prepare('SELECT * FROM actresses WHERE id = ?').get(keepId) as
      | Actress
      | undefined
    const merge = db.prepare('SELECT * FROM actresses WHERE id = ?').get(mergeId) as
      | Actress
      | undefined
    if (!keep || !merge) throw new Error('演员不存在')
    if (!canMergeActressGenders(keep.gender, merge.gender)) {
      throw new Error('不能合并不同性别的演员')
    }

    const finalMain = mainNameFrom === 'keep' ? keep.main_name : merge.main_name
    const keepNameRows = listActressNameRows(keepId)
    const mergeNameRows = listActressNameRows(mergeId)
    const allNameRows = [...keepNameRows, ...mergeNameRows]
    const aliases = dedupeActressAliases(
      [
        ...listActressAliasNames(keepId, keepNameRows),
        ...listActressAliasNames(mergeId, mergeNameRows),
        ...(keep.main_name === finalMain ? [] : [keep.main_name]),
        ...(merge.main_name === finalMain ? [] : [merge.main_name])
      ],
      finalMain
    )
    const typedNameRows = allNameRows.filter(
      (row) => row.type !== ACTRESS_NAME_TYPE.MAIN && row.type !== ACTRESS_NAME_TYPE.ALIAS
    )
    validateAndReleaseActressNameOwnershipForMerge(
      [finalMain, ...aliases, ...typedNameRows.map((row) => row.name)],
      [keepId, mergeId]
    )

    const avatarOwner = options?.avatar?.ownerId === keep.id
      ? keep
      : options?.avatar?.ownerId === merge.id
        ? merge
        : null
    const avatarPath = avatarOwner?.avatar_path ?? null
    const avatarSourcePath = avatarOwner && options?.avatar?.sourceUsable
      ? avatarOwner.avatar_source_path
      : null
    const avatarCropJson = avatarSourcePath ? options?.avatar?.cropJson ?? null : null
    const mergedScrapeRecord = mergeActressScrapeRecords(keep, merge)

    db.prepare(
      `INSERT OR IGNORE INTO video_actress (video_id, actress_id)
       SELECT video_id, ? FROM video_actress WHERE actress_id = ?`
    ).run(keepId, mergeId)
    db.prepare('DELETE FROM video_actress WHERE actress_id = ?').run(mergeId)

    const maxPos = (
      db
        .prepare(
          'SELECT COALESCE(MAX(position), -1) AS n FROM actress_gallery_assets WHERE actress_id = ?'
        )
        .get(keepId) as { n: number }
    ).n
    db.prepare(
      `UPDATE actress_gallery_assets
       SET actress_id = ?, position = position + ?
       WHERE actress_id = ?`
    ).run(keepId, maxPos + 1, mergeId)

    if (isBlankText(keep.poster_path) && !isBlankText(merge.poster_path)) {
      const posterStillValid = db
        .prepare(
          'SELECT 1 FROM actress_gallery_assets WHERE actress_id = ? AND local_path = ?'
        )
        .get(keepId, merge.poster_path)
      if (posterStillValid) {
        db.prepare('UPDATE actresses SET poster_path = ? WHERE id = ?').run(
          merge.poster_path,
          keepId
        )
      }
    }

    db.prepare(
      `INSERT OR IGNORE INTO actress_tag (actress_id, tag_id)
       SELECT ?, tag_id FROM actress_tag WHERE actress_id = ?`
    ).run(keepId, mergeId)

    writeRelatedLinks(
      db,
      'actress_links',
      'actress_id',
      keepId,
      mergeRelatedLinks(
        readRelatedMergeLinks(db, 'actress_links', 'actress_id', keepId),
        readRelatedMergeLinks(db, 'actress_links', 'actress_id', mergeId)
      )
    )

    db.prepare('DELETE FROM actress_names WHERE actress_id = ?').run(keepId)
    removeMergedActressRecord(mergeId)

    db.prepare(
      `UPDATE actresses SET
         main_name = @main_name,
         birth_date = COALESCE(NULLIF(trim(birth_date), ''), NULLIF(trim(@birth_date), '')),
         debut_date = COALESCE(NULLIF(trim(debut_date), ''), NULLIF(trim(@debut_date), '')),
         height_cm = COALESCE(height_cm, @height_cm),
         bust_cm = COALESCE(bust_cm, @bust_cm),
         waist_cm = COALESCE(waist_cm, @waist_cm),
         hip_cm = COALESCE(hip_cm, @hip_cm),
         cup_size = COALESCE(NULLIF(trim(cup_size), ''), NULLIF(trim(@cup_size), '')),
         blood_type = COALESCE(NULLIF(trim(blood_type), ''), NULLIF(trim(@blood_type), '')),
         zodiac = COALESCE(NULLIF(trim(zodiac), ''), NULLIF(trim(@zodiac), '')),
         nationality = COALESCE(NULLIF(trim(nationality), ''), NULLIF(trim(@nationality), '')),
         profile_summary = COALESCE(NULLIF(trim(profile_summary), ''), NULLIF(trim(@profile_summary), '')),
         avatar_path = @avatar_path,
         avatar_source_path = @avatar_source_path,
         avatar_crop_json = @avatar_crop_json,
         gender = COALESCE(gender, @gender),
         scraped_status = @scraped_status,
         last_scraped_at = @last_scraped_at,
         updated_at = @updated_at
       WHERE id = @keepId`
    ).run({
      keepId,
      main_name: finalMain,
      birth_date: merge.birth_date,
      debut_date: merge.debut_date,
      height_cm: merge.height_cm,
      bust_cm: merge.bust_cm,
      waist_cm: merge.waist_cm,
      hip_cm: merge.hip_cm,
      cup_size: merge.cup_size,
      blood_type: merge.blood_type,
      zodiac: merge.zodiac,
      nationality: merge.nationality,
      profile_summary: merge.profile_summary,
      avatar_path: avatarPath,
      avatar_source_path: avatarSourcePath,
      avatar_crop_json: avatarCropJson,
      gender: merge.gender,
      scraped_status: mergedScrapeRecord.scrapedStatus,
      last_scraped_at: mergedScrapeRecord.lastScrapedAt,
      updated_at: nowIso()
    })

    upsertActressName(keepId, finalMain, ACTRESS_NAME_TYPE.MAIN, null, null, 1)
    const insertTypedName = db.prepare(
      `INSERT OR IGNORE INTO actress_names
         (actress_id, name, type, locale, source, is_primary)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    for (const row of typedNameRows) {
      insertTypedName.run(keepId, row.name, row.type, row.locale, row.source, row.is_primary)
    }
    replacePreparedActressAliases(keepId, aliases)
    synchronizeActressNameOwnership(keepId)

    const keptAvatar = db
      .prepare('SELECT avatar_path, avatar_source_path FROM actresses WHERE id = ?')
      .get(keepId) as { avatar_path: string | null; avatar_source_path: string | null }
    const retainedAvatarPaths = new Set(
      [keptAvatar.avatar_path, keptAvatar.avatar_source_path].filter(
        (assetPath): assetPath is string => Boolean(assetPath)
      )
    )
    const obsoleteAvatarPaths = Array.from(
      new Set([
        keep.avatar_path,
        keep.avatar_source_path,
        merge.avatar_path,
        merge.avatar_source_path
      ])
    ).filter(
      (assetPath): assetPath is string =>
        Boolean(assetPath) && !retainedAvatarPaths.has(assetPath as string)
    )
    return {
      obsoleteAvatarPaths
    }
  })()

  return { fileChanges: { obsoletePaths: cleanup.obsoleteAvatarPaths } }
}

/** Cumulative history is strongest for a success, then a failure, and weakest when never scraped. */
const ACTRESS_SCRAPE_STATUS_STRENGTH: Record<ScrapedStatus, number> = { 0: 0, 2: 1, 1: 2 }

type ActressScrapeRecord = Pick<Actress, 'scraped_status' | 'last_scraped_at'>

/** Combine two cumulative histories: the strongest state wins, and only successes contribute a time. */
function mergeActressScrapeRecords(
  keep: ActressScrapeRecord,
  merge: ActressScrapeRecord
): { scrapedStatus: ScrapedStatus; lastScrapedAt: string | null } {
  const scrapedStatus =
    ACTRESS_SCRAPE_STATUS_STRENGTH[merge.scraped_status] >
    ACTRESS_SCRAPE_STATUS_STRENGTH[keep.scraped_status]
      ? merge.scraped_status
      : keep.scraped_status
  const [newestSuccessTime] = [keep, merge]
    .filter((record) => record.scraped_status === 1)
    .map((record) => record.last_scraped_at)
    .filter((time): time is string => !isBlankText(time))
    .sort((a, b) => (a > b ? -1 : 1))
  return { scrapedStatus, lastScrapedAt: newestSuccessTime ?? null }
}

/**
 * Clear scraped actress metadata while keeping main name, gender, and video links.
 * Removes avatar, gallery, poster, profile fields, and non-main name rows.
 */
export function clearActressMetadataRecord(id: number): string[] {
  const db = getDb()
  const actress = db
    .prepare('SELECT avatar_path, avatar_source_path FROM actresses WHERE id = ?')
    .get(id) as { avatar_path: string | null; avatar_source_path: string | null } | undefined
  if (!actress) throw new Error('演员不存在')

  let galleryPaths: Array<string | null> = []
  const txn = db.transaction(() => {
    galleryPaths = deleteActressGalleryAssetRows(id)
    db.prepare(
      `UPDATE actresses SET
         birth_date = NULL, debut_date = NULL, height_cm = NULL,
         bust_cm = NULL, waist_cm = NULL, hip_cm = NULL, cup_size = NULL,
         blood_type = NULL, zodiac = NULL, nationality = NULL,
         profile_summary = NULL, avatar_path = NULL, avatar_source_path = NULL,
         avatar_crop_json = NULL, poster_path = NULL,
         scraped_status = 0, last_scraped_at = NULL, updated_at = ?
       WHERE id = ?`
    ).run(nowIso(), id)
    db.prepare("DELETE FROM actress_names WHERE actress_id = ? AND type != 'main'").run(id)
    synchronizeActressNameOwnership(id)
  })
  txn()
  return Array.from(
    new Set(
      [...galleryPaths, actress.avatar_path, actress.avatar_source_path].filter(
        (assetPath): assetPath is string => Boolean(assetPath)
      )
    )
  )
}

/** Delete an actress that has no linked videos. Removes aliases and avatar. */
export function deleteActress(id: number): void {
  deleteUnlinkedActresses([id])
}

export interface DeletedActressRecords {
  deletedCount: number
  unlinkedVideoCount: number
  assetPaths: string[]
}

function normalizeActressDeleteIds(ids: number[]): number[] {
  return Array.from(
    new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  )
}

function inspectActressDeleteImpact(ids: number[]): ActressDeleteImpact {
  const db = getDb()
  const uniqueIds = normalizeActressDeleteIds(ids)
  if (uniqueIds.length === 0) {
    return { actressCount: 0, linkedActressCount: 0, affectedVideoCount: 0 }
  }

  const payload = JSON.stringify(uniqueIds)
  const actressCount = (
    db.prepare(
      'SELECT COUNT(*) AS n FROM actresses WHERE id IN (SELECT value FROM json_each(?))'
    ).get(payload) as { n: number }
  ).n
  if (actressCount !== uniqueIds.length) {
    throw new Error('选中的演员不存在，请刷新列表后重试')
  }
  const links = db.prepare(
    `SELECT COUNT(DISTINCT actress_id) AS linkedActressCount,
            COUNT(DISTINCT video_id) AS affectedVideoCount
     FROM video_actress
     WHERE actress_id IN (SELECT value FROM json_each(?))`
  ).get(payload) as { linkedActressCount: number; affectedVideoCount: number }
  return { actressCount, ...links }
}

/** Current database impact shown before an actress delete is confirmed. */
export function previewActressDelete(ids: number[]): ActressDeleteImpact {
  return getDb().transaction(() => inspectActressDeleteImpact(ids))()
}

/** Atomically apply the selected delete mode and return only actress-owned resources. */
export function deleteActressRecords(
  ids: number[],
  mode: ActressDeleteMode
): DeletedActressRecords {
  if (mode !== 'only-unlinked' && mode !== 'unlink-videos-and-delete') {
    throw new Error('不支持的演员删除模式')
  }
  const db = getDb()
  const uniqueIds = normalizeActressDeleteIds(ids)
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, unlinkedVideoCount: 0, assetPaths: [] }
  }

  const result = db.transaction(() => {
    const impact = inspectActressDeleteImpact(uniqueIds)
    if (mode === 'unlink-videos-and-delete') {
      const idsJson = JSON.stringify(uniqueIds)
      assertNoPendingVideoMetadataMutation(
        db,
        `EXISTS (
           SELECT 1 FROM video_actress va
           WHERE va.video_id = v.id
             AND va.actress_id IN (SELECT value FROM json_each(?))
         )`,
        [idsJson]
      )
    }
    const findActress = db.prepare(
      'SELECT avatar_path, avatar_source_path FROM actresses WHERE id = ?'
    )
    const listGallery = db.prepare(
      'SELECT local_path FROM actress_gallery_assets WHERE actress_id = ?'
    )
    const listPendingResources = db.prepare(
      `SELECT r.staged_path
       FROM pending_actress_scrape_resources r
       JOIN pending_actress_scrapes p ON p.id = r.pending_scrape_id
       WHERE p.actress_id = ?`
    )
    const removeLinks = db.prepare('DELETE FROM video_actress WHERE actress_id = ?')
    const removeActress = db.prepare('DELETE FROM actresses WHERE id = ?')
    const paths: Array<string | null> = []

    for (const id of uniqueIds) {
      const actress = findActress.get(id) as
        | { avatar_path: string | null; avatar_source_path: string | null }
        | undefined
      if (!actress) throw new Error('选中的演员不存在，请刷新列表后重试')
      paths.push(actress.avatar_path, actress.avatar_source_path)
      const gallery = listGallery.all(id) as { local_path: string | null }[]
      paths.push(...gallery.map((item) => item.local_path))
      const pendingResources = listPendingResources.all(id) as Array<{ staged_path: string }>
      paths.push(...pendingResources.map((item) => item.staged_path))
    }

    if (mode === 'only-unlinked' && impact.linkedActressCount > 0) {
      throw new Error(`${impact.linkedActressCount} 位演员仍有关联影片，整批未删除`)
    }
    for (const id of uniqueIds) {
      if (mode === 'unlink-videos-and-delete') removeLinks.run(id)
      removeActress.run(id)
    }
    return { paths, impact }
  })()

  return {
    deletedCount: uniqueIds.length,
    unlinkedVideoCount:
      mode === 'unlink-videos-and-delete' ? result.impact.affectedVideoCount : 0,
    assetPaths: Array.from(
      new Set(result.paths.filter((assetPath): assetPath is string => Boolean(assetPath?.trim())))
    )
  }
}

/** Safe compatibility wrapper for callers that only permit unlinked actresses. */
export function deleteUnlinkedActressRecords(ids: number[]): DeletedActressRecords {
  return deleteActressRecords(ids, 'only-unlinked')
}

/** Atomically delete actress records only when every selected actress has no linked videos. */
export function deleteUnlinkedActresses(ids: number[]): number {
  const result = deleteUnlinkedActressRecords(ids)
  return result.deletedCount
}

function assertActressNameAvailable(name: string, exceptId: number): void {
  if (!isActressNameAvailable(name, exceptId)) {
    throw new Error(`名称「${name}」已被其他演员使用`)
  }
}

function dedupeActressAliases(aliases: string[], mainName: string): string[] {
  const prepared: string[] = []
  const seen = new Set<string>()
  const mainKey = normalizeActressNameKey(mainName)
  for (const alias of aliases) {
    const trimmed = alias.trim()
    if (!trimmed) continue
    const key = normalizeActressNameKey(trimmed)
    if (key === mainKey || seen.has(key)) continue
    seen.add(key)
    prepared.push(trimmed)
  }
  return prepared
}

function prepareActressAliases(aliases: string[], mainName: string): string[] {
  return dedupeActressAliases(aliases, mainName).filter(isValidActressAlias)
}

function replaceActressAliases(
  actressId: number,
  aliases: string[],
  mainName: string
): void {
  replacePreparedActressAliases(actressId, prepareActressAliases(aliases, mainName))
}

function replacePreparedActressAliases(actressId: number, aliases: string[]): void {
  const db = getDb()
  db.prepare("DELETE FROM actress_names WHERE actress_id = ? AND type = 'alias'").run(actressId)

  for (const alias of aliases) {
    if (!isActressNameAvailable(alias, actressId)) {
      throw new Error(`名称「${alias}」已被其他演员使用`)
    }
    upsertActressName(actressId, alias, ACTRESS_NAME_TYPE.ALIAS, null, null, 0)
  }
}

/** Manually edit actress profile fields. Aliases fully replace when supplied. */
export function editActress(
  id: number,
  input: ActressEditInput,
  avatarBundle?: ActressAvatarBundleRecord
): void {
  const db = getDb()
  const actress = db
    .prepare('SELECT main_name, avatar_path, avatar_source_path FROM actresses WHERE id = ?')
    .get(id) as
    | { main_name: string; avatar_path: string | null; avatar_source_path: string | null }
    | undefined
  if (!actress) throw new Error('演员不存在')

  const txn = db.transaction(() => {
    const assignments: string[] = []
    const bind: Record<string, unknown> = { id }

    // Profile and prepared avatar are one aggregate write. The existing UPDATE
    // trigger owns the single revision increment for this edit.
    if (avatarBundle) {
      assignments.push('avatar_path = @avatar_path', 'avatar_source_path = @avatar_source_path', 'avatar_crop_json = @avatar_crop_json')
      bind.avatar_path = avatarBundle.displayPath
      bind.avatar_source_path = avatarBundle.sourcePath
      bind.avatar_crop_json = avatarBundle.cropJson
    }

    if ('main_name' in input && input.main_name !== undefined) {
      const name = input.main_name.trim()
      if (!name) throw new Error('演员名称不能为空')
      assertActressNameAvailable(name, id)
      assignments.push('main_name = @main_name')
      bind.main_name = name
      upsertActressName(id, name, 'main', null, null, 1)
    }
    if ('gender' in input) {
      assignments.push('gender = @gender')
      bind.gender = input.gender ?? null
    }
    if ('birth_date' in input) {
      assignments.push('birth_date = @birth_date')
      bind.birth_date = input.birth_date?.trim() || null
    }
    for (const key of [
      'debut_date',
      'height_cm',
      'bust_cm',
      'waist_cm',
      'hip_cm',
      'cup_size',
      'blood_type',
      'zodiac',
      'nationality',
      'profile_summary'
    ] as const) {
      if (key in input) {
        assignments.push(`${key} = @${key}`)
        if (key === 'cup_size') {
          bind[key] = normalizeCupSize(typeof input[key] === 'string' ? input[key] : null)
        } else {
          bind[key] =
            typeof input[key] === 'string' ? input[key]?.trim() || null : input[key] ?? null
        }
      }
    }
    assignments.push('updated_at = @updated_at')
    bind.updated_at = nowIso()
    if (assignments.length) {
      db.prepare(`UPDATE actresses SET ${assignments.join(', ')} WHERE id = @id`).run(bind)
    }

    const mainName =
      ('main_name' in input && input.main_name?.trim()) || actress.main_name
    if ('name_zh' in input) {
      const zh = input.name_zh?.trim() || null
      if (zh) assertActressNameAvailable(zh, id)
      setActressTypedName(id, 'zh', zh)
    }
    if ('name_en' in input) {
      const en = input.name_en?.trim() || null
      if (en) assertActressNameAvailable(en, id)
      setActressTypedName(id, 'en', en)
    }
    if (input.aliases) replaceActressAliases(id, input.aliases, mainName)

    if ('links' in input && input.links !== undefined) {
      replaceRelatedLinks(db, 'actress_links', 'actress_id', id, input.links)
    }

    if (
      'main_name' in input ||
      'name_zh' in input ||
      'name_en' in input ||
      'aliases' in input
    ) {
      synchronizeActressNameOwnership(id)
    }

  })
  txn()
}

function isBlankText(value: string | null | undefined): boolean {
  return value == null || value.trim() === ''
}

function countActressAliases(actressId: number): number {
  const db = getDb()
  return (
    db.prepare(
      "SELECT COUNT(*) AS n FROM actress_names WHERE actress_id = ? AND type = 'alias'"
    ).get(actressId) as {
      n: number
    }
  ).n
}

function countActressGalleryAssets(actressId: number): number {
  const db = getDb()
  return (
    db.prepare('SELECT COUNT(*) AS n FROM actress_gallery_assets WHERE actress_id = ?').get(
      actressId
    ) as { n: number }
  ).n
}

function isActressFieldEmptyForFill(
  actress: Actress,
  field: ActressScrapeField,
  aliasCount: number,
  galleryCount: number,
  names: ReturnType<typeof listActressNameRows>,
  currentAvatarUsable: boolean
): boolean {
  switch (field) {
    case 'avatar':
      return isBlankText(actress.avatar_path) || !currentAvatarUsable
    case 'gallery':
      return galleryCount === 0
    case 'birthDate':
      return isBlankText(actress.birth_date)
    case 'nameZh':
      return isBlankText(getActressTypedName(actress.id, 'zh', names))
    case 'nameEn':
      return isBlankText(getActressTypedName(actress.id, 'en', names))
    case 'debutDate':
      return isBlankText(actress.debut_date)
    case 'heightCm':
      return actress.height_cm == null
    case 'measurements':
      return actress.bust_cm == null || actress.waist_cm == null || actress.hip_cm == null
    case 'cupSize':
      return isBlankText(actress.cup_size)
    case 'bloodType':
      return isBlankText(actress.blood_type)
    case 'zodiac':
      return isBlankText(actress.zodiac)
    case 'nationality':
      return isBlankText(actress.nationality)
    case 'profileSummary':
      return isBlankText(actress.profile_summary)
    case 'aliases':
      return aliasCount === 0
    default:
      return false
  }
}

export function resolveEffectiveActressScrapeFields(
  actressId: number,
  fields: ActressScrapeField[],
  mode: ActressScrapeUpdateMode = 'replace',
  currentAvatarUsable = false
): ActressScrapeField[] {
  if (mode !== 'fillEmpty') return fields
  const db = getDb()
  const actress = db.prepare('SELECT * FROM actresses WHERE id = ?').get(actressId) as
    | Actress
    | undefined
  if (!actress) return []
  const aliasCount = countActressAliases(actressId)
  const galleryCount = countActressGalleryAssets(actressId)
  const names = listActressNameRows(actressId)
  return fields.filter((field) =>
    isActressFieldEmptyForFill(
      actress,
      field,
      aliasCount,
      galleryCount,
      names,
      currentAvatarUsable
    )
  )
}

/** Record a failed scrape without degrading actresses that have succeeded before. */
export function recordActressScrapeFailure(actressId: number): void {
  const db = getDb()
  db.prepare(
    `UPDATE actresses
     SET scraped_status = CASE WHEN scraped_status = 1 THEN 1 ELSE 2 END,
         updated_at = ?
     WHERE id = ?`
  ).run(nowIso(), actressId)
}

/** Manually confirm a scrape succeeded. An earlier success time is kept, a missing one is stamped. */
export function markActressScrapeSucceeded(actressId: number): void {
  const db = getDb()
  const scrapedAt = nowIso()
  const result = db
    .prepare(
      `UPDATE actresses
       SET scraped_status = 1,
           last_scraped_at = COALESCE(NULLIF(trim(last_scraped_at), ''), @scrapedAt),
           updated_at = @scrapedAt
       WHERE id = @actressId`
    )
    .run({ actressId, scrapedAt })
  if (result.changes === 0) throw new Error('演员不存在')
}

function hasValidActressScrapeValue(
  result: ActressScrapeResult,
  field: ActressScrapeField,
  avatarApplied: boolean,
  galleryAssets: ActressGalleryAssetWriteInput[],
  applicableAliases: string[],
  mode: ActressScrapeUpdateMode,
  actress: Pick<Actress, 'bust_cm' | 'waist_cm' | 'hip_cm'>
): boolean {
  switch (field) {
    case 'avatar':
      return avatarApplied
    case 'gallery':
      return galleryAssets.some(
        (asset) => Boolean(asset.remoteUrl?.trim()) || Boolean(asset.localPath?.trim())
      )
    case 'birthDate':
      return Boolean(result.birthDate?.trim())
    case 'nameZh':
      return Boolean(result.nameZh?.trim())
    case 'nameEn':
      return Boolean(result.nameEn?.trim())
    case 'debutDate':
      return Boolean(result.debutDate?.trim())
    case 'heightCm':
      return result.heightCm !== undefined && result.heightCm !== null
    case 'measurements':
      if (mode === 'fillEmpty') {
        return (
          (actress.bust_cm == null && result.bustCm !== undefined && result.bustCm !== null) ||
          (actress.waist_cm == null && result.waistCm !== undefined && result.waistCm !== null) ||
          (actress.hip_cm == null && result.hipCm !== undefined && result.hipCm !== null)
        )
      }
      return [result.bustCm, result.waistCm, result.hipCm].some(
        (value) => value !== undefined && value !== null
      )
    case 'cupSize':
      return Boolean(normalizeCupSize(result.cupSize))
    case 'bloodType':
      return Boolean(result.bloodType?.trim())
    case 'zodiac':
      return Boolean(result.zodiac?.trim())
    case 'nationality':
      return Boolean(result.nationality?.trim())
    case 'profileSummary':
      return Boolean(result.profileSummary?.trim())
    case 'aliases':
      return applicableAliases.length > 0
    default:
      return false
  }
}

function resolveApplicableScrapedAliases(
  aliases: string[] | undefined,
  actressId: number,
  mainName: string,
  releasedNameKeys: ReadonlySet<string> = new Set()
): { applicable: string[]; conflicts: string[] } {
  const applicable: string[] = []
  const conflicts: string[] = []
  const seen = new Set<string>()
  const mainKey = normalizeActressNameKey(mainName)

  for (const name of aliases ?? []) {
    const trimmed = name.trim()
    if (!trimmed || !isValidActressAlias(trimmed)) continue
    const key = normalizeActressNameKey(trimmed)
    if (key === mainKey || seen.has(key)) continue
    seen.add(key)
    if (!releasedNameKeys.has(key) && !isActressNameAvailable(trimmed, actressId)) {
      conflicts.push(trimmed)
      continue
    }
    applicable.push(trimmed)
  }

  return { applicable, conflicts }
}

interface ActressScrapeApplicationPlan {
  effectiveFields: ActressScrapeField[]
  impacts: ActressScrapeFieldImpact[]
  applicableAliases: string[]
  shouldReplaceAliases: boolean
  shouldClearAvatar: boolean
}

export interface ActressScrapeAssetFacts {
  currentAvatarUsable: boolean
  incomingAvatarUsable: boolean
  incomingMatchesExisting: boolean
  preparedAvatar?: {
    displayPath: string
    sourcePath: string
    cropJson: string
  } | null
}

interface ActressScrapePlanSnapshot extends Actress {
  name_zh: string | null
  name_en: string | null
  aliases: string[]
  gallery: Array<Pick<ActressGalleryAsset, 'remote_url' | 'local_path'>>
}

/** Read only the rows needed to plan a scrape without loading related videos or gallery assets. */
function readActressScrapePlanSnapshot(actressId: number): ActressScrapePlanSnapshot | null {
  const db = getDb()
  const actress = db.prepare('SELECT * FROM actresses WHERE id = ?').get(actressId) as
    | Actress
    | undefined
  if (!actress) return null
  const names = listActressNameRows(actressId)
  const gallery = db
    .prepare(
      `SELECT remote_url, local_path
       FROM actress_gallery_assets
       WHERE actress_id = ?
       ORDER BY position, id`
    )
    .all(actressId) as ActressScrapePlanSnapshot['gallery']
  return {
    ...actress,
    name_zh: getActressTypedName(actressId, 'zh', names),
    name_en: getActressTypedName(actressId, 'en', names),
    aliases: listActressAliasNames(actressId, names),
    gallery
  }
}

function samePlannedValue(
  left: ActressScrapeFieldImpact['currentValue'],
  right: ActressScrapeFieldImpact['nextValue']
): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }
  return left === right
}

function plannedImpact(
  field: ActressScrapeField,
  currentValue: ActressScrapeFieldImpact['currentValue'],
  incomingValue: ActressScrapeFieldImpact['nextValue'],
  mode: ActressScrapeUpdateMode,
  selected: boolean,
  options?: {
    part?: ActressScrapeFieldImpact['part']
    collection?: boolean
    resourceUnavailable?: boolean
  }
): ActressScrapeFieldImpact {
  let nextValue = currentValue
  let reason: ActressScrapeFieldImpact['reason'] =
    mode === 'replace' ? 'replace' : mode

  if (!selected) {
    reason = mode === 'fillEmpty' ? 'existingValue' : 'noValue'
  } else if (options?.resourceUnavailable) {
    reason = 'resourceUnavailable'
  } else if (mode === 'replace') {
    nextValue = incomingValue
  } else if (mode === 'fillEmpty') {
    if (currentValue === null || (Array.isArray(currentValue) && currentValue.length === 0)) {
      if (incomingValue !== null && (!Array.isArray(incomingValue) || incomingValue.length > 0)) {
        nextValue = incomingValue
      } else {
        reason = 'noValue'
      }
    } else {
      reason = 'existingValue'
    }
  } else if (
    incomingValue !== null &&
    (!Array.isArray(incomingValue) || incomingValue.length > 0)
  ) {
    nextValue = incomingValue
  } else {
    reason = 'noValue'
  }

  const action: ActressScrapeFieldImpact['action'] = samePlannedValue(currentValue, nextValue)
    ? 'preserve'
    : nextValue === null || (Array.isArray(nextValue) && nextValue.length === 0)
      ? 'clear'
      : options?.collection
        ? 'replace'
        : 'set'
  return {
    field,
    ...(options?.part ? { part: options.part } : {}),
    action,
    currentValue,
    nextValue,
    reason
  }
}

/**
 * Build the read-only field plan used by both conflict preview and formal application.
 * Files are inspected for availability, but neither database rows nor assets are changed.
 */
export function planActressScrapeResult(
  actressId: number,
  result: ActressScrapeResult,
  avatarRelPath: string | null,
  galleryAssets: ActressGalleryAssetWriteInput[],
  fields?: ActressScrapeField[],
  mode: ActressScrapeUpdateMode = 'replace',
  options?: {
    releasedNameKeys?: readonly string[]
    assetFacts?: ActressScrapeAssetFacts
  }
): ActressScrapeApplicationPlan {
  const storedDetail = readActressScrapePlanSnapshot(actressId)
  if (!storedDetail) throw new Error('演员不存在')
  const releasedNameKeys = new Set(options?.releasedNameKeys ?? [])
  const detail: ActressScrapePlanSnapshot = releasedNameKeys.size
    ? {
        ...storedDetail,
        name_zh:
          storedDetail.name_zh &&
          releasedNameKeys.has(normalizeActressNameKey(storedDetail.name_zh))
            ? null
            : storedDetail.name_zh,
        name_en:
          storedDetail.name_en &&
          releasedNameKeys.has(normalizeActressNameKey(storedDetail.name_en))
            ? null
            : storedDetail.name_en,
        aliases: storedDetail.aliases.filter(
          (alias) => !releasedNameKeys.has(normalizeActressNameKey(alias))
        )
      }
    : storedDetail
  const requested = fields ?? ALL_ACTRESS_SCRAPE_FIELDS
  const assetFacts = options?.assetFacts ?? {
    currentAvatarUsable: false,
    incomingAvatarUsable: false,
    incomingMatchesExisting: false
  }
  const storedEffectiveFields = resolveEffectiveActressScrapeFields(
    actressId,
    requested,
    mode,
    assetFacts.currentAvatarUsable
  )
  const effectiveFields =
    mode === 'fillEmpty' && releasedNameKeys.size
      ? requested.filter((field) => {
          if (field === 'nameZh') return isBlankText(detail.name_zh)
          if (field === 'nameEn') return isBlankText(detail.name_en)
          if (field === 'aliases') return detail.aliases.length === 0
          return storedEffectiveFields.includes(field)
        })
      : storedEffectiveFields
  const selected = new Set(effectiveFields)
  const avatarResourceAvailable = Boolean(avatarRelPath && assetFacts.incomingAvatarUsable)
  const avatarResourceUnavailable = Boolean(
    selected.has('avatar') &&
      ((avatarRelPath && !avatarResourceAvailable) || (!avatarRelPath && result.avatarUrl?.trim()))
  )
  const aliasResultIsEmpty = !result.aliases || result.aliases.length === 0
  const { applicable: applicableAliases, conflicts: conflictingAliases } = selected.has('aliases')
    ? resolveApplicableScrapedAliases(
        result.aliases,
        actressId,
        detail.main_name,
        releasedNameKeys
      )
    : { applicable: [], conflicts: [] }
  if (conflictingAliases.length > 0) {
    throw new Error(`名称「${conflictingAliases[0]}」已被其他演员使用`)
  }
  const shouldReplaceAliases =
    selected.has('aliases') &&
    (applicableAliases.length > 0 || (mode === 'replace' && aliasResultIsEmpty))
  const shouldClearAvatar =
    mode === 'replace' &&
    selected.has('avatar') &&
    !result.avatarUrl?.trim() &&
    !avatarRelPath

  const galleryValues = galleryAssets
    .map((asset) => asset.localPath?.trim() || asset.remoteUrl?.trim() || '')
    .filter(Boolean)
  const currentGallery = detail.gallery
    .map((asset) => asset.local_path?.trim() || asset.remote_url?.trim() || '')
    .filter(Boolean)
  const currentAvatar = detail.avatar_path?.trim() && assetFacts.currentAvatarUsable
    ? detail.avatar_path.trim()
    : null
  const avatarMatchesExisting = Boolean(
    avatarResourceAvailable && assetFacts.incomingMatchesExisting
  )
  const nextAvatar = avatarMatchesExisting
    ? currentAvatar
    : avatarResourceAvailable
      ? avatarRelPath
    : shouldClearAvatar
      ? null
      : currentAvatar
  const textInputs: Array<{
    field: Exclude<ActressScrapeField, 'avatar' | 'gallery' | 'measurements' | 'aliases'>
    current: string | number | null
    incoming: string | number | null
  }> = [
    { field: 'birthDate', current: detail.birth_date, incoming: result.birthDate?.trim() || null },
    { field: 'nameZh', current: detail.name_zh, incoming: result.nameZh?.trim() || null },
    { field: 'nameEn', current: detail.name_en, incoming: result.nameEn?.trim() || null },
    { field: 'debutDate', current: detail.debut_date, incoming: result.debutDate?.trim() || null },
    { field: 'heightCm', current: detail.height_cm, incoming: result.heightCm ?? null },
    { field: 'cupSize', current: detail.cup_size, incoming: normalizeCupSize(result.cupSize) },
    { field: 'bloodType', current: detail.blood_type, incoming: result.bloodType?.trim() || null },
    { field: 'zodiac', current: detail.zodiac, incoming: result.zodiac?.trim() || null },
    { field: 'nationality', current: detail.nationality, incoming: result.nationality?.trim() || null },
    {
      field: 'profileSummary',
      current: detail.profile_summary,
      incoming: result.profileSummary?.trim() || null
    }
  ]
  const impacts: ActressScrapeFieldImpact[] = []
  for (const field of requested) {
    if (field === 'avatar') {
      impacts.push(
        plannedImpact('avatar', currentAvatar, nextAvatar, mode, selected.has('avatar'), {
          resourceUnavailable: avatarResourceUnavailable
        })
      )
    } else if (field === 'gallery') {
      impacts.push(
        plannedImpact(
          'gallery',
          currentGallery,
          galleryValues,
          mode,
          selected.has('gallery'),
          { collection: true }
        )
      )
    } else if (field === 'measurements') {
      for (const [part, current, incoming] of [
        ['bustCm', detail.bust_cm, result.bustCm ?? null],
        ['waistCm', detail.waist_cm, result.waistCm ?? null],
        ['hipCm', detail.hip_cm, result.hipCm ?? null]
      ] as const) {
        impacts.push(
          plannedImpact('measurements', current, incoming, mode, selected.has('measurements'), {
            part
          })
        )
      }
    } else if (field === 'aliases') {
      impacts.push(
        plannedImpact(
          'aliases',
          detail.aliases,
          applicableAliases,
          mode,
          selected.has('aliases'),
          { collection: true }
        )
      )
    } else {
      const input = textInputs.find((item) => item.field === field)
      if (input) {
        impacts.push(
          plannedImpact(field, input.current, input.incoming, mode, selected.has(field))
        )
      }
    }
  }

  return {
    effectiveFields,
    impacts,
    applicableAliases,
    shouldReplaceAliases,
    shouldClearAvatar
  }
}

/** Apply actress profile scrape result (avatar, gallery, profile fields, measurements, aliases). */
export function applyActressScrapeResult(
  actressId: number,
  result: ActressScrapeResult,
  avatarRelPath: string | null,
  galleryAssets: ActressGalleryAssetWriteInput[],
  fields?: ActressScrapeField[],
  mode: ActressScrapeUpdateMode = 'replace',
  beforeCommit?: () => void,
  options?: { deferFileCleanup?: boolean; assetFacts?: ActressScrapeAssetFacts }
): {
  applied: boolean
  warnings: string[]
  avatarApplied: boolean
  fileChanges?: { createdPaths: string[]; obsoletePaths: string[] }
} {
  const db = getDb()
  const plan = planActressScrapeResult(
    actressId,
    result,
    avatarRelPath,
    galleryAssets,
    fields,
    mode,
    { assetFacts: options?.assetFacts }
  )
  const effective = plan.effectiveFields
  if (effective.length === 0) return { applied: false, warnings: [], avatarApplied: false }
  const selected = new Set(effective)
  const warnings: string[] = []
  const scrapedAt = nowIso()
  const preserveExistingDb = mode === 'fillEmpty'
  const actress = db
    .prepare(
      `SELECT main_name, avatar_path, avatar_source_path, bust_cm, waist_cm, hip_cm
       FROM actresses WHERE id = ?`
    )
    .get(actressId) as
    | Pick<
        Actress,
        | 'main_name'
        | 'avatar_path'
        | 'avatar_source_path'
        | 'bust_cm'
        | 'waist_cm'
        | 'hip_cm'
      >
    | undefined
  if (!actress) throw new Error('演员不存在')
  const shouldClearAvatar = plan.shouldClearAvatar
  const aliasResultIsEmpty = !result.aliases || result.aliases.length === 0
  const applicableAliases = plan.applicableAliases
  const shouldReplaceAliases = plan.shouldReplaceAliases

  const assetFacts = options?.assetFacts
  const adoptedAvatar = selected.has('avatar') && avatarRelPath
    ? assetFacts?.preparedAvatar ?? null
    : null
  const avatarApplied = Boolean(
    selected.has('avatar') && avatarRelPath &&
    (assetFacts?.incomingMatchesExisting || adoptedAvatar)
  )

  const hasReplaceOperation =
    mode === 'replace' &&
    effective.some((field) => {
      if (field === 'avatar') return shouldClearAvatar
      if (field === 'aliases') return aliasResultIsEmpty
      return true
    })
  const hasValidValue =
    hasReplaceOperation ||
    effective.some((field) =>
      hasValidActressScrapeValue(
        result,
        field,
        avatarApplied,
        galleryAssets,
        applicableAliases,
        mode,
        actress
      )
    )
  if (!hasValidValue) {
    return { applied: false, warnings, avatarApplied: false }
  }

  let obsoleteGalleryLocalPaths: string[] = []
  const txn = db.transaction(() => {
    const updates: string[] = []
    const bind: Record<string, unknown> = { id: actressId }
    const impactValue = (
      field: ActressScrapeField,
      part?: ActressScrapeFieldImpact['part']
    ): ActressScrapeFieldImpact['nextValue'] =>
      plan.impacts.find((impact) => impact.field === field && impact.part === part)?.nextValue ??
      null
    const setPlanned = (
      column: string,
      bindKey: string,
      field: ActressScrapeField,
      part?: ActressScrapeFieldImpact['part']
    ): void => {
      updates.push(`${column} = @${bindKey}`)
      bind[bindKey] = impactValue(field, part)
    }

    if (selected.has('birthDate')) {
      setPlanned('birth_date', 'birth_date', 'birthDate')
    }
    if (selected.has('debutDate')) {
      setPlanned('debut_date', 'debut_date', 'debutDate')
    }
    if (selected.has('heightCm')) {
      setPlanned('height_cm', 'height_cm', 'heightCm')
    }
    if (selected.has('measurements')) {
      setPlanned('bust_cm', 'bust_cm', 'measurements', 'bustCm')
      setPlanned('waist_cm', 'waist_cm', 'measurements', 'waistCm')
      setPlanned('hip_cm', 'hip_cm', 'measurements', 'hipCm')
    }
    if (selected.has('cupSize')) {
      setPlanned('cup_size', 'cup_size', 'cupSize')
    }
    if (selected.has('bloodType')) {
      setPlanned('blood_type', 'blood_type', 'bloodType')
    }
    if (selected.has('zodiac')) {
      setPlanned('zodiac', 'zodiac', 'zodiac')
    }
    if (selected.has('nationality')) {
      setPlanned('nationality', 'nationality', 'nationality')
    }
    if (selected.has('profileSummary')) {
      setPlanned('profile_summary', 'profile_summary', 'profileSummary')
    }
    if (selected.has('avatar') && adoptedAvatar) {
      updates.push(
        preserveExistingDb
          ? `avatar_path = CASE WHEN avatar_path IS NULL OR trim(avatar_path) = '' THEN @avatar_path ELSE avatar_path END`
          : 'avatar_path = @avatar_path'
      )
      updates.push(
        preserveExistingDb
          ? `avatar_source_path = CASE WHEN avatar_path IS NULL OR trim(avatar_path) = '' THEN @avatar_source_path ELSE avatar_source_path END`
          : 'avatar_source_path = @avatar_source_path'
      )
      updates.push(
        preserveExistingDb
          ? `avatar_crop_json = CASE WHEN avatar_path IS NULL OR trim(avatar_path) = '' THEN @avatar_crop_json ELSE avatar_crop_json END`
          : 'avatar_crop_json = @avatar_crop_json'
      )
      bind.avatar_path = adoptedAvatar.displayPath
      bind.avatar_source_path = adoptedAvatar.sourcePath
      bind.avatar_crop_json = adoptedAvatar.cropJson
    } else if (shouldClearAvatar) {
      updates.push('avatar_path = NULL')
      updates.push('avatar_source_path = NULL')
      updates.push('avatar_crop_json = NULL')
    }
    if (selected.has('nameZh') && (mode === 'replace' || result.nameZh !== undefined)) {
      const zh = impactValue('nameZh') as string | null
      if (zh) assertActressNameAvailable(zh, actressId)
      if (preserveExistingDb) {
        setActressTypedNameIfEmpty(actressId, 'zh', zh)
      } else if (mode === 'replace' || zh) {
        setActressTypedName(actressId, 'zh', zh)
      }
    }
    if (selected.has('nameEn') && (mode === 'replace' || result.nameEn !== undefined)) {
      const en = impactValue('nameEn') as string | null
      if (en) assertActressNameAvailable(en, actressId)
      if (preserveExistingDb) {
        setActressTypedNameIfEmpty(actressId, 'en', en)
      } else if (mode === 'replace' || en) {
        setActressTypedName(actressId, 'en', en)
      }
    }
    updates.push('scraped_status = 1')
    updates.push('last_scraped_at = @last_scraped_at')
    updates.push('updated_at = @updated_at')
    bind.last_scraped_at = scrapedAt
    bind.updated_at = scrapedAt
    if (updates.length) {
      db.prepare(`UPDATE actresses SET ${updates.join(', ')} WHERE id = @id`).run(bind)
    }

    if (shouldReplaceAliases) {
      replaceActressAliases(actressId, applicableAliases, actress.main_name)
    }
    if (selected.has('nameZh') || selected.has('nameEn') || shouldReplaceAliases) {
      synchronizeActressNameOwnership(actressId)
    }
    if (selected.has('gallery') && (galleryAssets.length > 0 || mode === 'replace')) {
      obsoleteGalleryLocalPaths = replaceActressGalleryAssetRows(actressId, galleryAssets)
    }
    beforeCommit?.()
  })
  txn()
  const createdPaths = adoptedAvatar
    ? Array.from(new Set([adoptedAvatar.displayPath, adoptedAvatar.sourcePath]))
    : []
  const obsoletePaths = [...obsoleteGalleryLocalPaths]

  if (selected.has('avatar') && adoptedAvatar) {
    if (actress.avatar_path && actress.avatar_path !== adoptedAvatar.displayPath) {
      obsoletePaths.push(actress.avatar_path)
    }
    if (
      actress.avatar_source_path &&
      actress.avatar_source_path !== adoptedAvatar.sourcePath
    ) {
      obsoletePaths.push(actress.avatar_source_path)
    }
  } else if (shouldClearAvatar) {
    if (actress.avatar_path) obsoletePaths.push(actress.avatar_path)
    if (actress.avatar_source_path) obsoletePaths.push(actress.avatar_source_path)
  }

  return {
    applied: true,
    warnings,
    avatarApplied,
    fileChanges: {
      createdPaths,
      obsoletePaths: Array.from(new Set(obsoletePaths))
    }
  }
}

function isValidActressAlias(name: string): boolean {
  if (name.length > 48) return false
  if (/出演|在線看|在線|missav|搜尋|搜索|watch|online|免费|高清|javdb/i.test(name)) return false
  if (/\d+\s*(部|个)\s*(影片|作品)/.test(name)) return false
  if (/\d+\s*movie\(s\)/i.test(name)) return false
  return true
}

function normalizeActressNameKey(name: string): string {
  return normalizeActressName(name)
}

function removeMergedActressRecord(id: number): void {
  const db = getDb()
  const actress = db
    .prepare('SELECT avatar_path, avatar_source_path FROM actresses WHERE id = ?')
    .get(id) as { avatar_path: string | null; avatar_source_path: string | null } | undefined
  if (!actress) throw new Error('演员不存在')
  db.prepare('DELETE FROM actresses WHERE id = ?').run(id)
  // Avatar files for the merged row are deleted by mergeActresses after adoption checks.
  void actress
}

function deleteActressGalleryAssetRows(actressId: number): Array<string | null> {
  const db = getDb()
  const rows = db
    .prepare('SELECT local_path FROM actress_gallery_assets WHERE actress_id = ?')
    .all(actressId) as { local_path: string | null }[]
  db.prepare('UPDATE actresses SET poster_path = NULL WHERE id = ?').run(actressId)
  db.prepare('DELETE FROM actress_gallery_assets WHERE actress_id = ?').run(actressId)
  return rows.map((row) => row.local_path)
}

function clearActressPosterForPaths(actressId: number, paths: Array<string | null>): void {
  const db = getDb()
  const clear = db.prepare(
    'UPDATE actresses SET poster_path = NULL WHERE id = ? AND poster_path = ?'
  )
  for (const path of paths) {
    if (path) clear.run(actressId, path)
  }
}

function nowIso(): string {
  return new Date().toISOString()
}


const ACTRESS_PICKER_PROJECTION = `a.id,
      substr(CAST(a.main_name AS BLOB), 1, 516) AS name_prefix,
      CASE WHEN length(CAST(a.avatar_path AS BLOB)) <= 4096 THEN a.avatar_path ELSE NULL END AS avatar_path`
interface ActressPickerRow { id: number; name_prefix: Buffer; avatar_path: string | null }
function actressPickerLabel(item: ActressPickerRow): ActressPickerItem {
  // 129 UTF-8 code points need at most516 bytes, including embedded NULs.
  const name = Array.from(item.name_prefix.toString('utf8'))
  return {
    id: item.id,
    main_name: name.length > 128 ? name.slice(0, 128).join('') + '…' : name.join(''),
    avatar_path: item.avatar_path != null && Buffer.byteLength(JSON.stringify(item.avatar_path)) <= 4096
      ? item.avatar_path : null
  }
}

/** Bounded labels for identity selection; retain owned-name search semantics. */
export function listActressPickerPage(query: ActressPickerQuery = {}): ActressPickerPage {
  return queryActressPickerPage(query, 'all')
}

/** Plugin test choices keep the previous female-only candidate scope. */
export function listActressTestTargetPage(query: ActressPickerQuery = {}): ActressPickerPage {
  return queryActressPickerPage(query, 'female')
}

export function getActressTestTargetName(id: number): string | null {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid actress test target ID')
  const row = getDb().prepare("SELECT main_name FROM actresses WHERE id = ? AND gender = 'female'")
    .get(id) as { main_name: string } | undefined
  return row?.main_name ?? null
}

function queryActressPickerPage(query: ActressPickerQuery, gender: ActressGenderFilter): ActressPickerPage {
  const { search, limit = 40, offset = 0 } = query
  if ((search !== undefined && (typeof search !== 'string' || search.length > 256)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid actress picker query')
  }
  const { sql: where, params } = buildActressListWhere(search, gender, 'all')
  const rows = getDb().prepare(`
    SELECT ${ACTRESS_PICKER_PROJECTION}
    FROM actresses a ${where}
    ORDER BY a.main_name ASC, a.id ASC
    LIMIT ? OFFSET ?
  `).all(...params, limit + 1, offset) as Array<{ id: number; name_prefix: Buffer; avatar_path: string | null }>
  const items = rows.slice(0, limit).map(actressPickerLabel)
  return { items, hasMore: rows.length > limit, offset }
}

/** Current identity for a pending ownership choice, without loading works or profile. */
export function getActressPickerIdentity(id: number): ActressPickerIdentity | null {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid actress picker identity')
  const row = getDb().prepare(`SELECT ${ACTRESS_PICKER_PROJECTION}, a.revision FROM actresses a WHERE a.id = ?`)
    .get(id) as (ActressPickerRow & { revision: number }) | undefined
  return row ? { ...actressPickerLabel(row), revision: row.revision } : null
}


/** Merge-compatible choices with visible-video counts restricted to the returned page. */
export function listActressMergeCandidates(query: ActressMergeCandidateQuery): ActressMergeCandidatePage {
  const { keepId, search, limit = 40, offset = 0 } = query
  if (!Number.isSafeInteger(keepId) || keepId < 1 ||
      (search !== undefined && (typeof search !== 'string' || search.length > 256)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid actress merge candidate query')
  }
  const db = getDb()
  return db.transaction(() => {
    const keep = db.prepare('SELECT gender FROM actresses WHERE id = ?').get(keepId) as { gender: ActressGender | null } | undefined
    if (!keep) throw new Error('保留演员不存在')
    const { sql: where, params } = buildActressListWhere(search, 'all', 'all')
    const rows = db.prepare(`SELECT ${ACTRESS_PICKER_PROJECTION}, a.gender
      FROM actresses a
      WHERE a.id != ?
        AND CASE WHEN a.gender = 'male' THEN 'male' ELSE 'female' END = ?
        ${where ? 'AND ' + where.slice(6) : ''}
      ORDER BY a.main_name ASC, a.id ASC
      LIMIT ? OFFSET ?`)
      .all(keepId, actressMergeGenderGroup(keep.gender), ...params, limit + 1, offset) as Array<ActressPickerRow & { gender: ActressGender | null }>
    const page = rows.slice(0, limit)
    const counts = page.length === 0 ? [] : db.prepare(`
      SELECT va.actress_id, COUNT(*) AS video_count
      FROM video_actress va
      WHERE va.actress_id IN (SELECT value FROM json_each(?))
        AND EXISTS (
          SELECT 1 FROM library_video_memberships membership
          JOIN media_libraries library ON library.id = membership.library_id
          WHERE membership.video_id = va.video_id AND membership.is_hidden = 0 AND library.status = 'active'
        )
      GROUP BY va.actress_id`).all(JSON.stringify(page.map(row => row.id))) as Array<{ actress_id: number; video_count: number }>
    const byId = new Map(counts.map(row => [row.actress_id, row.video_count]))
    return {
      items: page.map(row => ({ ...actressPickerLabel(row), gender: row.gender, video_count: byId.get(row.id) ?? 0 })),
      hasMore: rows.length > limit,
      offset
    }
  })()
}
