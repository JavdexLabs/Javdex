import { resourceLocatorRevision } from '@library/catalog/catalogPlay'
import { fillMissingResourceQuality } from '@library/catalog/playbackOrganization'
import { targets as coverTargets } from '@library/catalog/personalCovers'
import { maintenanceTaskGate } from './maintenanceTaskGate'
import { applyBackupTransforms } from '@library/catalog/catalogBackupTransforms'
import { previewLibraryPathRemoval, confirmLibraryPathRemoval } from './libraryPathCleanupService'
import { createScanCoordinator, type ScanCoordinatorDependencies } from './scanCoordinator'
import { readLibraryScanAudit } from './libraryScanAuditStore'
import {
  archiveMediaLibrary,
  previewMediaLibraryDeletion,
  deleteMediaLibrary,
  createMediaLibrary,
  getMediaLibraryDetail,
  updateMediaLibraryConfig,
  updateMediaLibrary
} from '@library/db/mediaLibraryRepo'
import { createScopedVideoCatalogRepo } from '@library/db/scopedVideoCatalogRepo'
import { videoMaintenanceService } from '@library/catalog/videoMaintenanceService'
import { listVideosForBatchScrape, listVideoResources, setPrimaryVideoResource } from '@library/db/videoRepo'
import { afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { fillMissingQuality, inferPlaybackVersions, savePlaybackPlan } from '@library/db/playbackVersions'
import { playbackSnapshot, playbackDraft, groupPlayback } from '@shared/playbackVersions'
import { createLibraryLocalNfoScanService } from '@library/nfo/libraryLocalNfoScanService'
import { ensureCatalogIdentity } from '@library/catalog/catalogIdentity'
import { scanFolders } from './scanner'

const previous = process.env.JAVDEX_TEST_USER_DATA
let directory: string
afterEach(() => {
  closeDatabase()
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
  if (previous === undefined) delete process.env.JAVDEX_TEST_USER_DATA
  else process.env.JAVDEX_TEST_USER_DATA = previous
})

function personalScan(libraryId: number, overrides: Partial<ScanCoordinatorDependencies> = {}) {
  const coordinator = createScanCoordinator({
    scanFolders: (request, progress, options) =>
      scanFolders(request, progress, {
        ...options,
        localNfoService: createLibraryLocalNfoScanService(),
        readDurationSeconds: async () => 60
      }),
    ...overrides
  })
  return () => coordinator.run({ libraryId })
}

function fixture(removeMissingPersonalResources?: boolean) {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-personal-')))
  process.env.JAVDEX_TEST_USER_DATA = directory
  initDatabaseAtPath(path.join(directory, 'catalog.db'))
  ensureCatalogIdentity()
  const mount = path.join(directory, 'media')
  fs.mkdirSync(mount)
  const library = createMediaLibrary({
    name: '个人',
    productionType: 'personal',
    config: { removeMissingPersonalResources },
    roots: [{ path: mount }]
  })
  const libraryId = library.id
  const scan = () =>
    scanFolders({ libraryId, runId: randomUUID(), roots: library.roots }, undefined, {
      autoMergeSameCodeResources: false,
      autoImportLocalNfo: true,
      minImportDurationSeconds: null,
      readDurationSeconds: async () => 60,
      localNfoService: createLibraryLocalNfoScanService()
    })
  const videos = () =>
    getDb().prepare('SELECT id,code,title FROM videos ORDER BY id').all() as {
      id: number
      title: string
      code: string
    }[]
  return { libraryId, mount, library, scan, videos }
}

it('keeps VR angles across file scans, manual edits, filters and cover selection', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  fs.writeFileSync(path.join(mount, 'trip-Vr180-CD1.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'trip-Vr180-CD2.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'lake.VR360.strm'), 'https://example.test/VR180.mp4')
  fs.writeFileSync(path.join(mount, 'city-360.mp4'), 'clip')
  await scan()
  const db = getDb()
  const repo = createScopedVideoCatalogRepo()
  const scope = { kind: 'library' as const, libraryId }
  const vrCards = () => repo.list(scope, { playback: 'vr' }).items
  assert.equal(videos().length, 3)
  assert.deepEqual(vrCards().map(card => card.default_projection).sort(), ['vr180', 'vr360'])
  assert.equal(repo.list(scope, { playback: 'flat' }).total, 0)
  const videoId = vrCards().find(card => card.default_projection === 'vr180')!.id
  const resources = () => listVideoResources(libraryId, videoId)
  assert.deepEqual(resources().map(row => row.projection), ['vr180', 'vr180'])
  assert.equal(coverTargets(libraryId).length, 1)
  for (const projection of ['vr360', 'vr', null, 'flat', 'vr180'] as const) {
    const rows = resources()
    const versions = playbackDraft(rows)
    assert.equal(versions.length, 1)
    versions[0].projection = projection
    savePlaybackPlan(db, { libraryId, videoId, original: null, snapshot: playbackSnapshot(rows), versions })
    inferPlaybackVersions(db, libraryId, videoId)
    assert.deepEqual(resources().map(row => row.projection), [projection, projection])
    assert.equal(vrCards().length, projection && projection !== 'flat' ? 2 : 1)
    assert.equal(repo.list(scope, { playback: 'flat' }).total, projection === 'flat' ? 1 : 0)
  }
})

it('keeps existing quality independent of filename conflicts, manual grouping and manual clearing', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  fs.writeFileSync(path.join(mount, 'trip-CD1-720p-破解-VR.strm'), 'https://example.test/1080p.mp4')
  await scan()
  const db = getDb()
  const videoId = videos()[0].id
  const row = () => listVideoResources(libraryId, videoId)[0]
  const original = row()
  assert.equal(original.quality, '720p')
  assert.equal(original.edition, 'decensored')
  assert.equal(original.projection, 'vr')

  // An existing ungrouped resource with a conflicting file hint must also survive upgrade inference.
  db.prepare('UPDATE video_resources SET quality=? WHERE id=?').run(' 自定高清 ', original.id)
  inferPlaybackVersions(db, libraryId, videoId, true)
  assert.deepEqual(row(), { ...original, quality: ' 自定高清 ' })
  const edit = (quality: string) => {
    const rows = [row()]
    const versions = playbackDraft(rows)
    versions[0].parts[0].quality = quality
    versions[0].projection = 'flat'
    versions[0].edition = 'original'
    savePlaybackPlan(db, { libraryId, videoId, original: null, snapshot: playbackSnapshot(rows), versions })
  }
  edit('8K')
  inferPlaybackVersions(db, libraryId, videoId)
  assert.equal(row().quality, '8K')
  edit('')
  const cleared = row()
  assert.equal(cleared.quality, null)
  assert.equal(cleared.grouping_locked, 1)
  inferPlaybackVersions(db, libraryId, videoId)
  assert.deepEqual(row(), { ...cleared, quality: '720p' })
  assert.equal(fillMissingQuality(db, cleared, '4K'), false)
  db.prepare('UPDATE video_resources SET quality=? WHERE id=?').run(' \t ', original.id)
  inferPlaybackVersions(db, libraryId, videoId)
  assert.deepEqual(row(), { ...cleared, quality: '720p' })
})

it('skips playback quality while scanning or after a resource disappears, changes target or is archived', async () => {
  const { libraryId, mount, scan, videos } = fixture(false)
  const file = path.join(mount, 'walk.strm')
  fs.writeFileSync(file, 'https://example.test/first')
  await scan()
  const videoId = videos()[0].id
  const row = () => listVideoResources(libraryId, videoId)[0]
  const input = { libraryId, videoId, resourceId: row().id, locatorRevision: resourceLocatorRevision(row()),
    width: 1920, height: 1080 }
  maintenanceTaskGate.runSync('scan', () => {
    assert.throws(() => fillMissingResourceQuality(input), { code: 'MAINTENANCE_BUSY' })
  })
  assert.equal(fillMissingResourceQuality({ ...input, width: 0 }), false)
  assert.equal(fillMissingResourceQuality({ ...input, videoId: videoId + 1 }), false)
  getDb().prepare('UPDATE video_resources SET is_missing=1 WHERE id=?').run(input.resourceId)
  assert.equal(fillMissingResourceQuality(input), false)
  getDb().prepare('UPDATE video_resources SET is_missing=0, locator=? WHERE id=?')
    .run('https://example.test/second', input.resourceId)
  assert.equal(fillMissingResourceQuality(input), false)
  const updated = { ...input, locatorRevision: resourceLocatorRevision(row()) }
  archiveMediaLibrary({ libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.revision })
  assert.equal(fillMissingResourceQuality(updated), false)
  assert.equal(row().quality, null)
})

it('changes only empty libraries and resets production-specific scan settings', async () => {
  const { library, libraryId, mount, scan } = fixture(false)
  assert.equal(library.autoPersonalCover, true)
  assert.equal(library.config.removeMissingPersonalResources, false)
  assert.equal(library.config.minImportDurationMinutes, 0)
  const studio = updateMediaLibrary({
    libraryId,
    expectedRevision: library.revision,
    patch: { productionType: 'studio' }
  })
  assert.equal(studio.config.minImportDurationMinutes, 30)
  assert.equal(studio.config.removeMissingPersonalResources, undefined)
  const personal = updateMediaLibrary({
    libraryId,
    expectedRevision: studio.revision,
    patch: { productionType: 'personal' }
  })
  assert.equal(personal.autoPersonalCover, true)
  assert.equal(personal.config.removeMissingPersonalResources, true)
  fs.writeFileSync(path.join(mount, 'ABC-123.mp4'), 'bytes')
  assert.equal((await scan()).imported, 1)
  assert.throws(
    () =>
      updateMediaLibrary({
        libraryId,
        expectedRevision: personal.revision,
        patch: { productionType: 'studio' }
      }),
    /空库/
  )
})

it('groups same-directory explicit discs only, imports NFO title without a code and preserves manual decisions', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  for (const name of ['trip-CD2.mp4', 'trip-CD1.mp4', 'ABC-123.mp4'])
    fs.writeFileSync(path.join(mount, name), 'video')
  fs.writeFileSync(
    path.join(mount, 'ABC-123.nfo'),
    '<movie><title>自定标题</title><plot>本地简介</plot><num>ABC-123</num></movie>'
  )
  fs.mkdirSync(path.join(mount, 'elsewhere'))
  fs.writeFileSync(path.join(mount, 'elsewhere', 'trip-CD1.mp4'), 'video')
  const scanned = await scan()
  assert.equal(scanned.imported, 4, JSON.stringify(scanned).slice(0, 1000))
  assert.equal(videos().length, 3)
  assert.ok(videos().every((v) => !v.code))
  assert.ok(
    videos().some((v) => v.title === '自定标题'),
    JSON.stringify(videos())
  )
  assert.ok(
    getDb().prepare("SELECT id FROM videos WHERE summary='本地简介' AND code=''").get(),
    JSON.stringify(scanned).slice(0, 800)
  )
  const videoId = videos().find((v) => listVideoResources(libraryId, v.id).length === 2)!.id
  const rows = listVideoResources(libraryId, videoId)
  assert.deepEqual(
    groupPlayback(rows).map((group) => group.map((r) => r.part_number)),
    [[1, 2]]
  )
  assert.equal(rows[0].part_number, 1)
  const versions = playbackDraft(rows)
  versions[0].projection = 'vr'
  versions[0].label = '旅行'
  const input = {
    videoId,
    libraryId,
    snapshot: playbackSnapshot(rows),
    original: 'censored' as const,
    versions
  }
  assert.throws(
    () =>
      savePlaybackPlan(getDb(), { ...input, versions: [{ ...versions[0], parts: [versions[0].parts[0]] }] }),
    /保留/
  )
  savePlaybackPlan(getDb(), input)
  assert.throws(() => savePlaybackPlan(getDb(), input), /已变化/)
  assert.equal((await scan()).imported, 0)
  assert.deepEqual(playbackDraft(listVideoResources(libraryId, videoId)), versions)
  assert.throws(() => getDb().prepare('UPDATE videos SET code=? WHERE id=?').run('NEW-123', videoId), /番号/)
  assert.throws(
    () =>
      getDb()
        .prepare('INSERT INTO library_video_memberships(library_id,video_id,discovery_key) VALUES(1,?,?)')
        .run(videoId, videoId),
    /跨库/
  )
})

for (const auditStorage of ['entries', 'json'] as const) {
  it(`removes missing personal discs and deletes only the last source (${auditStorage})`, async () => {
    const { libraryId, library, mount, videos } = fixture()
    assert.equal(library.config.removeMissingPersonalResources, true)
    const first = path.join(mount, '旅行-CD1.mp4')
    const second = path.join(mount, '旅行-CD2.mp4')
    for (const file of [first, second]) fs.writeFileSync(file, 'video')
    const scan = personalScan(libraryId, { auditStorage })
    await scan()
    assert.equal(videos().length, 1)
    const videoId = videos()[0].id
    const resources = () => listVideoResources(libraryId, videoId)
    assert.equal(resources().length, 2)
    fs.renameSync(mount, mount + '-offline')
    await scan()
    assert.equal(resources().length, 2)
    fs.renameSync(mount + '-offline', mount)
    fs.unlinkSync(first)
    assert.equal((await scan()).deletedVideos, 0)
    assert.equal(resources().length, 1)
    assert.equal(resources()[0].part_number, 2)
    assert.equal(resources()[0].locator, second)
    assert.equal(resources()[0].is_primary, 0)
    fs.writeFileSync(first, 'video')
    await scan()
    assert.equal(resources().find(r => r.is_primary)?.locator, first)
    fs.unlinkSync(first)
    fs.unlinkSync(second)
    const result = await scan()
    assert.equal(result.removed, 2)
    assert.equal(result.deletedVideos, 1)
    assert.equal(videos().length, 0)
    assert.deepEqual(readLibraryScanAudit(libraryId)?.deletedVideos, [
      { videoId, videoCode: '', videoTitle: '旅行', personal: true, reason: 'resource_less' }
    ])
  })
}

it('keeps a personal film if the source is back by the time cleanup checks the target', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  const source = path.join(mount, 'camera.mp4')
  fs.writeFileSync(source, 'video')
  await scan()
  const id = videos()[0].id
  let checks = 0
  const rescan = personalScan(libraryId, {
    inspectPath: () => ++checks === 1 ? 'missing' : 'present'
  })
  assert.equal((await rescan()).removed, 0)
  assert.equal(videos()[0].id, id)
})

it('preserves personal records if the mount disappears during the final missing-file check', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  const source = path.join(mount, 'camera.mp4')
  fs.writeFileSync(source, 'video')
  await scan()
  const id = videos()[0].id
  const resources = listVideoResources(libraryId, id)
  let checks = 0
  const rescan = personalScan(libraryId, {
    inspectPath: () => {
      if (++checks === 2) fs.renameSync(mount, mount + '-offline')
      return 'missing'
    }
  })
  await assert.rejects(rescan())
  assert.equal(checks, 2)
  assert.equal(videos()[0].id, id)
  assert.deepEqual(listVideoResources(libraryId, id), resources)
})

async function personalVersions() {
  const { libraryId, mount, videos } = fixture()
  const scan = personalScan(libraryId)
  const first = path.join(mount, 'trip-CD1.mp4')
  const second = path.join(mount, 'trip-CD2.strm')
  fs.writeFileSync(first, 'video')
  await scan()
  fs.writeFileSync(second, 'https://example.com/clip.mp4')
  await scan()
  const videoId = videos()[0].id
  const rows = listVideoResources(libraryId, videoId)
  assert.equal(rows.length, 2)
  const version = playbackDraft(rows)[0]
  savePlaybackPlan(getDb(), {
    libraryId, videoId, original: null, snapshot: playbackSnapshot(rows),
    versions: version.parts.map(part => ({ ...version, parts: [{ ...part, number: null }] }))
  })
  assert.equal(rows.find(r => r.is_primary)?.locator, first)
  return { libraryId, scan, videoId, first, second }
}

it('does not promote a missing STRM source before deleting the last personal version', async () => {
  const { scan, first, second } = await personalVersions()
  fs.unlinkSync(first)
  fs.unlinkSync(second)
  const result = await scan()
  assert.equal(result.removed, 2)
  assert.equal(result.deletedVideos, 1)
  assert.equal(result.promoted, 0)
})

it('promotes a restored version even when its missing flag is checked after the removed default', async () => {
  const { libraryId, scan, videoId, first, second } = await personalVersions()
  const toggle = (enabled: boolean) => updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision,
    patch: { removeMissingPersonalResources: enabled }
  })
  toggle(false)
  fs.unlinkSync(first)
  fs.unlinkSync(second)
  await scan()
  assert.equal(listVideoResources(libraryId, videoId).filter(row => row.is_missing).length, 2)
  fs.writeFileSync(second, 'https://example.com/clip.mp4')
  toggle(true)
  const result = await scan()
  const [resource] = listVideoResources(libraryId, videoId)
  assert.equal(result.removed, 1)
  assert.equal(result.promoted, 1)
  assert.equal(resource.strm_source_path, second)
  assert.equal(resource.is_missing, 0)
  assert.equal(resource.is_primary, 1)
})

it('retains ordinary links and their playlist references when a local source disappears', async () => {
  const { libraryId, mount, videos } = fixture()
  const scan = personalScan(libraryId)
  const file = path.join(mount, 'trip.mp4')
  fs.writeFileSync(file, 'video')
  await scan()
  const videoId = videos()[0].id
  const { resource } = videoMaintenanceService.importLinkResource({
    libraryId, code: '', target: { kind: 'existing', videoId }, url: 'https://example.com/trip.mp4'
  })
  getDb().prepare('INSERT INTO playlist_video(playlist_id,video_id,position) SELECT id,?,0 FROM playlists LIMIT 1').run(videoId)
  fs.unlinkSync(file)
  const result = await scan()
  assert.equal(result.deletedVideos, 0)
  assert.equal(result.promoted, 1)
  assert.deepEqual(listVideoResources(libraryId, videoId).map(row => row.id), [resource!.id])
  assert.ok(getDb().prepare('SELECT 1 FROM playlist_video WHERE video_id=?').get(videoId))
})

it('rolls back a personal deletion and its playlist changes if the deletion audit fails', async () => {
  const { libraryId, mount, videos, scan } = fixture()
  const file = path.join(mount, 'trip.mp4')
  fs.writeFileSync(file, 'video')
  await scan()
  const videoId = videos()[0].id
  getDb().prepare('INSERT INTO playlist_video(playlist_id,video_id,position) SELECT id,?,0 FROM playlists LIMIT 1').run(videoId)
  const reference = () => getDb().prepare('SELECT 1 FROM playlist_video WHERE video_id=?').get(videoId)
  fs.unlinkSync(file)
  await assert.rejects(personalScan(libraryId, {
    recordCleanupAudit: (_, event) => {
      if (event.section === 'deletedVideos') throw new Error('audit failure')
    }
  }), /audit failure/)
  assert.equal(listVideoResources(libraryId, videoId).length, 1)
  assert.ok(reference())
  assert.equal((await personalScan(libraryId)()).deletedVideos, 1)
  assert.equal(reference(), undefined)
  assert.equal(videos().length, 0)
})

it('imports new files immediately while preserving missing resources through offline and recovery scans', async () => {
  const { libraryId, mount, videos } = fixture()
  updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision,
    patch: { removeMissingPersonalResources: false }
  })
  const source = path.join(mount, 'camera.mp4')
  fs.writeFileSync(source, 'video')
  const scan = personalScan(libraryId)
  await scan()
  const videoId = videos()[0].id
  const rows = () => listVideoResources(libraryId, videoId)
  const resource = rows()[0]
  assert.equal(resource.is_missing, 0)
  fs.renameSync(mount, mount + '-offline')
  await scan()
  assert.equal(rows()[0].is_missing, 0)
  fs.renameSync(mount + '-offline', mount)
  fs.unlinkSync(source)
  fs.writeFileSync(path.join(mount, 'new.mp4'), 'video')
  const discovered = await scan()
  assert.equal(discovered.imported, 1)
  assert.equal(discovered.pendingResources, 0)
  assert.equal(rows()[0].is_missing, 1)
  assert.equal(videos().length, 2)
  fs.writeFileSync(path.join(mount, 'clip.strm'), 'https://example.com/clip.mp4')
  const subsequent = await scan()
  assert.equal(subsequent.imported, 1)
  assert.equal(subsequent.pendingResources, 0)
  assert.equal(rows().length, 1)
  assert.equal(rows()[0].is_missing, 1)
  const repo = createScopedVideoCatalogRepo()
  assert.equal(repo.list({ kind: 'library', libraryId }).items[0].personal, true)
  assert.equal(repo.list({ kind: 'library', libraryId }, { playback: 'missing' }).total, 1)
  fs.writeFileSync(source, 'video')
  assert.equal((await scan()).imported, 0)
  assert.equal(videos().length, 3)
  assert.equal(rows()[0].id, resource.id)
  assert.equal(rows()[0].is_missing, 0)

  fs.unlinkSync(source)
  await scan()
  assert.equal(rows()[0].is_missing, 1)
  const config = getMediaLibraryDetail(libraryId)!.config
  assert.equal(config.removeMissingPersonalResources, false)
  updateMediaLibraryConfig({
    libraryId, expectedRevision: config.revision, patch: { removeMissingPersonalResources: true }
  })
  assert.equal((await scan()).deletedVideos, 1)
  assert.equal(videos().some(video => video.id === videoId), false)
  assert.equal(videos().length, 2)
})

it('requires a titled link, prevents removing the last source and excludes personal records from scraping', () => {
  const { libraryId, videos } = fixture()
  const input = { libraryId, code: '', title: '旅行', target: { kind: 'new' as const } }
  assert.throws(() => videoMaintenanceService.importLinkResource(input), /播放资源/)
  const { videoId, resource } = videoMaintenanceService.importLinkResource({
    ...input,
    url: 'https://example.test/clip.mp4'
  })
  assert.equal(videos()[0].title, '旅行')
  assert.equal(listVideosForBatchScrape({ status: 'all', videoIds: [videoId] }).length, 0)
  assert.throws(
    () => videoMaintenanceService.removeResource(libraryId, videoId, resource!.id, 'retain-video'),
    /整部/
  )
  assert.equal(videos().length, 1)
})

it('cleans up personal film and playlist references when deleting the library and preserves user files', async () => {
  const { libraryId, mount, videos, scan } = fixture()
  const file = path.join(mount, 'holiday.mp4')
  fs.writeFileSync(file, 'file')
  await scan()
  const videoId = videos()[0].id
  getDb()
    .prepare('INSERT INTO playlist_video(playlist_id,video_id,position) SELECT id,?,0 FROM playlists LIMIT 1')
    .run(videoId)
  const archived = archiveMediaLibrary({
    libraryId,
    expectedRevision: getMediaLibraryDetail(libraryId)!.revision
  })
  const preview = previewMediaLibraryDeletion(libraryId)
  deleteMediaLibrary({
    libraryId,
    expectedRevision: archived.revision,
    expectedImpactRevision: preview.impactRevision
  })
  assert.equal(videos().length, 0)
  assert.equal(getDb().prepare('SELECT 1 FROM playlist_video WHERE video_id=?').get(videoId), undefined)
  assert.ok(fs.existsSync(file))
})

it('prevents restore without complete mappings and cleans up a confirmed root without deleting media', async () => {
  const { libraryId, library, mount, scan, videos } = fixture()
  const file = path.join(mount, 'alone.mp4')
  fs.writeFileSync(file, 'video')
  await scan()
  assert.throws(() => applyBackupTransforms(getDb(), [], {}, process.platform, []), {
    code: 'INVALID_INPUT',
    message: /目录映射/
  })
  const scope = { libraryId, rootId: library.roots[0].id }
  const preview = previewLibraryPathRemoval(scope)
  assert.equal(preview.videosBecomingResourceLess, 1)
  confirmLibraryPathRemoval({
    ...scope,
    expectedRevision: preview.libraryRevision,
    expectedImpactRevision: preview.impactRevision
  })
  await createScanCoordinator({
    scanFolders: (request, progress, options) =>
      scanFolders(request, progress, {
        ...options,
        localNfoService: createLibraryLocalNfoScanService(),
        readDurationSeconds: async () => 60
      })
  }).run({ libraryId })
  assert.equal(videos().length, 0)
  assert.ok(fs.existsSync(file))
})

it('uses the ordinary code scanner in studio libraries and filters by edition in the chosen library', async () => {
  const { libraryId, library, mount, scan, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  for (const name of ['ABC-111-CD2.mp4', 'ABC-111-CD1.mp4', 'ABC-111-VR.mp4'])
    fs.writeFileSync(path.join(mount, name), 'clip')
  await scanFolders({ libraryId, runId: randomUUID(), roots: library.roots }, undefined, {
    autoMergeSameCodeResources: true,
    autoImportLocalNfo: false,
    minImportDurationSeconds: null,
    readDurationSeconds: async () => 60
  })
  const repo = createScopedVideoCatalogRepo()
  const scope = { kind: 'library' as const, libraryId }
  const videoId = videos()[0].id
  assert.equal(videos().length, 1)
  const detail = repo.get(scope, videoId)!
  assert.equal(detail.code, 'ABC-111')
  assert.equal(groupPlayback(detail.resources).length, 2)
  for (const playback of ['multiple', 'vr', 'multipart'] as const) {
    assert.equal(repo.list(scope, { playback }).total, 1)
    assert.equal(repo.list({ kind: 'library', libraryId: 1 }, { playback }).total, 0)
  }
  assert.equal(repo.list(scope, { playback: 'decensored' }).total, 0)
  assert.equal(repo.list(scope, { playback: 'vr' }).items[0].version_count, 2)
  await scan()
  assert.equal(videos().length, 1)
})

it('preserves a missing default studio CD1 and restores it without promoting an alternate version', async () => {
  const { libraryId, library, mount, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const disc = path.join(mount, 'ABC-111-CD1.mp4')
  for (const name of ['ABC-111-CD2.mp4', 'ABC-111-CD1.mp4', 'ABC-111-4K.mp4'])
    fs.writeFileSync(path.join(mount, name), 'clip')
  const coordinator = createScanCoordinator({
    scanFolders: (request, progress, options) =>
      scanFolders(request, progress, {
        ...options,
        autoMergeSameCodeResources: true,
        autoImportLocalNfo: false,
        readDurationSeconds: async () => 3600
      })
  })
  await coordinator.run({ libraryId })
  const videoId = videos()[0].id
  const resources = () => listVideoResources(libraryId, videoId)
  assert.equal(resources().length, 3)
  const first = resources().find((r) => r.part_number === 1)!
  setPrimaryVideoResource(libraryId, videoId, first.id)
  fs.unlinkSync(disc)
  await coordinator.run({ libraryId })
  assert.equal(resources().find((r) => r.is_primary)?.id, first.id)
  assert.equal(resources().find((r) => r.is_primary)?.is_missing, 1)
  fs.writeFileSync(disc, 'clip')
  await coordinator.run({ libraryId })
  assert.equal(resources().find((r) => r.is_primary)?.id, first.id)
  assert.equal(resources().find((r) => r.is_primary)?.is_missing, 0)
})
