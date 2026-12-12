import { DIRECT_ID_BATCH_MAX, PAGE_SIZE_MAX } from '@shared/protocol/limits'
import { personalReviewSchema } from '@shared/playbackVersions'
import { applyBackupTransforms } from '@library/catalog/catalogBackupTransforms'
import { previewLibraryPathRemoval, confirmLibraryPathRemoval } from './libraryPathCleanupService'
import { createScanCoordinator } from './scanCoordinator'
import {
  archiveMediaLibrary,
  previewMediaLibraryDeletion,
  deleteMediaLibrary,
  createMediaLibrary,
  getMediaLibraryDetail,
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
import { savePlaybackPlan } from '@library/db/playbackVersions'
import { playbackSnapshot, playbackDraft, groupPlayback } from '@shared/playbackVersions'
import { createLibraryLocalNfoScanService } from '@library/nfo/libraryLocalNfoScanService'
import { ensureCatalogIdentity } from '@library/catalog/catalogIdentity'
import { scanFolders } from './scanner'
import { resolvePersonalFiles } from './personalFiles'

const previous = process.env.JAVDEX_TEST_USER_DATA
let directory: string
afterEach(() => {
  closeDatabase()
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
  if (previous === undefined) delete process.env.JAVDEX_TEST_USER_DATA
  else process.env.JAVDEX_TEST_USER_DATA = previous
})

function fixture(reviewPersonal = false) {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-personal-')))
  process.env.JAVDEX_TEST_USER_DATA = directory
  initDatabaseAtPath(path.join(directory, 'catalog.db'))
  ensureCatalogIdentity()
  const mount = path.join(directory, 'media')
  fs.mkdirSync(mount)
  const library = createMediaLibrary({
    name: '个人',
    productionType: 'personal',
    reviewPersonal,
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
  const candidates = () => getMediaLibraryDetail(libraryId)!.personalCandidates!
  return { libraryId, mount, library, scan, videos, candidates }
}

it('changes only empty libraries and resets production-specific scan settings', async () => {
  const { library, libraryId, mount, scan } = fixture()
  assert.equal(library.config.minImportDurationMinutes, 0)
  const studio = updateMediaLibrary({
    libraryId,
    expectedRevision: library.revision,
    patch: { productionType: 'studio' }
  })
  assert.equal(studio.config.minImportDurationMinutes, 30)
  const personal = updateMediaLibrary({
    libraryId,
    expectedRevision: studio.revision,
    patch: { productionType: 'personal' }
  })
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

it('requires complete confirmed relocation and retains film and file identities', async () => {
  const { libraryId, mount, scan, videos, candidates } = fixture()
  const names = ['A-Part1.mp4', 'A-Part2.mp4']
  for (const file of names) fs.writeFileSync(path.join(mount, file), 'video')
  await scan()
  const videoId = videos()[0].id
  const before = listVideoResources(libraryId, videoId).map((r) => r.id)
  const sub = path.join(mount, 'moved')
  fs.mkdirSync(sub)
  for (const file of names) fs.renameSync(path.join(mount, file), path.join(sub, file))
  await scan()
  const fileIds = candidates().map((c) => c.id)
  assert.equal(fileIds.length, 2)
  await scan()
  assert.deepEqual(
    candidates().map((c) => c.id),
    fileIds
  )
  assert.throws(
    () => resolvePersonalFiles({ libraryId, videoId, fileIds: [fileIds[0]], action: 'relocate' }),
    /选齐/
  )
  resolvePersonalFiles({ libraryId, videoId, fileIds, action: 'relocate' })
  assert.equal(candidates().length, 0)
  assert.deepEqual(
    listVideoResources(libraryId, videoId).map((r) => r.id),
    before
  )
  assert.equal((await scan()).imported, 0)
  assert.equal(videos().length, 1)
})

it('keeps review candidates out of the catalog and rejects changed or cross-directory selections', async () => {
  const { libraryId, mount, scan, videos, candidates } = fixture(true)
  fs.mkdirSync(path.join(mount, 'sub'))
  for (const name of ['a.mp4', 'b.mp4', 'sub/c.mp4']) fs.writeFileSync(path.join(mount, name), 'video')
  fs.writeFileSync(path.join(mount, 'ref.strm'), 'https://example.test/clip.mp4')
  fs.writeFileSync(path.join(mount, 'a.nfo'), '<movie><title>待确认标题</title><id>AB-123</id></movie>')
  await scan()
  assert.equal(videos().length, 0)
  const ids = Object.fromEntries(candidates().map((f) => [f.name, f.id]))
  const create = (...fileIds: number[]) => resolvePersonalFiles({ libraryId, action: 'create', fileIds })
  assert.throws(() => create(ids['a.mp4'], ids['c.mp4']), /同一目录/)
  create(ids['a.mp4'])
  assert.equal(videos()[0].title, '待确认标题')
  const videoId = videos()[0].id
  resolvePersonalFiles({ libraryId, videoId, action: 'attach', fileIds: [ids['ref.strm']] })
  assert.equal(listVideoResources(libraryId, videoId).length, 2)
  fs.writeFileSync(path.join(mount, 'b.mp4'), 'a changed video')
  assert.throws(() => create(ids['b.mp4']), /已变化/)
  assert.equal(videos().length, 1)
})

it('retains disappeared candidates until a successful scan can remove them in pages', async () => {
  const { libraryId, library, mount, candidates } = fixture(true)
  const insert = getDb()
    .prepare(`INSERT INTO personal_scan_candidates(library_id,root_id,path,size_bytes,mtime_ms)
    VALUES(?,?,?,1,1)`)
  getDb().transaction(() => {
    for (let i = 0; i <= PAGE_SIZE_MAX; ++i)
      insert.run(libraryId, library.roots[0].id, path.join(mount, i + '.mp4'))
  })()
  const first = getMediaLibraryDetail(libraryId)!
  const last = getMediaLibraryDetail(libraryId, PAGE_SIZE_MAX)!
  assert.equal(first.personalCandidates!.length, PAGE_SIZE_MAX)
  assert.equal(first.hasMorePersonalCandidates, true)
  assert.equal(last.personalCandidates!.length, 1)
  assert.equal(last.hasMorePersonalCandidates, false)
  assert.ok(!candidates().some((row) => row.id === last.personalCandidates![0].id))
  const fileIds = Array.from({ length: DIRECT_ID_BATCH_MAX }, (_, i) => i + 1)
  assert.ok(personalReviewSchema.safeParse({ libraryId, action: 'create', fileIds }).success)
  assert.ok(
    !personalReviewSchema.safeParse({ libraryId, action: 'create', fileIds: [...fileIds, 9999] }).success
  )
  let cancel = true
  const coordinator = createScanCoordinator({
    scanFolders: async (request, progress, options) => {
      const result = await scanFolders(request, progress, {
        ...options,
        localNfoService: createLibraryLocalNfoScanService()
      })
      if (cancel) result.cancelled = true
      return result
    }
  })
  await coordinator.run({ libraryId })
  assert.equal(candidates().length, PAGE_SIZE_MAX)
  cancel = false
  await coordinator.run({ libraryId })
  assert.equal(candidates().length, 0)
})

it('marks missing after an online scan and keeps the original membership through offline and recovery scans', async () => {
  const { libraryId, mount, videos } = fixture()
  const source = path.join(mount, 'camera.mp4')
  fs.writeFileSync(source, 'video')
  const coordinator = createScanCoordinator({
    scanFolders: (request, progress, options) =>
      scanFolders(request, progress, {
        ...options,
        localNfoService: createLibraryLocalNfoScanService(),
        readDurationSeconds: async () => 60
      })
  })
  const scan = () => coordinator.run({ libraryId })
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
  await scan()
  assert.equal(rows()[0].is_missing, 1)
  const repo = createScopedVideoCatalogRepo()
  assert.equal(repo.list({ kind: 'library', libraryId }).items[0].personal, true)
  assert.equal(repo.list({ kind: 'library', libraryId }, { playback: 'missing' }).total, 1)
  fs.writeFileSync(source, 'video')
  await scan()
  assert.equal(rows()[0].id, resource.id)
  assert.equal(rows()[0].is_missing, 0)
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
