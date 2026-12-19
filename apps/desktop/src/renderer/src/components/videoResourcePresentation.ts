import type { MediaLibrary } from '@shared/mediaLibraryTypes'
import type { VideoResourceDetail, VideoResourceFilter, VideoResourceKind } from '@shared/videoTypes'

export function formatVideoQuality(quality: string | null | undefined): string | undefined {
  return quality?.trim().toUpperCase() || undefined
}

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

export function canMoveResourceIndividually(resource: Pick<VideoResourceDetail, 'kind' | 'strm_source_path'>): boolean {
  return resource.kind !== 'local' && !resource.strm_source_path
}

export function resourceMoveTargets<T extends Pick<MediaLibrary, 'id' | 'status' | 'productionType'>>(
  libraries: readonly T[],
  sourceLibraryId: number
): T[] {
  const eligible = libraries.filter(library => library.status === 'active' && library.productionType !== 'personal')
  if (!eligible.some(library => library.id === sourceLibraryId)) return []
  return eligible.filter(library => library.id !== sourceLibraryId)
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
