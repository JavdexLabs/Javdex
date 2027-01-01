import { screenshotOrigin } from '@shared/videoNotes'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { ZipFile } from 'yazl'
import { openPromise as openZip } from 'yauzl'
import { buffer } from 'node:stream/consumers'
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
import { createHash, randomUUID } from 'node:crypto'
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
    const input = { videoId, body: '本机记录', tags: ['独立标签'] }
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

function videoCommands(backend: ReturnType<typeof createLocalCatalogBackend>, save: import('../../ipc/videoNoteFiles').NoteFileDialogs['save'], open: () => Promise<string | null> = () => save('zip')) {
  const commands = new Map<string, (event: never, ...args: unknown[]) => unknown>()
  registerVideoHandlers(backend, undefined, createTypedIpcAdapter<VideoIpcContract>(videoIpcSchemas,
    (channel, handler) => commands.set(channel, handler)), { save, open })
  return async <C extends keyof VideoIpcContract>(channel: C, ...args: VideoIpcContract[C]['args']) =>
    await commands.get(channel)!(undefined as never, ...args) as VideoIpcContract[C]['result']
}

it('aborts removal on export failure or cancellation, then exports only this resource and keeps a recoverable copy', async () => {
  const { root, videoId, libraryId } = setupLibrary()
  const backend = createLocalCatalogBackend({ identity: loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root)) })
  const media = path.join(root, 'media-root', 'S02D-001.mp4')
  const file = path.join(root, 'notes.zip')
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  await backend.notes.create({ videoId, title: '整片保留' }, ctx())
  const saved = await backend.notes.create({ videoId, resourceId: 1, startMs: 555, body: '导出内容' }, ctx())
  const preview = await backend.notes.previewRemoval({ videoId, resourceId: 1 })
  const remove = (target: string | null) => videoCommands(backend, async () => target)(
    IPC.VIDEO_RESOURCE_REMOVE, libraryId, videoId, 1, 'retain-video', { action: 'export', token: preview.token })
  await assert.rejects(remove(path.join(root, 'nonexistent', 'notes.zip')), /导出/)
  await assert.rejects(remove(null), /取消/)
  assert.ok(fs.existsSync(media))
  assert.equal((await backend.notes.get({ id: saved.id }))?.resourceId, 1)
  await remove(file)
  assert.deepEqual((await readNoteZip(file)).manifest.notes.map((n: { body: string }) => n.body), ['导出内容'])
  assert.equal(fs.existsSync(media), false)
  assert.equal((await backend.notes.list({ videoId })).total, 1)
  assert.equal((await backend.notes.list({ section: 'trash' })).items[0].id, saved.id)
})

it('rechecks the film preview after exporting, including edits made while the save dialog was open', async () => {
  const { root, videoId } = setupLibrary()
  const backend = createLocalCatalogBackend({
    identity: loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root)), lifecycle: createVideoLifecycleService()
  })
  const file = path.join(root, 'film.zip')
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  await backend.notes.create({ videoId, title: '整片' }, ctx())
  let addClip = true
  const invoke = videoCommands(backend, async () => {
    if (addClip) await backend.notes.create({ videoId, resourceId: 1, startMs: 555 }, ctx())
    return file
  })
  const remove = async () => {
    const preview = await invoke(IPC.VIDEO_DELETE_GLOBAL_PREVIEW, videoId)
    await invoke(IPC.VIDEO_DELETE_GLOBAL, { videoId, operationId: randomUUID(), expectedRevision: preview.revision, noteAction: 'export' })
  }
  await assert.rejects(remove(), { code: 'REVISION_CONFLICT' })
  assert.equal((await backend.notes.list({ videoId })).total, 2)
  assert.ok(fs.existsSync(path.join(root, 'media-root', 'S02D-001.mp4')))
  addClip = false
  await remove()
  assert.equal((await readNoteZip(file)).manifest.notes.length, 2)
  assert.equal((await backend.notes.list({ section: 'trash' })).total, 2)
})

it('the desktop writes a quick marker once, reads it back and rejects writes from an earlier catalog', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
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
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
  const saved = await invoke(IPC.NOTE_CREATE, id, { videoId, body: '初稿' })
  const edited = await invoke(IPC.NOTE_UPDATE, id, saved, { body: '终稿', tags: ['剧情'] })
  await assert.rejects(invoke(IPC.NOTE_UPDATE, id, saved, { body: '冲突' }), { code: 'VERSION_CONFLICT' })
  assert.equal((await invoke(IPC.NOTE_TAGS, { search: '剧情' })).items[0].noteCount, 1)
  const trashed = await invoke(IPC.NOTE_TRASH, id, edited)
  const restored = await invoke(IPC.NOTE_RESTORE, id, trashed)
  assert.equal((await invoke(IPC.NOTE_GET, saved.id))?.body, '终稿')
  await invoke(IPC.NOTE_PURGE, id, await invoke(IPC.NOTE_TRASH, id, restored))
  assert.equal(await invoke(IPC.NOTE_GET, saved.id), null)
})

it('can export only the selected notes to Markdown with the disc, times and original Markdown intact', async () => {
  const { root, videoId } = setupLibrary()
  const { catalogId } = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const target = path.join(root, 'notes.md')
  const invoke = videoCommands(createLocalCatalogBackend({ identity: { mode: 'local', catalogId } }), async () => target)
  const note = await invoke(IPC.NOTE_CREATE, catalogId, {
    videoId, resourceId: 1, startMs: 135000, endMs: 140500, title: '场景', body: '**夜景**', tags: ['长镜头']
  })
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, body: '未勾选' })
  await invoke(IPC.NOTE_EXPORT, catalogId, [note], 'md')
  const text = fs.readFileSync(target, 'utf8')
  for (const fragment of ['S02D-001', '场景', '02:15', '02:20.5', '**夜景**', '长镜头']) assert.ok(text.includes(fragment), fragment)
  assert.ok(!text.includes('未勾选'))
})

it('rejects standalone note JSON without disclosing its path or creating a pending import', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const target = path.join(root, 'transfer.json')
  const backend = createLocalCatalogBackend({ identity })
  const invoke = videoCommands(backend, async () => target, async () => target)
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, body: '原始记录' })
  const metadata = await backend.notes.exportNotes({ notes: [ref] })
  fs.writeFileSync(target, JSON.stringify(metadata))
  await assert.rejects(invoke(IPC.NOTE_EXPORT, id, [ref], 'json' as never), /无效/)
  await assert.rejects(invoke(IPC.NOTE_PREVIEW_IMPORT, id), error =>
    error instanceof Error && error.message.includes('ZIP') && !error.message.includes(root))
  assert.equal((await invoke(IPC.NOTE_LIST, {})).total, 1)
})

it('the desktop previews disc removal, applies a reviewed shift and updates selected markers in bulk', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, resourceId: 1, startMs: 0 })
  await invoke(IPC.NOTE_BULK, id, { action: 'favorite', favorite: true, notes: [ref] })
  const offset = { resourceId: 1, offsetMs: 300 }
  const preview = await invoke(IPC.NOTE_PREVIEW_SHIFT, offset)
  await invoke(IPC.NOTE_SHIFT, id, { ...offset, token: preview.token })
  const saved = await invoke(IPC.NOTE_GET, ref.id)
  assert.deepEqual([saved?.startMs, saved?.favorite], [300, true])
  assert.equal((await invoke(IPC.NOTE_PREVIEW_REMOVAL, { videoId, resourceId: 1 })).count, 1)
})

it('exports all selected films into a single file before a bulk deletion', async () => {
  const { root, videoId } = setupLibrary()
  const second = insertTestVideoWithFile(getDb(), { code: 'SECOND', filePath: path.join(root, 'other.mp4') })
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const file = path.join(root, 'both.zip')
  let prompts = 0
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => { prompts++; return file })
  await invoke(IPC.NOTE_CREATE, identity.catalogId, { videoId, title: 'A' })
  await invoke(IPC.NOTE_CREATE, identity.catalogId, { videoId: second.videoId, title: 'B' })
  await invoke(IPC.NOTE_EXPORT_AFFECTED, identity.catalogId, [videoId, second.videoId])
  assert.deepEqual((await readNoteZip(file)).manifest.notes.map((note: { title: string }) => note.title), ['A', 'B'])
  assert.equal(prompts, 1)
  assert.equal((await invoke(IPC.NOTE_LIST, {})).total, 2)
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

it('round-trips a large local Markdown note without applying the remote HTTP request limit', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const target = path.join(root, 'long-note.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const body = '第一场\n'.repeat(110_000)
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, body })
  await invoke(IPC.NOTE_EXPORT, id, [ref], 'zip')
  await invoke(IPC.NOTE_PURGE, id, await invoke(IPC.NOTE_TRASH, id, ref))
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, id)
  assert.equal(preview?.counts.added, 1)
  await invoke(IPC.NOTE_IMPORT, id, preview!.token, 'skip')
  assert.equal((await invoke(IPC.NOTE_GET, ref.id))?.body, body)
})

it('does not replace an existing ZIP export with duplicate entries that cannot be imported', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const target = path.join(root, 'saved.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const note = await invoke(IPC.NOTE_CREATE, id, { videoId, title: '原有笔记' })
  await invoke(IPC.NOTE_EXPORT, id, [note], 'zip')
  const saved = fs.readFileSync(target)
  await assert.rejects(invoke(IPC.NOTE_EXPORT, id, [note, note], 'zip'), /重复/)
  assert.deepEqual(fs.readFileSync(target), saved)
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
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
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
  const invoke = videoCommands(backend, async () => null)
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
  const trashed = await invoke(IPC.NOTE_TRASH, catalogId, saved)
  assert.equal((await read(2)).mime, 'image/jpeg')
  await invoke(IPC.NOTE_PURGE, catalogId, trashed)
  await assert.rejects(read(2))
  assert.equal((await read(1)).mime, 'image/jpeg')
  await invoke(IPC.NOTE_UPDATE, catalogId, copy, { screenshots: [{ ...refs[0], fromNoteId: copy.id }] })
  await assert.rejects(read(1))
  assert.equal((await read(0)).mime, 'image/jpeg')
})

it('expires screenshot files with their last trashed note when the desktop reopens after 30 days', async () => {
  const { invoke, backend, catalogId, saved, original } = await picturedNote()
  await invoke(IPC.NOTE_TRASH, catalogId, saved)
  getDb().prepare("UPDATE video_notes SET deleted_at='2001-01-01T00:00:00.000Z' WHERE id=?").run(saved.id)
  const file = getDb().name
  await backend.dispose()
  closeDatabase()
  initDatabaseAtPath(file)
  const reopened = createLocalCatalogBackend({ identity: { mode: 'local', catalogId } })
  assert.equal(await reopened.notes.get({ id: saved.id }), null)
  await assert.rejects(reopened.assets.readImage({ relPath: original.screenshots![0].imagePath! }))
})

it('uses a matching range’s display screenshot as the playlist cover until a different frame is pinned', async () => {
  const { invoke, backend, catalogId, videoId, refs, original } = await picturedNote()
  const disc = { videoId, resourceId: 1, startMs: 1200, endMs: 4000 }
  await invoke(IPC.NOTE_CREATE, catalogId, disc)
  const selected = await invoke(IPC.NOTE_CREATE, catalogId, { ...disc, screenshots: [refs[1], { ...refs[0], display: true }] })
  const list = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '窗口',
    rule: { hasScreenshots: true, sort: 'duration' } })
  const current = async () => (await invoke(IPC.NOTE_PLAYLISTS))[0]
  const paths = original.screenshots!.map(row => row.imagePath)
  assert.deepEqual([(await current()).coverPath, (await current()).total], [paths[0], 1])
  // The renderer may be unable to decode a present image. Keep a playable fallback ready.
  assert.equal((await current()).coverFrame?.id, selected.id)
  assert.equal((await invoke(IPC.NOTE_LIST, { hasScreenshots: false })).total, 1)
  const pinned = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, {
    action: 'edit', playlist: list, name: '窗口', cover: { noteId: original.id, screenshotId: refs[2].id }
  })
  for (const ref of [selected, { id: original.id, revision: original.revision, generation: original.generation }]) {
    await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, ref))
  }
  assert.deepEqual([(await current()).coverPath, (await current()).total], [paths[2], 0])
  assert.equal((await backend.assets.readImage({ relPath: paths[2]! })).mime, 'image/jpeg')
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist: pinned })
  await assert.rejects(backend.assets.readImage({ relPath: paths[2]! }))
})

it('reads a 10,000 member clip playlist in the saved order without paging through bodies or truncating it', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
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
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => null)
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
    action: 'create', name: '光影', rule: { hasScreenshots: true },
    cover: { noteId: original.id, screenshotId: refs[1].id }
  })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'copy', playlist, name: '光影 副本' })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist })
  const [copy] = await invoke(IPC.NOTE_PLAYLISTS)
  assert.equal(copy.pinned, true)
  assert.equal(copy.coverPath, original.screenshots![1].imagePath)
  await backend.dispose()
})

it('reports private screenshot storage only once per original including trash, daily change and largest attachments', async () => {
  const { invoke, catalogId, videoId, saved, refs, original } = await picturedNote()
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, screenshots: refs.slice(1) })
  const trash = await invoke(IPC.NOTE_TRASH, catalogId, saved)
  const stats = () => invoke(IPC.NOTE_STORAGE, {})
  const all = await stats()
  const bytes = original.screenshots!.reduce((total, item) => total + item.bytes, 0)
  assert.deepEqual([all.files, all.bytes, all.attachments, all.largest.length], [3, bytes, 5, 3])
  assert.equal(all.trend.at(-1)?.bytes, bytes)
  await invoke(IPC.NOTE_PURGE, catalogId, trash)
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

it('includes screenshot-only notes and compares ordered attachments in the note transfer without disclosing file paths', async () => {
  const { backend, saved, original, invoke, catalogId, refs } = await picturedNote()
  const file = await backend.notes.exportNotes({ notes: [saved] })
  assert.equal(file.version, 1)
  assert.equal(file.notes.length, 1)
  const expected = await Promise.all(original.screenshots!.map(async ({ id, origin, bytes, caption, display, imagePath }) => {
    const image = await backend.assets.readImage({ relPath: imagePath! })
    return { id, origin, bytes, caption, display, sha256: createHash('sha256').update(image.body).digest('hex') }
  }))
  assert.deepEqual(file.notes[0].screenshots, expected)
  assert.ok(!JSON.stringify(file).includes('note_screenshots'))
  assert.equal((await backend.notes.previewImport({ file })).counts.duplicate, 1)
  await invoke(IPC.NOTE_UPDATE, catalogId, saved, { screenshots: [refs[2], refs[0], refs[1]] })
  assert.equal((await backend.notes.previewImport({ file })).counts.conflict, 1)
})

it('writes a note package atomically only after all JPEG uploads arrive, preserving their original bytes', async () => {
  const { backend, saved, original, invoke, catalogId } = await picturedNote()
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const file = await backend.notes.exportNotes({ notes: [saved] })
  const body = (await backend.assets.readImage({ relPath: original.screenshots![0].imagePath! })).body
  await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, saved))
  const { token } = await backend.notes.previewImport({ file })
  const uploads = []
  for (const { id } of file.notes[0].screenshots!) {
    const contentType = 'image/jpeg'
    const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
    await backend.assets.putUpload({ uploadId, body, contentType })
    uploads.push({ noteId: saved.id, id, uploadId })
  }
  await assert.rejects(backend.notes.importNotes({ file, token, conflict: 'skip', uploads: uploads.slice(0, -1) }, ctx()),
    { code: 'INVALID_INPUT' })
  assert.equal((await backend.notes.list({})).total, 0)
  const input = { file, token, conflict: 'skip' as const, uploads }
  const op = ctx()
  const result = await backend.notes.importNotes(input, op)
  assert.equal(result.changed, 1)
  assert.deepEqual(await backend.notes.importNotes(input, op), result)
  const restored = await backend.notes.get({ id: saved.id })
  assert.deepEqual(restored?.screenshots?.map(shot => shot.origin.timeMs), [1000, 2000, 3000])
  assert.deepEqual((await backend.assets.readImage({ relPath: restored!.screenshots![0].imagePath! })).body, body)
  assert.equal((await backend.notes.previewImport({ file })).counts.duplicate, 1)
})

async function readNoteZip(filename: string) {
  const zip = await openZip(filename, { autoClose: false, lazyEntries: true, strictFileNames: true })
  const files = new Map<string, Buffer>()
  try {
    for await (const entry of zip.eachEntry()) files.set(entry.fileName, await buffer(await zip.openReadStreamPromise(entry)))
    const manifest = JSON.parse(files.get('notes.json')!.toString())
    return { files, manifest }
  } finally { zip.close() }
}

it('exports a ZIP note package with only the selected note, portable metadata and original JPEG files', async () => {
  const { backend, saved, original, catalogId, refs } = await picturedNote()
  const target = path.join(tempRoot!, 'transfer.zip')
  const invoke = videoCommands(backend, async () => target)
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, [saved], 'zip'), 1)
  const { files, manifest } = await readNoteZip(target)
  assert.equal(manifest.version, 1)
  assert.equal(manifest.complete, true)
  assert.ok(!('hashes' in manifest), 'the digest belongs to the attachment itself only')
  assert.equal(manifest.notes.length, 1)
  assert.deepEqual(manifest.notes[0].screenshots.map((s: { id: string }) => s.id), refs.map(s => s.id))
  assert.equal(files.size, 4)
  for (const entry of original.screenshots!) {
    const bytes = (await backend.assets.readImage({ relPath: entry.imagePath! })).body
    assert.deepEqual(files.get('attachments/' + saved.id + '/' + entry.id + '.jpg'), bytes)
    const shot = manifest.notes[0].screenshots.find((s: { id: string }) => s.id === entry.id)
    assert.equal(shot.sha256, createHash('sha256').update(bytes).digest('hex'))
  }
  assert.ok(!JSON.stringify(manifest).includes('note_screenshots'))
})

it('previews and restores a ZIP note package from its reviewed originals, skipping a repeated import', async () => {
  const { backend, saved, original, catalogId } = await picturedNote()
  const target = path.join(tempRoot!, 'restore.zip')
  const invoke = videoCommands(backend, async () => target)
  await invoke(IPC.NOTE_EXPORT, catalogId, [saved], 'zip')
  const jpeg = (await backend.assets.readImage({ relPath: original.screenshots![1].imagePath! })).body
  await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, saved))
  const preview = () => invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  const first = await preview()
  assert.equal(first?.counts.added, 1)
  assert.equal(first?.counts.unmatched, 0)
  assert.ok(!JSON.stringify(first).includes(tempRoot!))
  assert.equal((await backend.notes.storage({})).files, 0)
  assert.deepEqual(await invoke(IPC.NOTE_IMPORT, catalogId, first!.token, 'skip'), { changed: 1, skipped: 0 })
  await assert.rejects(invoke(IPC.NOTE_IMPORT, catalogId, first!.token, 'skip'), /重新预览/)
  const result = await invoke(IPC.NOTE_GET, saved.id)
  assert.equal(result?.screenshots?.length, 3)
  assert.deepEqual((await backend.assets.readImage({ relPath: result!.screenshots![1].imagePath! })).body, jpeg)
  const again = await preview()
  assert.equal(again?.counts.duplicate, 1)
  assert.deepEqual(await invoke(IPC.NOTE_IMPORT, catalogId, again!.token, 'skip'), { changed: 0, skipped: 1 })
  assert.equal((await backend.notes.storage({})).files, 3)
})

it('refuses a ZIP archive changed after preview before importing any note or screenshot', async () => {
  const { backend, saved, original, catalogId } = await picturedNote()
  const jpeg = (await backend.assets.readImage({ relPath: original.screenshots![0].imagePath! })).body
  const target = path.join(tempRoot!, 'damaged.zip')
  const invoke = videoCommands(backend, async () => target)
  await invoke(IPC.NOTE_EXPORT, catalogId, [saved], 'zip')
  const bytes = fs.readFileSync(target)
  const start = bytes.indexOf(jpeg)
  assert.ok(start > 0)
  await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, saved))
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  bytes[start + 100] ^= 1
  fs.writeFileSync(target, bytes)
  await assert.rejects(invoke(IPC.NOTE_IMPORT, catalogId, preview!.token, 'skip'), /校验|重新预览/)
  assert.equal((await backend.notes.list({})).total, 0)
  assert.equal((await backend.notes.storage({})).files, 0)
  await assert.rejects(invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId), /ZIP/)
})

for (const problem of ['missing', 'damaged at the same size']) {
  it(`reports incomplete ZIP export and keeps the target, film and notes if an original screenshot is ${problem}`, async () => {
    const { backend, original, videoId } = await picturedNote()
    const target = path.join(tempRoot!, 'keep.zip')
    fs.writeFileSync(target, 'untouched')
    const file = mediaAssetStore.resolve(original.screenshots![2].imagePath!)
    if (problem === 'missing') fs.unlinkSync(file)
    else {
      const changed = fs.readFileSync(file)
      changed[92] ^= 1
      fs.writeFileSync(file, changed)
    }
    const invoke = videoCommands(backend, async () => target)
    const preview = await invoke(IPC.VIDEO_DELETE_GLOBAL_PREVIEW, videoId)
    await assert.rejects(invoke(IPC.VIDEO_DELETE_GLOBAL,
      { videoId, operationId: randomUUID(), expectedRevision: preview.revision, noteAction: 'export' }), /ZIP.*不完整.*截图/)
    assert.equal(fs.readFileSync(target, 'utf8'), 'untouched')
    assert.equal((await backend.notes.list({ videoId })).total, 1)
    assert.ok(fs.existsSync(path.join(tempRoot!, 'media-root', 'S02D-001.mp4')))
    assert.deepEqual(fs.readdirSync(tempRoot!).filter(name => name.startsWith('keep.zip')), ['keep.zip'])
  })
}

it('writes Markdown with portable originals, readable captions and repeated references to one file', async () => {
  const { backend, catalogId, saved, original, refs } = await picturedNote()
  const target = path.join(tempRoot!, '回看 (夜景).md')
  const invoke = videoCommands(backend, async () => target)
  const first = refs[0]
  const link = '![站台](attachments/' + first.id + '.jpg)'
  const note = await invoke(IPC.NOTE_UPDATE, catalogId, saved, { body: link + '\n\n' + link,
    screenshots: [{ ...first, caption: '重复画面' }, refs[1], { ...refs[2], caption: '第三张' }] })
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, [note], 'md'), 1)
  const text = fs.readFileSync(target, 'utf8')
  const urls = [...text.matchAll(/!\[.*?\]\(([^)]+)\)/g)].map(m => decodeURIComponent(m[1]))
  assert.equal(urls.length, 4)
  assert.equal(urls[0], urls[1])
  assert.match(text, /Before.*00:01.*重复画面/)
  assert.match(text, /Before.*00:03.*第三张/)
  assert.equal(new Set(urls).size, 3)
  for (const [i, url] of [...new Set(urls)].entries()) {
    const data = (await backend.assets.readImage({ relPath: original.screenshots![i].imagePath! })).body
    assert.deepEqual(fs.readFileSync(path.join(tempRoot!, url)), data)
  }
  assert.ok(!text.includes(tempRoot!))
})

it('exports several clip playlists to one ZIP, keeping member order, single notes and a frozen smart result', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const { catalogId } = identity
  const target = path.join(root, 'clips.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const range = (n: number) => invoke(IPC.NOTE_CREATE, catalogId, { videoId, resourceId: 1,
    startMs: n * 1000, endMs: (n + 1) * 1000, tags: ['列车'] })
  const { id: a } = await range(1), { id: b } = await range(2), { id: c } = await range(3)
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, title: '留在库中' })
  const list = (name: string, ids: string[]) => invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name, ids })
  const smart = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, {
    action: 'create', name: '列车', rule: { tags: ['列车'], sort: 'position', direction: 'desc' }
  })
  const playlists = [await list('明', [b, a]), await list('暗', [a, c]), smart]
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, { playlists }, 'zip'), 3)
  const { manifest } = await readNoteZip(target)
  assert.deepEqual(manifest.playlists.map((p: { ids: string[] }) => p.ids), [[b, a], [a, c], [c, b, a]])
  assert.ok(!manifest.playlists.some((p: object) => 'rule' in p))
  assert.equal(manifest.notes.length, 3)
  assert.ok(!JSON.stringify(manifest).includes('留在库中'))
})

it('restores ZIP playlists as manual lists with stable order, including an empty smart snapshot', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const { catalogId } = identity
  const target = path.join(root, 'playlist.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const create = (startMs: number) => invoke(IPC.NOTE_CREATE, catalogId, { videoId, resourceId: 1, startMs, endMs: startMs + 1000 })
  const b = await create(2000), a = await create(1000)
  const lists = [
    await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '倒序', ids: [b.id, a.id] }),
    await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '顺序', description: '按位置', rule: { sort: 'position' } }),
    await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '收藏', rule: { favorite: true } })
  ]
  await invoke(IPC.NOTE_EXPORT, catalogId, { playlists: lists }, 'zip')
  for (const playlist of lists) await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist })
  for (const ref of [a, b]) await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, ref))
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  assert.equal(preview?.playlists?.added, 3)
  assert.deepEqual(await invoke(IPC.NOTE_IMPORT, catalogId, preview!.token, 'skip'), { changed: 2, skipped: 0, playlists: 3 })
  await create(1500)
  const restored = await invoke(IPC.NOTE_PLAYLISTS)
  assert.equal(restored.length, 3)
  assert.ok(restored.every(item => !item.rule))
  assert.equal(restored.find(item => item.name === '顺序')?.description, '按位置')
  const ids = async (playlistId: string) => (await invoke(IPC.NOTE_QUEUE, { playlistId })).map(item => item.id)
  assert.deepEqual(await ids(lists[0].id), [b.id, a.id])
  assert.deepEqual(await ids(lists[1].id), [a.id, b.id])
  assert.deepEqual(await ids(lists[2].id), [])
  const again = await invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  assert.equal(again?.playlists?.duplicate, 3)
  await invoke(IPC.NOTE_IMPORT, catalogId, again!.token, 'skip')
  assert.equal((await invoke(IPC.NOTE_PLAYLISTS)).length, 3)
})

it('redirects only the newly imported ZIP playlists to conflict copies across the 200-note page boundary', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const { catalogId } = identity
  const target = path.join(root, 'many.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const refs = []
  for (let i = 0; i < 201; i++) refs.push(await invoke(IPC.NOTE_CREATE, catalogId, {
    videoId, resourceId: 1, startMs: i * 10, endMs: i * 10 + 5, title: '旧内容 ' + i
  }))
  const ids = refs.map(ref => ref.id)
  const first = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '全部', ids })
  const second = await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '片头', ids: [ids[0]] })
  await invoke(IPC.NOTE_EXPORT, catalogId, { playlists: [first, second] }, 'zip')
  await invoke(IPC.NOTE_UPDATE, catalogId, refs[0], { title: '库中最新内容' })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'delete', playlist: second })
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  assert.equal(preview?.counts.conflict, 1)
  assert.equal(preview?.playlists?.added, 1)
  assert.equal(preview?.playlists?.conflict, 1)
  const result = await invoke(IPC.NOTE_IMPORT, catalogId, preview!.token, 'copy')
  assert.deepEqual(result, { changed: 1, skipped: 200, playlists: 2 })
  const lists = await invoke(IPC.NOTE_PLAYLISTS)
  assert.equal(lists.length, 3)
  const queue = (playlistId: string) => invoke(IPC.NOTE_QUEUE, { playlistId })
  const copy = await queue(lists.find(item => item.id !== first.id && item.name === '全部')!.id)
  assert.equal(copy.length, 201)
  assert.equal(copy[0].title, '旧内容 0')
  assert.equal(copy[200].id, ids[200])
  assert.notEqual(copy[0].id, ids[0])
  assert.equal((await queue(second.id))[0].id, copy[0].id)
  assert.deepEqual((await queue(first.id)).map(note => note.id), ids)
  assert.equal((await invoke(IPC.NOTE_GET, ids[0]))?.title, '库中最新内容')
})

it('exports a whole film or just the notes intersecting a disc time window to a ZIP archive', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const { catalogId } = identity
  const target = path.join(root, 'time.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, body: '整片' })
  const mark = (startMs: number, endMs?: number) => invoke(IPC.NOTE_CREATE, catalogId, { videoId, resourceId: 1, startMs, endMs })
  await mark(0, 5000)
  const a = await mark(4000, 5001)
  const b = await mark(5000)
  const c = await mark(6500, 9000)
  await mark(7000)
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, { query: { videoId } }, 'zip'), 6)
  const selected = { query: { videoId, resourceId: 1, sort: 'position' as const }, range: { startMs: 5000, endMs: 7000 } }
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, selected, 'zip'), 3)
  const { manifest } = await readNoteZip(target)
  assert.deepEqual(manifest.notes.map((n: { id: string }) => n.id), [a.id, b.id, c.id])
  assert.equal(manifest.notes[0].startMs, 4000)
})

it('previews ZIP totals, plaintext status and refuses to save a selection changed since review', async () => {
  const { backend, catalogId, videoId, original } = await picturedNote()
  const target = path.join(tempRoot!, 'estimate.zip')
  const invoke = videoCommands(backend, async () => target)
  const selection = { query: { videoId } }
  const info = await invoke(IPC.NOTE_PREVIEW_EXPORT, catalogId, selection)
  assert.deepEqual([info.notes, info.images, info.encrypted], [1, 3, false])
  assert.ok(info.bytes >= original.screenshots!.reduce((sum, shot) => sum + shot.bytes, 0))
  assert.ok(!JSON.stringify(info).includes('note_screenshots'))
  await invoke(IPC.NOTE_CREATE, catalogId, { videoId, body: '刚加入' })
  await assert.rejects(invoke(IPC.NOTE_EXPORT, catalogId, selection, 'zip', info.token), /变化|重新预览/)
  assert.ok(!fs.existsSync(target))
  const ready = await invoke(IPC.NOTE_PREVIEW_EXPORT, catalogId, selection)
  assert.equal(await invoke(IPC.NOTE_EXPORT, catalogId, selection, 'zip', ready.token), 2)
})

it('provides plaintext ZIP size and original image counts even from export before global delete', async () => {
  const { backend, videoId } = await picturedNote()
  let shown: import('@shared/videoNoteTransfer').NoteExportSummary | undefined
  const invoke = videoCommands(backend, async (format, summary) => {
    assert.equal(format, 'zip')
    shown = summary
    return null
  })
  const preview = await invoke(IPC.VIDEO_DELETE_GLOBAL_PREVIEW, videoId)
  await assert.rejects(invoke(IPC.VIDEO_DELETE_GLOBAL,
    { videoId, operationId: randomUUID(), expectedRevision: preview.revision, noteAction: 'export' }), /取消/)
  assert.ok(shown && shown.notes === 1 && shown.images === 3 && shown.bytes > 0 && !shown.encrypted)
  assert.equal((await backend.notes.list({ videoId })).total, 1)
})

it('refuses a ZIP playlist that would attach a local note omitted from the file', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const { catalogId } = identity
  const target = path.join(root, 'missing-member.zip')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const local = await invoke(IPC.NOTE_CREATE, catalogId, { videoId, resourceId: 1, startMs: 22, endMs: 990 })
  const zip = new ZipFile()
  const written = zip.outputStream.pipe(fs.createWriteStream(target))
  zip.addBuffer(Buffer.from(JSON.stringify({
    format: 'javdex-video-notes', version: 1, complete: true, catalogId, notes: [],
    playlists: [{ name: '缺页', description: '', id: randomUUID(), ids: [local.id] }]
  })), 'notes.json')
  zip.end()
  await once(written, 'close')
  await assert.rejects(invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId), /ZIP.*(清单|成员)/)
  assert.deepEqual(await invoke(IPC.NOTE_PLAYLISTS), [])
})

it('allows recovery from a ZIP when a local JPEG is gone or differs at the same length', async () => {
  const { backend, saved, original, catalogId } = await picturedNote()
  const target = path.join(tempRoot!, 'recovery.zip')
  const invoke = videoCommands(backend, async () => target)
  const file = mediaAssetStore.resolve(original.screenshots![0].imagePath!)
  const jpeg = fs.readFileSync(file)
  await invoke(IPC.NOTE_EXPORT, catalogId, [saved], 'zip')
  const preview = () => invoke(IPC.NOTE_PREVIEW_IMPORT, catalogId)
  assert.equal((await preview())?.counts.duplicate, 1)
  const changed = Buffer.from(jpeg)
  changed[92] ^= 1
  fs.writeFileSync(file, changed)
  assert.equal((await preview())?.counts.conflict, 1)
  fs.unlinkSync(file)
  const missing = await preview()
  assert.equal(missing?.counts.conflict, 1)
  const result = await invoke(IPC.NOTE_IMPORT, catalogId, missing!.token, 'copy')
  assert.equal(result.changed, 1)
  const recovered = (await backend.notes.list({})).items.find(n => n.id !== saved.id)!
  assert.deepEqual((await backend.assets.readImage({ relPath: recovered.screenshots![0].imagePath! })).body, jpeg)
})

it('rejects screenshot uploads that do not match the previewed ZIP checksums without changing the catalog', async () => {
  const { backend, saved, original, invoke, catalogId } = await picturedNote()
  const file = await backend.notes.exportNotes({ notes: [saved] })
  const contentType = 'image/jpeg'
  const body = (await backend.assets.readImage({ relPath: original.screenshots![0].imagePath! })).body
  await invoke(IPC.NOTE_PURGE, catalogId, await invoke(IPC.NOTE_TRASH, catalogId, saved))
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  const uploads = []
  for (const shot of file.notes[0].screenshots!) {
    shot.sha256 = '0'.repeat(64)
    const { uploadId } = await backend.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
    await backend.assets.putUpload({ uploadId, contentType, body })
    uploads.push({ noteId: saved.id, id: shot.id, uploadId })
  }
  const { token } = await backend.notes.previewImport({ file })
  await assert.rejects(backend.notes.importNotes({ file, token, uploads, conflict: 'skip' }, ctx()), { code: 'INVALID_INPUT' })
  assert.equal((await backend.notes.list({})).total, 0)
  assert.equal((await backend.notes.storage({})).files, 0)
})

it('exports Markdown image destinations including titles and definitions while keeping code examples literal', async () => {
  const { backend, catalogId, saved, refs } = await picturedNote()
  const target = path.join(tempRoot!, '进站.md')
  const invoke = videoCommands(backend, async () => target)
  const filename = 'attachments/' + refs[0].id + '.jpg'
  const literal = '`![示例](' + filename + ')`'
  const note = await invoke(IPC.NOTE_UPDATE, catalogId, saved, {
    body: [literal, '![近景](' + filename + ' "窗台")', '![远景][view]', '[view]: <' + filename + '>'].join('\n\n')
  })
  await invoke(IPC.NOTE_EXPORT, catalogId, [note], 'md')
  const text = fs.readFileSync(target, 'utf8')
  assert.ok(text.includes(literal))
  const link = text.match(/!\[近景\]\((\S+) "窗台"\)/)![1]
  assert.ok(fs.existsSync(path.join(tempRoot!, decodeURIComponent(link))))
  assert.ok(text.includes('[view]: <' + link + '>'))
  assert.ok(!text.includes('![截图 1]'))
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

it('falls back to the first available display image then the first playable clip when automatic covers go missing', async () => {
  const { invoke, catalogId, videoId, refs, original } = await picturedNote()
  const disc = { videoId, resourceId: 1, startMs: 1000, endMs: 3000 }
  const first = await invoke(IPC.NOTE_CREATE, catalogId, { ...disc, screenshots: [refs[1], { ...refs[0], display: true }] })
  const next = await invoke(IPC.NOTE_CREATE, catalogId, { ...disc, screenshots: [refs[2]] })
  await invoke(IPC.NOTE_CHANGE_PLAYLIST, catalogId, { action: 'create', name: '片段', ids: [first.id, next.id] })
  const current = async () => (await invoke(IPC.NOTE_PLAYLISTS))[0]
  for (const shot of original.screenshots!) {
    assert.equal((await current()).coverPath, shot.imagePath)
    fs.unlinkSync(mediaAssetStore.resolve(shot.imagePath!))
  }
  assert.equal((await current()).coverPath, null)
  assert.equal((await current()).coverFrame?.id, first.id)
})

it('refuses screenshot metadata without an original digest before previewing an import', async () => {
  const { backend, saved } = await picturedNote()
  const file = await backend.notes.exportNotes({ notes: [saved] })
  Reflect.deleteProperty(file.notes[0].screenshots![0], 'sha256')
  await assert.rejects(backend.notes.previewImport({ file }), { code: 'INVALID_INPUT' })
})

it('requires the complete capture source when previewing a screenshot import', async () => {
  const { backend, saved } = await picturedNote()
  const file = await backend.notes.exportNotes({ notes: [saved] })
  await backend.notes.previewImport({ file })
  const origin = file.notes[0].screenshots![0].origin
  for (const field of ['key', 'offsetMs', 'libraryId']) {
    const incomplete = structuredClone(file)
    Reflect.deleteProperty(incomplete.notes[0].screenshots![0].origin, field)
    await assert.rejects(backend.notes.previewImport({ file: incomplete }), { code: 'INVALID_INPUT' })
  }
  Object.assign(origin, { sourceRevision: 'unpublished' })
  await assert.rejects(backend.notes.previewImport({ file }), { code: 'INVALID_INPUT' })
})
