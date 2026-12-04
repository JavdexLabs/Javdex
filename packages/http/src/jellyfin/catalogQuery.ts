import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { readSnapshotRevision } from '@library/db/revisionReadCache'

export function makeJellyfinId(namespace: string, kind: string, ...ids: (number | string)[]): string {
  const bytes = createHash('sha256').update(JSON.stringify([namespace, kind, ...ids])).digest()
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.subarray(0, 16).toString('hex')
}

export type JellyfinSort = 'name' | 'added' | 'released' | 'rating' | 'runtime' | 'year'
export interface JellyfinPageQuery {
  parentId?: string
  offset: number
  limit: number
  search: string
  years: string[]
  sorts: { by: JellyfinSort; descending: boolean }[]
  includeMovies: boolean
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
  released: string | null
  added: string | null
  duration: number | null
  rating: number | null
}
export interface JellyfinPage {
  items: JellyfinMovie[]
  total: number
}
export type JellyfinLookup = JellyfinMembership | JellyfinView | null
export type JellyfinCatalogQuery =
  | { action: 'views'; namespace: string }
  | { action: 'page'; namespace: string; page: JellyfinPageQuery }
  | { action: 'lookup'; namespace: string; id: string }
export type JellyfinCatalogResult = JellyfinView[] | JellyfinPage | JellyfinLookup
export type JellyfinCatalogRead = (request: JellyfinCatalogQuery, signal?: AbortSignal) => Promise<JellyfinCatalogResult>

const visibleLocal = `FROM library_video_memberships m JOIN media_libraries l ON l.id = m.library_id
  JOIN videos v ON v.id = m.video_id
  WHERE m.is_hidden = 0 AND l.status = 'active' AND EXISTS (
    SELECT 1 FROM video_resources r
    WHERE r.library_id = m.library_id AND r.video_id = m.video_id AND r.kind = 'local'
  )`
const movieColumns = `m.library_id AS libraryId, m.video_id AS videoId, v.code,
  coalesce(nullif(v.title, ''), v.code) AS title, v.summary, v.original_title AS originalTitle,
  v.cover_path AS cover, v.release_date AS released, m.added_at AS added, v.duration_seconds AS duration, v.rating`
const releaseYear = 'substr(v.release_date, 1, 4)'
const sortColumn: Record<JellyfinSort, string> = {
  name: 'coalesce(nullif(v.title, \'\'), v.code) COLLATE NOCASE',
  added: 'm.added_at',
  released: 'v.release_date',
  rating: 'v.rating',
  runtime: 'v.duration_seconds',
  year: releaseYear
}

export function readJellyfinMovie(db: Database.Database, membership: JellyfinMembership): JellyfinMovie | undefined {
  return db.prepare(`SELECT ${movieColumns} ${visibleLocal} AND m.library_id = ? AND m.video_id = ?`)
    .get(membership.libraryId, membership.videoId) as JellyfinMovie | undefined
}
export function readJellyfinSource(db: Database.Database, membership: JellyfinMembership) {
  return db.prepare(`SELECT id, duration_seconds AS duration FROM video_resources
    WHERE library_id = ? AND video_id = ? AND kind = 'local' ORDER BY is_primary DESC, id LIMIT 1`)
    .get(membership.libraryId, membership.videoId) as { id: number; duration: number | null } | undefined
}

export class JellyfinCatalogQueryReader {
  private index?: { revision: string; namespace: string; rows: Map<string, JellyfinMembership> }
  constructor(private readonly db: Database.Database) {}

  read(request: JellyfinCatalogQuery): JellyfinCatalogResult {
    return this.db.transaction(() => {
      const libraries = this.db.prepare("SELECT id, name FROM media_libraries WHERE status = 'active' ORDER BY position, id")
        .all() as { id: number; name: string }[]
      const views = libraries.map(row => ({ id: makeJellyfinId(request.namespace, 'library', row.id), name: row.name }))
      if (request.action === 'views') return views
      if (request.action === 'lookup') {
        const view = views.find(row => row.id === request.id)
        if (view) return view
        const revision = readSnapshotRevision(this.db)
        if (this.index?.revision !== revision || this.index.namespace !== request.namespace) {
          const rows = new Map<string, JellyfinMembership>()
          const entries = this.db.prepare(`SELECT m.library_id AS libraryId, m.video_id AS videoId ${visibleLocal}`)
          for (const entry of entries.iterate() as Iterable<JellyfinMembership>) {
            rows.set(makeJellyfinId(request.namespace, 'movie', entry.libraryId, entry.videoId), entry)
          }
          this.index = { revision, namespace: request.namespace, rows }
        }
        return this.index.rows.get(request.id) ?? null
      }

      const { page } = request
      if (!page.includeMovies) return { items: [], total: 0 }
      const parent = page.parentId ? views.findIndex(row => row.id === page.parentId) : -1
      if (page.parentId && parent < 0) return { items: [], total: 0 }
      const params: (string | number)[] = []
      let from = visibleLocal
      if (parent >= 0) {
        from += ' AND m.library_id = ?'
        params.push(libraries[parent].id)
      }
      if (page.years.length) {
        from += ` AND ${releaseYear} IN (${page.years.map(() => '?').join(', ')})`
        params.push(...page.years)
      }
      if (page.search) {
        from += ` AND (v.code LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\' OR v.original_title LIKE ? ESCAPE '\\')`
        const match = `%${page.search.replace(/[\\%_]/g, '\\$&')}%`
        params.push(match, match, match)
      }
      const { count: total } = this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(...params) as { count: number }
      const order = [...page.sorts.map(({ by, descending }) => `${sortColumn[by]} ${descending ? 'DESC' : 'ASC'}`),
        'm.library_id ASC', 'm.video_id ASC'].join(', ')
      const items = this.db.prepare(`SELECT ${movieColumns} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
        .all(...params, page.limit, page.offset) as JellyfinMovie[]
      return { items, total }
    })()
  }
}
