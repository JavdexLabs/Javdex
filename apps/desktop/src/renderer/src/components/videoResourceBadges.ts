import { playbackEditionLabel, vrProjectionLabel } from '@shared/playbackVersions'
import type { VideoBadgeSettings } from '@shared/settingsTypes'
import type { VideoCard, VideoResourceKind } from '@shared/videoTypes'
import { VIDEO_RESOURCE_KIND_BADGE_LABELS } from './videoResourcePresentation'

export interface VideoResourceBadgeSummary {
  visible: Array<{ kind: VideoResourceKind; label: string }>
  overflow: number
  title: string
}

export function getVideoResourceBadgeSummary(
  resourceKinds: VideoResourceKind[],
  limit: 1 | 2 = 2
): VideoResourceBadgeSummary {
  const uniqueKinds = Array.from(new Set(resourceKinds))
  return {
    visible: uniqueKinds.slice(0, limit).map((kind) => ({
      kind,
      label: VIDEO_RESOURCE_KIND_BADGE_LABELS[kind]
    })),
    overflow: Math.max(0, uniqueKinds.length - limit),
    title: uniqueKinds.map((kind) => VIDEO_RESOURCE_KIND_BADGE_LABELS[kind]).join('、')
  }
}

/** Match scanned, probed and manually entered labels without changing their display text. */
export function isUhdQuality(quality: string): boolean {
  const label = quality.normalize('NFKC')
  const size = /\b(\d{3,5})\s*[x×*]\s*(\d{3,5})\b/i.exec(label)
  if (size) {
    const width = Number(size[1])
    const height = Number(size[2])
    return Math.max(width, height) >= 3840 || Math.min(width, height) >= 2160
  }
  const resolution = /\b(\d+(?:\.\d+)?)\s*([kp])(?![a-z])/i.exec(label)
  if (resolution) return Number(resolution[1]) >= (resolution[2].toLowerCase() === 'k' ? 4 : 2160)
  return /\b(?:uhd|ultra[ -]?hd)\b/i.test(label)
}

function scrapeBadge(video: VideoCard, settings: VideoBadgeSettings) {
  if (video.personal) return
  // A pending decision supersedes the earlier result even when the user hides issues.
  if (video.has_pending_scrape) {
    return settings.showVideoScrapeIssues ? { kind: 'pending', label: '待确认' } : undefined
  }
  if (video.scraped_status === 2 && settings.showVideoScrapeIssues) return { kind: 'failed', label: '刮削失败' }
  if (video.scraped_status === 0 && settings.showVideoUnscrapedBadge) return { kind: 'unscraped', label: '未刮削' }
}

export function videoCardBadges(video: VideoCard, settings: VideoBadgeSettings) {
  const status = scrapeBadge(video, settings)
  const showEdition = settings.showVideoEditionBadges && !video.personal && video.version_count !== 0
  const edition = showEdition ? playbackEditionLabel(video, video.default_edition) : undefined
  const quality = settings.showVideoQualityBadge ? video.default_quality?.trim() : undefined
  const vr = settings.showVideoVrBadge ? vrProjectionLabel(video.default_projection) : undefined
  const alternate = showEdition && video.has_other_decensored &&
    video.original_censorship !== 'uncensored' && video.default_edition !== 'decensored'
  const count = settings.showVideoVersionCount && (video.version_count ?? 0) > 1 ? video.version_count : undefined
  const resources = settings.showVideoResourceTypeBadges && video.resource_kinds?.length
    ? getVideoResourceBadgeSummary(video.resource_kinds, count || alternate ? 1 : 2)
    : undefined
  const summary = [
    status?.label, edition, quality, vr, alternate && '另有破解无码版',
    count && `${count} 个版本`, resources && `资源类型：${resources.title}`
  ].filter(Boolean).join(' · ')
  return { status, edition, quality, vr, alternate, count, resources, summary }
}
