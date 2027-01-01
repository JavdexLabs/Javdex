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
import { afterEach, describe, it } from 'node:test'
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

function videoCommands(backend: ReturnType<typeof createLocalCatalogBackend>, save: () => Promise<string | null>, open = save) {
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
  const file = path.join(root, 'notes.json')
  const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
  await backend.notes.create({ videoId, title: '整片保留' }, ctx())
  const saved = await backend.notes.create({ videoId, resourceId: 1, startMs: 555, body: '导出内容' }, ctx())
  const preview = await backend.notes.previewRemoval({ videoId, resourceId: 1 })
  const remove = (target: string | null) => videoCommands(backend, async () => target)(
    IPC.VIDEO_RESOURCE_REMOVE, libraryId, videoId, 1, 'retain-video', { action: 'export', token: preview.token })
  await assert.rejects(remove(path.join(root, 'nonexistent', 'notes.json')), /导出/)
  await assert.rejects(remove(null), /取消/)
  assert.ok(fs.existsSync(media))
  assert.equal((await backend.notes.get({ id: saved.id }))?.resourceId, 1)
  await remove(file)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).notes.map((n: { body: string }) => n.body), ['导出内容'])
  assert.equal(fs.existsSync(media), false)
  assert.equal((await backend.notes.list({ videoId })).total, 1)
  assert.equal((await backend.notes.list({ section: 'trash' })).items[0].id, saved.id)
})

it('rechecks the film preview after exporting, including edits made while the save dialog was open', async () => {
  const { root, videoId } = setupLibrary()
  const backend = createLocalCatalogBackend({
    identity: loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root)), lifecycle: createVideoLifecycleService()
  })
  const file = path.join(root, 'film.json')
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
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).notes.length, 2)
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

it('previews a JSON file selected locally, then applies only that preview without leaking the file path', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const target = path.join(root, 'transfer.json')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target, async () => target)
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, body: '原始记录' })
  await invoke(IPC.NOTE_EXPORT, id, [ref], 'json')
  await invoke(IPC.NOTE_PURGE, id, await invoke(IPC.NOTE_TRASH, id, ref))
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, id)
  assert.equal(preview?.counts.added, 1)
  assert.ok(!JSON.stringify(preview).includes(root))
  assert.equal((await invoke(IPC.NOTE_LIST, {})).total, 0)
  fs.writeFileSync(target, '文件在预览后被替换')
  assert.equal((await invoke(IPC.NOTE_IMPORT, id, preview!.token, 'skip')).changed, 1)
  assert.equal((await invoke(IPC.NOTE_GET, ref.id))?.body, '原始记录')
  await assert.rejects(invoke(IPC.NOTE_IMPORT, id, preview!.token, 'skip'), /重新预览/)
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
  const file = path.join(root, 'both.json')
  let prompts = 0
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => { prompts++; return file })
  await invoke(IPC.NOTE_CREATE, identity.catalogId, { videoId, title: 'A' })
  await invoke(IPC.NOTE_CREATE, identity.catalogId, { videoId: second.videoId, title: 'B' })
  await invoke(IPC.NOTE_EXPORT_AFFECTED, identity.catalogId, [videoId, second.videoId])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).notes.map((note: { title: string }) => note.title), ['A', 'B'])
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

it('opens a bounded local preview relay only while network previews are enabled for a direct source', async t => {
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
  assert.equal(received, 0)
  networkSeekPreview = true
  assert.equal(await read(), 'data:image/jpeg;base64,anBn')
  const count = received
  assert.ok(count > 0 && count <= 16)
  networkSeekPreview = false
  assert.equal(await read(), null)
  assert.equal(received, count)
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
  const target = path.join(root, 'long-note.json')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const body = '第一场\n'.repeat(110_000)
  const ref = await invoke(IPC.NOTE_CREATE, id, { videoId, body })
  await invoke(IPC.NOTE_EXPORT, id, [ref], 'json')
  await invoke(IPC.NOTE_PURGE, id, await invoke(IPC.NOTE_TRASH, id, ref))
  const preview = await invoke(IPC.NOTE_PREVIEW_IMPORT, id)
  assert.equal(preview?.counts.added, 1)
  await invoke(IPC.NOTE_IMPORT, id, preview!.token, 'skip')
  assert.equal((await invoke(IPC.NOTE_GET, ref.id))?.body, body)
})

it('does not replace an existing JSON export with duplicate entries that cannot be imported', async () => {
  const { root, videoId } = setupLibrary()
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(root))
  const id = identity.catalogId
  const target = path.join(root, 'saved.json')
  const invoke = videoCommands(createLocalCatalogBackend({ identity }), async () => target)
  const note = await invoke(IPC.NOTE_CREATE, id, { videoId, title: '原有笔记' })
  await invoke(IPC.NOTE_EXPORT, id, [note], 'json')
  const saved = fs.readFileSync(target, 'utf8')
  await assert.rejects(invoke(IPC.NOTE_EXPORT, id, [note, note], 'json'), /重复/)
  assert.equal(fs.readFileSync(target, 'utf8'), saved)
})
