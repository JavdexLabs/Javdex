import { screenshotOrigin } from '@shared/videoNotes'
import sharp from 'sharp'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { exportNoteSelection, noteImportSession } from '../../ipc/videoNoteFiles'
import { writeNoteArchive } from '../../ipc/videoNoteArchive'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { WebServer } from '@http/server'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { ensureCatalogIdentity } from '@library/catalog/catalogIdentity'
import { claimWriter, issueOneTimeToken } from '@library/catalog/catalogWriter'
import { digestToken, generateSecret } from '@library/catalog/catalogSecrets'
import { readVideoAggregateVersion } from '@library/catalog/catalogVideoVersion'
import { dispatchManageOperation, putManageUpload, getManageAsset } from '../../../../../server/src/manageDispatch'
import { SERVER_APP_VERSION } from '../../../../../server/src/appVersion'
import { createRemoteCatalogBackend } from './remoteCatalogBackend'

test('three real HTTP clients edit with conflict detection; revoking one preserves the other two', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-multi-http-'))
  const previousRoot = process.env.JAVDEX_TEST_USER_DATA
  process.env.JAVDEX_TEST_USER_DATA = root
  const clients: ReturnType<typeof createRemoteCatalogBackend>[] = []
  initDatabaseAtPath(path.join(root, 'library.db'))
  const identity = ensureCatalogIdentity({ serverId: randomUUID() })
  const videoId = Number(getDb().prepare("INSERT INTO videos(code,title) VALUES ('MULTI-001','Original')").run().lastInsertRowid)
  const server = new WebServer({ staticRoot: root, username: 'viewer', passwordHash: '',
    catalog: { home: () => ({ discovery: [], recent: [] }), collections: () => ({ libraries: [], playlists: [] }), browse: () => ({ items: [], total: 0, page: 1, pageSize: 36 }),
      detail: () => { throw new Error('unused') }, image: async () => { throw new Error('unused') }, media: () => { throw new Error('unused') } },
    manage: { appVersion: SERVER_APP_VERSION, dispatch: context => dispatchManageOperation(context),
      putUpload: context => putManageUpload(context), getAsset: context => getManageAsset(context) }
  })
  try {
    const baseUrl = `http://127.0.0.1:${await server.start(0, '127.0.0.1')}`
    for (let index = 0; index < 3; index++) {
      const kind = index === 0 ? 'initialBind' : 'deviceAdd'
      const issued = issueOneTimeToken(kind)
      const secret = generateSecret()
      claimWriter({ kind, oneTimeToken: issued.oneTimeToken, candidate: { claimId: randomUUID(), secretDigest: digestToken(secret), name: `Device ${index + 1}` } })
      const backend = createRemoteCatalogBackend({ baseUrl, userDataPath: path.join(root, 'client-' + index), appVersion: SERVER_APP_VERSION, deviceIdentity: { serverId: identity.serverId!, secret }, credentials: {
        isAvailable: async () => true, readWriterSecret: async catalogId => catalogId === identity.catalogId ? secret : null,
        writeWriterSecret: async () => {}, deleteWriterSecret: async () => {}
      } })
      clients.push(backend)
      assert.equal((await backend.reconnect()).state, 'available')
    }
    await t.test('one device can read a film note written from the other over HTTP without duplicating a retry', async () => {
      const input = { videoId, body: '仅可信设备可见' }
      const ctx = { operationId: randomUUID(), expectedVersions: {} }
      const saved = await clients[0].notes.create(input, ctx)
      assert.deepEqual(await clients[0].notes.create(input, ctx), saved)
      const note = await clients[1].notes.get({ id: saved.id })
      assert.equal(note?.body, '仅可信设备可见')
      assert.deepEqual((await clients[1].notes.list({ videoId })).items, [note])
    })
    await t.test('trusted clients can resolve the same time reference, with no private path in the reply', async () => {
      const film = insertTestVideoWithFile(getDb(), { code: 'LINK-301', filePath: path.join(root, 'private.mp4') })
      const request = { videoId: film.videoId, resourceId: film.fileId }
      const result = await clients[1].notes.source(request)
      assert.ok(result)
      assert.equal(JSON.stringify(result).includes('private.mp4'), false)
      assert.deepEqual(await clients[0].notes.source({ ...request, key: result.key }), result)
      assert.equal(await clients[2].notes.source({ ...request, key: 'a'.repeat(32) }), null)
    })
    await t.test('shares one playlist and one saved clip across devices despite a lost response', async () => {
      const film = insertTestVideoWithFile(getDb(), { code: 'CLIP-201', filePath: path.join(root, 'train.mp4') })
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const create = { action: 'create' as const, name: '我的转场' }
      const op = ctx()
      const list = await clients[0].notes.changePlaylist(create, op)
      assert.deepEqual(await clients[0].notes.changePlaylist(create, op), list)
      const input = { videoId: film.videoId, resourceId: film.fileId, startMs: 135000, endMs: 147000,
        coverMs: 139000, tags: ['镜头'], playlists: [list] }
      const save = ctx()
      const note = await clients[1].notes.create(input, save)
      assert.deepEqual(await clients[1].notes.create(input, save), note)
      assert.equal((await clients[2].notes.get({ id: note.id }))?.coverMs, 139000)
      await assert.rejects(clients[0].notes.create(input, ctx()), { code: 'VERSION_CONFLICT' })
      const [result] = await clients[2].notes.playlists({})
      assert.deepEqual([result.name, result.total, result.durationMs], ['我的转场', 1, 12000])
      const [membership] = await clients[2].notes.playlists({ ids: [note.id] })
      assert.deepEqual(membership.included, [note.id])
      assert.equal((await clients[0].notes.list({ playlistId: result.id })).items[0].id, note.id)
      assert.equal((await clients[2].notes.list({ videoId: film.videoId })).total, 1)
    })
    let privateFrame: string
    await t.test('publishes five screenshots together after an interrupted third upload, with safe replay', async () => {
      const editor = clients[0]
      const reader = clients[2]
      const film = insertTestVideoWithFile(getDb(), { code: 'SHOTS-1', filePath: path.join(root, 'shots.mp4') })
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const contentType = 'image/jpeg'
      const body = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#137c86' } }).jpeg().toBuffer()
      const source = await editor.notes.source({ videoId: film.videoId, resourceId: film.fileId })
      assert.ok(source)
      const screenshots = []
      for (let i = 0; i < 5; i++) {
        const { uploadId } = await editor.assets.createUpload({ purpose: 'noteScreenshot', contentType }, ctx())
        screenshots.push({ id: randomUUID(), uploadId, caption: String(i),
          origin: screenshotOrigin(source, identity.catalogId, 139000 + i) })
        if (i < 2) await editor.assets.putUpload({ uploadId, body, contentType })
      }
      const save = ctx()
      const input = { videoId: film.videoId, screenshots }
      await assert.rejects(editor.notes.create(input, save), { code: 'UPLOAD_NOT_READY' })
      assert.equal((await reader.notes.list({ videoId: film.videoId })).total, 0)
      for (const { uploadId } of screenshots.slice(2)) await editor.assets.putUpload({ uploadId, body, contentType })
      const ref = await editor.notes.create(input, save)
      assert.deepEqual(await editor.notes.create(input, save), ref)
      const page = await reader.notes.list({ videoId: film.videoId })
      assert.equal(page.total, 1)
      const shots = page.items[0].screenshots!
      assert.deepEqual(shots.map(item => item.caption), ['0', '1', '2', '3', '4'])
      privateFrame = shots[2].imagePath!
      assert.deepEqual((await reader.assets.readImage({ relPath: privateFrame })).body, body)
    })
    await t.test('reads a private queue over HTTP in filtered order without sharing the note body', async () => {
      const [playlist] = await clients[1].notes.playlists({})
      const rows = await clients[1].notes.queue({ playlistId: playlist.id, minDurationMs: 11000 })
      assert.equal(rows.length, 1)
      assert.deepEqual([rows[0].startMs, rows[0].endMs, 'body' in rows[0]], [135000, 147000, false])
      assert.deepEqual(await clients[2].notes.queue({ playlistId: playlist.id, minDurationMs: 12001 }), [])
    })
    await t.test('resolves note edits against their own revision without changing the film version', async () => {
      const before = readVideoAggregateVersion(videoId)!
      const note = await clients[0].notes.create({ videoId, body: '初稿' }, { operationId: randomUUID(), expectedVersions: {} })
      const stale = () => ({ operationId: randomUUID(), expectedVersions: { N: { generation: note.generation, revision: note.revision } } })
      const edit = { id: note.id, patch: { favorite: true, body: '甲' } }
      await clients[0].notes.update(edit, stale())
      await assert.rejects(clients[1].notes.update({ id: note.id, patch: { body: '乙' } }, stale()), { code: 'VERSION_CONFLICT' })
      const latest = await clients[1].notes.get({ id: note.id })
      assert.deepEqual([latest?.body, latest?.favorite, latest?.revision], ['甲', true, 2])
      assert.equal(await clients[1].videos.edit({ videoId, fields: { title: '编辑影片' } },
        { operationId: randomUUID(), expectedVersions: { V: before } }), true)
    })
    await t.test('another trusted device can recover a note or permanently remove it from shared trash', async () => {
      const saved = await clients[0].notes.create({ videoId, body: '回收测试' }, { operationId: randomUUID(), expectedVersions: {} })
      const context = ({ generation, revision }: typeof saved) =>
        ({ operationId: randomUUID(), expectedVersions: { N: { generation, revision } } })
      const target = { id: saved.id }
      const deleted = await clients[1].notes.trash(target, context(saved))
      assert.equal((await clients[0].notes.list({ section: 'trash' })).items[0].body, '回收测试')
      const restored = await clients[0].notes.restore(target, context(deleted))
      assert.equal((await clients[1].notes.get(target))?.deletedAt, null)
      const again = await clients[1].notes.trash(target, context(restored))
      assert.equal(await clients[0].notes.purge(target, context(again)), true)
      assert.equal(await clients[1].notes.get(target), null)
    })
    await t.test('a paired device can find note labels without adding them to the film', async () => {
      const tags = await clients[2].notes.tags({ search: '镜头' })
      assert.equal(tags.items.length, 1)
      assert.equal(tags.items[0].videoCount, 0)
      assert.equal(tags.items[0].noteCount, 1)
      assert.deepEqual(await clients[2].queries.listTags({}), [])
    })
    await t.test('uses one preview for a resource across trusted devices and replays a shift only once', async () => {
      const film = insertTestVideoWithFile(getDb(), { code: 'SHIFT-001', filePath: path.join(root, 'shift.mp4') })
      const context = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const query = { resourceId: film.fileId, offsetMs: 30000 }
      const saved = await clients[0].notes.create({ videoId: film.videoId, resourceId: film.fileId, startMs: 2000 }, context())
      const preview = await clients[1].notes.previewShift(query)
      assert.equal(preview.items[0].nextStartMs, 32000)
      const request = { ...query, token: preview.token }
      const ctx = context()
      await clients[1].notes.shift(request, ctx)
      assert.deepEqual(await clients[1].notes.shift(request, ctx), { changed: 1, skipped: 0 })
      assert.equal((await clients[0].notes.get({ id: saved.id }))?.startMs, 32000)
    })
    await t.test('transfers notes with an up-to-date preview and never overwrites another device', async () => {
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const film = insertTestVideoWithFile(getDb(), { code: 'TRANSFER-001', filePath: path.join(root, 'transfer.mp4') })
      const saved = await clients[0].notes.create({ videoId: film.videoId, title: '共享' }, ctx())
      const file = await clients[1].notes.exportNotes({ notes: [saved] })
      const preview = await clients[1].notes.previewImport({ file })
      assert.equal(preview.counts.duplicate, 1)
      await clients[0].notes.update({ id: saved.id, patch: { title: '更新' } },
        { ...ctx(), expectedVersions: { N: { generation: saved.generation, revision: saved.revision } } })
      await assert.rejects(clients[1].notes.importNotes({ file, token: preview.token, conflict: 'copy' }, ctx()), { code: 'VERSION_CONFLICT' })
      const latest = await clients[1].notes.previewImport({ file })
      await clients[1].notes.importNotes({ file, token: latest.token, conflict: 'copy' }, ctx())
      assert.equal((await clients[0].notes.list({ videoId: film.videoId })).total, 2)
    })
    await t.test('rejects a stale batch as a whole before a refreshed favorite and trash operation', async () => {
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const film = insertTestVideoWithFile(getDb(), { code: 'BULK-001', filePath: path.join(root, 'bulk.mp4') })
      const create = (body: string) => clients[0].notes.create({ videoId: film.videoId, body }, ctx())
      const first = await create('第一个')
      const second = await create('第二个')
      const edited = await clients[0].notes.update({ id: second.id, patch: { body: '已修改' } },
        { ...ctx(), expectedVersions: { N: { generation: second.generation, revision: second.revision } } })
      const favorite = { action: 'favorite' as const, favorite: true }
      await assert.rejects(clients[1].notes.bulk({ notes: [first, second], ...favorite }, ctx()), { code: 'VERSION_CONFLICT' })
      assert.equal((await clients[0].notes.get({ id: first.id }))?.favorite, false)
      await clients[1].notes.bulk({ notes: [first, edited], ...favorite }, ctx())
      const list = await clients[0].notes.list({ videoId: film.videoId })
      assert.deepEqual(list.items.map(note => note.favorite), [true, true])
      await clients[0].notes.bulk({ notes: list.items.map(({ id, generation, revision }) => ({ id, generation, revision })), action: 'trash' }, ctx())
      assert.equal((await clients[1].notes.list({ section: 'trash', videoId: film.videoId })).total, 2)
    })
    await t.test('a global delete can send the affected notes to shared trash and restore them detached', async () => {
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      const id = Number(getDb().prepare("INSERT INTO videos(code,title) VALUES ('DEL-001','原片')").run().lastInsertRowid)
      const saved = await clients[0].notes.create({ videoId: id, body: '一并删除' }, ctx())
      const plan = await clients[1].videos.previewDeleteGlobal({ videoId: id })
      assert.equal(plan.noteCount, 1)
      await clients[1].videos.deleteGlobal({ videoId: id, operationId: randomUUID(), expectedRevision: plan.revision, noteAction: 'trash' }, ctx())
      const removed = (await clients[0].notes.get({ id: saved.id }))!
      assert.ok(removed.deletedAt)
      await clients[0].notes.restore({ id: saved.id },
        { ...ctx(), expectedVersions: { N: { generation: removed.generation, revision: removed.revision } } })
      const recovered = (await clients[1].notes.get({ id: saved.id }))!
      assert.deepEqual([recovered.videoTitle, recovered.status, recovered.deletedAt], ['原片', 'detached', null])
    })
    await t.test('removing one disc rechecks its note count and never trashes the film or other discs', async () => {
      const db = getDb()
      const film = insertTestVideoWithFile(db, { code: 'REMOVE-001', filePath: path.join(root, 'part1.mp4') })
      const videoId = film.videoId
      const resourceId = Number(db.prepare(`INSERT INTO video_resources(library_id, video_id, kind, locator, resource_key, part_number)
        VALUES(1, ?, 'direct', 'https://example.invalid/CD2.mp4', 'fixture-two', 2)`).run(videoId).lastInsertRowid)
      const ctx = () => ({ operationId: randomUUID(), expectedVersions: {} })
      await clients[0].notes.create({ videoId, body: '整片' }, ctx())
      await clients[0].notes.create({ videoId, resourceId: film.fileId, startMs: 234 }, ctx())
      const target = { videoId, resourceId }
      const before = await clients[1].notes.previewRemoval(target)
      await clients[0].notes.create({ ...target, startMs: 123 }, ctx())
      const remove = (token: string) => clients[1].videos.removeResource(
        { libraryId: 1, ...target, notePlan: { token, action: 'trash' } },
        { ...ctx(), expectedVersions: { V: readVideoAggregateVersion(videoId)! } })
      await assert.rejects(remove(before.token), { code: 'VERSION_CONFLICT' })
      const preview = await clients[1].notes.previewRemoval(target)
      assert.equal(preview.count, 1)
      await remove(preview.token)
      assert.equal((await clients[0].notes.list({ videoId })).total, 2)
      assert.equal((await clients[0].notes.list({ section: 'trash' })).items.some(n =>
        n.code === 'REMOVE-001' && n.status === 'detached' && n.partNumber === 2), true)
    })
    await t.test('imports a ZIP with a manifest larger than one HTTP request and re-previews it as duplicates', async () => {
      const film = insertTestVideoWithFile(getDb(), { code: 'BIG-001', filePath: path.join(root, 'big.mp4') })
      const saved = await clients[0].notes.create({ videoId: film.videoId, title: '模板' },
        { operationId: randomUUID(), expectedVersions: {} })
      const file = await clients[0].notes.exportNotes({ notes: [saved] })
      const source = path.join(root, 'large.zip')
      const template = file.notes[0]
      file.notes = Array.from({ length: 210 }, () => ({ ...template, body: '同步'.repeat(1200), id: randomUUID() }))
      await writeNoteArchive(source, file, clients[0], [])
      const session = noteImportSession(clients[0], { open: async () => source, save: async () => null })
      const plan = (await session.preview(identity.catalogId))!
      assert.equal(plan.counts.added, 210)
      assert.equal((await session.commit(identity.catalogId, plan.token, 'skip')).changed, 210)
      assert.equal((await session.preview(identity.catalogId))?.counts.duplicate, 210)
      assert.equal((await clients[1].notes.list({ videoId: film.videoId, limit: 1 })).total, 211)
    })
    await t.test('card counts and filters use two shared notes plus only the chosen library’s clips', async () => {
      const db = getDb()
      const { videoId, fileId } = insertTestVideoWithFile(db, { code: 'SCOPE-001', filePath: path.join(root, 'one.mp4') })
      db.exec("INSERT INTO media_libraries(id,name,position) VALUES (2,'乙',1)")
      ensureVideoMembership({ videoId, libraryId: 2, addedVia: 'shared' }, db)
      const part = Number(db.prepare(`INSERT INTO video_resources(library_id, video_id, kind, locator, resource_key)
        VALUES(2, ?, 'direct', 'https://example.invalid/media', 'second-library')`).run(videoId).lastInsertRowid)
      const list = (libraryId: number, hasNotes: boolean) => clients[1].queries.listVideos({
        scope: { kind: 'library', libraryId }, query: { exactCode: 'SCOPE-001', hasNotes }
      })
      assert.equal((await list(1, false)).total, 1)
      const create = (fields: { body: string } | { resourceId: number; startMs: number }) =>
        clients[0].notes.create({ videoId, ...fields }, { operationId: randomUUID(), expectedVersions: {} })
      await create({ body: '甲' })
      await create({ body: '乙' })
      await create({ resourceId: fileId, startMs: 1 })
      for (const startMs of [1, 2, 3]) await create({ resourceId: part, startMs })
      assert.equal((await list(1, false)).total, 0)
      assert.equal((await list(1, true)).items[0].note_count, 3)
      assert.equal((await list(2, true)).items[0].note_count, 5)
      assert.equal((await clients[1].notes.list({ videoId, libraryIds: [1, 2] })).total, 6)
    })
    await t.test('unscoped cards use the same visible library for playback and note counts', async () => {
      const { videoId, fileId } = insertTestVideoWithFile(getDb(), { code: 'CARD-001', filePath: path.join(root, 'card.mp4') })
      ensureVideoMembership({ videoId, libraryId: 2, addedVia: 'shared' }, getDb())
      getDb().prepare("UPDATE library_video_memberships SET added_at='2020-01-01' WHERE video_id=? AND library_id=1").run(videoId)
      const context = () => ({ operationId: randomUUID(), expectedVersions: {} })
      await clients[0].notes.create({ videoId, body: '共享' }, context())
      await clients[0].notes.create({ videoId, resourceId: fileId, startMs: 0 }, context())
      const cards = await clients[1].queries.videoCardsByIds({ videoIds: [videoId] })
      assert.equal(cards[0].note_count, 1)
    })
    const disabled = await clients[0].libraries.create({
      name: 'Disabled', productionType: 'personal', autoPersonalCover: false
    }, { operationId: randomUUID(), expectedVersions: {} })
    assert.equal(disabled.autoPersonalCover, false)
    assert.equal(disabled.personalCoverDevice, undefined)
    const library = await clients[0].libraries.create({
      name: 'Personal', productionType: 'personal'
    }, { operationId: randomUUID(), expectedVersions: {} })
    assert.deepEqual(library.personalCoverDevice, { name: 'Device 1', current: true, pending: 0 })
    assert.deepEqual((await clients[1].libraries.get({ libraryId: library.id }))?.personalCoverDevice,
      { name: 'Device 1', current: false, pending: 0 })
    const assigned = await clients[1].libraries.update({
      libraryId: library.id, expectedRevision: library.revision, patch: { autoPersonalCover: true }
    }, { operationId: randomUUID(), expectedVersions: {} })
    assert.deepEqual(assigned.personalCoverDevice, { name: 'Device 2', current: true, pending: 0 })
    assert.equal(assigned.revision, library.revision + 1)
    assert.equal((await clients[0].libraries.get({ libraryId: library.id }))?.personalCoverDevice?.current, false)
    const version = readVideoAggregateVersion(videoId)!
    const context = () => ({ operationId: randomUUID(), expectedVersions: { V: version } })
    assert.equal(await clients[0].videos.edit({ videoId, fields: { title: 'First edit' } }, context()), true)
    await assert.rejects(clients[1].videos.edit({ videoId, fields: { title: 'Stale edit' } }, context()), { code: 'VERSION_CONFLICT' })
    assert.equal((getDb().prepare('SELECT title FROM videos WHERE id=?').get(videoId) as { title: string }).title, 'First edit')
    assert.equal(await clients[1].videos.edit({ videoId, fields: { title: 'Refreshed edit' } }, { operationId: randomUUID(), expectedVersions: { V: readVideoAggregateVersion(videoId)! } }), true)
    const libraryId = Number(getDb().prepare("INSERT INTO media_libraries(name) VALUES ('Translation fixture')").run().lastInsertRowid)
    getDb().prepare('INSERT INTO library_video_memberships(library_id,video_id,discovery_key) VALUES (?, ?, 0)').run(libraryId, videoId)
    const [target] = await clients[0].videos.translationTargets({ libraryId, videoIds: [videoId] })
    assert.equal(target.id, videoId)
    assert.equal(target.title, undefined)
    const translate = { catalogId: identity.catalogId, serverId: identity.serverId!, libraryId, videoId, generation: target.generation,
      fields: { title: { original: 'Refreshed edit', translation: '译文一' } } }
    const apply = { operationId: randomUUID(), expectedVersions: {} }
    assert.deepEqual(await clients[0].videos.applyTranslation(translate, apply), { fields: { title: 'applied' } })
    assert.deepEqual(await clients[0].videos.applyTranslation(translate, apply), { fields: { title: 'applied' } })
    assert.deepEqual(await clients[1].videos.applyTranslation({
      ...translate, fields: { title: { ...translate.fields.title, translation: '译文二' } }
    }, { ...apply, operationId: randomUUID() }), { fields: { title: 'conflict' } })
    assert.deepEqual(await clients[1].videos.translationTargets({ libraryId, videoIds: [videoId], includeText: true }), [
      { ...target, title: '译文一', summary: null }
    ])
    if (process.env.JAVDEX_NOTE_BULK === '1') await t.test('copies all 10,000 conflicting members through the remote ZIP importer', async () => {
      const db = getDb()
      const film = insertTestVideoWithFile(db, { code: 'ZIP-BULK', filePath: path.join(root, 'many.mp4') })
      const insert = db.prepare(`INSERT INTO video_notes (id,video_id,resource_id,start_ms,end_ms,title,body,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'',?,?)`)
      const ids = Array.from({ length: 10000 }, () => randomUUID())
      const now = new Date().toISOString()
      db.transaction(() => {
        for (const [i, id] of ids.entries()) insert.run(id, film.videoId, film.fileId, i, i + 3000, '原版 ' + i, now, now)
      })()
      const list = await clients[0].notes.changePlaylist({ action: 'create', name: '镜头全集', ids },
        { operationId: randomUUID(), expectedVersions: {} })
      const dialogs = { save: async () => path.join(root, 'large.zip'), open: async () => path.join(root, 'large.zip') }
      assert.equal(await exportNoteSelection(clients[0], dialogs, { playlists: [list] }, 'zip'), 10000)
      db.prepare("UPDATE video_notes SET title = '修改', revision = revision + 1 WHERE video_id = ?").run(film.videoId)
      const session = noteImportSession(clients[1], dialogs)
      const preview = await session.preview(identity.catalogId)
      assert.equal(preview?.counts.conflict, 10000)
      const result = await session.commit(identity.catalogId, preview!.token, 'copy')
      assert.deepEqual(result, { changed: 10000, skipped: 0, playlists: 1 })
      const copy = (await clients[2].notes.playlists({})).find(item => item.name === '镜头全集' && item.id !== list.id)!
      const queue = await clients[2].notes.queue({ playlistId: copy.id })
      assert.deepEqual(queue.map(n => n.title), ids.map((_, i) => '原版 ' + i))
      assert.deepEqual((await clients[2].notes.queue({ playlistId: list.id })).map(n => n.id), ids)
    })
    const devices = await clients[0].devices!.list()
    assert.equal(devices.length, 3)
    assert.equal(devices.filter(device => device.current).length, 1)
    assert.ok(await clients[0].backup.request({ action: 'list' }))
    assert.ok(await clients[1].backup.request({ action: 'list' }), 'backup authentication accepts every active device')
    const transferId = randomUUID()
    await clients[2].backup.request({ action: 'receive', id: transferId, bytes: 1, sha256: 'a'.repeat(64) })
    const previouslyRead = { relPath: privateFrame! }
    await clients[1].assets.readImage(previouslyRead)
    await clients[0].devices!.revoke(devices.find(device => device.name === 'Device 2')!.id)
    await t.test('a revoked device cannot reopen cached screenshots, lists or upload new frames', async () => {
      await assert.rejects(clients[1].assets.readImage(previouslyRead), { code: 'AUTH_REQUIRED' })
      await assert.rejects(clients[1].notes.playlists({}), { code: 'AUTH_REQUIRED' })
      await assert.rejects(clients[1].assets.createUpload({ purpose: 'noteScreenshot', contentType: 'image/jpeg' },
        { operationId: randomUUID(), expectedVersions: {} }), { code: 'AUTH_REQUIRED' })
      assert.equal((await clients[2].assets.readImage(previouslyRead)).mime, 'image/jpeg')
    })
    await t.test('the revoked device loses note access while a remaining device can still read', async () => {
      await assert.rejects(clients[1].notes.list({ videoId }), { code: 'AUTH_REQUIRED' })
      assert.equal((await clients[0].notes.list({ videoId })).total, 2)
    })
    await assert.rejects(clients[1].devices!.list(), { code: 'AUTH_REQUIRED' })
    assert.equal(clients[1].session().state, 'authInvalid')
    assert.equal((await clients[2].devices!.list()).length, 2, 'remaining device refreshes the fence automatically')
    assert.equal(clients[2].session().state, 'available')
    assert.equal((await clients[2].backup.request({ action: 'status', id: transferId })).jobs[0].id, transferId, 'another device revocation preserves transfer ownership')
    assert.equal((await clients[0].devices!.list()).length, 2)
    getDb().prepare('UPDATE catalog_identity SET catalog_id = ? WHERE id=1').run(randomUUID())
    assert.equal((await clients[0].reconnect()).state, 'available', 'server-bound device remains authorized after catalog restore')
    assert.equal((await clients[2].reconnect()).state, 'available')
    assert.equal((await clients[1].reconnect()).state, 'authInvalid', 'restore must not resurrect a revoked device')
  } finally {
    await Promise.all(clients.map(client => client.dispose()))
    await server.stop(); closeDatabase(); fs.rmSync(root, { recursive: true, force: true })
    if (previousRoot === undefined) delete process.env.JAVDEX_TEST_USER_DATA
    else process.env.JAVDEX_TEST_USER_DATA = previousRoot
  }
})
