import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_VIDEO_BADGES } from '@shared/settingsTypes'
import type { VideoCard } from '@shared/videoTypes'
import {
  getVideoResourceBadgeSummary, isUhdQuality, videoCardBadges
} from './videoResourceBadges'
import {
  VIDEO_RESOURCE_FILTER_LABELS,
  VIDEO_RESOURCE_KIND_LABELS
} from './videoResourcePresentation'

describe('poster badge policy', () => {
  const video: VideoCard = {
    id: 1, code: 'FILM-01', title: '海岸线', cover_path: null, scraped_status: 0,
    original_censorship: 'censored', default_edition: 'original', default_quality: '1080p',
    default_projection: 'vr', has_other_decensored: true, version_count: 2, resource_kinds: ['local', 'direct', 'local']
  }
  const defaults = DEFAULT_VIDEO_BADGES

  it('shows the exact VR angle of the default version and respects the VR toggle', () => {
    for (const [projection, label] of [['vr', 'VR'], ['vr180', 'VR180'], ['vr360', 'VR360']] as const) {
      const card = { ...video, has_other_decensored: false, default_projection: projection }
      assert.equal(videoCardBadges(card, defaults).vr, label)
      assert.equal(videoCardBadges(card, defaults).summary, '未刮削 · 有码 · 1080p · ' + label)
      assert.equal(videoCardBadges(card, { ...defaults, showVideoVrBadge: false }).summary, '未刮削 · 有码 · 1080p')
    }
  })

  it('highlights 4K and above for preset, scanned, probed and custom labels', () => {
    for (const label of ['4K', '4k', '４Ｋ', '5.7K VR', '8K', '12K', '2160p', '4320P', '4K HDR', 'UHD', 'Ultra HD',
      '3840×1608', '2160 x 3840', '4096x2160', '7680*4320']) {
      assert.equal(isUhdQuality(label), true, label)
    }
    for (const label of ['480p', '720p', '1080p', '1440P', '2K', '2.7K', '1920×1080', '混合清晰度', 'HDR10', '4000kbps', '']) {
      assert.equal(isUhdQuality(label), false, label)
    }
  })

  it('keeps pending decisions distinct from ordinary unscraped and failed cards', () => {
    const pending = { ...video, has_pending_scrape: true }
    assert.equal(videoCardBadges(video, defaults).status?.label, '未刮削')
    assert.equal(videoCardBadges(video, { ...defaults, showVideoUnscrapedBadge: false }).status, undefined)
    for (const scraped_status of [0, 1, 2] as const) {
      const card = { ...pending, scraped_status }
      assert.equal(videoCardBadges(card, { ...defaults, showVideoUnscrapedBadge: false }).status?.label, '待确认')
      assert.equal(videoCardBadges(card, { ...defaults, showVideoScrapeIssues: false }).status, undefined)
    }
    assert.equal(videoCardBadges({ ...video, scraped_status: 2 }, defaults).status?.label, '刮削失败')
    assert.equal(videoCardBadges({ ...video, scraped_status: 1 }, defaults).status, undefined)
  })

  it('uses just the default edition and suppresses studio labels on personal films', () => {
    const decensored = { ...video, default_edition: 'decensored' }
    assert.equal(videoCardBadges(decensored, defaults).summary, '未刮削 · 破解无码 · 1080p · VR')
    assert.equal(videoCardBadges({ ...video, original_censorship: 'uncensored' }, defaults).edition, '无码')
    assert.equal(videoCardBadges({ ...video, default_edition: null }, defaults).edition, undefined)
    const personal = { ...decensored, personal: true, has_pending_scrape: true }
    assert.equal(videoCardBadges(personal, defaults).summary, '1080p · VR')
    assert.equal(videoCardBadges({ ...personal, version_count: 1, default_quality: ' ', default_projection: 'flat' }, defaults).summary, '')
  })

  it('only shows the version count when enabled and there are multiple versions', () => {
    const enabled = { ...defaults, showVideoVersionCount: true }
    assert.equal(videoCardBadges(video, defaults).count, undefined)
    assert.equal(videoCardBadges(video, enabled).count, 2)
    assert.equal(videoCardBadges({ ...video, version_count: 1 }, enabled).count, undefined)
  })

  it('keeps hidden types out of the complete summary, including alternate edition hints', () => {
    const on = { ...defaults, showVideoResourceTypeBadges: true }
    assert.equal(videoCardBadges(video, on).resources?.overflow, 1)
    assert.equal(videoCardBadges(video, defaults).summary, '未刮削 · 有码 · 1080p · VR · 另有破解无码版')
    const hidden = { ...on, showVideoUnscrapedBadge: false, showVideoEditionBadges: false,
      showVideoQualityBadge: false, showVideoVrBadge: false, showVideoVersionCount: false }
    assert.equal(videoCardBadges(video, hidden).summary, '资源类型：本地、直链')
    assert.equal(videoCardBadges(video, hidden).resources?.overflow, 0)
    assert.equal(videoCardBadges(video, { ...hidden, showVideoResourceTypeBadges: false }).summary, '')
  })
})

describe('video resource card badges', () => {
  it('keeps primary-first order, deduplicates kinds, and limits visible labels to two', () => {
    assert.deepEqual(
      getVideoResourceBadgeSummary(['web', 'local', 'direct', 'web', 'magnet']),
      {
        visible: [
          { kind: 'web', label: '网页' },
          { kind: 'local', label: '本地' }
        ],
        overflow: 2,
        title: '网页、本地、直链、Magnet'
      }
    )
  })

  it('returns no card decoration when a video has no resources', () => {
    assert.deepEqual(getVideoResourceBadgeSummary([]), {
      visible: [],
      overflow: 0,
      title: ''
    })
  })

  it('shares full resource labels across detail and filter surfaces', () => {
    assert.equal(VIDEO_RESOURCE_KIND_LABELS.local, '本地文件')
    assert.equal(VIDEO_RESOURCE_KIND_LABELS.direct, '视频直链')
    assert.equal(VIDEO_RESOURCE_FILTER_LABELS.web, '网页链接')
    assert.equal(VIDEO_RESOURCE_FILTER_LABELS.none, '无资源')
  })
})
