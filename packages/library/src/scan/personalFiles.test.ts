import { videoNoteService } from '@library/catalog/videoNoteService'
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
import { DEFAULT_EDITION_RECOGNITION, type EditionRecognition } from '@shared/editionRecognition'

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

function fixture(removeMissingPersonalResources?: boolean, autoDetectPersonalDiscs: boolean | null = true) {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-personal-')))
  process.env.JAVDEX_TEST_USER_DATA = directory
  initDatabaseAtPath(path.join(directory, 'catalog.db'))
  ensureCatalogIdentity()
  const mount = path.join(directory, 'media')
  fs.mkdirSync(mount)
  const library = createMediaLibrary({
    name: '个人',
    productionType: 'personal',
    config: { removeMissingPersonalResources, autoDetectPersonalDiscs: autoDetectPersonalDiscs ?? undefined },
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
  assert.equal(original.edition, null)
  assert.deepEqual(db.prepare('SELECT original_censorship FROM videos WHERE id=?').get(videoId), { original_censorship: null })
  assert.equal(original.projection, 'vr')

  // An existing ungrouped resource with a conflicting file hint must also survive upgrade inference.
  db.prepare('UPDATE video_resources SET quality=? WHERE id=?').run(' 自定高清 ', original.id)
  inferPlaybackVersions(db, libraryId, videoId, { upgrading: true })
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
  assert.equal(detail.original_censorship, 'censored')
  assert.ok(detail.resources.every(row => row.edition === 'original'))
  assert.equal(groupPlayback(detail.resources).length, 2)
  for (const playback of ['censored', 'original', 'multiple', 'vr', 'multipart'] as const) {
    assert.equal(repo.list(scope, { playback }).total, 1)
    assert.equal(repo.list({ kind: 'library', libraryId: 1 }, { playback }).total, 0)
  }
  assert.equal(repo.list(scope, { playback: 'decensored' }).total, 0)
  assert.equal(repo.list(scope, { playback: 'vr' }).items[0].version_count, 2)
  await scan()
  assert.equal(videos().length, 1)
})

it('classifies each studio version only once and preserves a manual clear across scans and new resources', async () => {
  const { libraryId, library, mount, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const scan = () => scanFolders({ libraryId, runId: randomUUID(), roots: library.roots }, undefined, {
    autoMergeSameCodeResources: true, autoImportLocalNfo: false, minImportDurationSeconds: null,
    readDurationSeconds: async () => 60
  })
  const write = (file: string, content = 'clip') => fs.writeFileSync(path.join(mount, file), content)
  write('XYZ-999-C.strm', 'https://example.test/wrong-UC.mp4')
  write('XYZ-999-UC-CD1-4K-VR.mp4')
  write('heyzo_hd_1234-UC.strm', 'https://example.test/clip.mp4')
  write('1pondo_010117_001.mp4')
  write('caribpr-010117-001.mp4')
  write('FC2_PPV_1234567-UC.mp4')
  write('fc2-1234567-破解.strm', 'https://example.test/file-UC.mp4')
  await scan()
  const repo = createScopedVideoCatalogRepo()
  const scope = { kind: 'library' as const, libraryId }
  const get = (code: string) => repo.get(scope, videos().find(v => v.code === code)!.id)!
  assert.equal(videos().length, 5)
  const checkFc2 = () => {
    const fc2 = get('FC2-1234567')
    assert.equal(fc2.original_censorship, null)
    assert.deepEqual(fc2.resources.map(r => r.edition), [null, null])
  }
  checkFc2()
  for (const code of ['HEYZO-1234', '010117_001-1PON', '010117_001-CARIBPR']) {
    const detail = get(code)
    assert.equal(detail.original_censorship, 'uncensored')
    assert.equal(detail.resources[0].edition, 'original')
  }
  assert.equal(repo.list(scope, { playback: 'uncensored' }).total, 3)
  assert.equal(repo.list(scope, { playback: 'decensored' }).total, 1)
  assert.deepEqual(repo.list(scope, { censorship: 'unmarked' }).items.map(row => row.code), ['FC2-1234567'])
  assert.equal(repo.list(scope, { censorship: 'unmarked', edition: 'original' }).total, 0)
  assert.equal(repo.list(scope, { censorship: 'censored', edition: 'decensored', playback: 'vr' }).total, 1)
  write('XYZ-999-UC-CD2-4K-VR.mp4')
  await scan()
  checkFc2()
  const movie = get('XYZ-999')
  assert.equal(movie.original_censorship, 'censored')
  const versions = playbackDraft(movie.resources)
  const discs = versions.find(version => version.parts.length === 2)!
  assert.equal(discs.edition, 'decensored')
  assert.equal(discs.projection, 'vr')
  assert.deepEqual(discs.parts.map(part => [part.number, part.quality]), [[1, '4K'], [2, '4K']])
  assert.equal(versions.find(version => version !== discs)!.edition, 'original')
  for (const version of versions) version.edition = null
  savePlaybackPlan(getDb(), {
    libraryId, videoId: movie.id, original: null, versions,
    snapshot: playbackSnapshot(movie.resources, movie.original_censorship)
  })
  write('XYZ-999-UC.strm', 'https://example.test/new.mp4')
  await scan()
  const cleared = get('XYZ-999')
  assert.equal(cleared.original_censorship, null)
  assert.equal(cleared.resources.length, 4)
  assert.ok(cleared.resources.every(row => row.edition == null))
  assert.equal(repo.list(scope, { playback: 'decensored' }).total, 0)
})

it('can pause release recognition without losing the list or stopping edition detection for known releases', async () => {
  const { libraryId, library, mount, scan } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const setEnabled = (originalRecognitionEnabled: boolean) => updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision, patch: { originalRecognitionEnabled }
  })
  const labels = () => getDb().prepare(`SELECT v.code, v.original_censorship, r.edition
    FROM videos v JOIN video_resources r ON r.video_id=v.id WHERE r.library_id=? ORDER BY v.code`).raw().all(libraryId)
  fs.writeFileSync(path.join(mount, 'ABC-123-UC.mp4'), 'clip')
  await scan()
  assert.deepEqual(labels(), [['ABC-123', 'censored', 'decensored']])
  setEnabled(false)
  assert.equal(getMediaLibraryDetail(1)!.config.originalRecognitionEnabled, true)
  getDb().exec('UPDATE video_resources SET edition=NULL')
  fs.writeFileSync(path.join(mount, 'HEYZO-1234.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'XYZ-456-LEAK.strm'), 'https://example.test/other.mp4')
  const paused = [['ABC-123', 'censored', 'decensored'], ['HEYZO-1234', null, null], ['XYZ-456', null, null]]
  await scan()
  assert.deepEqual(labels(), paused)
  await scan()
  assert.deepEqual(labels(), paused)
  setEnabled(true)
  assert.deepEqual(labels(), paused)
  await scan()
  assert.deepEqual(labels(), [
    ['ABC-123', 'censored', 'decensored'], ['HEYZO-1234', 'uncensored', 'original'], ['XYZ-456', 'censored', 'leaked']
  ])
})

it('uses the target library settings on import and rescan without rewriting a saved release or a manual clear', async () => {
  const { libraryId, library, mount, scan } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const setPrefixes = (uncensoredPrefixes: string[]) => updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision, patch: { uncensoredPrefixes }
  })
  setPrefixes(['ABC', 'XYZ', '1PON'])
  for (const name of ['ABC-123-UC.mp4', 'heyzo_hd_1234-UC.mp4', '1pondo_010117_001.mp4', 'FC2-1234567-U.mp4']) {
    fs.writeFileSync(path.join(mount, name), 'clip')
  }
  fs.writeFileSync(path.join(mount, 'XYZ-456-LEAK.strm'), 'https://example.test/other.mp4')
  const labels = () => getDb().prepare(`SELECT v.code, v.original_censorship, r.edition
    FROM videos v JOIN video_resources r ON r.video_id=v.id WHERE r.library_id=? ORDER BY v.code`).raw().all(libraryId)
  await scan()
  const initial = [
    ['010117_001-1PON', 'uncensored', 'original'], ['ABC-123', 'uncensored', 'original'],
    ['FC2-1234567', null, null], ['HEYZO-1234', 'censored', 'decensored'], ['XYZ-456', 'uncensored', 'original']
  ]
  assert.deepEqual(labels(), initial)
  setPrefixes([])
  assert.deepEqual(labels(), initial)
  await scan()
  assert.deepEqual(labels(), initial)
  getDb().exec(`UPDATE videos SET original_censorship=NULL WHERE code IN ('ABC-123','XYZ-456');
    UPDATE video_resources SET edition=NULL, grouping_locked=(video_id IN (SELECT id FROM videos WHERE code='XYZ-456'))
    WHERE video_id IN (SELECT id FROM videos WHERE code IN ('ABC-123','XYZ-456'))`)
  await scan()
  assert.deepEqual(labels(), [initial[0], ['ABC-123', 'censored', 'decensored'], initial[2], initial[3], ['XYZ-456', null, null]])
})

it('preserves the version edition when an earlier disc arrives after a marker change', async () => {
  const { libraryId, library, mount, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const scan = () => scanFolders({ libraryId, runId: randomUUID(), roots: library.roots }, undefined, {
    autoMergeSameCodeResources: true, autoImportLocalNfo: false, minImportDurationSeconds: null,
    readDurationSeconds: async () => 60
  })
  fs.writeFileSync(path.join(mount, 'ABC-123-UC-CD2.mp4'), 'clip')
  await scan()
  const resources = () => listVideoResources(libraryId, videos()[0].id)
  assert.equal(resources()[0].edition, 'decensored')
  updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision,
    patch: { editionRecognition: { enabled: true, unmatched: 'unmarked', decensoredTags: [], leakedTags: ['UC'] } }
  })
  fs.writeFileSync(path.join(mount, 'ABC-123-UC-CD1.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'ABC-123-UC-4K.mp4'), 'clip')
  await scan()
  const groups = groupPlayback(resources())
  assert.equal(groups.length, 2)
  assert.deepEqual(groups.find(g => g.length === 2)!.map(r => r.edition), ['decensored', 'decensored'])
  assert.equal(groups.find(g => g.length === 1)![0].edition, 'leaked')
})

it('applies library markers and fallback on scan without rewriting existing labels or marking unchanged blanks as refreshed', async () => {
  const { libraryId, library, mount, scan, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const setRules = (editionRecognition: EditionRecognition) => updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision, patch: { editionRecognition }
  })
  const rules: EditionRecognition = { enabled: true, unmatched: 'unmarked', decensoredTags: ['DU'], leakedTags: ['LX'] }
  setRules(rules)
  fs.writeFileSync(path.join(mount, 'ABC-123-du-4K.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'XYZ-123-DU-LX.strm'), 'https://example.test/movie.mp4')
  fs.writeFileSync(path.join(mount, 'NFO-123-UC.strm'), 'https://example.test/movie-LX.mp4')
  fs.writeFileSync(path.join(mount, 'FC2-1234567-LX.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'HEYZO-1234-LX.mp4'), 'clip')
  await scan()
  const row = (code: string) => listVideoResources(libraryId, videos().find(v => v.code === code)!.id)[0]
  assert.equal(row('ABC-123').edition, 'decensored')
  assert.equal(row('ABC-123').quality, '4K')
  assert.equal(row('XYZ-123').edition, 'leaked')
  assert.equal(row('NFO-123').edition, null)
  assert.equal(row('FC2-1234567').edition, null)
  assert.equal(row('HEYZO-1234').edition, 'original')
  assert.equal((await scan()).refreshed, 0)
  setRules({ ...rules, enabled: false })
  fs.writeFileSync(path.join(mount, 'DEF-123-DU.mp4'), 'clip')
  await scan()
  assert.equal(row('DEF-123').edition, null)
  assert.equal(row('XYZ-123').edition, 'leaked')
  assert.equal((await scan()).refreshed, 0)
  setRules(DEFAULT_EDITION_RECOGNITION)
  assert.equal(row('DEF-123').edition, null, 'saving rules must not backfill')
  assert.equal(row('NFO-123').edition, null)
  assert.equal((await scan()).refreshed, 2)
  assert.equal(row('DEF-123').edition, 'original')
  assert.equal(row('NFO-123').edition, 'decensored')
  assert.equal(row('XYZ-123').edition, 'leaked')
  assert.equal(row('ABC-123').edition, 'decensored')
  assert.equal((await scan()).refreshed, 0)
})

it('marks leaked files independently of release, respects STRM names and preserves saved editions on rescan', async () => {
  const { libraryId, library, mount, scan, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  fs.writeFileSync(path.join(mount, 'ABC-123-流出-UC.mp4'), 'clip')
  fs.writeFileSync(path.join(mount, 'XYZ-123-leaked.strm'), 'https://example.test/file-UC.mp4')
  fs.writeFileSync(path.join(mount, 'ZZZ-234.strm'), 'https://example.test/file-leaked.mp4')
  fs.writeFileSync(path.join(mount, 'FC2-PPV-1234567-流出.mp4'), 'clip')
  await scan()
  const db = getDb()
  const id = (code: string) => videos().find(v => v.code === code)!.id
  const row = (code: string) => listVideoResources(libraryId, id(code))[0]
  assert.equal(row('ABC-123').edition, 'leaked')
  assert.equal(row('XYZ-123').edition, 'leaked')
  assert.equal(row('ZZZ-234').edition, 'original')
  assert.equal(row('FC2-1234567').edition, null)
  const edit = (code: string, edition: 'leaked' | null) => {
    const rows = [row(code)]
    const versions = playbackDraft(rows)
    versions[0].edition = edition
    savePlaybackPlan(db, { libraryId, videoId: id(code), original: 'censored', versions,
      snapshot: playbackSnapshot(rows, 'censored') })
  }
  edit('ABC-123', null)
  edit('ZZZ-234', 'leaked')
  db.prepare('UPDATE video_resources SET edition=NULL WHERE id=?').run(row('XYZ-123').id)
  await scan()
  assert.equal(row('ABC-123').edition, null)
  assert.equal(row('XYZ-123').edition, 'leaked')
  assert.equal(row('ZZZ-234').edition, 'leaked')
  assert.equal(row('FC2-1234567').edition, null)
  const repo = createScopedVideoCatalogRepo()
  const scope = { kind: 'library' as const, libraryId }
  assert.equal(repo.list(scope, { playback: 'leaked' }).total, 2)
  assert.equal(repo.list(scope, { playback: 'decensored' }).total, 0)
  assert.equal(repo.list(scope, { playback: 'censored' }).total, 3)
})

it('fills only missing labels on encountered files, including unchanged local and STRM resources', async () => {
  const { libraryId, library, mount, scan, videos } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const local = path.join(mount, 'ABC-123-UC-1080p.mp4')
  const strm = path.join(mount, 'XYZ-123-C.strm')
  const heyzo = path.join(mount, 'heyzo_hd_1234-U.mp4')
  fs.writeFileSync(local, 'clip')
  fs.writeFileSync(strm, 'https://example.test/clip-UC.mp4')
  fs.writeFileSync(heyzo, 'clip')
  await scan()
  const db = getDb()
  const id = (code: string) => videos().find(v => v.code === code)!.id
  const abc = id('ABC-123')
  const xyz = id('XYZ-123')
  const heyzoId = id('HEYZO-1234')
  db.exec(`UPDATE videos SET original_censorship=NULL,revision=42;
    UPDATE video_resources SET edition=NULL,quality='4K',projection='vr',version_key='scan:1',part_number=1`)
  const snapshot = (videoId: number) => db.prepare(`SELECT v.original_censorship,r.edition,v.revision
    FROM videos v JOIN video_resources r ON r.video_id=v.id WHERE v.id=?`).raw().get(videoId)
  const before = listVideoResources(libraryId, abc)[0]
  const partial = await scanFolders({ libraryId, roots: library.roots, runId: randomUUID(), filePaths: [local] })
  assert.equal(partial.refreshed, 1)
  assert.deepEqual(snapshot(abc), ['censored', 'decensored', 43])
  assert.deepEqual(listVideoResources(libraryId, abc)[0], { ...before, edition: 'decensored' })
  assert.deepEqual(snapshot(xyz), [null, null, 42])
  assert.deepEqual(snapshot(heyzoId), [null, null, 42])
  assert.equal((await scan()).refreshed, 2)
  assert.deepEqual(snapshot(xyz), ['censored', 'original', 43])
  assert.deepEqual(snapshot(heyzoId), ['uncensored', 'original', 43])
  assert.equal((await scan()).refreshed, 0)
  assert.deepEqual(snapshot(abc), ['censored', 'decensored', 43])
  assert.deepEqual(snapshot(xyz), ['censored', 'original', 43])
  db.prepare("UPDATE video_resources SET edition='original' WHERE video_id=?").run(abc)
  db.prepare("UPDATE videos SET original_censorship='censored' WHERE id=?").run(heyzoId)
  db.prepare('UPDATE video_resources SET edition=NULL WHERE video_id=?').run(heyzoId)
  await scan()
  assert.deepEqual(snapshot(abc), ['censored', 'original', 43])
  assert.deepEqual(snapshot(heyzoId), ['censored', 'decensored', 44])
})

it('includes links and playlist-only records only on full scans, respecting other libraries and manual clears', async () => {
  const { libraryId, library } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const db = getDb()
  db.exec(`
    INSERT INTO videos(id,code) VALUES (1,'ABC-123'),(2,'HEYZO-1234'),(3,'FC2-1234567'),
      (4,'DEF-123'),(5,'XYZ-123'),(6,'SMD-123');
    INSERT INTO library_video_memberships(library_id,video_id,discovery_key)
      VALUES (${libraryId},1,1),(${libraryId},2,2),(${libraryId},3,3),(${libraryId},4,4),
        (1,4,4),(1,5,5),(${libraryId},6,6);
    INSERT INTO video_resources(id,library_id,video_id,kind,locator,resource_key,grouping_locked)
      VALUES (1,${libraryId},1,'direct','https://example.test/a-UC.mp4','1',0),
        (2,${libraryId},2,'direct','https://example.test/b-UC.mp4','2',0),
        (3,${libraryId},3,'direct','https://example.test/c-UC.mp4','3',0),
        (4,${libraryId},4,'direct','https://example.test/d-UC.mp4','4',0),
        (5,1,4,'direct','https://example.test/e-UC.mp4','5',1),
        (6,1,5,'direct','https://example.test/f.mp4','6',0);
  `)
  const releases = () => db.prepare('SELECT original_censorship FROM videos ORDER BY id').pluck().all()
  const editions = () => db.prepare('SELECT edition FROM video_resources ORDER BY id').pluck().all()
  const coordinator = createScanCoordinator({
    scanFolders: (request, progress, options) => scanFolders(request, progress, {
      ...options, localNfoService: createLibraryLocalNfoScanService()
    })
  })
  await coordinator.run({ libraryId, rootIds: [library.roots[0].id] })
  assert.deepEqual(releases(), Array(6).fill(null))
  assert.deepEqual(editions(), Array(6).fill(null))
  await coordinator.run({ libraryId })
  assert.deepEqual(releases(), ['censored', 'uncensored', null, null, null, 'uncensored'])
  assert.deepEqual(editions(), ['decensored', 'original', null, null, null, null])
  const revisions = () => db.prepare('SELECT revision FROM videos ORDER BY id').pluck().all()
  const first = revisions()
  await coordinator.run({ libraryId })
  assert.deepEqual(revisions(), first)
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

it('defaults new personal libraries to standalone files and only extends explicitly numbered groups', async () => {
  const { library, libraryId, mount, scan, videos } = fixture(undefined, null)
  assert.equal(library.config.autoDetectPersonalDiscs, false)
  const toggle = (enabled: boolean) => updateMediaLibraryConfig({
    libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision,
    patch: { autoDetectPersonalDiscs: enabled }
  })
  for (const name of ['旅行-CD1.mp4', '旅行-CD2.strm', 'lake-VR-4K-Part2.strm', '旧片-CD1.mp4']) {
    fs.writeFileSync(path.join(mount, name), 'https://example.test/file.mp4')
  }
  await scan()
  const initial = videos()
  assert.deepEqual(initial.map(v => v.title).sort(), ['旅行-CD1', '旅行-CD2', '旧片-CD1', 'lake-VR-4K-Part2'].sort())
  for (const { id, title } of initial) {
    const [row] = listVideoResources(libraryId, id)
    assert.equal(row.part_number, null)
    assert.equal(row.is_primary, 1)
    if (title.startsWith('lake')) {
      assert.equal(row.projection, 'vr')
      assert.equal(row.quality, '4K')
    }
  }
  toggle(true)
  for (const name of ['旧片-CD2.mp4', '新片-CD2.strm']) fs.writeFileSync(path.join(mount, name), 'https://example.test/file.mp4')
  await scan()
  assert.equal(videos().length, 6)
  assert.deepEqual(videos().slice(0, 4), initial)
  fs.writeFileSync(path.join(mount, '新片-CD1.mp4'), 'video')
  await scan()
  const id = videos().find(v => v.title === '新片')!.id
  const parts = () => listVideoResources(libraryId, id).map(r => r.part_number)
  assert.deepEqual(parts(), [1, 2])
  toggle(false)
  await scan()
  assert.deepEqual(parts(), [1, 2])
  getDb().prepare('DELETE FROM catalog_settings WHERE key=?').run('library.autoDetectPersonalDiscs.' + libraryId)
  assert.equal(getMediaLibraryDetail(libraryId)!.config.autoDetectPersonalDiscs, true)
})

it('does not attach a duplicate disc number or extend ambiguous personal identities', async () => {
  const { libraryId, mount, scan, videos } = fixture()
  fs.writeFileSync(path.join(mount, 'trip-CD1.mp4'), 'video')
  await scan()
  fs.writeFileSync(path.join(mount, 'trip-CD1.strm'), 'https://example.test/video.mp4')
  await scan()
  fs.writeFileSync(path.join(mount, 'trip-CD2.mp4'), 'video')
  await scan()
  assert.equal(videos().length, 3)
  for (const { id } of videos()) assert.equal(listVideoResources(libraryId, id).length, 1)
})

it('a film note protects the last missing personal source, but not an unrelated missing sibling', async () => {
  const { libraryId, mount } = fixture()
  const first = path.join(mount, '旅行-CD1.mp4')
  const last = path.join(mount, '旅行-CD2.mp4')
  fs.writeFileSync(first, 'a')
  fs.writeFileSync(last, 'b')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }, {}).items[0]
  const note = videoNoteService.create({ videoId, body: '沿途' })
  fs.unlinkSync(first)
  fs.unlinkSync(last)
  const result = await scan()
  assert.equal(result.removed, 1)
  assert.equal(result.deletedVideos, 0)
  assert.deepEqual(listVideoResources(libraryId, videoId).map(row => row.is_missing), [1])
  assert.equal(videoNoteService.get(note.id)?.videoId, videoId)
})

it('protects a marked disc on scan while another disc is playable and exposes missing status', async () => {
  const { libraryId, mount } = fixture()
  fs.writeFileSync(path.join(mount, '列车-CD1.mp4'), 'first')
  const second = path.join(mount, '列车-CD2.mp4')
  fs.writeFileSync(second, 'second')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const resourceId = listVideoResources(libraryId, videoId).find(r => r.part_number === 2)!.id
  const saved = videoNoteService.create({ videoId, resourceId, startMs: 120 })
  fs.unlinkSync(second)
  assert.equal((await scan()).removed, 0)
  assert.equal(videoNoteService.get(saved.id)?.status, 'missing')
  assert.equal(listVideoResources(libraryId, videoId).find(r => r.id === resourceId)?.is_missing, 1)
})

it('a studio clip keeps its missing resource and stays in its library even when the file disappears', async () => {
  const { libraryId, library, mount } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  const file = path.join(mount, 'ABC-111.mp4')
  fs.writeFileSync(file, 'first')
  const scan = personalScan(libraryId, {
    scanFolders: (request, progress, options) => scanFolders(request, progress, {
      ...options, autoMergeSameCodeResources: true, autoImportLocalNfo: false, readDurationSeconds: async () => 3600
    })
  })
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const resourceId = listVideoResources(libraryId, videoId)[0].id
  const saved = videoNoteService.create({ videoId, resourceId, startMs: 120 })
  fs.unlinkSync(file)
  assert.equal((await scan()).removed, 0)
  assert.equal(videoNoteService.get(saved.id)?.status, 'missing')
  assert.equal(videoNoteService.list({ libraryIds: [libraryId] }).total, 1)
})

it('trash releases scan protection and recovery preserves the original title, disc and time without a target', async () => {
  const { libraryId, mount } = fixture()
  const first = path.join(mount, '旅行-CD1.mp4')
  const last = path.join(mount, '旅行-CD2.mp4')
  for (const file of [first, last]) fs.writeFileSync(file, 'video')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const resourceId = listVideoResources(libraryId, videoId).find(r => r.part_number === 2)!.id
  const note = videoNoteService.create({ videoId, resourceId, startMs: 500, endMs: 805, body: '海边' })
  videoNoteService.trash(note)
  fs.unlinkSync(first)
  fs.unlinkSync(last)
  assert.equal((await scan()).removed, 2)
  const [trashed] = videoNoteService.list({ section: 'trash' }).items
  const restored = videoNoteService.restore(trashed)
  assert.equal(restored.status, 'detached')
  assert.deepEqual([restored.videoTitle, restored.partNumber, restored.startMs, restored.body], ['旅行', 2, 500, '海边'])
  assert.equal(videoNoteService.list({}).total, 0)
  assert.deepEqual(videoNoteService.list({ section: 'detached' }).items, [restored])
})

it('a film note protects a resource-less studio membership during both scan cleanup modes', async () => {
  const { libraryId, library, mount } = fixture()
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { productionType: 'studio' } })
  updateMediaLibraryConfig({ libraryId, expectedRevision: getMediaLibraryDetail(libraryId)!.config.revision,
    patch: { removeResourceLessMemberships: true } })
  const file = path.join(mount, 'ABC-152.mp4')
  fs.writeFileSync(file, 'first')
  const scan = (auditStorage: 'entries' | 'json') => personalScan(libraryId, {
    auditStorage,
    scanFolders: (request, progress, options) => scanFolders(request, progress, {
      ...options, autoMergeSameCodeResources: true, autoImportLocalNfo: false, readDurationSeconds: async () => 3600
    })
  })()
  await scan('entries')
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const saved = videoNoteService.create({ videoId, body: '保留归属' })
  fs.unlinkSync(file)
  for (const mode of ['entries', 'json'] as const) {
    await scan(mode)
    assert.deepEqual(videoNoteService.list({ libraryIds: [libraryId] }).items, [saved])
  }
  videoNoteService.trash(saved)
  await scan('entries')
  assert.equal(createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).total, 0)
})

it('marks a changed local source for review until the viewer confirms the position on that revision', async () => {
  const { libraryId, mount } = fixture()
  const file = path.join(mount, '路口.mp4')
  fs.writeFileSync(file, 'video')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const [{ id: resourceId }] = listVideoResources(libraryId, videoId)
  const saved = videoNoteService.create({ videoId, resourceId, startMs: 1250 })
  await scan()
  assert.deepEqual(videoNoteService.get(saved.id), saved)
  fs.writeFileSync(file, 'new edit of the same title')
  await scan()
  const checked = videoNoteService.get(saved.id)!
  assert.deepEqual([checked.startMs, checked.status], [1250, 'review'])
  const confirm = (revision: number) => videoNoteService.update({ id: saved.id, revision, patch: { confirmPosition: true } })
  assert.throws(() => confirm(saved.revision), { code: 'VERSION_CONFLICT' })
  assert.equal(confirm(checked.revision).status, 'available')
})

it('requires review when the target of a marked STRM changes, even with the same source file name', async () => {
  const { libraryId, mount } = fixture()
  const file = path.join(mount, '景色.strm')
  fs.writeFileSync(file, 'https://example.test/a.mp4')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const [{ id: resourceId }] = listVideoResources(libraryId, videoId)
  const saved = videoNoteService.create({ videoId, resourceId, startMs: 7200 })
  fs.writeFileSync(file, 'https://example.test/b.mp4')
  await scan()
  assert.equal(videoNoteService.get(saved.id)?.status, 'review')
})

it('retains CD2 markers after dissolving a version, choosing a new default and rescanning', async () => {
  const { libraryId, mount } = fixture()
  fs.writeFileSync(path.join(mount, '列车-CD1.mp4'), 'first')
  fs.writeFileSync(path.join(mount, '列车-CD2.mp4'), 'second')
  const scan = personalScan(libraryId)
  await scan()
  const { id: videoId } = createScopedVideoCatalogRepo().list({ kind: 'library', libraryId }).items[0]
  const resources = listVideoResources(libraryId, videoId)
  const [first, second] = groupPlayback(resources)[0]
  assert.equal(second.part_number, 2)
  const film = videoNoteService.create({ videoId, body: '影片感想' })
  const mark = videoNoteService.create({ videoId, resourceId: second.id, title: '转场', startMs: 18400, endMs: 21700 })
  const [version] = playbackDraft(resources)
  savePlaybackPlan(getDb(), {
    libraryId, videoId, snapshot: playbackSnapshot(resources), original: null,
    versions: version.parts.map((part, index) => ({
      ...version, label: index ? '夜景版' : '日景版', parts: [{ ...part, number: null }]
    }))
  })
  setPrimaryVideoResource(libraryId, videoId, second.id)
  setPrimaryVideoResource(libraryId, videoId, first.id)
  await scan()
  const clip = videoNoteService.list({ videoId, search: '转场' }).items[0]
  assert.deepEqual([clip.id, clip.versionLabel, clip.partNumber, clip.resourceId, clip.startMs, clip.endMs],
    [mark.id, '夜景版', null, second.id, 18400, 21700])
  assert.deepEqual(videoNoteService.get(film.id), film)
})
