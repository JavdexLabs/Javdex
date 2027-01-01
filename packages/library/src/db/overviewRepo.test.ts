import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeDatabase, getDb, initDatabaseAtPath } from './database'
import { createMediaLibrary } from './mediaLibraryRepo'
import { insertTestVideoWithFile } from './testVideoFixtures'
import { getLibraryOverviewStats } from './overviewRepo'
import { countVideosForBatchScrape } from './videoRepo'

let tempRoot: string | null = null

function setupEmptyDb(): void {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-overview-'))
  initDatabaseAtPath(path.join(tempRoot, 'library.db'))
}

function setupDb(): void {
  setupEmptyDb()
  const db = getDb()
  insertTestVideoWithFile(db, {
    code: 'A-1',
    filePath: 'a.mp4',
    scrapedStatus: 1,
    director: 'Director A'
  })
  insertTestVideoWithFile(db, { code: 'B-1', filePath: 'b.mp4', scrapedStatus: 0 })
  insertTestVideoWithFile(db, { code: 'C-1', filePath: 'c.mp4', scrapedStatus: 2 })

  // Female scope covers cumulative three-state; male is counted but outside coverage.
  db.prepare(
    `INSERT INTO actresses (main_name, gender, scraped_status, last_scraped_at)
     VALUES ('Alice', 'female', 1, '2024-01-01T00:00:00.000Z')`
  ).run()
  db.prepare(
    `INSERT INTO actresses (main_name, gender, scraped_status, last_scraped_at)
     VALUES ('Carol', 'female', 0, NULL)`
  ).run()
  // Failed with no success time — must still count as failed, not unscraped.
  db.prepare(
    `INSERT INTO actresses (main_name, gender, scraped_status, last_scraped_at)
     VALUES ('Dana', 'female', 2, NULL)`
  ).run()
  // Stale timestamp must not make an unscraped actress look successful.
  db.prepare(
    `INSERT INTO actresses (main_name, gender, scraped_status, last_scraped_at)
     VALUES ('Eve', NULL, 0, '2023-06-01T00:00:00.000Z')`
  ).run()
  db.prepare(
    `INSERT INTO actresses (main_name, gender, scraped_status, last_scraped_at)
     VALUES ('Bob', 'male', 1, '2024-02-01T00:00:00.000Z')`
  ).run()

  db.prepare(`INSERT INTO tags (name) VALUES ('Drama')`).run()
  db.prepare(`INSERT INTO playlists (name) VALUES ('Favorites')`).run()
}

afterEach(() => {
  closeDatabase()
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

describe('getLibraryOverviewStats', () => {
  it('returns aggregate library counts', () => {
    setupDb()
    const stats = getLibraryOverviewStats()
    assert.deepEqual(stats.videos, {
      total: 3, personal: 0, eligible: 3, scraped: 1, unscraped: 1, failed: 1
    })
    assert.deepEqual(stats.actresses, {
      total: 5,
      female: 4,
      male: 1,
      scraped: 1,
      failed: 1,
      unscraped: 2
    })
    assert.equal(
      stats.actresses.scraped + stats.actresses.failed + stats.actresses.unscraped,
      stats.actresses.female
    )
    assert.equal(stats.playlists, 2, 'only favorites and the shared playlist count toward the catalog')
    assert.equal(stats.tags, 1)
    assert.equal(stats.galleryAssets, 0)
    assert.deepEqual(stats.facets, { directors: 1, makers: 0, publishers: 0, series: 0 })
  })

  it('counts personal videos only in the catalog total, regardless of stored scrape status', () => {
    setupEmptyDb()
    const db = getDb()
    const empty = { total: 0, personal: 0, eligible: 0, scraped: 0, unscraped: 0, failed: 0 }
    assert.deepEqual(getLibraryOverviewStats(db).videos, empty)
    const library = createMediaLibrary({ name: '旅行', productionType: 'personal' })
    for (const status of [0, 1, 2]) {
      insertTestVideoWithFile(db, {
        libraryId: library.id, code: '', filePath: `trip-${status}.mp4`, scrapedStatus: status
      })
    }
    assert.deepEqual(getLibraryOverviewStats(db).videos, { ...empty, total: 3, personal: 3 })
    insertTestVideoWithFile(db, { code: 'A-1', filePath: 'a.mp4', scrapedStatus: 1 })
    assert.deepEqual(getLibraryOverviewStats(db).videos, {
      ...empty, total: 4, personal: 3, eligible: 1, scraped: 1
    })
  })

  it('matches batch targets when pending reviews are added and cleared in a mixed catalog', () => {
    setupDb()
    const db = getDb()
    const library = createMediaLibrary({ name: '旅行', productionType: 'personal' })
    insertTestVideoWithFile(db, { libraryId: library.id, code: '', filePath: 'trip.mp4' })
    insertTestVideoWithFile(db, { code: '', filePath: 'no-code.mp4' })
    db.exec(`INSERT INTO pending_video_scrapes (
      video_id, selected_fields_json, applicable_fields_json, update_mode,
      request_json, warnings_json, created_at, updated_at
    ) SELECT id, '[]', '[]', 'replace', '{}', '[]', '2026-01-01', '2026-01-01'
      FROM videos WHERE code <> ''`)
    for (const pending of [true, false]) {
      if (!pending) db.exec('DELETE FROM pending_video_scrapes')
      const { videos } = getLibraryOverviewStats(db)
      assert.deepEqual(videos, {
        total: 5, personal: 1, eligible: pending ? 0 : 3,
        scraped: 1, unscraped: pending ? 0 : 1, failed: 1
      })
      assert.equal(videos.unscraped, countVideosForBatchScrape({ status: 0 }))
      assert.equal(videos.eligible, countVideosForBatchScrape({ status: 'all' }))
    }
  })

  it('counts actress cumulative status from scraped_status, not last_scraped_at', () => {
    setupDb()
    const db = getDb()
    // Promote Carol to failed without writing a success time.
    db.prepare(`UPDATE actresses SET scraped_status = 2 WHERE main_name = 'Carol'`).run()
    // Clear Alice's success time while keeping scraped_status = success.
    db.prepare(`UPDATE actresses SET last_scraped_at = NULL WHERE main_name = 'Alice'`).run()

    const stats = getLibraryOverviewStats()
    assert.equal(stats.actresses.scraped, 1)
    assert.equal(stats.actresses.failed, 2)
    assert.equal(stats.actresses.unscraped, 1)
    assert.equal(
      stats.actresses.scraped + stats.actresses.failed + stats.actresses.unscraped,
      stats.actresses.female
    )
  })
})
