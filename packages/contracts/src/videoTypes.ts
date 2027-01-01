import type { z } from 'zod'
import type {
  videoTagSchema,
  videoResourceKindSchema,
  videoDetailSchema,
  videoResourceDetailSchema,
  videoExternalStatsSchema,
  videoAssetSchema,
  videoResourceSchema,
  videoSchema,
  videoCardSchema
} from './catalogDetailSchemas'
import type { ScrapedStatus } from './commonTypes'
import type {
  DirectorAssignmentInput,
  OrganizationAssignmentInput,
  SeriesAssignmentInput
} from './classificationTypes'
import type { RelatedLinkInput } from './relatedLinkTypes'

export type VideoResourceKind = z.infer<typeof videoResourceKindSchema>
export type VideoResourceFilter = VideoResourceKind | 'none'
export type VideoPendingScrapeFilter = 'all' | 'pending' | 'none'
export type LinkVideoResourceKind = Extract<VideoResourceKind, 'direct' | 'web'>
export type ExternalVideoResourceKind = Exclude<VideoResourceKind, 'local'>
export type VideoResourceSizeUnit = 'MB' | 'GB' | 'TB'

/** Every manual resource import must name its destination explicitly. */
export type VideoResourceImportTarget =
  | { kind: 'new' }
  | { kind: 'existing'; videoId: number }

export type VideoResource = z.infer<typeof videoResourceSchema>

export type LocalVideoResource = VideoResource & { kind: 'local' }

export type VideoResourceDetail = z.infer<typeof videoResourceDetailSchema>

export interface VideoLinkResourceFields {
  url: string
  kind?: ExternalVideoResourceKind
  displayName?: string | null
  sizeBytes?: number | null
}

export interface VideoLinkResourceImportInput {
  title?: string
  libraryId: number
  code: string
  target: VideoResourceImportTarget
  /** Playable resource URL. Omit to register a video without a playback resource. */
  url?: string
  kind?: ExternalVideoResourceKind
  displayName?: string | null
  sizeBytes?: number | null
  /** Additional playback resources created in the same import. */
  resources?: VideoLinkResourceFields[]
  /** Related HTTP(S) links; merged into the video, not used for playback. */
  links?: RelatedLinkInput[]
}

export interface VideoLinkResourceUpdateInput {
  url: string
  kind?: ExternalVideoResourceKind
  displayName?: string | null
  sizeBytes?: number | null
}

export interface VideoResourceImportResult {
  videoId: number
  resource: VideoResource | null
  createdVideo: boolean
}

export interface VideoMergeInput {
  retainedVideoId: number
  sourceVideoId: number
}

export interface VideoMergeResult {
  retainedVideoId: number
  deletedVideoId: number
}

export interface VideoResourceSplitResult {
  videoId: number
  resourceId: number
}

export interface VideoResourceLinkCheckResult {
  ok: boolean
  status?: number
  sizeBytes?: number | null
  error?: string
}

/** Explicit confirmation that removing the last resource keeps the canonical video. */
export type LastVideoResourceRemovalMode = 'retain-video'

export interface VideoResourceRemovalResult {
  membershipRemoved?: boolean
  videoDeleted: boolean
  promotedResourceId: number | null
}

export type Video = z.infer<typeof videoSchema>

export type TagOrigin = 'manual' | 'scraped'

/** Fields rendered by a poster card; long descriptions and editing data stay in detail reads. */
export type VideoCard = z.infer<typeof videoCardSchema>

export type VideoTag = z.infer<typeof videoTagSchema>

export type VideoAsset = z.infer<typeof videoAssetSchema>

export type VideoExternalStats = z.infer<typeof videoExternalStatsSchema>

export interface VideoSampleImportInput {
  source: 'file' | 'url'
  sourcePath?: string | null
  remoteUrl?: string | null
}

export type VideoDetail = z.infer<typeof videoDetailSchema>

export type StoredVideoDetail = Omit<VideoDetail, 'resources'> & {
  resources: VideoResource[]
}

/** Maximum number of videos accepted by one `video:list` IPC request. */
export const VIDEO_LIST_PAGE_LIMIT_MAX = 200

export const CENSORSHIP_FILTERS = ['censored', 'uncensored', 'unmarked'] as const
export const PLAYBACK_EDITIONS = ['original', 'leaked', 'decensored'] as const
export const VR_PROJECTIONS = ['vr', 'vr180', 'vr360'] as const

export function isVrProjection(value: string | null | undefined): value is typeof VR_PROJECTIONS[number] {
  return VR_PROJECTIONS.some(projection => projection === value)
}

export const PLAYBACK_FEATURES = ['vr', 'flat', 'multiple', 'multipart', 'missing'] as const
/** Older desktop clients send the release or edition in the single playback field. */
export const PLAYBACK_FILTERS = ['censored', 'uncensored', ...PLAYBACK_EDITIONS, ...PLAYBACK_FEATURES] as const
export type PlaybackFilter = typeof PLAYBACK_FILTERS[number]

export function resolvePlaybackFilters(filters: {
  censorship?: string | null
  edition?: string | null
  playback?: string | null
}) {
  const legacy = PLAYBACK_FILTERS.find(value => value === filters.playback)
  return {
    censorship: CENSORSHIP_FILTERS.find(value => value === filters.censorship)
      ?? CENSORSHIP_FILTERS.find(value => value === legacy),
    edition: PLAYBACK_EDITIONS.find(value => value === filters.edition)
      ?? PLAYBACK_EDITIONS.find(value => value === legacy),
    playback: PLAYBACK_FEATURES.find(value => value === legacy)
  }
}

export interface VideoQuery {
  censorship?: typeof CENSORSHIP_FILTERS[number]
  edition?: typeof PLAYBACK_EDITIONS[number]
  playback?: PlaybackFilter
  search?: string
  exactCode?: string
  hasNotes?: boolean
  scrapedStatus?: ScrapedStatus | 'all'
  minRating?: number
  year?: number | 'all'
  actressId?: number
  tagId?: number
  tagIds?: number[]
  makerOrganizationId?: number
  publisherOrganizationId?: number
  seriesId?: number
  directorId?: number
  codePrefix?: string
  /** OR filter; `none` matches videos with zero resource rows. */
  resourceKinds?: VideoResourceFilter[]
  pendingScrape?: VideoPendingScrapeFilter
  sortBy?: 'add_time' | 'release_date' | 'rating' | 'external_rating' | 'code'
  sortDir?: 'asc' | 'desc'
  limit?: number
  offset?: number
}

export const VIDEO_FIELD_UPDATE_KEYS = [
  'title',
  'summary',
  'release_date',
  'duration_seconds'
] as const

export type VideoFieldUpdateInput = Partial<
  Pick<Video, (typeof VIDEO_FIELD_UPDATE_KEYS)[number]>
>

export interface ExternalRatingEditInput {
  /** Null creates a source; an existing source identifies the row being edited. */
  originalSource: string | null
  sourceUrl?: string | null
  source: string
  ratingAverage: number | null
  ratingCount: number | null
}

export interface VideoEditInput {
  externalRatings?: {
    deletedSources: string[]
    defaultSource: string | null
    entries?: ExternalRatingEditInput[]
  }
  title?: string | null
  summary?: string | null
  release_date?: string | null
  makerOrganization?: OrganizationAssignmentInput | null
  publisherOrganization?: OrganizationAssignmentInput | null
  directorAssignment?: DirectorAssignmentInput | null
  seriesAssignment?: SeriesAssignmentInput | null
  duration_seconds?: number | null
  rating?: number
  tags?: string[]
  actressesFemale?: string[]
  actressesMale?: string[]
  /** Desktop-only opaque reference, consumed before mapping to a catalog operation. */
  coverFrameId?: string
  coverSourcePath?: string
  removeCover?: boolean
  links?: RelatedLinkInput[]
}

export interface VideoListResult {
  items: Video[]
  total: number
}

export interface CorrectImportResult {
  code: string
  previousCode: string
  mergedIntoId?: number
  /** The rename was not applied; the caller must warn before retrying with discard enabled. */
  pendingDiscardRequired?: boolean
}
