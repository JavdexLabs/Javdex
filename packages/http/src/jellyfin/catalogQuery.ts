import { createHash } from 'node:crypto'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { readSnapshotRevision } from '@library/db/revisionReadCache'
import { DEFAULT_EXTERNAL_RATING_SQL } from '@library/db/externalRatingSql'
import type { JellyfinImageType } from './routes'

export function makeJellyfinId(namespace: string, kind: string, ...ids: (number | string)[]): string {
  const bytes = createHash('sha256').update(JSON.stringify([namespace, kind, ...ids])).digest()
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.subarray(0, 16).toString('hex')
}

export type JellyfinSort = 'name' | 'added' | 'released' | 'rating' | 'runtime' | 'year' | 'random' | 'studio'
export interface JellyfinPageQuery {
  parentId?: string
  offset: number
  limit: number
  search: string
  years: string[]
  ids: string[]
  excludeIds: string[]
  minCommunityRating?: number
  tags: string[]
  studios: string[]
  studioIds: string[]
  person?: string
  personIds: string[]
  personTypes: string[]
  imageTypes: string[]
  minPremiereDate?: string
  maxPremiereDate?: string
  hasOverview?: boolean
  nameStartsWith?: string
  nameStartsWithOrGreater?: string
  nameLessThan?: string
  relatedTo?: number
  sorts: { by: JellyfinSort; descending: boolean }[]
  randomSeed: number
  includeMovies: boolean
  includeSources: boolean
  includeTotal: boolean
  includeArtwork: boolean
  metadata: string[]
}
export interface JellyfinView {
  id: string
  name: string
}
export interface JellyfinMembership {
  libraryId: number
  videoId: number
}
export interface JellyfinMovie extends JellyfinMembership {
  code: string
  title: string
  summary: string | null
  originalTitle: string | null
  cover: string | null
  backdrop: string | null
  released: string | null
  added: string | null
  duration: number | null
  rating: number | null
  images?: JellyfinImage[]
  tags?: string[]
  studios?: JellyfinName[]
  people?: (JellyfinName & { type: 'Actor' | 'Director' })[]
  source?: { id: number; extension: string; duration: number | null; size: number | null; strm?: boolean }
}
export interface JellyfinName { id: string; name: string; avatar?: string }
export type JellyfinNamedKind = 'persons' | 'studios'
export interface JellyfinNamedItem extends JellyfinName { kind: 'Person' | 'Studio'; overview?: string }
export interface JellyfinPersonAvatar { actorId: number; videoId: number; asset: string }
export interface JellyfinImage {
  type: JellyfinImageType
  index: number
  key: string
  asset: string
  width?: number
  height?: number
}
export interface JellyfinFacets { tags: string[]; years: number[] }
export interface JellyfinNamesPage { items: JellyfinName[]; total: number }
export interface JellyfinPage {
  items: JellyfinMovie[]
  total: number
}
export type JellyfinLookup = JellyfinMembership | JellyfinView | null
export type JellyfinCatalogQuery =
  | { action: 'views'; namespace: string }
  | { action: 'page'; namespace: string; page: JellyfinPageQuery }
  | { action: 'facets'; namespace: string; page: JellyfinPageQuery }
  | { action: 'names'; namespace: string; page: JellyfinPageQuery; kind: JellyfinNamedKind; excludePersonTypes: string[] }
  | { action: 'namedItem'; namespace: string; selector: { id: string } | { name: string; kind: JellyfinNamedKind } }
  | { action: 'personAvatar'; namespace: string; person: { id: string } | { name: string } }
  | { action: 'lookup'; namespace: string; id: string }
export type JellyfinCatalogResult = JellyfinView[] | JellyfinPage | JellyfinLookup | JellyfinFacets | JellyfinNamesPage | JellyfinPersonAvatar | JellyfinNamedItem
export type JellyfinCatalogRead = (request: JellyfinCatalogQuery, signal?: AbortSignal) => Promise<JellyfinCatalogResult>

const membershipTables = `FROM library_video_memberships m JOIN media_libraries l ON l.id = m.library_id
  JOIN videos v ON v.id = m.video_id`
const playableResource = "is_primary = 1 AND is_missing = 0 AND COALESCE(part_number,1) = 1 AND root_id IS NOT NULL AND (kind = 'local' OR (kind IN ('direct', 'web') AND strm_source_path IS NOT NULL))"
const visibleConditions = `WHERE m.is_hidden = 0 AND l.status = 'active' AND EXISTS (
    SELECT 1 FROM video_resources r
    WHERE r.library_id = m.library_id AND r.video_id = m.video_id AND ${playableResource}
  )`
const visibleLocal = `${membershipTables} ${visibleConditions}`
const sampleCondition = "a.video_id = v.id AND a.type = 'sample' AND a.local_path IS NOT NULL AND trim(a.local_path) != ''"
const personRows = `SELECT a.id, a.main_name AS name, 'Actor' AS type, va.video_id AS videoId,
    nullif(trim(a.avatar_path), '') AS avatar, a.profile_summary AS overview
  FROM video_actress va JOIN actresses a ON a.id = va.actress_id
  UNION ALL SELECT d.id, d.main_name, 'Director', v.id, NULL, d.summary FROM videos v JOIN directors d ON d.id = v.director_id`
// Current scores are out of five. Older imports can already use a ten-point scale.
const communityRating = `(SELECT CASE WHEN score BETWEEN 0 AND 5 THEN score * 2
  WHEN score > 5 AND score <= 10 THEN score END FROM (SELECT ${DEFAULT_EXTERNAL_RATING_SQL} AS score))`
const movieColumns = `m.library_id AS libraryId, m.video_id AS videoId, v.code,
  coalesce(nullif(v.title, ''), v.code) AS title, v.summary, v.original_title AS originalTitle,
  v.cover_path AS cover, nullif(trim(v.poster_path), '') AS backdrop, v.release_date AS released,
  m.added_at AS added, v.duration_seconds AS duration, ${communityRating} AS rating`
const releaseYear = 'substr(v.release_date, 1, 4)'
const movieTitle = "coalesce(nullif(v.title, ''), v.code) COLLATE NOCASE"
const sortColumn: Record<JellyfinSort, string> = {
  name: movieTitle,
  added: 'm.added_at',
  released: 'v.release_date',
  rating: communityRating,
  runtime: 'v.duration_seconds',
  year: releaseYear,
  studio: '(SELECT main_name FROM organizations WHERE id = coalesce(v.maker_organization_id, v.publisher_organization_id)) COLLATE NOCASE',
  random: 'jellyfin_random_order(m.library_id, m.video_id, ?)'
}
const relatedScore = `(CASE WHEN v.series_id = related.series_id THEN 4 ELSE 0 END + 2 * EXISTS (
  SELECT 1 FROM video_tag a JOIN video_tag b ON b.tag_id = a.tag_id WHERE a.video_id = v.id AND b.video_id = related.id
) + EXISTS (
  SELECT 1 FROM video_actress a JOIN video_actress b ON b.actress_id = a.actress_id WHERE a.video_id = v.id AND b.video_id = related.id
))`
const placeholders = (values: readonly unknown[]): string => values.map(() => '?').join(', ')
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&')

function namedRows(from: string, kind?: JellyfinNamedKind): string {
  const studios = `SELECT o.id, o.main_name AS name, 'studio' AS type, NULL AS avatar, o.summary AS overview
    FROM selected s JOIN organizations o ON o.id IN (s.maker_organization_id, s.publisher_organization_id)`
  const persons = `SELECT p.id, p.name, p.type, p.avatar, p.overview FROM (${personRows}) p JOIN selected s ON s.id = p.videoId`
  const rows = kind === 'studios' ? studios : kind === 'persons' ? persons : `${studios} UNION ALL ${persons}`
  return `WITH selected AS (SELECT DISTINCT v.id, v.maker_organization_id, v.publisher_organization_id ${from}),
    names AS (SELECT DISTINCT id, name, type, avatar, overview FROM (${rows}))`
}

export function readJellyfinImages(db: Database.Database, movie: JellyfinMovie, includeArtwork = true): JellyfinImage[] {
  const images: JellyfinImage[] = movie.cover
    ? [{ type: 'primary', index: 0, key: 'cover-poster', asset: movie.cover }] : []
  if (!includeArtwork) return images
  type Sample = { id: number; asset: string; width: number | null; height: number | null }
  const sampleRows = `SELECT a.id, a.local_path AS asset, a.width, a.height FROM video_assets a
    WHERE a.video_id = ? AND a.type = 'sample' AND a.local_path IS NOT NULL AND trim(a.local_path) != ''`
  const rows = db.prepare(`${sampleRows} ORDER BY a.position, a.id LIMIT 100`).all(movie.videoId) as Sample[]
  const artwork = (row: Sample, type: JellyfinImageType, index: number): JellyfinImage => ({
    type, index, key: String(row.id), asset: row.asset, width: row.width ?? undefined, height: row.height ?? undefined
  })
  let selected = rows.find(row => row.asset === movie.backdrop)
  if (!selected && movie.backdrop) {
    selected = db.prepare(`${sampleRows} AND a.local_path = ? ORDER BY a.position, a.id LIMIT 1`)
      .get(movie.videoId, movie.backdrop) as Sample | undefined
  }
  const backdrop = selected ?? rows[0]
  if (backdrop) images.push(artwork(backdrop, 'backdrop', 0))
  const samples = rows.map((row, index) => artwork(row, 'screenshot', index))
  return images.concat(samples)
}

export function readJellyfinMetadata(db: Database.Database, namespace: string, movie: JellyfinMovie, fields: readonly string[]): void {
  if (fields.includes('tags')) {
    movie.tags = (db.prepare(`SELECT t.name FROM tags t JOIN video_tag vt ON vt.tag_id = t.id
      WHERE vt.video_id = ? ORDER BY t.name COLLATE NOCASE, t.id`).all(movie.videoId) as { name: string }[]).map(({ name }) => name)
  }
  if (fields.includes('studios')) {
    const studios = db.prepare(`SELECT o.id, o.main_name AS name FROM videos v JOIN organizations o
      ON o.id IN (v.maker_organization_id, v.publisher_organization_id) WHERE v.id = ?
      ORDER BY o.id = v.maker_organization_id DESC, o.id`).all(movie.videoId) as { id: number; name: string }[]
    movie.studios = studios.map(({ id, name }) => ({ id: makeJellyfinId(namespace, 'studio', id), name }))
  }
  if (fields.includes('people')) {
    const people = db.prepare(`SELECT id, name, type, avatar FROM (${personRows}) WHERE videoId = ?
      ORDER BY type, name COLLATE NOCASE, id`).all(movie.videoId) as { id: number; name: string; type: 'Actor' | 'Director'; avatar: string | null }[]
    movie.people = people.map(({ id, name, type, avatar }) => ({ id: makeJellyfinId(namespace, type, id), name, type, avatar: avatar ?? undefined }))
  }
}

export function readJellyfinMovie(db: Database.Database, membership: JellyfinMembership): JellyfinMovie | undefined {
  return db.prepare(`SELECT ${movieColumns} ${visibleLocal} AND m.library_id = ? AND m.video_id = ?`)
    .get(membership.libraryId, membership.videoId) as JellyfinMovie | undefined
}
function prepareJellyfinSource(db: Database.Database) {
  return db.prepare<[number, number], { id: number; duration: number | null; size: number | null; locator: string; strm: 0 | 1 }>(
    `SELECT id, duration_seconds AS duration, size_bytes AS size, locator, kind <> 'local' AS strm FROM video_resources
    WHERE library_id = ? AND video_id = ? AND ${playableResource} ORDER BY strm, is_primary DESC, id LIMIT 1`)
}
export function readJellyfinSource(db: Database.Database, membership: JellyfinMembership) {
  return prepareJellyfinSource(db).get(membership.libraryId, membership.videoId)
}

export function jellyfinSourceExtension(source: { locator: string; strm: number }): string {
  if (!source.strm) return path.extname(source.locator).slice(1).toLowerCase()
  try {
    const extension = path.extname(new URL(source.locator).pathname).slice(1).toLowerCase()
    if (/^(mp4|mkv|avi|wmv|mov|ts|m2ts|m4v|flv|webm)$/.test(extension)) return extension
  } catch { /* Invalid targets are rejected when opening the source. */ }
  return 'mp4'
}

export class JellyfinCatalogQueryReader {
  private index?: { revision: string; namespace: string; rows: Map<string, JellyfinMembership> }
  constructor(private readonly db: Database.Database) {
    db.function('jellyfin_entity_id', { deterministic: true }, (namespace: string, kind: string, id: number) =>
      makeJellyfinId(namespace, kind, id))
    db.function('jellyfin_random_order', { deterministic: true }, (libraryId: number, videoId: number, seed: number) => {
      // Mix the membership ID with the player session seed to keep pagination stable.
      let hash = Math.imul(libraryId, 0x9e3779b1) ^ videoId ^ seed
      hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
      hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
      return (hash ^ (hash >>> 16)) >>> 0
    })
  }

  private membershipIndex(namespace: string): Map<string, JellyfinMembership> {
    const revision = readSnapshotRevision(this.db)
    if (this.index?.revision !== revision || this.index.namespace !== namespace) {
      const rows = new Map<string, JellyfinMembership>()
      const entries = this.db.prepare(`SELECT m.library_id AS libraryId, m.video_id AS videoId ${visibleLocal}`)
      for (const entry of entries.iterate() as Iterable<JellyfinMembership>) {
        rows.set(makeJellyfinId(namespace, 'movie', entry.libraryId, entry.videoId), entry)
      }
      this.index = { revision, namespace, rows }
    }
    return this.index.rows
  }

  private readFacets(from: string, params: (string | number)[]): JellyfinFacets {
    const yearRows = this.db.prepare(`SELECT DISTINCT ${releaseYear} AS year ${from} ORDER BY year`).all(...params) as { year: string | null }[]
    const tags = this.db.prepare(`WITH selected AS (SELECT DISTINCT v.id ${from})
      SELECT DISTINCT t.name FROM selected s JOIN video_tag vt ON vt.video_id = s.id JOIN tags t ON t.id = vt.tag_id
      ORDER BY t.name COLLATE NOCASE, t.name`).all(...params) as { name: string }[]
    return { tags: tags.map(({ name }) => name), years: yearRows.flatMap(({ year }) => year && /^\d{4}$/.test(year) && Number(year) ? [Number(year)] : []) }
  }

  private readNames(request: Extract<JellyfinCatalogQuery, { action: 'names' }>, from: string, parameters: (string | number)[]): JellyfinNamesPage {
    const withMovies = namedRows(from, request.kind)
    let where = 'FROM names WHERE 1 = 1'
    const params = [...parameters]
    if (request.kind === 'persons') {
      if (request.page.personTypes.length) {
        where += ` AND lower(type) IN (${placeholders(request.page.personTypes)})`
        params.push(...request.page.personTypes)
      }
      if (request.excludePersonTypes.length) {
        where += ` AND lower(type) NOT IN (${placeholders(request.excludePersonTypes)})`
        params.push(...request.excludePersonTypes)
      }
    }
    if (request.page.search) {
      where += " AND name LIKE ? ESCAPE '\\'"
      params.push(`%${escapeLike(request.page.search)}%`)
    }
    const { nameStartsWith, nameStartsWithOrGreater, nameLessThan } = request.page
    if (nameStartsWith) {
      where += " AND name LIKE ? ESCAPE '\\'"
      params.push(`${escapeLike(nameStartsWith)}%`)
    }
    if (nameStartsWithOrGreater) { where += ' AND name COLLATE NOCASE >= ?'; params.push(nameStartsWithOrGreater) }
    if (nameLessThan) { where += ' AND name COLLATE NOCASE < ?'; params.push(nameLessThan) }
    const order = request.page.sorts[0]?.descending ? 'DESC' : 'ASC'
    const items = this.db.prepare(`${withMovies} SELECT id, name, type, avatar ${where}
      ORDER BY name COLLATE NOCASE ${order}, type, id LIMIT ? OFFSET ?`)
      .all(...params, request.page.limit, request.page.offset) as { id: number; name: string; type: string; avatar: string | null }[]
    const total = request.page.includeTotal
      ? (this.db.prepare(`${withMovies} SELECT count(*) AS count ${where}`).get(...params) as { count: number }).count : items.length
    return { total, items: items.map(({ id, name, type, avatar }) => ({ id: makeJellyfinId(request.namespace, type, id), name, avatar: avatar ?? undefined })) }
  }

  private readNamedItem({ namespace, selector }: Extract<JellyfinCatalogQuery, { action: 'namedItem' }>): JellyfinNamedItem | null {
    const byId = 'id' in selector
    const prefix = namedRows(visibleLocal, byId ? undefined : selector.kind)
    const where = byId ? 'jellyfin_entity_id(?, type, id) = ?' : 'name = ? COLLATE NOCASE'
    const row = this.db.prepare(`${prefix} SELECT id, name, type, avatar, overview FROM names WHERE ${where} ORDER BY type, id LIMIT 1`)
      .get(...(byId ? [namespace, selector.id] : [selector.name])) as
      { id: number; name: string; type: string; avatar: string | null; overview: string | null } | undefined
    return row ? { id: makeJellyfinId(namespace, row.type, row.id), name: row.name,
      kind: row.type === 'studio' ? 'Studio' : 'Person', avatar: row.avatar ?? undefined, overview: row.overview ?? undefined } : null
  }

  private readPersonAvatar(request: Extract<JellyfinCatalogQuery, { action: 'personAvatar' }>): JellyfinPersonAvatar | null {
    const { person, namespace } = request
    const byId = 'id' in person
    const selector = byId ? "jellyfin_entity_id(?, 'Actor', a.id) = ?" : 'a.main_name = ? COLLATE NOCASE'
    const params = byId ? [namespace, person.id] : [person.name]
    const row = this.db.prepare(`SELECT a.id AS actorId, v.id AS videoId, trim(a.avatar_path) AS asset
      ${membershipTables} JOIN video_actress va ON va.video_id = v.id JOIN actresses a ON a.id = va.actress_id
      ${visibleConditions} AND trim(a.avatar_path) != '' AND ${selector} ORDER BY a.id, v.id LIMIT 1`).get(...params)
    return (row as JellyfinPersonAvatar | undefined) ?? null
  }

  read(request: JellyfinCatalogQuery): JellyfinCatalogResult {
    return this.db.transaction(() => {
      if (request.action === 'personAvatar') return this.readPersonAvatar(request)
      if (request.action === 'namedItem') return this.readNamedItem(request)
      const libraries = this.db.prepare("SELECT id, name FROM media_libraries WHERE status = 'active' ORDER BY position, id")
        .all() as { id: number; name: string }[]
      const views = libraries.map(row => ({ id: makeJellyfinId(request.namespace, 'library', row.id), name: row.name }))
      if (request.action === 'views') return views
      if (request.action === 'lookup') {
        return views.find(row => row.id === request.id) ?? this.membershipIndex(request.namespace).get(request.id) ?? null
      }

      const { page } = request
      const empty = request.action === 'facets' ? { years: [], tags: [] } : { items: [], total: 0 }
      if (!page.includeMovies) return empty
      const parent = page.parentId ? views.findIndex(row => row.id === page.parentId) : -1
      if (page.parentId && parent < 0) return empty
      const params: (string | number)[] = []
      let from = visibleLocal
      if (page.relatedTo !== undefined) {
        from = `${membershipTables} JOIN videos related ON related.id = ? ${visibleConditions}
          AND v.id != related.id AND ${relatedScore} > 0`
        params.push(page.relatedTo)
      }
      if (parent >= 0) {
        from += ' AND m.library_id = ?'
        params.push(libraries[parent].id)
      }
      if (page.years.length) {
        from += ` AND ${releaseYear} IN (${placeholders(page.years)})`
        params.push(...page.years)
      }
      if (page.minCommunityRating !== undefined) {
        from += ` AND ${communityRating} >= ?`
        params.push(page.minCommunityRating)
      }
      for (const { ids, exclude } of [{ ids: page.ids, exclude: false }, { ids: page.excludeIds, exclude: true }]) {
        if (!ids.length) continue
        const index = this.membershipIndex(request.namespace)
        const members = [...new Set(ids)].map(id => index.get(id)).filter(member => member !== undefined)
        if (!members.length) {
          if (exclude) continue
          return empty
        }
        from += ` AND (m.library_id, m.video_id) ${exclude ? 'NOT IN' : 'IN'} (VALUES ${members.map(() => '(?, ?)').join(', ')})`
        for (const { libraryId, videoId } of members) params.push(libraryId, videoId)
      }
      if (request.action !== 'names') {
        if (page.search) {
          from += ` AND (v.code LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\' OR v.original_title LIKE ? ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM (${personRows}) p WHERE p.videoId = v.id AND p.name LIKE ? ESCAPE '\\'))`
          const match = `%${escapeLike(page.search)}%`
          params.push(match, match, match, match)
        }
        if (page.nameStartsWith) { from += ` AND ${movieTitle} LIKE ? ESCAPE '\\'`; params.push(`${escapeLike(page.nameStartsWith)}%`) }
        if (page.nameStartsWithOrGreater) { from += ` AND ${movieTitle} >= ?`; params.push(page.nameStartsWithOrGreater) }
        if (page.nameLessThan) { from += ` AND ${movieTitle} < ?`; params.push(page.nameLessThan) }
      }
      if (page.tags.length) {
        from += ` AND EXISTS (SELECT 1 FROM video_tag vt JOIN tags t ON t.id = vt.tag_id
          WHERE vt.video_id = v.id AND t.name COLLATE NOCASE IN (${placeholders(page.tags)}))`
        params.push(...page.tags)
      }
      if (page.studios.length || page.studioIds.length) {
        let studios = ' AND EXISTS (SELECT 1 FROM organizations o WHERE o.id IN (v.maker_organization_id, v.publisher_organization_id)'
        if (page.studios.length) {
          studios += ` AND o.main_name COLLATE NOCASE IN (${placeholders(page.studios)})`
          params.push(...page.studios)
        }
        if (page.studioIds.length) {
          studios += ` AND jellyfin_entity_id(?, 'studio', o.id) IN (${placeholders(page.studioIds)})`
          params.push(request.namespace, ...page.studioIds)
        }
        from += `${studios})`
      }
      if (page.person || page.personIds.length || (request.action !== 'names' && page.personTypes.length)) {
        let person = ` AND EXISTS (SELECT 1 FROM (${personRows}) p WHERE p.videoId = v.id`
        if (page.person) { person += ' AND p.name COLLATE NOCASE = ?'; params.push(page.person) }
        if (page.personIds.length) {
          person += ` AND jellyfin_entity_id(?, p.type, p.id) IN (${placeholders(page.personIds)})`
          params.push(request.namespace, ...page.personIds)
        }
        if (page.personTypes.length) {
          person += ` AND lower(p.type) IN (${placeholders(page.personTypes)})`
          params.push(...page.personTypes)
        }
        from += `${person})`
      }
      if (page.minPremiereDate) { from += ' AND date(v.release_date) >= ?'; params.push(page.minPremiereDate) }
      if (page.maxPremiereDate) { from += ' AND date(v.release_date) <= ?'; params.push(page.maxPremiereDate) }
      if (page.hasOverview !== undefined) {
        from += ` AND (coalesce(trim(v.summary), '') != '') = ?`
        params.push(Number(page.hasOverview))
      }
      if (page.imageTypes.length) {
        const types: string[] = []
        if (page.imageTypes.includes('primary')) types.push("coalesce(trim(v.cover_path), '') != ''")
        if (page.imageTypes.includes('backdrop') || page.imageTypes.includes('screenshot')) {
          types.push(`EXISTS (SELECT 1 FROM video_assets a WHERE ${sampleCondition})`)
        }
        if (!types.length) return empty
        from += ` AND (${types.join(' OR ')})`
      }
      if (request.action === 'facets') return this.readFacets(from, params)
      if (request.action === 'names') return this.readNames(request, from, params)
      const total = page.includeTotal
        ? (this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(...params) as { count: number }).count : undefined
      const sortParams: number[] = []
      const order = page.sorts.map(({ by, descending }) => {
        if (by === 'random') sortParams.push(page.randomSeed)
        return `${sortColumn[by]} ${descending ? 'DESC' : 'ASC'}`
      })
      if (page.relatedTo !== undefined) order.unshift(`${relatedScore} DESC`)
      order.push('m.library_id ASC', 'm.video_id ASC')
      const items = this.db.prepare(`SELECT ${movieColumns} ${from} ORDER BY ${order.join(', ')} LIMIT ? OFFSET ?`)
        .all(...params, ...sortParams, page.limit, page.offset) as JellyfinMovie[]
      if (page.includeSources && items.length) {
        const sources = prepareJellyfinSource(this.db)
        for (const item of items) {
          const source = sources.get(item.libraryId, item.videoId)
          if (!source) continue
          const extension = jellyfinSourceExtension(source)
          if (/^[a-z0-9]{2,8}$/.test(extension)) {
            item.source = { id: source.id, extension, duration: source.duration, size: source.size, ...(source.strm ? { strm: true } : {}) }
          }
        }
      }
      for (const item of items) {
        if (page.includeArtwork) item.images = readJellyfinImages(this.db, item)
        readJellyfinMetadata(this.db, request.namespace, item, page.metadata)
      }
      return { items, total: total ?? items.length }
    })()
  }
}
