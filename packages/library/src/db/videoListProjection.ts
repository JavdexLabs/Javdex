import type { Video, VideoCard, VideoResourceKind } from '@shared/videoTypes'
import { pendingVideoScrapeSql, personalVideoSql } from './videoPredicates'

const VIDEO_RESOURCE_KINDS = new Set<VideoResourceKind>([
  'local',
  'direct',
  'web',
  'magnet',
  'ed2k'
])

function builtinMembershipSelect(alias: string): string {
  return `EXISTS (SELECT 1 FROM playlist_video pv JOIN playlists p ON p.id = pv.playlist_id
    WHERE pv.video_id = ${alias}.id AND p.system_kind = 'favorites') AS is_favorite,
    EXISTS (SELECT 1 FROM playlist_video pv JOIN playlists p ON p.id = pv.playlist_id
    WHERE pv.video_id = ${alias}.id AND p.system_kind = 'watch_later') AS is_watch_later`
}

type ProjectionRow<T> = Omit<T, 'personal' | 'resource_kinds' | 'has_pending_scrape'> & {
  is_personal: number
  playback_json: string
  resource_kinds_csv: string | null
  has_pending_scrape: number | boolean
}

export type VideoListProjectionRow = ProjectionRow<Video>
export type VideoCardProjectionRow = ProjectionRow<VideoCard>

// Unscoped cards open the most recently added visible membership, just like
// scopeSql('all'). A version key only identifies a group inside that membership.
function preferredLibrary(videoAlias: string): string {
  return `(
  SELECT m.library_id FROM library_video_memberships m
  JOIN media_libraries l ON l.id = m.library_id
  WHERE m.video_id = ${videoAlias}.id AND m.is_hidden = 0 AND l.status = 'active'
  ORDER BY m.added_at DESC, m.library_id ASC LIMIT 1
)`
}

export function cardPlaybackSelect(videoAlias: string, libraryId = preferredLibrary(videoAlias)): string {
  return `(SELECT json_object(
      'version_count', COUNT(*),
      'default_edition', MAX(edition),
      'default_projection', MAX(projection),
      'default_quality', MAX(quality) FILTER (WHERE is_default),
      'mixed', MAX(mixed) FILTER (WHERE is_default),
      'has_other_decensored', MAX(decensored) FILTER (WHERE NOT is_default),
      'primary_resource_kind', MAX(primary_kind)
    ) FROM (
      SELECT MAX(r.is_primary) AS is_default,
             MAX(r.edition) FILTER (WHERE r.is_primary) AS edition,
             MAX(r.projection) FILTER (WHERE r.is_primary) AS projection,
             MAX(r.edition = 'decensored') AS decensored,
             MAX(r.kind) FILTER (WHERE r.is_primary) AS primary_kind,
             MIN(TRIM(COALESCE(r.quality, ''))) AS quality,
             COUNT(DISTINCT NULLIF(TRIM(r.quality), '') COLLATE NOCASE) > 1 AS mixed
      FROM video_resources r
      WHERE r.video_id = ${videoAlias}.id AND r.library_id = ${libraryId}
      GROUP BY COALESCE(r.version_key, r.id)
    )) AS playback_json`
}

export function cardPlaybackFields(json: string) {
  const row = JSON.parse(json) as {
    version_count: number
    default_edition: string | null
    default_projection: string | null
    default_quality: string | null
    mixed: number | null
    has_other_decensored: number | null
    primary_resource_kind: VideoResourceKind | null
  }
  const quality = row.mixed ? '混合清晰度' : row.default_quality
  return {
    version_count: row.version_count,
    ...(row.default_edition ? { default_edition: row.default_edition } : {}),
    ...(row.default_projection ? { default_projection: row.default_projection } : {}),
    ...(quality ? { default_quality: quality } : {}),
    ...(row.has_other_decensored ? { has_other_decensored: true } : {}),
    primary_resource_kind: row.primary_resource_kind
  }
}

/** Classification names are read-model projections; videos persist only stable entity ids. */
export function videoClassificationSelectExtras(videoAlias = 'v'): string {
  return `, ${builtinMembershipSelect(videoAlias)},
    (SELECT o.main_name FROM organizations o WHERE o.id = ${videoAlias}.maker_organization_id) AS maker,
    (SELECT o.main_name FROM organizations o WHERE o.id = ${videoAlias}.publisher_organization_id) AS publisher,
    (SELECT s.main_name FROM series s WHERE s.id = ${videoAlias}.series_id) AS series,
    (SELECT d.main_name FROM directors d WHERE d.id = ${videoAlias}.director_id) AS director,
    ${pendingVideoScrapeSql(videoAlias)} AS has_pending_scrape`
}

/** Shared projection for every surface that renders a video card. */
export function videoListSelectExtras(videoAlias = 'v'): string {
  return `${videoClassificationSelectExtras(videoAlias)},
    (SELECT COUNT(*)
     FROM video_resources vr
     WHERE vr.video_id = ${videoAlias}.id) AS resource_count,
    ${cardSourceSelect(videoAlias)}`
}

function cardSourceSelect(videoAlias: string): string {
  return `${personalVideoSql(videoAlias)} AS is_personal,
    ${cardPlaybackSelect(videoAlias)},
    (SELECT COUNT(*) FROM video_notes n LEFT JOIN video_resources r ON n.resource_id = r.id
      WHERE n.video_id = ${videoAlias}.id AND n.deleted_at IS NULL
        AND (n.start_ms IS NULL OR r.library_id = ${preferredLibrary(videoAlias)})) AS note_count,
    (SELECT group_concat(resource_kind, ',')
     FROM (
       SELECT vr.kind AS resource_kind,
              MAX(vr.is_primary) AS has_primary,
              MIN(vr.add_time) AS first_added,
              MIN(vr.id) AS first_id
       FROM video_resources vr
       WHERE vr.video_id = ${videoAlias}.id
       GROUP BY vr.kind
       ORDER BY has_primary DESC, first_added ASC, first_id ASC
     )) AS resource_kinds_csv`
}

export function videoCardSelect(videoAlias = 'v'): string {
  return `${videoAlias}.id, ${videoAlias}.code, ${videoAlias}.title, ${videoAlias}.cover_path, ${videoAlias}.release_date,
    ${videoAlias}.scraped_status, ${videoAlias}.original_censorship, ${builtinMembershipSelect(videoAlias)},
    ${pendingVideoScrapeSql(videoAlias)} AS has_pending_scrape,
    ${cardSourceSelect(videoAlias)}`
}

function hydrateVideoRow<T extends VideoCardProjectionRow>(row: T) {
  const { is_personal, playback_json, resource_kinds_csv, has_pending_scrape, ...video } = row
  return {
    ...video,
    ...cardPlaybackFields(playback_json),
    personal: Boolean(is_personal),
    has_pending_scrape: Boolean(has_pending_scrape),
    resource_kinds: (resource_kinds_csv?.split(',') ?? []).filter(
      (kind): kind is VideoResourceKind => VIDEO_RESOURCE_KINDS.has(kind as VideoResourceKind)
    )
  }
}

export function hydrateVideoCardRows(rows: VideoCardProjectionRow[]): VideoCard[] {
  return rows.map(row => {
    const { original_censorship, ...card } = hydrateVideoRow(row)
    return original_censorship ? { ...card, original_censorship } : card
  })
}

export function hydrateVideoListRows(rows: VideoListProjectionRow[]): Video[] {
  return rows.map(hydrateVideoRow)
}
