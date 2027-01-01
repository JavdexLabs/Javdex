import { toVideoCard } from '@shared/cardProjection'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_VIDEO_BADGES } from '@shared/settingsTypes'
import type { VideoCard } from '@shared/videoTypes'
import { isUhdQuality, videoCardBadges } from './videoResourceBadges'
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
      const card = { ...video, default_projection: projection }
      assert.equal(videoCardBadges(card, defaults).vr, label)
      assert.equal(videoCardBadges(card, defaults).summary, '未刮削 · 有码 · 1080P · ' + label)
      assert.equal(videoCardBadges(card, { ...defaults, showVideoVrBadge: false }).summary, '未刮削 · 有码 · 1080P')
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

  it('uppercases quality on the card and in its summary without changing the original label', () => {
    for (const [raw, expected] of [['720p', '720P'], ['1080p', '1080P'], [' 4k hdr ', '4K HDR'], ['混合清晰度', '混合清晰度']]) {
      const card = { ...video, default_quality: raw }
      const badges = videoCardBadges(card, defaults)
      assert.equal(badges.quality, expected)
      assert.equal(badges.summary, `未刮削 · 有码 · ${expected} · VR`)
      assert.equal(card.default_quality, raw)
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
    assert.equal(videoCardBadges(decensored, defaults).summary, '未刮削 · 破解无码 · 1080P · VR')
    assert.equal(videoCardBadges({ ...video, original_censorship: 'uncensored' }, defaults).edition, '无码')
    assert.equal(videoCardBadges({ ...video, default_edition: null }, defaults).edition, undefined)
    const personal = { ...decensored, personal: true, has_pending_scrape: true }
    assert.equal(videoCardBadges(personal, defaults).summary, '1080P · VR')
    assert.equal(videoCardBadges({ ...personal, version_count: 1, default_quality: ' ', default_projection: 'flat' }, defaults).summary, '')
  })

  it('ignores other editions in card labels and summaries', () => {
    const both = { ...video, has_other_decensored: true }
    assert.equal(videoCardBadges(both, defaults).summary, '未刮削 · 有码 · 1080P · VR')
    assert.equal(videoCardBadges({ ...both, default_edition: 'leaked' }, defaults).summary, '未刮削 · 流出 · 1080P · VR')
    assert.equal(videoCardBadges({ ...both, default_edition: 'decensored' }, defaults).summary, '未刮削 · 破解无码 · 1080P · VR')
    assert.equal(videoCardBadges({ ...both, default_edition: null }, defaults).summary, '未刮削 · 1080P · VR')
    assert.equal(videoCardBadges(both, { ...defaults, showVideoEditionBadges: false }).summary, '未刮削 · 1080P · VR')
  })

  it('only shows the version count when enabled and there are multiple versions', () => {
    const enabled = { ...defaults, showVideoVersionCount: true }
    assert.equal(videoCardBadges(video, defaults).count, undefined)
    assert.equal(videoCardBadges(video, enabled).count, 2)
    assert.equal(videoCardBadges({ ...video, version_count: 1 }, enabled).count, undefined)
  })

  it('shows only the primary resource in the badge and summary regardless of the version count', () => {
    const enabled = { ...defaults, showVideoResourceTypeBadges: true }
    const card: VideoCard = { ...video, resource_kinds: ['web', 'local', 'direct', 'magnet'] }
    const badges = videoCardBadges(card, enabled)
    assert.equal(badges.resource, '网页')
    assert.equal(videoCardBadges({ ...card, primary_resource_kind: 'direct' }, enabled).resource, '直链')
    assert.equal(videoCardBadges({ ...card, primary_resource_kind: null }, enabled).resource, undefined)
    assert.equal(badges.summary, '未刮削 · 有码 · 1080P · VR · 资源类型：网页')
    const withCount = videoCardBadges(card, { ...enabled, showVideoVersionCount: true })
    assert.equal(withCount.resource, '网页')
    assert.equal(withCount.summary, '未刮削 · 有码 · 1080P · VR · 2 个版本 · 资源类型：网页')
  })

  it('omits the resource badge and summary when disabled or no resource is available', () => {
    const enabled = { ...defaults, showVideoResourceTypeBadges: true }
    assert.equal(videoCardBadges(video, defaults).resource, undefined)
    for (const resource_kinds of [[], undefined]) {
      const badges = videoCardBadges({ ...video, resource_kinds }, enabled)
      assert.equal(badges.resource, undefined)
      assert.equal(badges.summary, '未刮削 · 有码 · 1080P · VR')
    }
  })

  it('shares full resource labels across detail and filter surfaces', () => {
    assert.equal(VIDEO_RESOURCE_KIND_LABELS.local, '本地文件')
    assert.equal(VIDEO_RESOURCE_KIND_LABELS.direct, '视频直链')
    assert.equal(VIDEO_RESOURCE_FILTER_LABELS.web, '网页链接')
    assert.equal(VIDEO_RESOURCE_FILTER_LABELS.none, '无资源')
  })
})

it('shows the scoped note count on cards only if the user enables the badge and there are notes', () => {
  const card = toVideoCard({ id: 1, title: '夜车', code: 'TEST-001', cover_path: null, scraped_status: 1, note_count: 3 })
  assert.equal(videoCardBadges(card, DEFAULT_VIDEO_BADGES).summary, '3 条笔记')
  assert.equal(videoCardBadges(card, { ...DEFAULT_VIDEO_BADGES, showVideoNoteCount: false }).summary, '')
  assert.equal(videoCardBadges({ ...card, note_count: 0 }, DEFAULT_VIDEO_BADGES).summary, '')
})
