import { parseNoteVideoPath } from './noteRoutes'
import { LIST_PARAM } from './listQueryParams'
import { matchPath } from 'react-router-dom'
import { ROUTE_PATH } from './routePaths'
import { parseHomeVideoPath } from './homeRoutes'
import { mediaLibraryPath, parseMediaLibraryRoute } from './mediaLibraryRoutes'
import { parseSearchVideoPath } from './searchRoutes'
import { GLOBAL_SEARCH_LIBRARY_PARAM } from './globalSearchState'

const listSearchByRoot = new Map<string, string>()

/** Tracks the last observed list root so we only persist search when leaving it. */
let prevRoot: string | null = null
let prevSearch = ''

const LIBRARY_SEARCH_KEYS = [
    LIST_PARAM.q,
    LIST_PARAM.sort,
    LIST_PARAM.dir,
    LIST_PARAM.tags,
    LIST_PARAM.prefix,
    LIST_PARAM.status,
    LIST_PARAM.year,
    LIST_PARAM.resources,
    LIST_PARAM.censorship,
    LIST_PARAM.edition,
    LIST_PARAM.playback,
    LIST_PARAM.pending,
    LIST_PARAM.notes
] as const

const SEARCH_KEYS_BY_ROOT: Record<string, readonly string[]> = {
  '/': [],
  '/notes': [LIST_PARAM.q, LIST_PARAM.noteKind, LIST_PARAM.noteOffset, LIST_PARAM.noteFavorite, LIST_PARAM.tags,
    LIST_PARAM.noteLibraries, LIST_PARAM.status, LIST_PARAM.sort, LIST_PARAM.noteView, LIST_PARAM.noteSize, LIST_PARAM.dir, LIST_PARAM.noteHidden, LIST_PARAM.noteVideo,
    LIST_PARAM.noteFrom, LIST_PARAM.noteUntil, LIST_PARAM.noteText, LIST_PARAM.noteShots, LIST_PARAM.noteMin, LIST_PARAM.noteMax, LIST_PARAM.noteSection],
  '/search': [LIST_PARAM.q, GLOBAL_SEARCH_LIBRARY_PARAM, LIST_PARAM.searchCategory, LIST_PARAM.noteOffset,
    LIST_PARAM.noteKind, LIST_PARAM.noteFavorite, LIST_PARAM.tags, LIST_PARAM.noteHidden, LIST_PARAM.noteVideo,
    LIST_PARAM.noteFrom, LIST_PARAM.noteUntil, LIST_PARAM.noteText, LIST_PARAM.noteShots, LIST_PARAM.noteMin, LIST_PARAM.noteMax],
  '/actresses': [
    LIST_PARAM.q,
    LIST_PARAM.gender,
    LIST_PARAM.status,
    LIST_PARAM.avatar,
    LIST_PARAM.sort,
    LIST_PARAM.dir
  ],
  '/playlists': [LIST_PARAM.q],
  '/tasks': ['tab', 'status'],
  '/pending': [LIST_PARAM.pendingType, LIST_PARAM.pendingItem, LIST_PARAM.pendingVideoId]
}

function facetRoot(pathname: string): string | null {
  const match = matchPath({ path: ROUTE_PATH.facetTree, end: false }, pathname)
  const type = match?.params.type
  return type && ['director', 'maker', 'publisher', 'series'].includes(type)
    ? `/facet/${type}`
    : null
}

export function primaryListRoot(pathname: string): string | null {
  if (pathname === ROUTE_PATH.tasks || matchPath({ path: ROUTE_PATH.scanTaskVideoStack, end: false }, pathname)) {
    return ROUTE_PATH.tasks
  }
  if (pathname === ROUTE_PATH.home || parseHomeVideoPath(pathname)) return ROUTE_PATH.home
  if (pathname === ROUTE_PATH.notes || parseNoteVideoPath(pathname)) return ROUTE_PATH.notes
  if (pathname === ROUTE_PATH.search || parseSearchVideoPath(pathname)) return ROUTE_PATH.search
  const mediaLibrary = parseMediaLibraryRoute(pathname)
  if (mediaLibrary) return mediaLibraryPath(mediaLibrary.libraryId)
  if (matchPath({ path: ROUTE_PATH.libraryDetailOpen, end: false }, pathname)) {
    return ROUTE_PATH.home
  }
  if (matchPath({ path: ROUTE_PATH.actressTree, end: false }, pathname)) {
    return ROUTE_PATH.actresses
  }
  if (matchPath({ path: ROUTE_PATH.playlistTree, end: false }, pathname)) {
    return ROUTE_PATH.playlists
  }
  if (matchPath({ path: ROUTE_PATH.pendingTree, end: false }, pathname)) {
    return ROUTE_PATH.pending
  }
  return facetRoot(pathname)
}

function scopedSearch(root: string, search: string): string {
  const allowedKeys = root.startsWith('/facet/')
    ? /^\/facet\/(maker|publisher|director|series)$/.test(root)
      ? [LIST_PARAM.q, LIST_PARAM.sort, LIST_PARAM.dir]
      : [LIST_PARAM.q]
    : /^\/libraries\/[1-9]\d*$/.test(root)
      ? LIBRARY_SEARCH_KEYS
      : SEARCH_KEYS_BY_ROOT[root]
  if (!allowedKeys) return ''
  const source = new URLSearchParams(search)
  const next = new URLSearchParams()
  for (const key of allowedKeys) {
    const value = source.get(key)
    if (value != null && value !== '') next.set(key, value)
  }
  if (/^\/facet\/(maker|publisher|director|series)$/.test(root)) {
    const sort = next.get(LIST_PARAM.sort)
    const dir = next.get(LIST_PARAM.dir)
    if (sort !== 'video_count' && sort !== 'updated_at') {
      next.delete(LIST_PARAM.sort)
      next.delete(LIST_PARAM.dir)
    } else if (dir !== 'asc' && dir !== 'desc') {
      next.delete(LIST_PARAM.dir)
    }
  }
  const value = next.toString()
  return value ? `?${value}` : ''
}

function resolveRoot(pathnameOrRoot: string): string | null {
  return (
    primaryListRoot(pathnameOrRoot) ??
    (SEARCH_KEYS_BY_ROOT[pathnameOrRoot] || /^\/libraries\/[1-9]\d*$/.test(pathnameOrRoot)
      ? pathnameOrRoot
      : null)
  )
}

/** Persist scoped search for a list root (tests and explicit writes). */
export function rememberPrimaryListLocation(pathnameOrRoot: string, search: string): void {
  const root = resolveRoot(pathnameOrRoot)
  if (!root) return
  listSearchByRoot.set(root, scopedSearch(root, search))
}

/**
 * Call on every location change. Writes the previous list root's search only when
 * leaving that root (including leaving into settings where root is null).
 */
export function syncPrimaryNavigationMemory(pathname: string, search: string): void {
  const root = primaryListRoot(pathname)
  if (prevRoot != null && root !== prevRoot) {
    listSearchByRoot.set(prevRoot, scopedSearch(prevRoot, prevSearch))
  }
  prevRoot = root
  prevSearch = search
}

export function primaryNavigationTarget(to: string): { pathname: string; search?: string } {
  const search = listSearchByRoot.get(to)
  return search ? { pathname: to, search } : { pathname: to }
}

/**
 * Resolve sidebar primary-nav click destination.
 * - Same list root, already on root → null (no-op; caller may still clear scroll)
 * - Same list root, in detail stack → list root + current search
 * - Cross list root → remembered search for the destination
 */
export function resolvePrimaryNavTarget(
  itemTo: string,
  pathname: string,
  search: string
): { pathname: string; search?: string } | null {
  const activeRoot = primaryListRoot(pathname)
  if (activeRoot === itemTo) {
    if (pathname === itemTo) return null
    const scoped = scopedSearch(itemTo, search)
    return scoped ? { pathname: itemTo, search: scoped } : { pathname: itemTo }
  }
  return primaryNavigationTarget(itemTo)
}

/** Href for a sidebar item: current search when active, else remembered target. */
export function primaryNavLinkTo(
  itemTo: string,
  pathname: string,
  search: string
): { pathname: string; search?: string } {
  const activeRoot = primaryListRoot(pathname)
  if (activeRoot === itemTo) {
    const scoped = scopedSearch(itemTo, search)
    return scoped ? { pathname: itemTo, search: scoped } : { pathname: itemTo }
  }
  return primaryNavigationTarget(itemTo)
}

export function forgetPrimaryListLocation(root: string): void {
  listSearchByRoot.delete(root)
}

export function clearPrimaryNavigationMemory(): void {
  listSearchByRoot.clear()
  prevRoot = null
  prevSearch = ''
}
