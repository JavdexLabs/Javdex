import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { addMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { ensureCatalogIdentity } from '@library/catalog/catalogIdentity'
import { readActressAggregateVersion, readVideoAggregateVersion } from '@library/catalog/catalogAggregateVersion'
import { targetListRequestDigest } from '@library/catalog/catalogTargetLists'
import { MANAGE_OPERATION_INPUTS } from '@shared/manage/inputs'
import { isStructuredError } from '@shared/protocol/errors'
import type { ExpectedVersions } from '@shared/protocol/versions'
import { dispatchCatalogManage } from './manageCatalogHandlers'

function dispatch(
  operation: Parameters<typeof dispatchCatalogManage>[0],
  input: unknown
): unknown {
  return dispatchCatalogManage(operation, { input }, { epoch: 1 })
}

function mutate(
  operation: Parameters<typeof dispatchCatalogManage>[0],
  input: unknown,
  expectedVersions: ExpectedVersions
): unknown {
  return dispatchCatalogManage(
    operation,
    {
      input,
      operationId: randomUUID(),
      writerEpoch: 0,
      expectedVersions
    },
    { epoch: 0 }
  )
}

function asError(error: unknown): { code: string; message: string } {
  assert.ok(isStructuredError(error), String(error))
  return error
}

describe('C1-C7 catalog manage handlers', () => {
  const roots: string[] = []

  afterEach(() => {
    closeDatabase()
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  it('preserves library scope, actor filters and personal disc preferences in manage requests', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-filters-'))
    roots.push(root)
    const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
    db.exec(`INSERT INTO media_libraries(id,name,position) VALUES(2,'Other',1);
      INSERT INTO actresses(id,main_name,gender,blood_type) VALUES(1,'One','female','A'),(2,'Two','female','O');
      INSERT INTO videos(id,code) VALUES(1,'TEST-001');
      INSERT INTO library_video_memberships(library_id,video_id,added_at,discovery_key) VALUES(1,1,'2026',1);
      INSERT INTO video_actress(video_id,actress_id) VALUES(1,1);
      INSERT INTO tags(id,name) VALUES(1,'Travel');
      INSERT INTO video_tag(video_id,tag_id,origin) VALUES(1,1,'manual')`)
    const tags = (libraryId: number) => dispatch('tags.filterOptions',
      MANAGE_OPERATION_INPUTS['tags.filterOptions'].parse({ libraryId, offset: 0, limit: 100 }))
    assert.deepEqual(tags(1), { items: [{ id: 1, label: 'Travel', video_count: 1 }], hasMore: false })
    assert.deepEqual(tags(2), { items: [], hasMore: false })
    const actors = MANAGE_OPERATION_INPUTS['actresses.listPage'].parse({
      filters: { works: { max: 0 }, blood: ['A', 'O'] }, limit: 10, offset: 0
    })
    const page = dispatch('actresses.listPage', actors) as { total: number; items: { id: number }[] }
    assert.equal(page.total, 1)
    assert.equal(page.items[0].id, 2)
    const config = { autoDetectPersonalDiscs: false }
    assert.deepEqual(MANAGE_OPERATION_INPUTS['libraries.create'].parse({
      name: 'Personal', productionType: 'personal', config
    }).config, config)
    assert.deepEqual(MANAGE_OPERATION_INPUTS['libraries.updateConfig'].parse({ libraryId: 1, patch: config }).patch, config)
  })

  it('counts without writes and resolves fillEmpty using authoritative avatar availability', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-fields-'))
    roots.push(root)
    const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
    db.exec("INSERT INTO videos(id, code, title) VALUES(1, 'FIELDS-001', 'Saved'); INSERT INTO actresses(id,main_name,avatar_path) VALUES(1,'Actress','avatars/missing.jpg')")
    const input = { kind: 'videos.filter', videoFilter: { status: 'all' as const } }
    const before = db.prepare('SELECT * FROM catalog_settings').all()
    assert.deepEqual(dispatch('targetLists.count', { ...input, filterDigest: targetListRequestDigest(input) }), { count: 1 })
    assert.deepEqual(db.prepare('SELECT * FROM catalog_settings').all(), before)
    assert.deepEqual(dispatch('scrape.fields', { kind: 'actress', id: 1, fields: ['avatar', 'nameZh'] }), { fields: ['avatar', 'nameZh'] })
    assert.deepEqual(dispatch('scrape.fields', { kind: 'video', id: 1, fields: ['title', 'summary', 'source'], sourceName: 'Site' }), { fields: ['summary', 'source'] })
    db.exec("INSERT INTO video_sources(video_id,source,external_code,url) VALUES(1,'Other','FIELDS-001','https://example.test/other')")
    assert.deepEqual(dispatch('scrape.fields', { kind: 'video', id: 1, fields: ['source'], sourceName: 'Site' }), { fields: ['source'] })
    assert.deepEqual(dispatch('scrape.fields', { kind: 'video', id: 1, fields: ['source'], sourceName: 'Other' }), { fields: [] })
  })

  it('checks the rating plugin link capability for remote single and batch fill', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-rating-fill-'))
    roots.push(root)
    const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
    db.exec(`INSERT INTO videos(id,code) VALUES(1,'RATING-001');
      INSERT INTO video_external_stats(video_id,source,rating_average) VALUES(1,'Site',4)`)
    const check = (ratingLinkSupported: boolean, missing: boolean) => {
      const source = { ratingSourceName: 'Site', ratingLinkSupported }
      const fields = MANAGE_OPERATION_INPUTS['scrape.fields'].parse({ kind: 'video', id: 1, fields: ['rating'], ...source })
      assert.deepEqual(dispatch('scrape.fields', fields), { fields: missing ? ['rating'] : [] })
      const input = { kind: 'videos.filter', videoFilter: {
        status: 'all' as const, missingFields: ['rating' as const], ...source
      } }
      const count = MANAGE_OPERATION_INPUTS['targetLists.count'].parse({ ...input, filterDigest: targetListRequestDigest(input) })
      assert.deepEqual(dispatch('targetLists.count', count), { count: missing ? 1 : 0 })
    }
    check(false, false)
    check(true, true)
    db.exec("UPDATE video_external_stats SET source_url = 'https://site.test/1'")
    check(true, false)
  })

  it('T1 locates queue pages, exact pending presence, scrape ids, and audit filters', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-t1-'))
    roots.push(root)
    const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
    db.exec(`
      INSERT INTO media_libraries(id,name,position) VALUES(2,'Other',1);
      INSERT INTO media_library_roots(id,library_id,path,normalized_path)
        VALUES(1,1,'/one','/one'),(2,2,'/two','/two');
      INSERT INTO pending_scan_groups(id,library_id,normalized_code,updated_at)
        VALUES(1,1,'G-ONE','2026'),(2,2,'G-TWO','2026');
      INSERT INTO videos(id,code) VALUES(11,'VID-011'),(12,'VID-012');
      INSERT INTO pending_video_scrapes(
        id,video_id,selected_fields_json,applicable_fields_json,update_mode,
        request_json,warnings_json,created_at,updated_at
      ) VALUES
        (8,11,'[]','[]','replace','{}','[]','2026','2026'),
        (9,12,'[]','[]','replace','{}','[]','2026','2026');
    `)

    assert.deepEqual(
      dispatch('pendingAudit.presence', {
        libraryId: 1,
        groupIds: [1, 2, 99],
        scrapeIds: [8, 9, 99]
      }),
      { groupIds: [1], scrapeIds: [8, 9] }
    )

    try {
      dispatch('pendingAudit.presence', { libraryId: 9, groupIds: [1], scrapeIds: [] })
      assert.fail('expected missing library to fail')
    } catch (error) {
      assert.equal(asError(error).code, 'INVALID_INPUT')
      assert.match(asError(error).message, /不存在/)
    }

    const queued = dispatch('pendingScan.queuePage', {
      libraryId: 1,
      limit: 50,
      offset: 0,
      anchor: { kind: 'group', id: 1 }
    }) as { total: number; offset: number; items: Array<{ kind: string; id: number; libraryId: number }> }
    assert.equal(queued.total, 1)
    assert.equal(queued.items.length, 1)
    assert.ok(queued.items.every((item) => item.libraryId === 1))
    assert.ok(queued.items.some((item) => item.kind === 'group' && item.id === 1))

    const missingAnchor = dispatch('pendingScan.queuePage', {
      libraryId: 1,
      anchor: { kind: 'group', id: 99 }
    }) as { total: number; offset: number; items: unknown[] }
    assert.equal(missingAnchor.total, 1)
    assert.equal(missingAnchor.offset, 0)

    assert.deepEqual(dispatch('pendingVideoScrapes.existingIds', { scrapeIds: [8, 99, 8] }), [8])
    assert.deepEqual(dispatch('pendingVideoScrapes.existingIds', { videoIds: [12, 11, 99] }), [11, 12])
    type Card = { id: number; cover_path: string | null; resource_kinds: string[] }
    const cards = (videoIds: number[]) => dispatch('videos.cardsByIds', { videoIds }) as Card[]
    assert.deepEqual(cards([12, 99, 11]).map(card => card.id).sort((a, b) => a - b), [11, 12])
    db.prepare('UPDATE videos SET cover_path = ? WHERE id = 11').run('covers/current.jpg')
    assert.equal(cards([11])[0].cover_path, 'covers/current.jpg')
    assert.ok(!JSON.stringify(cards([11])).includes('/one/visible.mp4'))
    db.prepare('INSERT INTO videos(id, code) VALUES(13, ?)').run('NO-RESOURCES')
    assert.deepEqual(cards([13]).map(card => [card.id, card.resource_kinds]), [[13, []]])
    db.prepare('DELETE FROM videos WHERE id = 13').run()
    assert.deepEqual(cards([11, 13]).map(card => card.id), [11])

    const scrapePage = dispatch('pendingVideoScrapes.page', { videoId: 12, limit: 50, offset: 0 }) as {
      total: number
      items: Array<{ id: number; videoId: number }>
    }
    assert.equal(scrapePage.total, 2)
    assert.ok(scrapePage.items.some((item) => item.videoId === 12))

    const audit = dispatch('scans.auditPage', {
      libraryId: 1,
      section: 'files',
      attention: true,
      limit: 20,
      offset: 5
    }) as { snapshot: null; section: string; items: unknown[]; total: number; offset: number }
    assert.equal(audit.snapshot, null)
    assert.equal(audit.section, 'files')
    assert.deepEqual(audit.items, [])
  })

  it('T2 previews remote rename from the live catalog file', () => {
    // Roots resolve symlinks; store the same canonical locator in this fixture (macOS /var).
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-t2-')))
    roots.push(root)
    initDatabaseAtPath(path.join(root, 'catalog.db'))
    const mount = path.join(root, 'media')
    fs.mkdirSync(mount)
    const clip = path.join(mount, 'clip.mp4')
    fs.writeFileSync(clip, 'video')
    const libraryRoot = addMediaLibraryRoot({
      libraryId: 1,
      expectedRevision: 1,
      root: { path: mount }
    })
    const inserted = insertTestVideoWithFile(getDb(), {
      code: 'ABC-001',
      filePath: clip,
      rootId: libraryRoot.id
    })
    const preview = dispatch('files.renamePreview', {
      libraryId: 1,
      location: { rootId: libraryRoot.id, relativePath: 'clip.mp4' },
      newFileName: 'renamed.mp4'
    }) as { resourceId?: number; planDigest: string }
    assert.equal(preview.resourceId, inserted.fileId)
    assert.match(preview.planDigest, /^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(preview).includes(mount))
  })

  it('T3 returns restricted unique video sources', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-t3t4-'))
    roots.push(root)
    const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
    db.exec(`
      INSERT INTO videos(id, code) VALUES (11,'ABC-001'),(12,'ABC-002');
      INSERT INTO library_video_memberships(library_id,video_id,discovery_key) VALUES(1,11,1),(1,12,2);
      INSERT INTO video_sources(video_id, source, external_code, url)
        VALUES (11,'JavBus','ABC-001','https://javbus.com/abc-001');
    `)
    const sources = dispatch('videos.sources', { videoIds: [11, 12] }) as {
      items: Array<{ videoId: number; sources: unknown[] }>
      total: number
    }
    assert.equal(sources.total, 2)
    assert.equal(sources.items.find((item) => item.videoId === 11)?.sources.length, 1)
    assert.equal(sources.items.find((item) => item.videoId === 12)?.sources.length, 0)
    const missing = dispatch('videos.sources', { source: 'JavBus', externalCode: 'NOPE' }) as {
      items: unknown[]
      total: number
    }
    assert.equal(missing.total, 0)
  })

  it('T5 marks remote scrape failures without writing collected metadata', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-t5-'))
    roots.push(root)
    initDatabaseAtPath(path.join(root, 'catalog.db'))
    ensureCatalogIdentity({ catalogId: randomUUID() })
    const db = getDb()
    const videoId = Number(db.prepare("INSERT INTO videos (code, scraped_status) VALUES ('C6-001', 0)").run().lastInsertRowid)
    const actressId = Number(db.prepare("INSERT INTO actresses (main_name, scraped_status) VALUES ('C6 One', 0)").run().lastInsertRowid)
    mutate('videos.markScrapeFailed', { videoId }, { V: readVideoAggregateVersion(videoId)! })
    mutate('actresses.markScrapeFailed', { actressId }, { A: readActressAggregateVersion(actressId)! })
    assert.equal(
      (db.prepare('SELECT scraped_status FROM videos WHERE id = ?').get(videoId) as { scraped_status: number }).scraped_status,
      2
    )
    assert.equal(
      (db.prepare('SELECT scraped_status FROM actresses WHERE id = ?').get(actressId) as { scraped_status: number })
        .scraped_status,
      2
    )
  })

  it('T6 freezes target lists by ids and filter and reports deleted placeholders', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-c1c7-t6-'))
    roots.push(root)
    initDatabaseAtPath(path.join(root, 'catalog.db'))
    ensureCatalogIdentity({ catalogId: randomUUID() })
    const db = getDb()
    const first = Number(db.prepare("INSERT INTO videos (code) VALUES ('C6-A')").run().lastInsertRowid)
    const second = Number(db.prepare("INSERT INTO videos (code) VALUES ('C6-B')").run().lastInsertRowid)
    const digest = targetListRequestDigest({ kind: 'videos.ids', ids: [first, second] })
    const created = mutate(
      'targetLists.create',
      { kind: 'videos.ids', filterDigest: digest, ids: [first, second] },
      {}
    ) as { targetListId: string; count: number }
    assert.equal(created.count, 2)
    db.prepare('DELETE FROM videos WHERE id = ?').run(second)
    const page = dispatch('targetLists.page', { targetListId: created.targetListId }) as {
      ids: number[]
      entries: Array<{ id: number; present: boolean; label?: string | null; revision?: number | null }>
    }
    assert.deepEqual(page.ids, [first, second])
    assert.equal(page.entries[1]?.present, false)
    assert.equal(page.entries[1]?.label, 'C6-B')
    assert.equal(page.entries[0]?.revision, 1)
    db.prepare('UPDATE videos SET revision = revision + 1 WHERE id = ?').run(first)
    const afterChange = dispatch('targetLists.page', { targetListId: created.targetListId }) as typeof page
    assert.equal(afterChange.entries[0]?.revision, 1)
  })
})
