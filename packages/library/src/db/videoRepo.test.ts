import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MEDIA_LIBRARY_ID } from '@shared/mediaLibraryTypes'
import { buildVideoResourceSourceIdentity } from '@library/videoResourceIdentity'
import { closeDatabase, getDb, initDatabaseAtPath } from './database'
import { createMediaLibrary } from './mediaLibraryRepo'
import { setRecognitionOverrides } from './editionRecognitionSettings'
import { insertTestVideoWithFile } from './testVideoFixtures'
import { playbackDraft, playbackSnapshot } from '@shared/playbackVersions'
import { savePlaybackPlan } from './playbackVersions'
import { addAlias, upsertActressFromScrape } from './actressRepo'
import {
  addManualVideoTag,
  clearVideoMetadataRecord,
  countVideosForBatchScrape,
  deleteVideoSampleAsset,
  editVideoRecord,
  getVideoDetail,
  getPrimaryVideoResource,
  getVideoById,
  importVideoLinkResourceRecord,
  insertLocalVideoResource,
  listVideoResources,
  listVideos,
  listVideosForBatchScrape,
  markScrapeFailed,
  markScrapeSucceeded,
  removeManualVideoTag,
  setVideoPosterPath,
  setPrimaryVideoResource,
  splitVideoResourceRecord,
  updateVideoFields
} from './videoRepo'

let tempRoot: string | null = null

function setupDb(): void {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-video-repo-'))
  process.env.JAVDEX_TEST_USER_DATA = tempRoot
  initDatabaseAtPath(path.join(tempRoot, 'library.db'))
  const db = getDb()
  insertTestVideoWithFile(db, {
    code: 'IPX-535',
    filePath: 'a.mp4',
    title: 'First',
    rating: 5,
    releaseDate: '2024-01-02',
    maker: 'Maker A',
    series: 'Series A',
    director: 'Director A',
    scrapedStatus: 1,
    addTime: '2024-01-03'
  })
  insertTestVideoWithFile(db, {
    code: 'MUKD-501',
    filePath: 'b.mp4',
    title: 'Second',
    rating: 3,
    releaseDate: '2023-05-06',
    maker: 'Maker B',
    series: 'Series B',
    director: 'Director B',
    scrapedStatus: 0,
    addTime: '2024-01-04'
  })

  db.prepare('INSERT INTO tags (name) VALUES (?)').run('Drama')
  db.prepare('INSERT INTO tags (name) VALUES (?)').run('HD')
  const drama = db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama') as { id: number }
  const hd = db.prepare('SELECT id FROM tags WHERE name = ?').get('HD') as { id: number }
  db.prepare('INSERT INTO video_tag (video_id, tag_id) VALUES (?, ?)').run(1, drama.id)
  db.prepare('INSERT INTO video_tag (video_id, tag_id) VALUES (?, ?)').run(1, hd.id)
  db.prepare('INSERT INTO video_tag (video_id, tag_id) VALUES (?, ?)').run(2, drama.id)
}

afterEach(() => {
  closeDatabase()
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})





it('resolves manual links with the destination library rules even for a shared video', () => {
  setupDb()
  const other = createMediaLibrary({ name: 'Other', config: { editionRecognition: {
    enabled: true, unmatched: 'unmarked', decensoredTags: ['DU'], leakedTags: ['LX']
  } } })
  const link = (name: string, displayName: string | null = null) => ({
    kind: 'direct' as const, locator: 'https://example.test/' + name, resourceKey: 'http:' + name,
    sizeBytes: null, displayName
  })
  const added = importVideoLinkResourceRecord({
    code: 'ABC-123', libraryId: 1, target: { kind: 'new' }, resources: [link('clip-du.mp4')]
  })
  assert.ok('videoId' in added)
  const { videoId } = added
  importVideoLinkResourceRecord({
    code: 'ABC-123', libraryId: other.id, target: { kind: 'existing', videoId },
    resources: [link('clip-du.mp4'), link('mirror-DU.mp4', 'file-Lx'), link('clip-UC.mp4')]
  })
  assert.equal(listVideoResources(1, videoId)[0].edition, 'original')
  assert.deepEqual(listVideoResources(other.id, videoId).sort((a,b) => a.id - b.id).map(row => row.edition),
    ['decensored', 'leaked', null])
  setRecognitionOverrides(getDb(), other.id, { uncensoredPrefixes: ['XYZ'] })
  const fresh = importVideoLinkResourceRecord({
    code: 'XYZ-321', libraryId: other.id, target: { kind: 'new' }, resources: [link('new-LX.mp4')]
  })
  assert.ok('videoId' in fresh)
  assert.equal(getDb().prepare('SELECT original_censorship FROM videos WHERE id=?').pluck().get(fresh.videoId), 'uncensored')
  assert.equal(listVideoResources(other.id, fresh.videoId)[0].edition, 'original')
  setRecognitionOverrides(getDb(), other.id, { originalRecognitionEnabled: false })
  const paused = importVideoLinkResourceRecord({
    code: 'XYZ-322', libraryId: other.id, target: { kind: 'new' }, resources: [link('paused-LX.mp4')]
  })
  assert.ok('videoId' in paused)
  assert.equal(getVideoById(paused.videoId)!.original_censorship, null)
  assert.equal(listVideoResources(other.id, paused.videoId)[0].edition, null)
  const unaffected = importVideoLinkResourceRecord({
    code: 'XYZ-323', libraryId: 1, target: { kind: 'new' }, resources: [link('active-UC.mp4')]
  })
  assert.ok('videoId' in unaffected)
  assert.equal(getVideoById(unaffected.videoId)!.original_censorship, 'censored')
  assert.equal(listVideoResources(1, unaffected.videoId)[0].edition, 'decensored')
})

it('uses the shared manual release when adding links across libraries and splitting a version', () => {
  setupDb()
  const code = 'FC2-PPV-1234567'
  const link = (name: string) => ({
    kind: 'direct' as const, locator: 'https://example.test/' + name, resourceKey: 'http:' + name,
    sizeBytes: null, displayName: null
  })
  const added = importVideoLinkResourceRecord({
    code, libraryId: 1, target: { kind: 'new' }, resources: [link('file-UC.mp4'), link('file.mp4')]
  })
  assert.ok('videoId' in added)
  const { videoId } = added
  assert.equal(getVideoById(videoId)!.original_censorship, null)
  const rows = listVideoResources(1, videoId)
  assert.deepEqual(rows.map(row => row.edition), [null, null])
  assert.equal(rows.filter(row => row.is_primary).length, 1)
  const versions = playbackDraft(rows)
  savePlaybackPlan(getDb(), { libraryId: 1, videoId, original: 'censored', versions,
    snapshot: playbackSnapshot(rows) })
  const other = createMediaLibrary({ name: 'Other' })
  importVideoLinkResourceRecord({
    code, libraryId: other.id, target: { kind: 'existing', videoId },
    resources: [link('new-C.mp4'), link('new-UC.mp4')]
  })
  const shared = listVideoResources(other.id, videoId)
  assert.equal(shared.find(row => row.is_primary)!.edition, 'original')
  const alternate = shared.find(row => !row.is_primary)!
  assert.equal(alternate.edition, 'decensored')
  const split = splitVideoResourceRecord(other.id, videoId, alternate.id)
  assert.equal(getVideoById(split.videoId)!.original_censorship, 'censored')
  assert.equal(listVideoResources(other.id, split.videoId)[0].edition, 'decensored')
  assert.equal(listVideoResources(1, videoId).find(row => row.id === versions[0].parts[0].id)!.edition, null)
})

describe('videoRepo.scrapeStatus', () => {
  it('keeps personal edits independent of scrape status and imported metadata', () => {
    setupDb()
    const library = createMediaLibrary({ name: '旅行', productionType: 'personal' })
    const { videoId } = insertTestVideoWithFile(getDb(), {
      libraryId: library.id, code: '', title: '海边', filePath: '海边.mp4',
      director: '本地资料', rating: 4, releaseDate: '2025-06'
    })
    addManualVideoTag(videoId, '夏天')
    editVideoRecord(videoId, { title: '海边散步', summary: '夏日' })
    const video = getVideoDetail(videoId)!
    assert.equal(video.title, '海边散步')
    assert.equal(video.summary, '夏日')
    assert.equal(video.scraped_status, 0)
    assert.equal(video.director, '本地资料')
    assert.equal(video.rating, 4)
    assert.deepEqual(video.tags.map(tag => tag.name), ['夏天'])
    assert.equal(video.release_date, '2025-06')
  })

  it('does not downgrade an already scraped video when a later scrape fails', () => {
    setupDb()
    const db = getDb()

    markScrapeFailed(1)
    markScrapeFailed(2)

    const rows = db
      .prepare('SELECT id, scraped_status FROM videos ORDER BY id')
      .all() as Array<{ id: number; scraped_status: number }>
    assert.deepEqual(rows, [
      { id: 1, scraped_status: 1 },
      { id: 2, scraped_status: 2 }
    ])
  })

  it('can manually mark an unscraped or failed video as scraped', () => {
    setupDb()
    const db = getDb()
    markScrapeFailed(2)

    markScrapeSucceeded(2)

    const row = db
      .prepare('SELECT scraped_status, last_scraped_at, updated_at FROM videos WHERE id = ?')
      .get(2) as { scraped_status: number; last_scraped_at: string | null; updated_at: string | null }
    assert.equal(row.scraped_status, 1)
    assert.ok(row.last_scraped_at)
    assert.ok(row.updated_at)
  })
})

describe('videoRepo.listVideos', () => {
  it('sorts by the default external rating, keeps unrated videos last and paginates consistently', () => {
    setupDb()
    const db = getDb()
    insertTestVideoWithFile(db, { code: 'TEST-003', filePath: 'c.mp4' })
    db.prepare(`INSERT INTO video_external_stats
      (video_id, source, rating_average, is_default, fetched_at) VALUES
      (1, 'chosen', 3, 1, '2024-01-01'),
      (1, 'newer', 10, 0, '2025-01-01'),
      (2, 'older', 1, 0, '2024-01-01'),
      (2, 'newest', 8, 0, '2025-01-01')`).run()
    const ids = (dir: 'asc' | 'desc'): number[] => listVideos({ sortBy: 'external_rating', sortDir: dir }).items.map((v) => v.id)
    assert.deepEqual(ids('desc'), [2, 1, 3])
    assert.deepEqual(ids('asc'), [1, 2, 3])
    assert.deepEqual(listVideos({ sortBy: 'external_rating', sortDir: 'desc', limit: 1, offset: 1 }).items.map((v) => v.id), [1])
  })
  it('rejects attempts to restore classification text storage through generic updates', () => {
    setupDb()
    assert.throws(
      () => updateVideoFields(1, { maker: 'Legacy Maker' } as never),
      /更新参数无效/
    )
    assert.equal(listVideos({ makerOrganizationId: 1 }).items[0]?.maker, 'Maker A')
  })

  it('sorts and paginates videos', () => {
    setupDb()
    const page = listVideos({ sortBy: 'add_time', sortDir: 'desc', limit: 1, offset: 0 })

    assert.equal(page.total, 2)
    assert.equal(page.items.length, 1)
    assert.equal(page.items[0].code, 'MUKD-501')
  })

  it('sorts facet videos by release date desc with missing dates last', () => {
    setupDb()
    const db = getDb()
    insertTestVideoWithFile(db, {
      code: 'NEW-001',
      filePath: 'c.mp4',
      title: 'No date',
      director: 'Director A',
      releaseDate: null,
      scrapedStatus: 1,
      addTime: '2024-06-01'
    })

    const directorId = (db.prepare("SELECT id FROM directors WHERE main_name = 'Director A'").get() as {
      id: number
    }).id
    const result = listVideos({ directorId, sortBy: 'release_date', sortDir: 'desc' })

    assert.equal(result.total, 2)
    assert.deepEqual(
      result.items.map((video) => video.code),
      ['IPX-535', 'NEW-001']
    )
  })

  it('filters by status, year and facet fields', () => {
    setupDb()
    const db = getDb()
    const makerOrganizationId = (
      db.prepare("SELECT id FROM organizations WHERE main_name = 'Maker A'").get() as { id: number }
    ).id
    const result = listVideos({
      scrapedStatus: 1,
      year: 2024,
      makerOrganizationId,
      sortBy: 'code',
      sortDir: 'asc'
    })

    assert.equal(result.total, 1)
    assert.equal(result.items[0].code, 'IPX-535')
  })

  it('applies multi-tag AND filters', () => {
    setupDb()
    const db = getDb()
    const tags = db.prepare('SELECT id, name FROM tags ORDER BY name').all() as {
      id: number
      name: string
    }[]
    const result = listVideos({ tagIds: tags.map((t) => t.id) })

    assert.equal(result.total, 1)
    assert.equal(result.items[0].code, 'IPX-535')
  })

  it('filters resource kinds with OR semantics and treats no-resource as zero rows', () => {
    setupDb()
    const db = getDb()
    db.prepare(
      `INSERT INTO video_resources
         (library_id, video_id, kind, locator, resource_key, is_primary, add_time)
       VALUES (1, 1, 'direct', 'https://cdn.example.test/IPX-535.mp4', 'http:ipx-direct', 0, '2024-02-01')`
    ).run()
    db.prepare(
      `INSERT INTO videos (code, scraped_status, add_time)
       VALUES ('EMPTY-001', 0, '2024-02-02')`
    ).run()

    const result = listVideos({ resourceKinds: ['direct', 'none'], sortBy: 'code', sortDir: 'asc' })

    assert.equal(result.total, 2)
    assert.deepEqual(
      result.items.map((video) => video.code),
      ['EMPTY-001', 'IPX-535']
    )
    assert.deepEqual(listVideos({ resourceKinds: ['none'] }).items.map((video) => video.code), [
      'EMPTY-001'
    ])
  })

  it('projects resource count and primary-first deduplicated resource kinds', () => {
    setupDb()
    const db = getDb()
    db.prepare('UPDATE video_resources SET is_primary = 0 WHERE video_id = 1').run()
    db.prepare(
      `INSERT INTO video_resources
         (library_id, video_id, kind, locator, resource_key, is_primary, add_time)
       VALUES
         (1, 1, 'direct', 'https://cdn.example.test/one.mp4', 'http:one', 0, '2024-02-01'),
         (1, 1, 'web', 'https://example.test/watch/1', 'http:web-one', 1, '2024-03-01'),
         (1, 1, 'direct', 'https://cdn.example.test/two.mp4', 'http:two', 0, '2024-04-01')`
    ).run()

    const [video] = listVideos({ search: 'IPX-535' }).items

    assert.equal(video.resource_count, 4)
    assert.deepEqual(video.resource_kinds, ['web', 'local', 'direct'])
    assert.equal('file_count' in video, false)
    assert.equal('primary_file_path' in video, false)
  })

  it('searches videos by actress alias', () => {
    setupDb()
    const db = getDb()
    const actressId = upsertActressFromScrape('Yui Hatano', null)
    addAlias(actressId, '波多野結衣')
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, actressId)

    const byMain = listVideos({ search: 'Hatano' })
    assert.equal(byMain.total, 1)
    assert.equal(byMain.items[0].code, 'IPX-535')

    const byAlias = listVideos({ search: '波多野' })
    assert.equal(byAlias.total, 1)
    assert.equal(byAlias.items[0].code, 'IPX-535')
  })

  it('preserves SQL LIKE pattern matching in the video search actress branch', () => {
    setupDb()
    const db = getDb()
    const actressId = upsertActressFromScrape('Pattern Actress', null)
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(2, actressId)

    const result = listVideos({ search: 'Pattern_Actress' })

    assert.equal(result.total, 1)
    assert.equal(result.items[0].code, 'MUKD-501')
  })

  it('excludes migrated pending actress names from video search', () => {
    setupDb()
    const db = getDb()
    const actressId = upsertActressFromScrape('Pending Holder', null)
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, actressId)
    db.prepare(
      "INSERT INTO actress_names (actress_id, name, type, is_primary) VALUES (?, ?, 'alias', 0)"
    ).run(actressId, 'Ambiguous Pending')
    db.prepare(
      `INSERT INTO pending_actress_name_claims
         (normalized_name, actress_id, name, type, is_primary)
       VALUES (?, ?, ?, 'alias', 0)`
    ).run('ambiguouspending', actressId, 'Ambiguous Pending')

    assert.equal(listVideos({ search: 'Ambiguous Pending' }).total, 0)
  })
})



describe('videoRepo.getVideoDetail', () => {
  it('lists female cast before male cast', () => {
    setupDb()
    const db = getDb()
    db.prepare('INSERT INTO actresses (main_name, gender) VALUES (?, ?)').run('Aaron', 'male')
    db.prepare('INSERT INTO actresses (main_name, gender) VALUES (?, ?)').run('Bella', 'female')
    db.prepare('INSERT INTO actresses (main_name, gender) VALUES (?, ?)').run('Charlie', 'male')
    const aaron = db.prepare('SELECT id FROM actresses WHERE main_name = ?').get('Aaron') as {
      id: number
    }
    const bella = db.prepare('SELECT id FROM actresses WHERE main_name = ?').get('Bella') as {
      id: number
    }
    const charlie = db.prepare('SELECT id FROM actresses WHERE main_name = ?').get('Charlie') as {
      id: number
    }
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, aaron.id)
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, bella.id)
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, charlie.id)

    const detail = getVideoDetail(1)
    assert.ok(detail)
    assert.deepEqual(
      detail.actresses.map((a) => a.main_name),
      ['Bella', 'Aaron', 'Charlie']
    )
  })

  it('includes external rating stats', () => {
    setupDb()
    const db = getDb()
    db.prepare(
      `INSERT INTO video_external_stats
         (video_id, source, rating_average, rating_count, fetched_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(1, 'JavDB', 8.5, 1234, '2024-06-01T12:00:00.000Z')

    const detail = getVideoDetail(1)
    assert.ok(detail)
    assert.equal(detail.external_stats.length, 1)
    assert.equal(detail.external_stats[0]?.source, 'JavDB')
    assert.equal(detail.external_stats[0]?.rating_average, 8.5)
    assert.equal(detail.external_stats[0]?.rating_count, 1234)
  })

  it('saves rating deletion and default selection atomically and rejects a deleted default', () => {
    setupDb()
    const db = getDb()
    const insert = db.prepare('INSERT INTO video_external_stats (video_id, source, rating_average) VALUES (?, ?, ?)')
    insert.run(1, 'A', 4)
    insert.run(1, 'B', 3)
    insert.run(2, 'Other', 2)
    assert.throws(() => editVideoRecord(1, {
      externalRatings: { deletedSources: ['A'], defaultSource: 'A' }
    }), /默认外部评分不存在/)
    assert.equal(getVideoDetail(1)!.external_stats.length, 2)
    assert.throws(() => editVideoRecord(1, {
      externalRatings: { deletedSources: [], defaultSource: 'Other' }
    }), /默认外部评分不存在/)
    editVideoRecord(1, { externalRatings: { deletedSources: [], defaultSource: 'A' } })
    editVideoRecord(1, { externalRatings: { deletedSources: ['A'], defaultSource: null } })
    assert.deepEqual(getVideoDetail(1)!.external_stats.map((s) => [s.source, s.is_default]), [['B', 1]])
    editVideoRecord(1, { externalRatings: { deletedSources: ['A'], defaultSource: 'B' } })
    assert.deepEqual(getVideoDetail(1)!.external_stats.map((s) => [s.source, s.is_default]), [['B', 1]])
    editVideoRecord(1, { externalRatings: { deletedSources: ['B'], defaultSource: null } })
    assert.equal(getVideoDetail(1)!.external_stats.length, 0)
    assert.equal(getVideoDetail(2)!.external_stats.length, 1)
  })

  it('adds and edits ratings, preserving row identity and fetch time through atomic source renames', () => {
    setupDb()
    const db = getDb()
    db.prepare(`INSERT INTO video_external_stats (video_id, source, rating_average, rating_count, fetched_at)
      VALUES (1, 'A', 4.275, 10, '2024-06-01'), (1, 'B', 3, NULL, '2024-05-01'), (2, 'A', 2, 5, NULL)`).run()
    db.exec("UPDATE video_external_stats SET source_url = 'https://site.test/' || source WHERE video_id = 1")
    const previous = getVideoDetail(1)!.external_stats
    editVideoRecord(1, { externalRatings: { deletedSources: [], defaultSource: 'B', entries: [
      { originalSource: 'A', source: 'B', ratingAverage: 4.5, ratingCount: null },
      { originalSource: 'B', source: 'A', ratingAverage: 3.5, ratingCount: 176 },
      { originalSource: null, source: 'Manual', ratingAverage: 8.5, ratingCount: 0 }
    ] } })
    const next = getVideoDetail(1)!.external_stats
    const b = next.find((rating) => rating.source === 'B')!
    assert.equal(b.id, previous.find((rating) => rating.source === 'A')!.id)
    assert.equal(b.fetched_at, '2024-06-01')
    assert.equal(b.source_url, 'https://site.test/A')
    assert.equal(next.find((rating) => rating.source === 'A')!.source_url, 'https://site.test/B')
    assert.equal(b.rating_count, null)
    assert.equal(b.is_default, 1)
    assert.deepEqual(next.find((rating) => rating.source === 'Manual')?.rating_average, 8.5)
    assert.equal(next.find((rating) => rating.source === 'Manual')?.fetched_at, null)
    assert.equal(getVideoDetail(2)!.external_stats[0].rating_average, 2)
  })

  it('rejects conflicting, invalid and stale rating edits without changing other metadata', () => {
    setupDb()
    const db = getDb()
    db.prepare("INSERT INTO video_external_stats (video_id, source, rating_average) VALUES (1, 'A', 4), (1, 'B', 3)").run()
    const previous = getVideoDetail(1)!
    const entry = { originalSource: 'A', source: 'Renamed', ratingAverage: 4.5, ratingCount: 10 }
    for (const entries of [
      [{ ...entry, source: 'B' }],
      [entry, { ...entry, source: 'Other' }],
      [{ ...entry, originalSource: 'Missing' }],
      [{ ...entry, ratingAverage: NaN }],
      [{ ...entry, sourceUrl: 'file:///tmp/movie' }],
      [{ ...entry, sourceUrl: 'https://user:pass@site.test/' }],
      [{ ...entry, ratingCount: 1.5 }],
      [{ ...entry, source: ' ' }]
    ]) {
      assert.throws(() => editVideoRecord(1, {
        title: 'Should not save', externalRatings: { deletedSources: [], defaultSource: null, entries }
      }))
      assert.deepEqual(getVideoDetail(1)!.external_stats, previous.external_stats)
      assert.equal(getVideoDetail(1)!.title, previous.title)
    }
    assert.throws(() => editVideoRecord(1, { title: 'Should not save', externalRatings: {
      deletedSources: ['B'], defaultSource: 'Missing', entries: [entry]
    } }), /默认外部评分不存在/)
    assert.deepEqual(getVideoDetail(1)!.external_stats, previous.external_stats)
    assert.equal(getVideoDetail(1)!.title, previous.title)
  })
})

describe('videoRepo.setPrimaryVideoResource', () => {
  it('automatically marks the first resource as primary', () => {
    setupDb()
    const db = getDb()
    const videoId = Number(
      db.prepare("INSERT INTO videos (code, scraped_status) VALUES ('EMPTY-001', 0)").run()
        .lastInsertRowid
    )

    const resourceId = insertLocalVideoResource({
      libraryId: DEFAULT_MEDIA_LIBRARY_ID,
      videoId,
      locator: 'first.mp4',
      sizeBytes: 1024
    })

    assert.ok(resourceId)
    assert.equal(getPrimaryVideoResource(DEFAULT_MEDIA_LIBRARY_ID, videoId)?.id, resourceId)
  })

  it('keeps the current primary when a requested primary insert is a duplicate', () => {
    setupDb()

    assert.equal(
      insertLocalVideoResource({
        libraryId: DEFAULT_MEDIA_LIBRARY_ID,
        videoId: 1,
        locator: 'a.mp4',
        sizeBytes: 1024,
        isPrimary: true
      }),
      null
    )
    assert.equal(getPrimaryVideoResource(DEFAULT_MEDIA_LIBRARY_ID, 1)?.locator, 'a.mp4')
  })

  it('marks one resource as primary and clears the previous primary', () => {
    setupDb()
    const db = getDb()
    const info = db
      .prepare(
        `INSERT INTO video_resources
           (library_id, video_id, kind, locator, resource_key, source_identity,
            size_bytes, is_primary, add_time)
         VALUES (?, ?, 'local', ?, ?, ?, ?, 0, ?)`
      )
      .run(
        DEFAULT_MEDIA_LIBRARY_ID,
        1,
        'alt.mp4',
        buildVideoResourceSourceIdentity({ kind: 'local', locator: 'alt.mp4' }),
        buildVideoResourceSourceIdentity({ kind: 'local', locator: 'alt.mp4' }),
        2048,
        '2024-01-05'
      )
    const altResourceId = Number(info.lastInsertRowid)

    setPrimaryVideoResource(DEFAULT_MEDIA_LIBRARY_ID, 1, altResourceId)

    const files = db
      .prepare('SELECT id, is_primary FROM video_resources WHERE video_id = 1 ORDER BY id')
      .all() as Array<{ id: number; is_primary: number }>
    assert.deepEqual(files, [
      { id: 1, is_primary: 0 },
      { id: altResourceId, is_primary: 1 }
    ])
    assert.equal(getPrimaryVideoResource(DEFAULT_MEDIA_LIBRARY_ID, 1)?.id, altResourceId)
  })
})

describe('videoRepo.posterPath', () => {
  it('clears the poster when the referenced sample is deleted', () => {
    setupDb()
    const db = getDb()
    const info = db
      .prepare(
        "INSERT INTO video_assets (video_id, type, position, local_path) VALUES (?, 'sample', 0, ?)"
      )
      .run(1, 'samples/ipx-535.jpg')
    const assetId = Number(info.lastInsertRowid)

    setVideoPosterPath(1, 'samples/ipx-535.jpg')
    deleteVideoSampleAsset(1, assetId)

    assert.deepEqual(db.prepare('SELECT poster_path FROM videos WHERE id = ?').get(1), {
      poster_path: null
    })
  })
})

describe('videoRepo.listVideosForBatchScrape', () => {
  it('filters by scrape status', () => {
    setupDb()

    const targets = listVideosForBatchScrape({ status: 0 })

    assert.deepEqual(
      targets.map((target) => target.code),
      ['MUKD-501']
    )
    assert.equal(countVideosForBatchScrape({ status: 1 }), 1)
  })

  it('can constrain batch targets to explicit selected video ids', () => {
    setupDb()

    const targets = listVideosForBatchScrape({
      status: 'all',
      videoIds: [2, 2, 999]
    })

    assert.deepEqual(
      targets.map((target) => target.code),
      ['MUKD-501']
    )
    assert.equal(countVideosForBatchScrape({ status: 'all', videoIds: [] }), 0)
  })

  it('filters missing fields by stored path or link, not file health', () => {
    setupDb()
    const db = getDb()
    db.prepare('UPDATE videos SET summary = ? WHERE code = ?').run('Has summary', 'IPX-535')
    db.prepare('UPDATE videos SET cover_path = ? WHERE code = ?').run(
      'covers/missing.jpg',
      'IPX-535'
    )

    assert.deepEqual(
      listVideosForBatchScrape({ status: 'all', missingFields: ['summary'] }).map(
        (target) => target.code
      ),
      ['MUKD-501']
    )
    assert.deepEqual(
      listVideosForBatchScrape({ status: 'all', missingFields: ['cover'] }).map(
        (target) => target.code
      ),
      ['MUKD-501']
    )
    assert.equal(countVideosForBatchScrape({ status: 'all', missingFields: ['title'] }), 0)
  })

})

describe('videoRepo tags by origin', () => {
  it('orders scraped tags before manual tags in detail', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    addManualVideoTag(1, 'Zeta')
    addManualVideoTag(1, 'Alpha')

    const detail = getVideoDetail(1)!
    const scraped = detail.tags.filter((tag) => tag.origin === 'scraped')
    const manual = detail.tags.filter((tag) => tag.origin === 'manual')

    assert.equal(scraped.length, 2)
    assert.deepEqual(manual.map((tag) => tag.name), ['Alpha', 'Zeta'])
    assert.equal(detail.tags.slice(0, scraped.length).every((tag) => tag.origin === 'scraped'), true)
  })

  it('editVideoRecord only replaces scraped tags', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    addManualVideoTag(1, 'KeepMe')

    editVideoRecord(1, { tags: ['NewScraped'] })

    const detail = getVideoDetail(1)!
    assert.ok(detail.tags.some((tag) => tag.name === 'KeepMe' && tag.origin === 'manual'))
    assert.ok(detail.tags.some((tag) => tag.name === 'NewScraped' && tag.origin === 'scraped'))
    assert.equal(detail.tags.filter((tag) => tag.origin === 'scraped').length, 1)
    assert.equal(db.prepare('SELECT id FROM tags WHERE name = ?').get('HD'), undefined)
    assert.ok(db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama'))
  })

  it('editVideoRecord drops unused scraped tags while keeping tags still used elsewhere', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()

    editVideoRecord(1, { tags: ['Solo'] })

    assert.equal(db.prepare('SELECT id FROM tags WHERE name = ?').get('HD'), undefined)
    assert.ok(db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama'))
    assert.ok(db.prepare('SELECT id FROM tags WHERE name = ?').get('Solo'))
  })

  it('clearVideoMetadataRecord deletes unused scraped tags and keeps manual tags', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    addManualVideoTag(1, 'KeepMe')

    clearVideoMetadataRecord(1)

    const detail = getVideoDetail(1)!
    assert.deepEqual(
      detail.tags.map((tag) => [tag.name, tag.origin]),
      [['KeepMe', 'manual']]
    )
    assert.equal(db.prepare('SELECT id FROM tags WHERE name = ?').get('HD'), undefined)
    assert.ok(db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama'))
    assert.ok(db.prepare('SELECT id FROM tags WHERE name = ?').get('KeepMe'))
  })

  it('editVideoRecord replaces female and male cast separately', () => {
    setupDb()
    const db = getDb()
    db.prepare('INSERT INTO actresses (main_name, gender) VALUES (?, ?)').run('Old Female', 'female')
    db.prepare('INSERT INTO actresses (main_name, gender) VALUES (?, ?)').run('Old Male', 'male')
    const oldFemale = db.prepare('SELECT id FROM actresses WHERE main_name = ?').get('Old Female') as {
      id: number
    }
    const oldMale = db.prepare('SELECT id FROM actresses WHERE main_name = ?').get('Old Male') as {
      id: number
    }
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, oldFemale.id)
    db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(1, oldMale.id)

    editVideoRecord(1, {
      actressesFemale: ['New Female'],
      actressesMale: ['New Male']
    })

    const detail = getVideoDetail(1)!
    assert.deepEqual(detail.actresses.map((item) => item.main_name).sort(), ['New Female', 'New Male'])
    assert.equal(
      (db.prepare('SELECT gender FROM actresses WHERE main_name = ?').get('New Female') as { gender: string })
        .gender,
      'female'
    )
    assert.equal(
      (db.prepare('SELECT gender FROM actresses WHERE main_name = ?').get('New Male') as { gender: string })
        .gender,
      'male'
    )
  })

  it('removeManualVideoTag only removes manual tags', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    addManualVideoTag(1, 'Temp')

    const temp = getVideoDetail(1)!.tags.find((tag) => tag.name === 'Temp')!
    removeManualVideoTag(1, temp.id)

    const after = getVideoDetail(1)!
    assert.ok(!after.tags.some((tag) => tag.name === 'Temp'))
    assert.ok(after.tags.some((tag) => tag.name === 'Drama'))
    assert.equal(db.prepare('SELECT id FROM tags WHERE name = ?').get('Temp'), undefined)
  })

  it('removeManualVideoTag keeps tag when scraped associations remain', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    const drama = db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama') as { id: number }

    removeManualVideoTag(2, drama.id)

    assert.ok(db.prepare('SELECT id FROM tags WHERE id = ?').get(drama.id))
    assert.deepEqual(
      db.prepare('SELECT COUNT(*) AS n FROM video_tag WHERE tag_id = ?').get(drama.id),
      { n: 1 }
    )
  })

  it('promotes scraped tag to manual when adding the same name', () => {
    setupDb()
    const db = getDb()
    db.prepare("UPDATE video_tag SET origin = 'scraped' WHERE video_id = 1").run()
    const drama = db.prepare('SELECT id FROM tags WHERE name = ?').get('Drama') as { id: number }

    addManualVideoTag(1, 'Drama')

    const row = db
      .prepare('SELECT origin FROM video_tag WHERE video_id = 1 AND tag_id = ?')
      .get(drama.id) as { origin: string }
    assert.equal(row.origin, 'manual')

    const detail = getVideoDetail(1)!
    assert.equal(detail.tags.filter((tag) => tag.origin === 'scraped').length, 1)
    assert.equal(detail.tags.filter((tag) => tag.origin === 'manual').length, 1)
    assert.ok(detail.tags.some((tag) => tag.name === 'Drama' && tag.origin === 'manual'))
    assert.ok(detail.tags.some((tag) => tag.name === 'HD' && tag.origin === 'scraped'))
  })
})
