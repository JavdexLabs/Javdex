import { generatePath, matchPath } from 'react-router-dom'
import { formatPositiveRouteId, parsePositiveRouteId } from '../listView/routeIds'
import { pendingCenterPath, type PendingItemKey } from '../listView/pendingRoutes'
import { ROUTE_PATH } from '../listView/routePaths'

export const TASK_TABS = ['overview', 'pending', 'scan', 'scrape', 'subtitles', 'translation', 'notes'] as const
export type TaskTab = typeof TASK_TABS[number]
export const TASK_LABELS: Record<TaskTab, string> = { overview: '概览', pending: '待确认', scan: '扫描', scrape: '刮削', subtitles: '字幕', translation: '翻译', notes: '笔记' }
export function taskCenterPath(tab: TaskTab = 'overview', status?: string): string {
  if (tab === 'pending') return ROUTE_PATH.pending
  const params = new URLSearchParams()
  if (tab !== 'overview') params.set('tab', tab)
  if (status) params.set('status', status)
  return `${ROUTE_PATH.tasks}${params.size ? `?${params}` : ''}`
}
export function parseTaskTab(search: string): Exclude<TaskTab, 'pending'> {
  const value = new URLSearchParams(search).get('tab')
  const tab = TASK_TABS.find(item => item === value)
  return tab && tab !== 'pending' ? tab : 'overview'
}

export function scanTaskDetailPath(libraryId: number): string {
  return `${taskCenterPath('scan')}&library=${formatPositiveRouteId(libraryId, 'libraryId')}`
}

export function parseScanTaskLibrary(search: string): number | null {
  const value = new URLSearchParams(search).get('library')
  if (!value || !/^[1-9]\d*$/.test(value) || parseTaskTab(search) !== 'scan') return null
  return Number.isSafeInteger(Number(value)) ? Number(value) : null
}

export function scanTaskVideoPath(libraryId: number, videoId: number, actressId?: number): string {
  const params = {
    libraryId: formatPositiveRouteId(libraryId, 'libraryId'),
    videoId: formatPositiveRouteId(videoId, 'videoId')
  }
  return actressId == null
    ? generatePath(ROUTE_PATH.scanTaskVideoStack, params)
    : generatePath(ROUTE_PATH.scanTaskActressStack, { ...params, actressId: formatPositiveRouteId(actressId, 'actressId') })
}

export function parseScanTaskVideoPath(pathname: string): {
  libraryId: number
  videoId: number
  actressId?: number
} | null {
  const actressMatch = matchPath(ROUTE_PATH.scanTaskActressStack, pathname)
  const match = actressMatch ?? matchPath(ROUTE_PATH.scanTaskVideoStack, pathname)
  if (!match) return null
  const libraryId = parsePositiveRouteId(match.params.libraryId)
  const videoId = parsePositiveRouteId(match.params.videoId)
  const actressId = parsePositiveRouteId(actressMatch?.params.actressId)
  if (!libraryId || !videoId || (actressMatch && !actressId)) return null
  return actressId ? { libraryId, videoId, actressId } : { libraryId, videoId }
}

export function scanAuditPendingCenterPath(
  libraryId: number,
  target: PendingItemKey
): string {
  return pendingCenterPath({
    type: target.domain,
    item: target,
    ...(target.domain === 'scan' ? { libraryId } : {})
  })
}
