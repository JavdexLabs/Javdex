import { randomUUID } from 'node:crypto'
import type { PersonalCoverTarget } from '@shared/manage/inputs'
import { coverTargets, fillRemoteCover, watchRemoteCoverImports } from './remotePersonalCovers'
import { remoteCoverDetail } from '@library/db/personalCoverSettings'
import { stripExportSecrets } from './catalogBackupTransforms'
import { afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { createMediaLibrary, getMediaLibraryDetail, updateMediaLibrary } from '@library/db/mediaLibraryRepo'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { createScanCoordinator } from '@library/scan/scanCoordinator'
import { scanFolders } from '@library/scan/scanner'
import { createLibraryLocalNfoScanService } from '@library/nfo/libraryLocalNfoScanService'
import { createPersonalCoverQueue } from './personalCovers'
import { videoMaintenanceService } from './videoMaintenanceService'
import { ensureCatalogIdentity } from './catalogIdentity'

const previous = process.env.JAVDEX_TEST_USER_DATA
let directory: string
let queue: ReturnType<typeof createPersonalCoverQueue>
afterEach(async () => {
  await queue?.stop()
  closeDatabase()
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
  if (previous === undefined) delete process.env.JAVDEX_TEST_USER_DATA
  else process.env.JAVDEX_TEST_USER_DATA = previous
})

async function fixture(automatic?: boolean, afterImport?: 'cancel' | 'fail', detectDiscs?: boolean) {
  // Match the authorized capture path even when Windows TEMP uses an 8.3 alias.
  directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-cover-')))
  process.env.JAVDEX_TEST_USER_DATA = directory
  initDatabaseAtPath(path.join(directory, 'catalog.db'))
  ensureCatalogIdentity()
  mediaAssetStore.ensureReady()
  const root = path.join(directory, 'media')
  fs.mkdirSync(root)
  const library = createMediaLibrary({
    name: '测试',
    productionType: 'personal',
    autoPersonalCover: automatic,
    config: detectDiscs == null ? undefined : { autoDetectPersonalDiscs: detectDiscs },
    roots: [{ path: root }]
  })
  const libraryId = library.id
  const jpeg = await sharp({ create: { width: 180, height: 100, channels: 3, background: 'teal' } })
    .jpeg()
    .toBuffer()
  const seen: string[] = []
  let changed = 0
  const host = {
    busy: () => false,
    capture: async (file: string, _signal: AbortSignal): Promise<Buffer | null> => {
      seen.push(file)
      return jpeg
    },
    changed: () => {
      changed++
    }
  }
  queue = createPersonalCoverQueue(host)
  const coordinator = createScanCoordinator({
    async scanFolders(request, progress, options) {
      const result = await scanFolders(request, progress, {
        ...options,
        localNfoService: createLibraryLocalNfoScanService(),
        readDurationSeconds: async () => 60
      })
      if (afterImport === 'fail') throw new Error('scan interrupted after import')
      if (afterImport === 'cancel') coordinator.cancel()
      return result
    }
  })
  const scan = () => coordinator.run({ libraryId })
  const command = (action: 'preview' | 'start' | 'cancel' | 'status', token?: string) =>
    queue.command({ action, libraryId, token })
  const drain = async () => {
    for (let i = 0; i < 500; i++) {
      const status = command('status')
      if (!status.running) return status
      await delay(5)
    }
    throw new Error('queue timed out')
  }
  const add = (file: string, data: Buffer | string = 'video') => {
    const full = path.join(root, file)
    fs.writeFileSync(full, data)
    return full
  }
  const covers = () =>
    getDb().prepare('SELECT cover_path AS cover FROM videos ORDER BY id').all() as { cover: string | null }[]
  return {
    host,
    library,
    libraryId,
    jpeg,
    seen,
    root,
    command,
    scan,
    add,
    covers,
    drain,
    changes: () => changed
  }
}

it('captures a missing local cover by default when the library is created without a preference', async () => {
  const { library, add, scan, drain, seen } = await fixture()
  assert.equal(library.autoPersonalCover, true)
  const file = add('trip.mp4')
  await scan()
  assert.equal((await drain()).saved, 1)
  assert.deepEqual(seen, [file])
})

for (const outcome of ['cancel', 'fail'] as const) {
  it(`queues committed personal imports even when the remaining scan ends in ${outcome}`, async () => {
    const { scan, add, drain, seen } = await fixture(true, outcome)
    const file = add('trip.mp4')
    const run = scan()
    if (outcome === 'fail') await assert.rejects(run, /scan interrupted after import/)
    else assert.equal((await run).cancelled, true)
    assert.equal((await drain()).saved, 1)
    assert.deepEqual(seen, [file])
  })
}

it('captures each numbered file independently in a new personal library', async () => {
  const { add, scan, drain, seen } = await fixture()
  const files = [add('旅行-CD1.mp4'), add('旅行-CD2.mp4')]
  await scan()
  assert.equal((await drain()).saved, 2)
  assert.deepEqual(seen.sort(), files.sort())
})

it('respects an explicit opt-out and captures only new default first parts after enabling', async () => {
  const { command, library, libraryId, add, covers, drain, scan, seen, changes } = await fixture(false, undefined, true)
  assert.equal(library.autoPersonalCover, false)
  add('old.mp4')
  await scan()
  assert.equal(command('status').total, 0)
  const enabled = updateMediaLibrary({
    libraryId,
    expectedRevision: library.revision,
    patch: { autoPersonalCover: true }
  })
  assert.equal(enabled.autoPersonalCover, true)
  assert.equal(enabled.revision, library.revision + 1)
  add('旅行-CD2.mp4')
  const first = add('旅行-CD1.mp4')
  add('lost-CD2.mp4')
  add('camera-VR.mp4')
  await scan()
  const status = await drain()
  assert.equal(status.saved, 1, JSON.stringify(status))
  assert.deepEqual(seen, [first])
  assert.equal(changes(), 1)
  assert.equal(covers().filter((v) => v.cover).length, 1)
  assert.equal(command('preview').total, 1)
  getDb().prepare('UPDATE videos SET cover_path=NULL, revision=revision+1').run()
  await scan()
  await drain()
  assert.deepEqual(seen, [first])
})

it('captures STRM targets and new direct videos, and excludes normal web links and non-video protocols', async () => {
  const { libraryId, add, scan, drain, command, seen, covers } = await fixture()
  const signed = 'https://video.example/stream?key=a%2Fb'
  const direct = 'https://video.example/clip'
  add('recording.strm', signed)
  add('film.strm', 'https://video.example/film.mp4')
  await scan()
  assert.equal((await drain()).saved, 2)
  const create = (kind: 'direct' | 'web' | 'magnet', url: string) => videoMaintenanceService.importLinkResource({
    libraryId, code: '', title: kind, target: { kind: 'new' }, url, kind
  })
  create('web', 'https://video.example/page')
  create('magnet', 'magnet:?xt=urn:btih:abcdef')
  const { videoId } = create('direct', direct)
  assert.equal((await drain()).saved, 1)
  assert.deepEqual(seen.sort(), [direct, 'https://video.example/film.mp4', signed])
  assert.equal(covers().filter(row => row.cover).length, 3)
  getDb().prepare('UPDATE videos SET cover_path=NULL WHERE id=?').run(videoId)
  videoMaintenanceService.importLinkResource({
    libraryId, code: '', target: { kind: 'existing', videoId }, url: 'https://video.example/other.mp4'
  })
  await drain()
  assert.equal(seen.length, 3, 'adding another version must not recreate a cleared cover')
  const preview = command('preview')
  assert.equal(preview.total, 1)
  command('start', preview.token)
  assert.equal((await drain()).saved, 1)
  assert.equal(seen.at(-1), direct)
})

it('checks the STRM file against the catalog before fetching and again before saving', async () => {
  const { add, scan, command, drain, host, jpeg, seen, covers } = await fixture(false)
  const original = 'https://video.example/clip'
  const source = add('film.strm', original)
  await scan()
  const preview = command('preview')
  fs.writeFileSync(source, original + '?changed')
  command('start', preview.token)
  assert.equal((await drain()).skipped, 1)
  assert.deepEqual(seen, [])
  fs.writeFileSync(source, original)
  host.capture = async locator => {
    assert.equal(locator, original)
    fs.writeFileSync(source, original + '?late')
    return jpeg
  }
  command('start', command('preview').token)
  assert.equal((await drain()).skipped, 1)
  assert.deepEqual(covers(), [{ cover: null }])
})

it('respects adjacent images on discovery, without decoding or overwriting', async () => {
  const { add, jpeg, covers, scan, seen, drain } = await fixture(true)
  add('part.mp4')
  add('part-poster.jpg', jpeg)
  await scan()
  await drain()
  assert.deepEqual(seen, [])
  assert.deepEqual(mediaAssetStore.readBytes(covers()[0].cover!), jpeg)
})

it('previews a frozen set, checks the token and discards stale edits, changed files and unusable frames', async () => {
  const { libraryId, host, add, scan, command, drain, covers, jpeg } = await fixture(false)
  for (const f of ['a', 'b', 'c', 'd']) add(f + '.mp4')
  await scan()
  const preview = command('preview')
  assert.equal(preview.total, 4)
  assert.throws(() => command('start', 'stale'))
  assert.throws(() =>
    queue.command({ libraryId: createMediaLibrary({ name: '厂商' }).id, action: 'preview' })
  )
  add('later.mp4')
  await scan()
  host.capture = async (file) => {
    switch (path.basename(file)) {
      case 'a.mp4':
        getDb()
          .prepare(
            'UPDATE videos SET revision=revision+1 WHERE id=(SELECT video_id FROM video_resources WHERE locator=?)'
          )
          .run(file)
        break
      case 'b.mp4':
        fs.appendFileSync(file, 'changed')
        break
      case 'c.mp4':
        return null
    }
    return jpeg
  }
  command('start', preview.token)
  const result = await drain()
  assert.equal(result.saved, 1, JSON.stringify(result))
  assert.equal(result.skipped, 3)
  assert.equal(covers().filter((v) => v.cover).length, 1)
  assert.equal(getMediaLibraryDetail(libraryId)?.autoPersonalCover, false)
})

it('aborts an in-flight capture without committing a late result or touching media', async () => {
  const { add, scan, host, command, drain, covers, jpeg } = await fixture(false)
  const file = add('x.mp4')
  await scan()
  let release!: () => void
  const started = new Promise<void>((resolve) => {
    release = resolve
  })
  host.capture = async (_file, signal) => {
    release()
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    return jpeg
  }
  command('start', command('preview').token)
  await started
  command('cancel')
  assert.equal((await drain()).cancelled, true)
  assert.deepEqual(covers(), [{ cover: null }])
  assert.equal(fs.readFileSync(file, 'utf8'), 'video')
})

it('waits for automatic local artwork and skips offline roots and manually supplied covers', async () => {
  const { host, libraryId, add, scan, command, drain, covers, jpeg, root, seen } = await fixture(true)
  add('local.mp4')
  add('local-poster.jpg', jpeg)
  await scan()
  await drain()
  assert.ok(covers()[0].cover)
  assert.deepEqual(seen, [])
  const library = getMediaLibraryDetail(libraryId)!
  updateMediaLibrary({ libraryId, expectedRevision: library.revision, patch: { autoPersonalCover: false } })
  add('old.mp4')
  await scan()
  const snapshot = command('preview')
  assert.equal(snapshot.total, 1)
  fs.renameSync(root, root + '-offline')
  command('start', snapshot.token)
  await drain()
  assert.deepEqual(seen, [])
  fs.renameSync(root + '-offline', root)
  host.capture = async () => {
    getDb().prepare("UPDATE videos SET cover_path='covers/manual.jpg' WHERE title='old'").run()
    return jpeg
  }
  command('start', command('preview').token)
  assert.equal((await drain()).skipped, 1)
  assert.equal(covers()[1].cover, 'covers/manual.jpg')
})

function finish(
  target: PersonalCoverTarget,
  device: string,
  automatic = true,
  kind: 'prepare' | 'skip' = 'prepare'
) {
  const { generation, revision, ...resource } = target
  const input = { ...resource, automatic, source: { kind } }
  return fillRemoteCover(input, device, {
    operation: 'libraries.fillCover',
    operationId: randomUUID(),
    writerEpoch: ensureCatalogIdentity().writerEpoch,
    expectedVersions: { V: { generation, revision } },
    input
  })
}

it('retains pending imports across server restarts and handoff, rejects stale writers and respects manual clears', async () => {
  const { libraryId, add, scan, seen } = await fixture(false)
  const enable = (device: string, enabled = true) =>
    updateMediaLibrary(
      {
        libraryId,
        expectedRevision: getMediaLibraryDetail(libraryId)!.revision,
        patch: { autoPersonalCover: enabled }
      },
      device
    )
  const pending = (device = 'one') => coverTargets({}, device)
  let stop = watchRemoteCoverImports(getDb())
  try {
    add('before.mp4')
    await scan()
    enable('one')
    for (const name of ['first', 'second', 'third', 'fourth']) add(name + '.mp4')
    await scan()
    assert.deepEqual(seen, [])
    assert.equal(pending().length, 4)
    assert.equal(pending('two').length, 0)
    assert.equal(coverTargets({ libraryId }, 'two').length, 5)
    stop()
    closeDatabase()
    initDatabaseAtPath(path.join(directory, 'catalog.db'))
    stop = watchRemoteCoverImports(getDb())
    const [first, second, third] = pending()
    assert.equal((await finish(first, 'one')).data, 'capture')
    enable('two')
    assert.equal(pending().length, 0)
    assert.equal(pending('two').length, 4)
    assert.equal((await finish(first, 'one', true, 'skip')).data, 'skipped')
    assert.equal(pending('two').length, 4)
    assert.equal((await finish(first, 'one', false)).data, 'capture')
    assert.equal((await finish(first, 'two', true, 'skip')).data, 'skipped')
    assert.equal(pending('two').length, 3)
    getDb().prepare('UPDATE videos SET cover_path=NULL,revision=revision+1 WHERE id=?').run(second.videoId)
    assert.equal((await finish(second, 'two')).data, 'skipped')
    getDb()
      .prepare("UPDATE videos SET cover_path='existing.jpg',revision=revision+1 WHERE id=?")
      .run(third.videoId)
    assert.equal((await finish(third, 'two', false)).data, 'skipped')
    assert.equal(pending('two').length, 1)
    await scan()
    assert.equal(pending('two').length, 1)
    enable('two', false)
    enable('two')
    assert.deepEqual(pending('two'), [])
    add('after.mp4')
    await scan()
    assert.equal(pending('two').length, 1)
    stripExportSecrets(getDb())
    assert.equal(remoteCoverDetail(getMediaLibraryDetail(libraryId)!, 'two').autoPersonalCover, false)
    enable('two')
    assert.deepEqual(pending('two'), [])
  } finally {
    stop()
  }
})

it('prefers an adjacent server cover on automatic import, without a playback grant', async () => {
  const { libraryId, add, scan, jpeg, covers } = await fixture(false)
  const stop = watchRemoteCoverImports(getDb())
  try {
    updateMediaLibrary(
      {
        libraryId,
        expectedRevision: getMediaLibraryDetail(libraryId)!.revision,
        patch: { autoPersonalCover: true }
      },
      'one'
    )
    add('clip.mp4')
    add('clip-poster.jpg', jpeg)
    await scan()
    assert.deepEqual(mediaAssetStore.readBytes(covers()[0].cover!), jpeg)
    assert.deepEqual(coverTargets({}, 'one'), [])
  } finally {
    stop()
  }
})
