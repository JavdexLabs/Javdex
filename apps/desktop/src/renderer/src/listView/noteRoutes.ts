import { generatePath, matchPath } from 'react-router-dom'
import { formatPositiveRouteId, parsePositiveRouteId } from './routeIds'
import { ROUTE_PATH } from './routePaths'

type NoteRoot = typeof ROUTE_PATH.notes | typeof ROUTE_PATH.tasks

export function noteVideoPath(listPath: NoteRoot, videoId: number, actressId?: number) {
  const task = listPath === ROUTE_PATH.tasks
  const video = formatPositiveRouteId(videoId, 'videoId')
  return actressId === undefined
    ? generatePath(task ? ROUTE_PATH.noteTaskVideoStack : ROUTE_PATH.notesVideoStack, { videoId: video })
    : generatePath(task ? ROUTE_PATH.noteTaskActressStack : ROUTE_PATH.notesActressStack, { videoId: video, actressId: formatPositiveRouteId(actressId, 'actressId') })
}

export function parseNoteVideoPath(pathname: string) {
  const task = matchPath(ROUTE_PATH.noteTaskActressStack, pathname) ?? matchPath(ROUTE_PATH.noteTaskVideoStack, pathname)
  const path = task ?? matchPath(ROUTE_PATH.notesActressStack, pathname) ?? matchPath(ROUTE_PATH.notesVideoStack, pathname)
  if (!path) return null
  const params: Record<string, string | undefined> = path.params
  const videoId = parsePositiveRouteId(params.videoId)
  const actressId = parsePositiveRouteId(params.actressId)
  if (!videoId || (params.actressId && !actressId)) return null
  return { videoId, actressId: actressId ?? undefined, listPath: task ? ROUTE_PATH.tasks : ROUTE_PATH.notes }
}
