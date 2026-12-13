import type Database from 'better-sqlite3'
import type { LibraryOverviewStats } from '@shared/libraryTypes'
import { getDb } from './database'
import { BATCH_SCRAPE_ELIGIBLE_SQL, personalVideoSql } from './videoPredicates'

export function getLibraryOverviewStats(
  database: Database.Database = getDb()
): LibraryOverviewStats {
  const db = database

  const videos = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE personal) AS personal,
              COUNT(*) FILTER (WHERE eligible) AS eligible,
              COUNT(*) FILTER (WHERE status = 1 AND NOT personal) AS scraped,
              COUNT(*) FILTER (WHERE status = 0 AND eligible) AS unscraped,
              COUNT(*) FILTER (WHERE status = 2 AND NOT personal) AS failed
       FROM (
         SELECT v.scraped_status AS status,
                CASE WHEN v.code = '' THEN ${personalVideoSql('v')} ELSE 0 END AS personal,
                ${BATCH_SCRAPE_ELIGIBLE_SQL} AS eligible
         FROM videos v
       )`
    )
    .get() as LibraryOverviewStats['videos']

  const actressRow = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN gender = 'male' THEN 1 ELSE 0 END) AS male,
              SUM(CASE WHEN gender IS NULL OR gender = 'female' THEN 1 ELSE 0 END) AS female,
              SUM(
                CASE
                  WHEN (gender IS NULL OR gender = 'female') AND scraped_status = 1 THEN 1
                  ELSE 0
                END
              ) AS scraped,
              SUM(
                CASE
                  WHEN (gender IS NULL OR gender = 'female') AND scraped_status = 2 THEN 1
                  ELSE 0
                END
              ) AS failed,
              SUM(
                CASE
                  WHEN (gender IS NULL OR gender = 'female') AND scraped_status = 0 THEN 1
                  ELSE 0
                END
              ) AS unscraped
       FROM actresses`
    )
    .get() as {
    total: number
    male: number
    female: number
    scraped: number
    failed: number
    unscraped: number
  }

  const playlists = (db.prepare('SELECT COUNT(*) AS n FROM playlists').get() as { n: number }).n
  const tags = (db.prepare('SELECT COUNT(*) AS n FROM tags').get() as { n: number }).n
  const galleryAssets = (
    db.prepare('SELECT COUNT(*) AS n FROM actress_gallery_assets').get() as { n: number }
  ).n

  const facetCounts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM directors) AS director,
         (SELECT COUNT(*) FROM organization_roles WHERE role = 'maker') AS maker,
         (SELECT COUNT(*) FROM organization_roles WHERE role = 'publisher') AS publisher,
         (SELECT COUNT(*) FROM series) AS series`
    )
    .get() as { director: number; maker: number; publisher: number; series: number }

  return {
    videos,
    actresses: {
      total: actressRow.total,
      female: actressRow.female,
      male: actressRow.male,
      scraped: actressRow.scraped,
      failed: actressRow.failed,
      unscraped: actressRow.unscraped
    },
    playlists,
    tags,
    galleryAssets,
    facets: {
      directors: facetCounts.director,
      makers: facetCounts.maker,
      publishers: facetCounts.publisher,
      series: facetCounts.series
    }
  }
}
