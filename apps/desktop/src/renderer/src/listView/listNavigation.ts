import type { FilmQueueSource } from '@shared/desktop/filmQueue'
import { parseNoteVideoPath, noteVideoPath } from './noteRoutes'
import type { NavigateFunction, Location } from 'react-router-dom'
import { matchPath } from 'react-router-dom'
import { parseScanTaskLibrary, parseScanTaskVideoPath, parseTaskTab, scanTaskDetailPath, scanTaskVideoPath } from '../tasks/taskCenterRoutes'
import {
  actressDetailPath,
  actressVideoActressPath,
  actressVideoDetailPath,
  parseActressVideoPath
} from './actressRoutes'
import {
  facetListPath,
  directorDetailPath,
  directorVideoDetailPath,
  organizationDetailPath,
  organizationVideoDetailPath,
  parseOrganizationPath,
  parseDirectorPath,
  parseSeriesPath,
  seriesDetailPath,
  seriesVideoDetailPath
} from './facetRoutes'
import type { OrganizationRole } from '@shared/classificationTypes'
import {
  libraryVideoActressPath,
  libraryVideoDetailPath,
  parseLibraryVideoPath
} from './libraryRoutes'
import {
  homeVideoActressPath,
  homeVideoDetailPath,
  parseHomeVideoPath
} from './homeRoutes'
import {
  mediaLibraryPath,
  mediaLibraryVideoActressPath,
  mediaLibraryVideoDetailPath,
  parseMediaLibraryRoute,
  parseMediaLibraryVideoPath
} from './mediaLibraryRoutes'
import {
  parseSearchVideoPath,
  searchVideoActressPath,
  searchVideoDetailPath
} from './searchRoutes'
import {
  parsePendingActressDetailPath,
  parsePendingVideoPath,
  pendingActressDetailPath,
  pendingVideoActressPath,
  pendingVideoDetailPath
} from './pendingRoutes'
import {
  parseClipPlaylistPath,
  parsePlaylistVideoPath,
  playlistDetailPath,
  playlistVideoDetailPath
} from './playlistRoutes'
import { LIST_PARAM, patchSearchParams } from './listQueryParams'
import { ROUTE_PATH } from './routePaths'
import {
  canonicalizeVideoDetailSearchParams,
  setVideoDetailLibraryId,
  stripVideoDetailSearchParams
} from './videoDetailContext'

interface FilmOrigin { catalogId: string | null; source: FilmQueueSource }

// History carries an opaque handle only. A reload or an expired handle safely falls back to the film.
const filmOrigins = new Map<string, FilmOrigin & { videoId: number }>()
function rememberOrigin(videoId: number, origin: FilmOrigin) {
  const filmOrigin = crypto.randomUUID()
  filmOrigins.set(filmOrigin, { videoId, ...structuredClone(origin) })
  if (filmOrigins.size > 128) filmOrigins.delete(filmOrigins.keys().next().value!)
  return { filmOrigin }
}

export function detailFilmSource(state: unknown, catalogId: string | null, videoId: number) {
  const key = (state as { filmOrigin?: unknown } | null)?.filmOrigin
  const origin = typeof key === 'string' ? filmOrigins.get(key) : undefined
  if (origin && origin.catalogId === catalogId && origin.videoId === videoId) return origin.source
}

interface VideoDetailNavigationOptions {
  origin?: FilmOrigin
  replace?: boolean
  /** Required for cards on cross-library surfaces so detail resource scope survives reload. */
  libraryId?: number
}

function detailSearch(location: Location, libraryId?: number): string {
  const params = canonicalizeVideoDetailSearchParams(new URLSearchParams(location.search))
  return (libraryId == null ? params : setVideoDetailLibraryId(params, libraryId)).toString()
}

/** Open video detail; nested under facet list when already in that flow. */
export function navigateToVideoDetail(
  navigate: NavigateFunction,
  location: Location,
  videoId: number,
  options?: VideoDetailNavigationOptions
): void {
  const navigation = { replace: options?.replace, ...(options?.origin && { state: rememberOrigin(videoId, options.origin) }) }
  const scanLibrary = location.pathname === ROUTE_PATH.tasks
    ? parseScanTaskLibrary(location.search)
    : parseScanTaskVideoPath(location.pathname)?.libraryId
  if (scanLibrary) {
    navigate(scanTaskVideoPath(scanLibrary, videoId), navigation)
    return
  }
  const pending = parsePendingVideoPath(location.pathname)
  if (pending || location.pathname === ROUTE_PATH.pending) {
    navigate(
      {
        pathname: pendingVideoDetailPath(videoId),
        search: location.search
      },
      navigation
    )
    return
  }
  const series = parseSeriesPath(location.pathname)
  if (series) {
    navigate(
      {
        pathname: seriesVideoDetailPath(series.seriesId, videoId),
        search: location.search
      },
      navigation
    )
    return
  }
  const director = parseDirectorPath(location.pathname)
  if (director) {
    navigate(
      {
        pathname: directorVideoDetailPath(director.directorId, videoId),
        search: location.search
      },
      navigation
    )
    return
  }
  const organization = parseOrganizationPath(location.pathname)
  if (organization) {
    navigate(
      {
        pathname: organizationVideoDetailPath(
          organization.role,
          organization.organizationId,
          videoId
        ),
        search: location.search
      },
      navigation
    )
    return
  }
  const playlist = parsePlaylistVideoPath(location.pathname)
  if (playlist) {
    navigate(
      {
        pathname: playlistVideoDetailPath(playlist.playlistId, videoId),
        search: location.search
      },
      navigation
    )
    return
  }
  const actress = parseActressVideoPath(location.pathname)
  if (actress && actress.stackedActressId == null) {
    navigate(
      {
        pathname: actressVideoDetailPath(actress.actressId, videoId),
        search: location.search
      },
      { ...navigation, ...(options?.replace && !options.origin && { state: location.state }) }
    )
    return
  }

  const mediaLibrary = parseMediaLibraryRoute(location.pathname)
  if (mediaLibrary) {
    navigate(
      {
        pathname: mediaLibraryVideoDetailPath(mediaLibrary.libraryId, videoId),
        search: stripVideoDetailSearchParams(new URLSearchParams(location.search)).toString()
      },
      navigation
    )
    return
  }

  const noteRoot = location.pathname === ROUTE_PATH.notes || (location.pathname === ROUTE_PATH.tasks && parseTaskTab(location.search) === 'notes')
    ? location.pathname : parseNoteVideoPath(location.pathname)?.listPath
  if (noteRoot) {
    navigate({ pathname: noteVideoPath(noteRoot, videoId), search: detailSearch(location, options?.libraryId) },
      navigation)
    return
  }
  if (location.pathname === ROUTE_PATH.search || parseSearchVideoPath(location.pathname)) {
    navigate(
      { pathname: searchVideoDetailPath(videoId), search: detailSearch(location, options?.libraryId) },
      navigation
    )
    return
  }

  if (location.pathname === ROUTE_PATH.home || parseHomeVideoPath(location.pathname)) {
    navigate(
      { pathname: homeVideoDetailPath(videoId), search: detailSearch(location, options?.libraryId) },
      navigation
    )
    return
  }
  navigate(
    {
      pathname: libraryVideoDetailPath(videoId),
      search: location.search
    },
    navigation
  )
}

/** An actress's works use global detail scope regardless of the actress page's origin. */
export function navigateToActressWork(
  navigate: NavigateFunction,
  location: Location,
  actressId: number,
  videoId: number,
  offset: number,
  catalogId?: string | null
): void {
  const search = parseActressVideoPath(location.pathname)
    ? stripVideoDetailSearchParams(new URLSearchParams(location.search))
    : new URLSearchParams()
  search.delete(LIST_PARAM.actressVideoOffset)
  const nextSearch = patchSearchParams(search, { [LIST_PARAM.relatedVideoOffset]: offset ? String(offset) : null })
  navigate(
    { pathname: actressVideoDetailPath(actressId, videoId), search: nextSearch.toString() },
    // The previous history entry owns the actress page's original route and filters.
    { state: { actressWorkBack: true, ...(catalogId !== undefined &&
      rememberOrigin(videoId, { catalogId, source: { kind: 'actress', actressId } })) } }
  )
}

/** Close video detail and return to the list surface it was opened from. */
export function navigateBackFromVideoDetail(
  navigate: NavigateFunction,
  location: Location,
  patch?: Record<string, string | null | undefined>,
  options?: { replace?: boolean }
): void {
  const scan = parseScanTaskVideoPath(location.pathname)
  if (scan) {
    navigate(scanTaskDetailPath(scan.libraryId), options)
    return
  }
  const returnToSettings = (location.state as { returnToSettings?: unknown } | null)
    ?.returnToSettings
  if (typeof returnToSettings === 'string' && returnToSettings.startsWith('/settings/')) {
    navigate(returnToSettings, {
      ...options,
      state: { libraryFocus: 'scan-audit' },
      preventScrollReset: true
    })
    return
  }
  const search = new URLSearchParams(location.search)
  const goToParent = (pathname: string, params = search): void => {
    const nextSearch = patch ? patchSearchParams(params, patch) : params
    navigate({ pathname, search: nextSearch.toString() }, options)
  }
  const mediaLibrary = parseMediaLibraryVideoPath(location.pathname)
  if (mediaLibrary) {
    return goToParent(mediaLibraryPath(mediaLibrary.libraryId), stripVideoDetailSearchParams(search))
  }
  if (parseHomeVideoPath(location.pathname)) {
    return goToParent(ROUTE_PATH.home, stripVideoDetailSearchParams(search))
  }
  const notes = parseNoteVideoPath(location.pathname)
  if (notes) {
    const params = stripVideoDetailSearchParams(search)
    if (notes.listPath === ROUTE_PATH.tasks) params.set('tab', 'notes')
    return goToParent(notes.listPath, params)
  }
  if (parseSearchVideoPath(location.pathname)) {
    return goToParent(ROUTE_PATH.search, stripVideoDetailSearchParams(search))
  }
  const pending = parsePendingVideoPath(location.pathname)
  if (pending?.videoId != null) return goToParent(ROUTE_PATH.pending)
  const series = parseSeriesPath(location.pathname)
  if (series?.videoId != null) return goToParent(seriesDetailPath(series.seriesId))
  const director = parseDirectorPath(location.pathname)
  if (director?.videoId != null) return goToParent(directorDetailPath(director.directorId))
  const organization = parseOrganizationPath(location.pathname)
  if (organization?.videoId != null) {
    return goToParent(organizationDetailPath(organization.role, organization.organizationId))
  }
  const playlist = parsePlaylistVideoPath(location.pathname)
  if (playlist?.videoId != null) return goToParent(playlistDetailPath(playlist.playlistId))
  const actress = parseActressVideoPath(location.pathname)
  if (actress?.videoId != null) {
    // A direct entry has no previous history item, even if a restored state still names one.
    if (!options?.replace && patch == null && location.state?.actressWorkBack === true) {
      navigate(-1)
      return
    }
    return goToParent(actressDetailPath(actress.actressId))
  }
  navigateToVideoListSurface(navigate, location, patch, options)
}

/** Return to the scoped media-library list, or home when no library scope is available. */
export function navigateToVideoListSurface(
  navigate: NavigateFunction,
  location: Location,
  patch?: Record<string, string | null | undefined>,
  options?: {
    replace?: boolean
    libraryId?: number
    tagLabel?: { id: number; name: string }
  }
): void {
  const nextSearch = patch
    ? patchSearchParams(new URLSearchParams(location.search), patch)
    : new URLSearchParams(location.search)
  const prevState = (location.state ?? {}) as Record<string, unknown>
  const nextState =
    options?.tagLabel != null
      ? {
          ...prevState,
          tagLabels: {
            ...((prevState.tagLabels as Record<number, string> | undefined) ?? {}),
            [options.tagLabel.id]: options.tagLabel.name
          }
        }
      : location.state
  const scopedLibrary = parseMediaLibraryVideoPath(location.pathname)
  const targetLibraryId = scopedLibrary?.libraryId ?? options?.libraryId
  const pathname =
    targetLibraryId == null ? ROUTE_PATH.home : mediaLibraryPath(targetLibraryId)
  nextSearch.delete('lib')
  navigate(
    {
      pathname,
      search: nextSearch.toString()
    },
    { replace: options?.replace ?? false, preventScrollReset: true, state: nextState }
  )
}

function stripWorksOffset(
  search: string,
  param: typeof LIST_PARAM.relatedVideoOffset | typeof LIST_PARAM.actressVideoOffset
): string {
  const params = new URLSearchParams(search)
  if (!params.has(param)) return search
  params.delete(param)
  const next = params.toString()
  return next ? `?${next}` : ''
}

/** Actress detail nested under video detail (stays in current list route tree). */
export function navigateToActressFromVideoDetail(
  navigate: NavigateFunction,
  location: Location,
  videoId: number,
  actressId: number
): void {
  const scan = parseScanTaskVideoPath(location.pathname)
  if (scan) {
    navigate(scanTaskVideoPath(scan.libraryId, videoId, actressId))
    return
  }
  location = { ...location, search: stripWorksOffset(location.search, LIST_PARAM.actressVideoOffset) }
  const mediaLibrary = parseMediaLibraryVideoPath(location.pathname)
  if (mediaLibrary) {
    navigate({
      pathname: mediaLibraryVideoActressPath(mediaLibrary.libraryId, videoId, actressId),
      search: location.search
    })
    return
  }
  const home = parseHomeVideoPath(location.pathname)
  if (home) {
    navigate({ pathname: homeVideoActressPath(videoId, actressId), search: location.search })
    return
  }
  const search = parseSearchVideoPath(location.pathname)
  const notes = parseNoteVideoPath(location.pathname)
  if (notes) {
    navigate({ pathname: noteVideoPath(notes.listPath, videoId, actressId), search: location.search })
    return
  }
  if (search) {
    navigate({ pathname: searchVideoActressPath(videoId, actressId), search: location.search })
    return
  }
  const pending = parsePendingVideoPath(location.pathname)
  if (pending?.videoId != null) {
    navigate({
      pathname: pendingVideoActressPath(videoId, actressId),
      search: location.search
    })
    return
  }
  const series = parseSeriesPath(location.pathname)
  if (series?.videoId != null) {
    navigate({
      pathname: `${seriesVideoDetailPath(series.seriesId, videoId)}/actress/${actressId}`,
      search: location.search
    })
    return
  }
  const director = parseDirectorPath(location.pathname)
  if (director?.videoId != null) {
    navigate({
      pathname: `${directorVideoDetailPath(director.directorId, videoId)}/actress/${actressId}`,
      search: location.search
    })
    return
  }
  const organization = parseOrganizationPath(location.pathname)
  if (organization?.videoId != null) {
    navigate({
      pathname: `${organizationVideoDetailPath(
        organization.role,
        organization.organizationId,
        videoId
      )}/actress/${actressId}`,
      search: location.search
    })
    return
  }
  const playlist = parsePlaylistVideoPath(location.pathname)
  if (playlist?.videoId != null) {
    navigate({
      pathname: `${playlistVideoDetailPath(playlist.playlistId, videoId)}/actress/${actressId}`,
      search: location.search
    })
    return
  }
  const actress = parseActressVideoPath(location.pathname)
  if (actress?.videoId != null) {
    navigate(
      { pathname: actressVideoActressPath(actress.actressId, videoId, actressId), search: location.search },
      { state: location.state?.actressWorkBack === true ? location.state : undefined }
    )
    return
  }
  navigate({
    pathname: libraryVideoActressPath(videoId, actressId),
    search: location.search
  })
}

/** Close an actress detail and restore its parent video or list. */
export function navigateBackFromActressDetail(
  navigate: NavigateFunction,
  location: Location,
  options?: { replace?: boolean }
): void {
  const parentSearch = stripWorksOffset(location.search, LIST_PARAM.actressVideoOffset)
  const goToParent = (pathname: string): void => {
    navigate({ pathname, search: parentSearch }, options)
  }
  const mediaLibrary = parseMediaLibraryVideoPath(location.pathname)
  const scan = parseScanTaskVideoPath(location.pathname)
  if (scan?.actressId != null) return goToParent(scanTaskVideoPath(scan.libraryId, scan.videoId))
  if (mediaLibrary?.actressId != null) {
    return goToParent(mediaLibraryVideoDetailPath(mediaLibrary.libraryId, mediaLibrary.videoId))
  }
  const home = parseHomeVideoPath(location.pathname)
  if (home?.actressId != null) return goToParent(homeVideoDetailPath(home.videoId))
  const search = parseSearchVideoPath(location.pathname)
  const notes = parseNoteVideoPath(location.pathname)
  if (notes?.actressId != null) return goToParent(noteVideoPath(notes.listPath, notes.videoId))
  if (search?.actressId != null) return goToParent(searchVideoDetailPath(search.videoId))
  const pending = parsePendingVideoPath(location.pathname)
  if (pending?.videoId != null && pending.actressId != null) {
    return goToParent(pendingVideoDetailPath(pending.videoId))
  }
  if (parsePendingActressDetailPath(location.pathname)) return goToParent(ROUTE_PATH.pending)
  const series = parseSeriesPath(location.pathname)
  if (series?.videoId != null && series.actressId != null) {
    return goToParent(seriesVideoDetailPath(series.seriesId, series.videoId))
  }
  const director = parseDirectorPath(location.pathname)
  if (director?.videoId != null && director.actressId != null) {
    return goToParent(directorVideoDetailPath(director.directorId, director.videoId))
  }
  const organization = parseOrganizationPath(location.pathname)
  if (organization?.videoId != null && organization.actressId != null) {
    return goToParent(organizationVideoDetailPath(
      organization.role, organization.organizationId, organization.videoId
    ))
  }
  const playlist = parsePlaylistVideoPath(location.pathname)
  if (playlist?.videoId != null && playlist.actressId != null) {
    return goToParent(playlistVideoDetailPath(playlist.playlistId, playlist.videoId))
  }
  const actress = parseActressVideoPath(location.pathname)
  if (actress?.videoId != null && actress.stackedActressId != null) {
    if (!options?.replace && location.state?.actressWorkBack === true) {
      navigate(-1)
      return
    }
    return goToParent(actressVideoDetailPath(actress.actressId, actress.videoId))
  }
  const library = parseLibraryVideoPath(location.pathname)
  if (library?.actressId != null) return goToParent(libraryVideoDetailPath(library.videoId))
  navigate({
    pathname: ROUTE_PATH.actresses,
    search: stripWorksOffset(parentSearch, LIST_PARAM.relatedVideoOffset)
  }, options)
}

/** Actress detail from the current list context. */
export function navigateToActressDetail(
  navigate: NavigateFunction,
  location: Location,
  actressId: number
): void {
  const pendingVideo = parsePendingVideoPath(location.pathname)
  if (pendingVideo?.videoId != null) {
    navigate({
      pathname: pendingVideoActressPath(pendingVideo.videoId, actressId),
      search: stripWorksOffset(location.search, LIST_PARAM.actressVideoOffset)
    })
    return
  }
  const search = stripWorksOffset(location.search, LIST_PARAM.relatedVideoOffset)
  if (
    location.pathname === ROUTE_PATH.pending ||
    parsePendingActressDetailPath(location.pathname)
  ) {
    navigate({
      pathname: pendingActressDetailPath(actressId),
      search
    })
    return
  }
  navigate({
    pathname: actressDetailPath(actressId),
    search
  })
}

export function navigateToActressList(
  navigate: NavigateFunction,
  location: Location,
  patch?: Record<string, string | null | undefined>
): void {
  const nextSearch = patch
    ? patchSearchParams(new URLSearchParams(location.search), patch)
    : new URLSearchParams(location.search)
  navigate({
    pathname: ROUTE_PATH.actresses,
    search: nextSearch.toString()
  })
}

export function navigateToOrganizationDetail(
  navigate: NavigateFunction,
  location: Location,
  role: OrganizationRole,
  organizationId: number
): void {
  const facetList = matchPath({ path: ROUTE_PATH.facetList, end: true }, location.pathname)
  const fromRoleList = facetList?.params.type === role
  const fromRoleStack = parseOrganizationPath(location.pathname)?.role === role
  navigate({
    pathname: organizationDetailPath(role, organizationId),
    search: fromRoleList || fromRoleStack ? location.search : ''
  })
}

export function navigateToDirectorDetail(
  navigate: NavigateFunction,
  location: Location,
  directorId: number
): void {
  const facetList = matchPath({ path: ROUTE_PATH.facetList, end: true }, location.pathname)
  const fromDirectorList = facetList?.params.type === 'director'
  const fromDirectorStack = parseDirectorPath(location.pathname) != null
  navigate({
    pathname: directorDetailPath(directorId),
    search: fromDirectorList || fromDirectorStack ? location.search : ''
  })
}

export function navigateToSeriesDetail(
  navigate: NavigateFunction,
  location: Location,
  seriesId: number
): void {
  const facetList = matchPath({ path: ROUTE_PATH.facetList, end: true }, location.pathname)
  const fromSeriesList = facetList?.params.type === 'series'
  const fromSeriesStack = parseSeriesPath(location.pathname) != null
  navigate({
    pathname: seriesDetailPath(seriesId),
    search: fromSeriesList || fromSeriesStack ? location.search : ''
  })
}

export function navigateToFacetList(
  navigate: NavigateFunction,
  location: Location,
  facetType: string,
  patch?: Record<string, string | null | undefined>,
  options?: { replace?: boolean }
): void {
  const nextSearch = patch
    ? patchSearchParams(new URLSearchParams(location.search), patch)
    : new URLSearchParams(location.search)
  navigate({
    pathname: facetListPath(facetType),
    search: nextSearch.toString()
  }, options)
}

export function navigateToPlaylistDetail(
  navigate: NavigateFunction,
  location: Location,
  playlistId: number
): void {
  navigate({
    pathname: playlistDetailPath(playlistId),
    search: location.search
  })
}

export function navigateToPlaylistList(
  navigate: NavigateFunction,
  location: Location,
  options?: { replace?: boolean }
): void {
  const search = new URLSearchParams(location.search)
  const playlistSearch = new URLSearchParams()
  for (const key of [LIST_PARAM.q, LIST_PARAM.playlistOffset]) {
    const value = search.get(key)
    if (value?.trim()) playlistSearch.set(key, value)
  }
  navigate({
    pathname: ROUTE_PATH.playlists,
    search: playlistSearch.toString()
  }, options)
}

/** A directly opened detail has no history entry to pop. Replace it with its immediate parent. */
export function getDetailBackFallback(
  navigate: NavigateFunction,
  location: Location,
  detailScope: string | null
): (() => void) | undefined {
  const options = { replace: true }
  if (detailScope?.startsWith('video:')) {
    return () => navigateBackFromVideoDetail(navigate, location, undefined, options)
  }
  if (detailScope?.startsWith('actress:')) {
    return () => navigateBackFromActressDetail(navigate, location, options)
  }
  const { pathname } = location
  if (parseClipPlaylistPath(pathname)) return () => {
    const search = new URLSearchParams(location.search)
    for (const key of [...search.keys()]) if (key !== LIST_PARAM.clipSearch && key !== LIST_PARAM.clipView) search.delete(key)
    navigate({ pathname: ROUTE_PATH.clipPlaylists, search: search.toString() }, options)
  }
  if (parsePlaylistVideoPath(pathname)) return () => navigateToPlaylistList(navigate, location, options)
  const facet = parseOrganizationPath(pathname)?.role ??
    (parseDirectorPath(pathname) ? 'director' : parseSeriesPath(pathname) ? 'series' : null)
  if (facet) {
    return () => navigateToFacetList(navigate, location, facet, {
      [LIST_PARAM.relatedVideoOffset]: null,
      [LIST_PARAM.releaseDir]: null
    }, options)
  }
  return undefined
}
