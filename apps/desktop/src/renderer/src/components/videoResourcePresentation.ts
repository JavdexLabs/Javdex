import type { VideoResourceFilter, VideoResourceKind } from '@shared/videoTypes'

export const VIDEO_RESOURCE_KIND_LABELS: Record<VideoResourceKind, string> = {
  local: '本地文件',
  direct: '视频直链',
  web: '网页链接',
  magnet: 'Magnet',
  ed2k: 'ED2K'
}

export const VIDEO_RESOURCE_KIND_BADGE_LABELS: Record<VideoResourceKind, string> = {
  local: '本地',
  direct: '直链',
  web: '网页',
  magnet: 'Magnet',
  ed2k: 'ED2K'
}

export const VIDEO_RESOURCE_FILTER_LABELS: Record<VideoResourceFilter, string> = {
  ...VIDEO_RESOURCE_KIND_LABELS,
  none: '无资源'
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB'] as const
  let size = bytes
  let unitIndex = -1
  do {
    size /= 1024
    unitIndex += 1
  } while (size >= 1024 && unitIndex < units.length - 1)
  const rounded = size >= 100 ? size.toFixed(0) : size.toFixed(1)
  return `${rounded} ${units[unitIndex]}`
}
