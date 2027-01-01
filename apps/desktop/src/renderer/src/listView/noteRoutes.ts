import { generatePath, matchPath } from 'react-router-dom'
import { formatPositiveRouteId, parsePositiveRouteId } from './routeIds'
import { ROUTE_PATH } from './routePaths'

export function noteVideoPath(videoId: number, actressId?: number) {
  const video = formatPositiveRouteId(videoId, 'videoId')
  return actressId === undefined
    ? generatePath(ROUTE_PATH.notesVideoStack, { videoId: video })
    : generatePath(ROUTE_PATH.notesActressStack, { videoId: video, actressId: formatPositiveRouteId(actressId, 'actressId') })
}

export function parseNoteVideoPath(pathname: string) {
  const path = matchPath(ROUTE_PATH.notesActressStack, pathname) ?? matchPath(ROUTE_PATH.notesVideoStack, pathname)
  if (!path) return null
  const params: Record<string, string | undefined> = path.params
  const videoId = parsePositiveRouteId(params.videoId)
  const actressId = parsePositiveRouteId(params.actressId)
  if (!videoId || (params.actressId && !actressId)) return null
  return { videoId, actressId: actressId ?? undefined }
}
