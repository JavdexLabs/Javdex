import { screenshotOrigin } from '@shared/videoNotes'
import { migrateAssetStorage } from '@library/assetMigration'
import sharp from 'sharp'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createNotePreview } from '../../player/notePreview'
import { createVideoLifecycleService } from '@library/catalog/videoLifecycleService'
import { registerVideoHandlers } from '../../ipc/videoHandlers'
import { createTypedIpcAdapter } from '../../ipc/typedIpcAdapter'
import { videoIpcSchemas } from '../../ipc/ipcCommandSchemas'
import { IPC } from '@shared/ipc-channels'
import type { VideoIpcContract } from '@shared/videoIpcContract'
import { randomUUID } from 'node:crypto'
import { upsertActressFromScrape } from '@library/db/actressRepo'
import { afterEach, describe, it, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { CURRENT_SCHEMA_VERSION } from '@library/db/migrations'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { addMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import type { ScopedVideoDetail, ScopedVideoListResult } from '@shared/catalogTypes'
import { isStructuredError } from '@shared/protocol/errors'
import { createLocalCatalogBackend, createCatalogBackendForMode } from './localCatalogBackend'
import { createUnconfiguredRemoteBackend } from '../remote/unconfiguredRemoteBackend'
import { saveFilmQueue } from '../../player/saveFilmQueue'
import { loadOrCreateLocalCatalogIdentity, localCatalogIdentityPath } from '../../desktop/localCatalogIdentity'

let tempRoot: string | null = null

function setupLibrary(): { root: string; libraryId: number; videoId: number } {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-s02d-local-backend-'))
  process.env.JAVDEX_TEST_USER_DATA = tempRoot
  const mediaRoot = path.join(tempRoot, 'media-root')
  fs.mkdirSync(mediaRoot)
  const videoPath = path.join(mediaRoot, 'S02D-001.mp4')
  fs.writeFileSync(videoPath, 'video')
  const db = initDatabaseAtPath(path.join(tempRoot, 'library.db'))
  const root = addMediaLibraryRoot({
    libraryId: 1,
    expectedRevision: 1,
    root: { path: mediaRoot }
  })
  const inserted = insertTestVideoWithFile(db, {
    code: 'S02D-001',
    filePath: videoPath,
    title: 'Before',
    rootId: root.id
  })
  return { root: tempRoot, libraryId: 1, videoId: inserted.videoId }
}

afterEach(() => {
  closeDatabase()
  delete process.env.JAVDEX_TEST_USER_DATA
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
  tempRoot = null
})

describe('unconfigured remote backend', () => {
  it('does not open the local catalog database', async () => {
    const backend = createUnconfiguredRemoteBackend()
    assert.equal(backend.mode, 'remote')
    assert.equal(backend.session().state, 'disconnected')
    await assert.rejects(
      () => backend.queries.listVideos({ scope: { kind: 'all' } }),
      (error: unknown) => isStructuredError(error) && error.code === 'CONNECTION_UNAVAILABLE'
    )
    assert.throws(() => getDb(), /Database not initialised/)
  })
})

describe('LocalCatalogBackend', () => {
  it('routes legacy actress edits through the shared receipt without requiring an IPC version', async () => {
    const { root } = setupLibrary()
    const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
    const backend = createLocalCatalogBackend({ identity })
    const actressId = upsertActressFromScrape('Before actress', null)
    const original = await backend.actresses.get({ actressId })
    assert.ok(original)
    const input = { actressId, fields: { main_name: 'After actress' } }
    const context = { operationId: randomUUID(), expectedVersions: {} }
    try {
      assert.equal(await backend.actresses.edit(input, context), true)
      assert.equal(await backend.actresses.edit(input, context), true)
      const updated = await backend.actresses.get({ actressId })
      assert.equal(updated?.main_name, 'After actress')
      assert.equal(updated?.revision, original.revision! + 1)
      await assert.rejects(backend.actresses.edit(input, {
        operationId: randomUUID(), expectedVersions: { A: { generation: original.generation!, revision: original.revision! } }
      }), (error: unknown) => isStructuredError(error) && error.code === 'VERSION_CONFLICT')
    } finally {
      await backend.dispose()
    }
  })

  it('lists and edits videos through the catalog port without a fake serverId', async () => {
    const { root, libraryId, videoId } = setupLibrary()
    const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
    const backend = createLocalCatalogBackend({ identity, appVersion: '0.7.0' })
    assert.equal(backend.mode, 'local')
    assert.equal(backend.session().serverId, null)
    assert.equal(backend.session().schemaVersion, CURRENT_SCHEMA_VERSION)
    assert.equal(backend.capabilities().editCatalog.allowed, true)
    assert.equal(backend.capabilities().playRemoteFile.allowed, false)

    const listed = (await backend.queries.listVideos({
      scope: { kind: 'library', libraryId }
    })) as ScopedVideoListResult
    assert.equal(listed.total >= 1, true)
    const detail = (await backend.queries.getVideo({
      scope: { kind: 'library', libraryId },
      videoId
    })) as ScopedVideoDetail | null
    assert.equal(detail?.title, 'Before')
    assert.equal(detail?.generation, 1)
    assert.equal(detail?.revision, 1)

    await backend.videos.edit(
      { videoId, fields: { title: 'After' } },
      {
        operationId: '00000000-0000-4000-8000-000000000001',
        expectedVersions: { V: { generation: 1, revision: 1 } }
      }
    )
    const updated = (await backend.queries.getVideo({
      scope: { kind: 'library', libraryId },
      videoId
    })) as ScopedVideoDetail | null
    assert.equal(updated?.title, 'After')
    assert.equal(updated?.revision, 2)

    await assert.rejects(
      () =>
        backend.videos.edit(
          { videoId, fields: { title: 'Stale' } },
          {
            operationId: '00000000-0000-4000-8000-000000000010',
            expectedVersions: { V: { generation: 1, revision: 1 } }
          }
        ),
      (error: unknown) => isStructuredError(error) && error.code === 'VERSION_CONFLICT'
    )
    const retry = await backend.videos.edit(
      { videoId, fields: { title: 'After' } },
      {
        operationId: '00000000-0000-4000-8000-000000000001',
        expectedVersions: { V: { generation: 1, revision: 1 } }
      }
    )
    assert.equal(retry, true)
    assert.equal(
      (
        (await backend.queries.getVideo({
          scope: { kind: 'library', libraryId },
          videoId
        })) as ScopedVideoDetail
      ).revision,
      2
    )

    await assert.rejects(
      () =>
        backend.videos.edit(
          { videoId, fields: { title: 'No version' } },
          { operationId: '00000000-0000-4000-8000-000000000011', expectedVersions: {} }
        ),
      (error: unknown) => isStructuredError(error) && error.code === 'INVALID_INPUT'
    )

    await assert.rejects(
      () =>
        backend.nfo.plan({} as never, {
          operationId: '00000000-0000-4000-8000-000000000002',
          expectedVersions: {}
        }),
      (error: unknown) => isStructuredError(error) && error.code === 'INVALID_INPUT'
    )
  })

  it('bumps V on setRating and rejects a stale rating write', async () => {
    const { libraryId, videoId } = setupLibrary()
    const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(tempRoot!))
    const backend = createLocalCatalogBackend({ identity, appVersion: '0.7.0' })
    const before = (await backend.queries.getVideo({
      scope: { kind: 'library', libraryId },
      videoId
    })) as ScopedVideoDetail
    const beforeVersion = { generation: before.generation ?? 1, revision: before.revision ?? 1 }
    assert.equal(beforeVersion.revision, 1)

    const rated = await backend.videos.setRating(
      { videoId, rating: 4 },
      {
        operationId: '00000000-0000-4000-8000-000000000021',
        expectedVersions: { V: beforeVersion }
      }
    )
    assert.equal(rated, true)
    const afterRating = (await backend.queries.getVideo({
      scope: { kind: 'library', libraryId },
      videoId
    })) as ScopedVideoDetail
    const afterRatingVersion = {
      generation: afterRating.generation ?? beforeVersion.generation,
      revision: afterRating.revision ?? beforeVersion.revision + 1
    }
    assert.equal(afterRating.rating, 4)
    assert.equal(afterRatingVersion.revision, beforeVersion.revision + 1)

    await assert.rejects(
      () =>
        backend.videos.setRating(
          { videoId, rating: 1 },
          {
            operationId: '00000000-0000-4000-8000-000000000022',
            expectedVersions: { V: beforeVersion }
          }
        ),
      (error: unknown) => isStructuredError(error) && error.code === 'VERSION_CONFLICT'
    )
    await assert.rejects(
      () =>
        backend.videos.edit(
          { videoId, fields: { title: 'Stale after rating' } },
          {
            operationId: '00000000-0000-4000-8000-000000000023',
            expectedVersions: { V: beforeVersion }
          }
        ),
      (error: unknown) => isStructuredError(error) && error.code === 'VERSION_CONFLICT'
    )

    const titled = await backend.videos.edit(
      { videoId, fields: { title: 'Rated then titled' } },
      {
        operationId: '00000000-0000-4000-8000-000000000024',
        expectedVersions: { V: afterRatingVersion }
      }
    )
    assert.equal(titled, true)
    const afterTitle = (await backend.queries.getVideo({
      scope: { kind: 'library', libraryId },
      videoId
    })) as ScopedVideoDetail
    assert.equal(afterTitle.title, 'Rated then titled')
    assert.equal(afterTitle.revision, afterRatingVersion.revision + 1)
  })

  it('selects the unconfigured remote factory without opening library.db', async () => {
    const backend = createCatalogBackendForMode('remote', {
      identity: { mode: 'local', catalogId: 'should-not-open' }
    })
    assert.equal(backend.mode, 'remote')
    await assert.rejects(
      () =>
        backend.videos.edit(
          { videoId: 1, fields: { title: 'nope' } },
          { operationId: '00000000-0000-4000-8000-000000000003', expectedVersions: {} }
        ),
      (error: unknown) => isStructuredError(error) && error.code === 'CONNECTION_UNAVAILABLE'
    )
    assert.throws(() => getDb(), /Database not initialised/)
  })
})

it('accepts a repeated local note write only once and reads the same note through the catalog port', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  try {
    const input = { videoId, body: '本机记录' }
    const ctx = { operationId: randomUUID(), expectedVersions: {} }
    const saved = await backend.notes.create(input, ctx)
    assert.deepEqual(await backend.notes.create(input, ctx), saved)
    const found = await backend.notes.get({ id: saved.id })
    assert.equal(found?.body, '本机记录')
    assert.deepEqual((await backend.notes.list({ videoId })).items, [found])
  } finally {
    await backend.dispose()
  }
})

function videoCommands(backend: ReturnType<typeof createLocalCatalogBackend>) {
  const commands = new Map<string, (event: never, ...args: unknown[]) => unknown>()
  registerVideoHandlers(backend, undefined, createTypedIpcAdapter<VideoIpcContract>(videoIpcSchemas,
    (channel, handler) => commands.set(channel, handler)))
  return async <C extends keyof VideoIpcContract>(channel: C, ...args: VideoIpcContract[C]['args']) =>
    await commands.get(channel)!(undefined as never, ...args) as VideoIpcContract[C]['result']
}

it('removes only the reviewed resource notes on explicit purge and retains the film reflection', async () => {
  const { root, videoId, libraryId } = setupLibrary()
  const backend = createLocalCatalogBackend({ identity: loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root)) })
  const media = path.join(root, 'media-root', 'S02D-001.mp4')
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  await backend.notes.create({ videoId, title: '整片保留' }, ctx())
  const saved = await backend.notes.create({ videoId, resourceId: 1, startMs: 555, body: '书签' }, ctx())
  const preview = await backend.notes.previewRemoval({ videoId, resourceId: 1 })
  await videoCommands(backend)(IPC.VIDEO_RESOURCE_REMOVE, libraryId, videoId, 1, 'retain-video',
    { action: 'purge', token: preview.token })
  assert.equal(fs.existsSync(media), false)
  assert.equal((await backend.notes.list({ videoId })).total, 1)
  assert.equal(await backend.notes.get({ id: saved.id }), null)
})

it('rechecks the film preview before a purge if a marker was added since confirmation', async () => {
  const { root, videoId } = setupLibrary()
  const backend = createLocalCatalogBackend({
    identity: loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root)), lifecycle: createVideoLifecycleService()
  })
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  await backend.notes.create({ videoId, title: '整片' }, ctx())
  const invoke = videoCommands(backend)
  const remove = (expectedRevision: string) => invoke(IPC.VIDEO_DELETE_GLOBAL,
    { videoId, operationId: randomUUID(), expectedRevision, noteAction: 'purge' })
  const preview = await invoke(IPC.VIDEO_DELETE_GLOBAL_PREVIEW, videoId)
  await backend.notes.create({ videoId, resourceId: 1, startMs: 555 }, ctx())
  await assert.rejects(remove(preview.revision), { code: 'REVISION_CONFLICT' })
  assert.equal((await backend.notes.list({ videoId })).total, 2)
  assert.ok(fs.existsSync(path.join(root, 'media-root', 'S02D-001.mp4')))
  await remove((await invoke(IPC.VIDEO_DELETE_GLOBAL_PREVIEW, videoId)).revision)
  assert.equal((await backend.notes.list({})).total, 0)
})

it('the desktop writes a quick marker once, reads it back and rejects writes from an earlier catalog', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const input = { videoId, resourceId: 1, startMs: 756000 }
  const operationId = randomUUID()
  const saved = await invoke(IPC.NOTE_CREATE, identity.catalogId, input, operationId)
  assert.deepEqual(await invoke(IPC.NOTE_CREATE, identity.catalogId, input, operationId), saved)
  await assert.rejects(invoke(IPC.NOTE_CREATE, randomUUID(), input, randomUUID()), { code: 'VERSION_CONFLICT' })
  const page = await invoke(IPC.NOTE_LIST, { videoId })
  assert.equal(page.total, 1)
  assert.deepEqual(await invoke(IPC.NOTE_GET, saved.id), page.items[0])
  assert.equal(page.items[0].startMs, 756000)
})

it('the desktop edits with the displayed revision, finds labels and can undo or purge a deletion', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const saved = await invoke(IPC.NOTE_CREATE, id, { videoId, resourceId: 1, startMs: 0, endMs: 1000, body: '初稿' })
  const edited = await invoke(IPC.NOTE_UPDATE, id, saved, { body: '终稿', tags: ['剧情'] })
  await assert.rejects(invoke(IPC.NOTE_UPDATE, id, saved, { body: '冲突' }), { code: 'VERSION_CONFLICT' })
  assert.equal((await invoke(IPC.NOTE_TAGS, { search: '剧情' })).items[0].noteCount, 1)
  assert.equal((await invoke(IPC.NOTE_GET, saved.id))?.body, '终稿')
  await invoke(IPC.NOTE_PURGE, id, edited)
  assert.equal(await invoke(IPC.NOTE_GET, saved.id), null)
})

it('the desktop previews disc removal, applies a reviewed shift and updates selected markers in bulk', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, resourceId: 1, startMs: 0, endMs: 1000 })
  await invoke(IPC.NOTE_BULK, id, { action: 'addTags', tags: ['夜景'], notes: [ref] })
  const offset = { resourceId: 1, offsetMs: 300 }
  const preview = await invoke(IPC.NOTE_PREVIEW_SHIFT, offset)
  await invoke(IPC.NOTE_SHIFT, id, { ...offset, token: preview.token })
  const saved = await invoke(IPC.NOTE_GET, ref.id)
  assert.deepEqual([saved?.startMs, saved?.tags], [300, ['夜景']])
  assert.equal((await invoke(IPC.NOTE_PREVIEW_REMOVAL, { videoId, resourceId: 1 })).count, 1)
})

it('previews the saved point locally without a player, reuses its thumbnail, and can regenerate or clear it', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ref = await backend.notes.create({ videoId, resourceId: 1, startMs: 1120125 },
    { operationId: randomUUID(), expectedVersions: {} })
  const frames: string[] = []
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: false, networkSeekPreview: false }),
    file => ({
      async read(command, thumbnail) {
        assert.ok(file.endsWith('S02D-001.mp4') && thumbnail)
        frames.push(command)
        return { bytes: Buffer.from('jpeg') }
      },
      close() {}
    }))
  const read = (regenerate = false) => previews.run({
    action: 'read', requestId: randomUUID(), catalogId: identity.catalogId, ref, regenerate
  })
  assert.equal(await read(), 'data:image/jpeg;base64,anBlZw==')
  assert.ok(await read())
  assert.ok(await read(true))
  await previews.run({ action: 'clear' })
  assert.ok(await read())
  assert.deepEqual(frames, ['precise 1120.125', 'precise 1120.125', 'precise 1120.125'])
  previews.dispose()
})

it('does not return a late or cached note thumbnail after privacy is enabled, a request is cancelled or a read fails', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ref = await backend.notes.create({ videoId, resourceId: 1, startMs: 0 }, { operationId: randomUUID(), expectedVersions: {} })
  let privacy = false
  let calls = 0
  let requestId = ''
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: privacy }), () => ({
    async read() {
      calls++
      if (calls === 1) privacy = true
      if (calls === 2) await previews.run({ action: 'cancel', requestId })
      if (calls === 3) throw new Error('no frame')
      return { bytes: Buffer.from('jpeg') }
    },
    close() {}
  }))
  const read = () => {
    requestId = randomUUID()
    return previews.run({ action: 'read', requestId, catalogId: identity.catalogId, ref })
  }
  assert.equal(await read(), null)
  assert.equal(await read(), null)
  assert.equal(calls, 1)
  privacy = false
  assert.equal(await read(), null)
  assert.equal(await read(), null)
  assert.ok(await read())
  privacy = true
  assert.equal(await read(), null)
  assert.equal(calls, 4)
  assert.equal((await backend.notes.get({ id: ref.id }))?.startMs, 0)
  previews.dispose()
})

async function networkPreviewLibrary(t: TestContext) {
  const { root, videoId } = setupLibrary()
  let received = 0
  const server = createServer((req, res) => {
    received++
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (!match) { res.writeHead(400).end(); return }
    const start = Number(match[1])
    const end = Math.min(1048575, Number(match[2]))
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/1048576`, ETag: '"v1"' })
    res.end(Buffer.alloc(end - start + 1, 3))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/movie?token=private'
  const resourceId = Number(getDb().prepare(`INSERT INTO video_resources(video_id, library_id, kind, locator, resource_key)
    VALUES (?,1,'direct',?,'direct-movie')`).run(videoId, url).lastInsertRowid)
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ref = await backend.notes.create({ videoId, resourceId, startMs: 4000 }, { operationId: randomUUID(), expectedVersions: {} })
  return { identity, backend, ref, received: () => received }
}

it('opens a bounded local preview relay only while network previews are enabled for a direct source', async t => {
  const { backend, identity, ref, received } = await networkPreviewLibrary(t)
  let networkSeekPreview = false
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: false, networkSeekPreview }),
    (input, mode) => ({ async read() {
      assert.equal(mode, 'streamPicker')
      assert.ok(!input.includes('private'))
      const result = await fetch(input, { headers: { range: 'bytes=0-' } })
      assert.equal((await result.arrayBuffer()).byteLength, 512 * 1024)
      return { bytes: Buffer.from('jpg') }
    }, close() {} }))
  t.after(previews.dispose)
  const read = () => previews.run({ action: 'read', catalogId: identity.catalogId, ref, requestId: randomUUID() })
  assert.equal(await read(), null)
  assert.equal(received(), 0)
  networkSeekPreview = true
  assert.equal(await read(), 'data:image/jpeg;base64,anBn')
  const count = received()
  assert.ok(count > 0 && count <= 16)
  networkSeekPreview = false
  assert.equal(await read(), null)
  assert.equal(received(), count)
})

it('limits thumbnail work while a grid is opening and drops cancelled rows before decoding', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const refs = await Promise.all([1, 2, 3].map(startMs =>
    backend.notes.create({ videoId, resourceId: 1, startMs }, { operationId: randomUUID(), expectedVersions: {} })))
  let busy = 0, peak = 0, total = 0
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: false }), () => ({
    async read() {
      total++
      peak = Math.max(peak, ++busy)
      await new Promise(resolve => setTimeout(resolve, 15))
      busy--
      return { bytes: Buffer.from('jpg') }
    }, close() {}
  }))
  const ids = refs.map(() => randomUUID())
  const reads = refs.map((ref, i) => previews.run({ action: 'read', requestId: ids[i], catalogId: identity.catalogId, ref }))
  await previews.run({ action: 'cancel', requestId: ids[1] })
  assert.deepEqual(await Promise.all(reads), ['data:image/jpeg;base64,anBn', null, 'data:image/jpeg;base64,anBn'])
  assert.deepEqual([total, peak], [2, 1])
  previews.dispose()
})

it('saves the complete device selection in playlist order across request limits without duplicating the destination', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  try {
    getDb().exec(`WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<405)
      INSERT INTO videos(id,code) SELECT i,'MOV-'||i FROM n`)
    const ids = Array.from({ length: 405 }, (_, n) => 405 - n)
    const saved = await saveFilmQueue(backend, ids, { name: '周末' })
    assert.equal(saved.added, 405)
    const list = await backend.playlists.get({ playlistId: saved.playlistId })
    assert.deepEqual(list?.videos.map(video => video.id), ids)
    assert.equal(list?.videos.at(-1)?.id, videoId)
    const repeated = await saveFilmQueue(backend, [3, 1], { playlistId: saved.playlistId, ...saved.versions.P })
    assert.equal(repeated.added, 0)
    assert.equal((await backend.playlists.listPage({ kind: 'custom' })).total, 1)
  } finally { await backend.dispose() }
})

it('saves a clip playlist through desktop IPC only for the active catalog and replays a retry once', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const input = { action: 'create' as const, name: '回看' }
  await assert.rejects(invoke(IPC.NOTE_CHANGE_PLAYLIST, 'other', input), { code: 'VERSION_CONFLICT' })
  const op = randomUUID()
  const playlist = await invoke(IPC.NOTE_CHANGE_PLAYLIST, identity.catalogId, input, op)
  assert.deepEqual(await invoke(IPC.NOTE_CHANGE_PLAYLIST, identity.catalogId, input, op), playlist)
  const ref = await invoke(IPC.NOTE_CREATE, identity.catalogId, {
    videoId, resourceId: 1, startMs: 100, endMs: 210, playlists: [playlist]
  })
  const affected = await invoke(IPC.NOTE_PLAYLISTS, { ids: [ref.id] })
  assert.deepEqual(affected[0].included, [ref.id])
  const lists = await invoke(IPC.NOTE_PLAYLISTS)
  assert.deepEqual(lists.map(item => [item.id, item.total]), [[playlist.id, 1]])
  assert.equal((await invoke(IPC.NOTE_LIST, { playlistId: playlist.id })).items[0].id, ref.id)
})

it('keeps the original JPEG of a screenshot-only film note after reopening the desktop library', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const contentType = 'image/jpeg'
  const body = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#e3ac76' } }).jpeg().toBuffer()
  const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
  await backend.assets.putUpload({ uploadId, body, contentType })
  const origin = screenshotOrigin((await backend.notes.source({ videoId, resourceId: 1 }))!, identity.catalogId, 139000)
  const screenshot = { id: randomUUID(), uploadId, origin, caption: '进站' }
  const note = await backend.notes.create({ videoId, screenshots: [screenshot] }, ctx())
  await backend.dispose()
  closeDatabase()
  initDatabaseAtPath(path.join(root, 'library.db'))
  const reopened = createLocalCatalogBackend({ identity })
  const saved = await reopened.notes.get({ id: note.id })
  const [shot] = saved!.screenshots!
  assert.deepEqual([shot.id, shot.origin, shot.caption, shot.bytes], [screenshot.id, origin, '进站', body.length])
  // A shared filename prefix and an eight-hex suffix would alias originals in large libraries.
  assert.match(shot.imagePath!, /^note_screenshots\/[a-zA-Z0-9_-]{32,}\.jpg$/)
  const image = await reopened.assets.readImage({ relPath: shot.imagePath! })
  assert.deepEqual(image.body, body)
  await reopened.dispose()
})

it('keeps a screenshot readable through enabling and disabling local image encryption', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const contentType = 'image/jpeg'
  const body = await sharp({ create: { width: 35, height: 18, channels: 3, background: '#50738d' } }).jpeg().toBuffer()
  const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
  await backend.assets.putUpload({ uploadId, body, contentType })
  const origin = screenshotOrigin((await backend.notes.source({ videoId, resourceId: 1 }))!, identity.catalogId, 22)
  const { id } = await backend.notes.create({ videoId, screenshots: [{ id: randomUUID(), uploadId, origin, caption: '' }] }, ctx())
  for (const enabled of [true, false]) {
    await migrateAssetStorage(enabled, () => {})
    const relPath = (await backend.notes.get({ id }))!.screenshots![0].imagePath!
    assert.equal(relPath.endsWith('.enc'), enabled)
    assert.deepEqual((await backend.assets.readImage({ relPath })).body, body)
  }
})

async function picturedNote() {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity, lifecycle: createVideoLifecycleService() })
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const screenshots = []
  const source = await backend.notes.source({ videoId, resourceId: 1 })
  assert.ok(source)
  for (const timeMs of [1000, 2000, 3000]) {
    const origin = screenshotOrigin(source, identity.catalogId, timeMs)
    const contentType = 'image/jpeg'
    const body = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#5e7732' } }).jpeg().toBuffer()
    const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
    await backend.assets.putUpload({ uploadId, body, contentType })
    screenshots.push({ uploadId, id: randomUUID(), origin, caption: '' })
  }
  const saved = await backend.notes.create({ videoId, screenshots }, ctx())
  const original = await backend.notes.get({ id: saved.id })
  const invoke = videoCommands(backend)
  const refs = original!.screenshots!.map(({ id, caption }) => ({ id, caption, fromNoteId: saved.id }))
  return { catalogId: identity.catalogId, invoke, refs, saved, backend, videoId, original: original! }
}

it('edits screenshot order, captions and display image without changing the captured time or losing a stale edit', async () => {
  const { catalogId, invoke, saved, refs } = await picturedNote()
  const screenshots = [refs[2], { ...refs[0], caption: '开场', display: true }, refs[1]]
  const edited = await invoke(IPC.NOTE_UPDATE, catalogId, saved, { screenshots })
  await assert.rejects(invoke(IPC.NOTE_UPDATE, catalogId, saved, { screenshots: [refs[1]] }), { code: 'VERSION_CONFLICT' })
  const read = async () => (await invoke(IPC.NOTE_GET, saved.id))!.screenshots!
  assert.deepEqual((await read()).map(s => [s.origin.timeMs, s.caption, !!s.display]),
    [[3000, '', false], [1000, '开场', true], [2000, '', false]])
  await assert.rejects(invoke(IPC.NOTE_UPDATE, catalogId, edited, { screenshots: [] }), { code: 'INVALID_INPUT' })
  assert.equal((await read()).length, 3)
})

it('purging one screenshot note retains a copy’s images and releases just the last removed attachment', async () => {
  const { invoke, backend, catalogId, videoId, saved, refs, original } = await picturedNote()
  const copy = await invoke(IPC.NOTE_CREATE, catalogId, { videoId, screenshots: refs.slice(0, 2) })
  const read = (index: number) => backend.assets.readImage({ relPath: original.screenshots![index].imagePath! })
  assert.equal((await read(2)).mime, 'image/jpeg')
  await invoke(IPC.NOTE_PURGE, catalogId, saved)
  await assert.rejects(read(2))
  assert.equal((await read(1)).mime, 'image/jpeg')
  await invoke(IPC.NOTE_UPDATE, catalogId, copy, { screenshots: [{ ...refs[0], fromNoteId: copy.id }] })
  await assert.rejects(read(1))
  assert.equal((await read(0)).mime, 'image/jpeg')
})

it('uses a matching clip as the playlist cover until a private image is pinned', async () => {
  const { invoke, backend, catalogId, videoId, refs, original } = await picturedNote()
  const disc = { videoId, resourceId: 1, startMs: 1200, endMs: 4000 }
  await invoke(IPC.NOTE_CREATE, catalogId, disc)
  const selected = await invoke(IPC.NOTE_CREATE, catalogId, { ...disc, coverMs: 2100, tags: ['窗外'] })
  const list = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '窗口',
    rule: { tags: ['窗外'], sort: 'duration' } })
  const current = async () => (await invoke(IPC.NOTE_PLAYLISTS))[0]
  const paths = original.screenshots!.map(row => row.imagePath)
  assert.deepEqual([(await current()).coverPath, (await current()).total], [null, 1])
  assert.equal((await current()).coverFrame?.id, selected.id)
  assert.equal((await invoke(IPC.NOTE_LIST, { hasScreenshots: false })).total, 2)
  const pinned = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, {
    action: 'edit', playlist: list, name: '窗口', cover: { noteId: original.id, screenshotId: refs[2].id }
  })
  for (const ref of [selected, { id: original.id, revision: original.revision, generation: original.generation }]) {
    await invoke(IPC.NOTE_PURGE, catalogId, ref)
  }
  assert.deepEqual([(await current()).coverPath, (await current()).total], [paths[2], 0])
  assert.equal((await backend.assets.readImage({ relPath: paths[2]! })).mime, 'image/jpeg')
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist: pinned })
  await assert.rejects(backend.assets.readImage({ relPath: paths[2]! }))
})

it('reads a 10,000 member clip playlist in the saved order without paging through bodies or truncating it', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const db = getDb()
  const ids = Array.from({ length: 10_000 }, () => randomUUID())
  db.transaction(() => {
    const insert = db.prepare(`INSERT INTO video_notes
      (id, video_id, resource_id, start_ms, end_ms, title, body, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?, '', '正文', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
    ids.forEach((id, i) => insert.run(id, videoId, i, i + 1))
  })()
  const ordered = [...ids].reverse()
  const playlist = await invoke(IPC.NOTE_CHANGE_PLAYLIST, identity.catalogId, { action: 'create', name: '日期', ids: ordered })
  const queue = await invoke(IPC.NOTE_QUEUE, { playlistId: playlist.id })
  assert.equal(queue.length, 10000)
  assert.deepEqual(queue.map(item => item.id), ordered)
  assert.equal(queue[9999].startMs, 0)
})

it('resolves a fixed reference in the local desktop, rejecting incorrect catalog keys', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }))
  const source = await invoke(IPC.NOTE_SOURCE, { videoId, resourceId: 1 })
  assert.ok(source)
  assert.equal(source.libraryId, 1)
  assert.equal(await invoke(IPC.NOTE_SOURCE, { videoId, resourceId: 1, key: '4'.repeat(32) }), null)
})

it('stores a chosen clip playlist image privately without making a note, and frees it on reset', async () => {
  const { root } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const contentType = 'image/jpeg'
  const body = await sharp({ create: { width: 40, height: 18, channels: 3, background: '#fa998b' } }).jpeg().toBuffer()
  const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
  await backend.assets.putUpload({ uploadId, body, contentType })
  const playlist = await backend.notes.changePlaylist({ action: 'create', name: '图册', cover: { uploadId } }, ctx())
  const [album] = await backend.notes.playlists({})
  assert.equal(album.pinned, true)
  assert.equal((await backend.notes.list({})).total, 0)
  const relPath = album.coverPath!
  assert.match(relPath, /^note_screenshots\//)
  assert.deepEqual((await backend.assets.readImage({ relPath })).body, body)
  await backend.notes.changePlaylist({ action: 'edit', playlist, name: '图册', cover: null }, ctx())
  assert.equal((await backend.notes.playlists({}))[0].coverPath, null)
  await assert.rejects(backend.assets.readImage({ relPath }))
  await backend.dispose()
})

it('keeps the same private cover on a clip playlist copy after deleting the original', async () => {
  const { invoke, backend, catalogId, refs, original } = await picturedNote()
  const playlist = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, {
    action: 'create', name: '光影', rule: { minDurationMs: 1000 },
    cover: { noteId: original.id, screenshotId: refs[1].id }
  })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'copy', playlist, name: '光影 副本' })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist })
  const [copy] = await invoke(IPC.NOTE_PLAYLISTS)
  assert.equal(copy.pinned, true)
  assert.equal(copy.coverPath, original.screenshots![1].imagePath)
  await backend.dispose()
})

it('reports private screenshot storage only once per original including daily change and largest attachments', async () => {
  const { invoke, catalogId, videoId, saved, refs, original } = await picturedNote()
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, screenshots: refs.slice(1) })
  const stats = () => invoke(IPC.NOTE_STORAGE, {})
  const all = await stats()
  const bytes = original.screenshots!.reduce((total, item) => total + item.bytes, 0)
  assert.deepEqual([all.files, all.bytes, all.attachments, all.largest.length], [3, bytes, 5, 3])
  assert.equal(all.trend.at(-1)?.bytes, bytes)
  await invoke(IPC.NOTE_PURGE, catalogId, saved)
  const after = await stats()
  assert.equal(after.files, 2)
  assert.equal(after.trend.at(-1)?.bytes, bytes - original.screenshots![0].bytes)
})

it('rejects a screenshot commit if disk space ran out after upload, leaving the note ready for manual retry', async () => {
  const { backend, original, saved } = await picturedNote()
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const body = (await backend.assets.readImage({ relPath: original.screenshots![0].imagePath! })).body
  const contentType = 'image/jpeg'
  const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
  await backend.assets.putUpload({ uploadId, body, contentType })
  const update = () => backend.notes.update({ id: saved.id, patch: { title: '整篇保存', screenshots: [
    { uploadId, id: randomUUID(), origin: original.screenshots![0].origin, caption: '新画面' }
  ] } }, { ...ctx(), expectedVersions: { N: { generation: saved.generation, revision: saved.revision } } })
  const statfs = fs.statfsSync
  fs.statfsSync = (() => ({ bavail: 0, bsize: 4096 })) as unknown as typeof statfs
  try { await assert.rejects(update(), { code: 'LIMIT_EXCEEDED', message: /空间不足/ }) }
  finally { fs.statfsSync = statfs }
  assert.equal((await backend.notes.get({ id: saved.id }))!.screenshots!.length, 3)
  await update()
  assert.equal((await backend.notes.get({ id: saved.id }))!.title, '整篇保存')
  await backend.dispose()
})

it('loops a motion preview inside the saved range, closing its silent decoder before replay', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ref = await backend.notes.create({ videoId, resourceId: 1, startMs: 1000, endMs: 2400 },
    { operationId: randomUUID(), expectedVersions: {} })
  const commands: string[] = []
  let closed = 0
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: false }),
    () => ({
      async read(command, thumbnail) {
        assert.ok(thumbnail)
        commands.push(command)
        const seconds = [1, 1.1, 2.3, 2.4][commands.length - 1]
        return { bytes: Buffer.from(String(seconds)), seconds, duration: 30 }
      },
      close() { closed++ }
    }))
  const requestId = randomUUID()
  const first = await previews.motion({ action: 'start', requestId, catalogId: identity.catalogId, ref })
  assert.deepEqual(first, { image: 'data:image/jpeg;base64,MQ==', positionMs: 1000, startMs: 1000, endMs: 2400 })
  const next = () => previews.motion({ action: 'next', requestId })
  assert.equal((await next())?.positionMs, 1100)
  assert.equal((await next())?.positionMs, 2300)
  assert.deepEqual(await next(), first)
  assert.equal(closed, 1)
  assert.equal((await next())?.positionMs, 1100)
  assert.deepEqual(commands, ['precise 1', 'play', 'read', 'read'])
  await previews.motion({ action: 'stop', requestId })
  assert.equal(await next(), null)
})

it('bounds motion previews for points, long clips and disc ends, stopping for privacy, preference and playback pressure', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const state = { privacyModeEnabled: false, noteMotion: true }
  let closed = 0, started = 0
  const previews = createNotePreview(backend, async () => state, () => {
    started++
    return {
      async read() { return { bytes: Buffer.of(1), seconds: 0, duration: 30 } },
      close() { closed++ }
    }
  })
  const start = async (startMs: number, endMs?: number) => {
    const ref = await backend.notes.create({ videoId, resourceId: 1, startMs, endMs },
      { operationId: randomUUID(), expectedVersions: {} })
    const requestId = randomUUID()
    const first = await previews.motion({ action: 'start', requestId, catalogId: identity.catalogId, ref })
    return { first, next: () => previews.motion({ action: 'next', requestId }) }
  }
  const point = await start(2500)
  assert.equal(point.first?.endMs, 7500)
  const long = await start(4000, 15000)
  assert.equal(long.first?.endMs, 10000)
  assert.equal(await point.next(), null)
  assert.equal(closed, 1)
  state.privacyModeEnabled = true
  assert.equal(await long.next(), null)
  assert.equal(closed, 2)
  state.privacyModeEnabled = false
  state.noteMotion = false
  assert.equal((await start(28000)).first, null)
  assert.equal(started, 2)
  state.noteMotion = true
  const tail = await start(29000)
  assert.equal(tail.first?.endMs, 30000)
  previews.pressure(true)
  assert.equal(closed, 3)
  assert.equal(await tail.next(), null)
  assert.equal((await start(0)).first, null)
  previews.pressure(false)
  assert.ok((await start(50)).first)
  previews.dispose()
  assert.equal(closed, 4)
})

it('reads network motion previews through a bounded relay only for permitted manual or auto requests', async t => {
  const { backend, identity, ref, received } = await networkPreviewLibrary(t)
  const prefs = { privacyModeEnabled: false, networkSeekPreview: false, noteNetworkHover: false }
  let closed = 0, relay = ''
  const previews = createNotePreview(backend, async () => prefs, (input, mode) => ({
    async read() {
      relay = input
      assert.equal(mode, 'streamPicker')
      assert.ok(!input.includes('private'))
      const result = await fetch(input, { headers: { range: 'bytes=0-' } })
      assert.equal((await result.arrayBuffer()).byteLength, 512 * 1024)
      return { bytes: Buffer.of(1), seconds: 4, duration: 30 }
    },
    close() { closed++ }
  }))
  t.after(previews.dispose)
  const start = (manual: boolean) => previews.motion({
    action: 'start', requestId: randomUUID(), catalogId: identity.catalogId, ref, manual
  })
  assert.equal(await start(true), null)
  prefs.networkSeekPreview = true
  assert.equal(await start(false), null)
  assert.equal(received(), 0)
  assert.equal((await start(true))?.positionMs, 4000)
  assert.ok(received() > 0 && received() <= 16)
  const count = received()
  const prior = relay
  prefs.noteNetworkHover = true
  assert.equal((await start(false))?.positionMs, 4000)
  assert.equal(closed, 1)
  assert.ok(received() > count)
  await assert.rejects(fetch(prior))
  previews.dispose()
  assert.equal(closed, 2)
})

it('cancels stalled motion previews, suppresses repeated failures briefly and expires idle decoders', async t => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const backend = createLocalCatalogBackend({ identity })
  const ref = await backend.notes.create({ videoId, resourceId: 1, startMs: 0 }, { operationId: randomUUID(), expectedVersions: {} })
  let opened = 0, closed = 0, ready!: () => void, finish!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const previews = createNotePreview(backend, async () => ({ privacyModeEnabled: false }), () => {
    opened++
    return {
      async read() {
        if (opened === 1) await new Promise<void>(resolve => { finish = resolve; ready() })
        if (opened === 2) throw new Error('network error')
        return { bytes: Buffer.of(0), seconds: 0, duration: 30 }
      },
      close() { closed++; finish() }
    }
  })
  t.after(previews.dispose)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const start = () => previews.motion({ action: 'start', requestId: randomUUID(), catalogId: identity.catalogId, ref })
  const first = start()
  await pending
  t.mock.timers.tick(5000)
  assert.equal(closed, 1)
  assert.equal(await first, null)
  assert.equal(await start(), null)
  assert.equal(await start(), null)
  assert.equal(opened, 2)
  t.mock.timers.tick(30000)
  assert.ok(await start())
  t.mock.timers.tick(5000)
  assert.equal(closed, 3)
})

it('rejects counting one upload as two attachments and leaves it available to retry', async () => {
  const { backend, videoId, original } = await picturedNote()
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const frame = original.screenshots![0]
  const contentType = 'image/jpeg'
  const body = (await backend.assets.readImage({ relPath: frame.imagePath! })).body
  const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
  await backend.assets.putUpload({ uploadId, body, contentType })
  const first = { id: randomUUID(), uploadId, origin: frame.origin, caption: '' }
  await assert.rejects(backend.notes.create({
    videoId, screenshots: [first, { ...first, id: randomUUID() }]
  }, ctx()), { code: 'INVALID_INPUT' })
  assert.equal((await backend.notes.list({ videoId })).total, 1)
  const retry = await backend.notes.create({ videoId, screenshots: [first] }, ctx())
  assert.equal((await backend.notes.get({ id: retry.id }))?.screenshots?.[0]?.bytes, body.length)
})

it('rejects screenshot attachments on bookmarks and clips, including edits to existing clips', async () => {
  const { invoke, catalogId, videoId, refs } = await picturedNote()
  const disc = { videoId, resourceId: 1, startMs: 1000 }
  const screenshots = refs.slice(0, 1)
  await assert.rejects(invoke(IPC.NOTE_CREATE, catalogId, { ...disc, screenshots }))
  await assert.rejects(invoke(IPC.NOTE_CREATE, catalogId, { ...disc, endMs: 3000, screenshots }))
  const clip = await invoke(IPC.NOTE_CREATE, catalogId, { ...disc, endMs: 3000, coverMs: 1500 })
  await assert.rejects(invoke(IPC.NOTE_UPDATE, catalogId, clip, { screenshots }), { code: 'INVALID_INPUT' })
  const found = await invoke(IPC.NOTE_GET, clip.id)
  assert.equal(found?.screenshots, undefined)
  assert.equal(found?.coverMs, 1500)
})
