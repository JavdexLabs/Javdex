import assert from 'node:assert/strict'
import { FilmQueueStore } from './filmQueueStore'
import { createPlaybackSession } from './playbackSession'
import { createPlaybackSourceResolver } from './playbackSource'
import { createRecentPlayback } from './recentPlayback'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { createLocalCatalogBackend } from '../backends/local/localCatalogBackend'
import { loadOrCreateLocalCatalogIdentity, localCatalogIdentityPath } from '../desktop/localCatalogIdentity'
import { filmPlaybackTarget, readFilmSelection } from './filmQueueSources'

function catalog(t: TestContext, count = 4) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-film-source-'))
  const db = initDatabaseAtPath(path.join(dir, 'library.db'))
  const identity = loadOrCreateLocalCatalogIdentity(localCatalogIdentityPath(dir))
  const backend = createLocalCatalogBackend({ identity })
  t.after(async () => {
    await backend.dispose()
    closeDatabase()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<${count})
    INSERT INTO videos(id,code,title) SELECT i,printf('ID-%05d',i),'片名' FROM ids;
    INSERT INTO library_video_memberships(library_id,video_id,discovery_key) SELECT 1,id,id FROM videos`)
  return { backend, db, dir }
}

const library = { kind: 'catalog', scope: { kind: 'library', libraryId: 1 }, query: { sortBy: 'code', sortDir: 'desc' } } as const

test('a sorted library yields stable identities across all windows and selected films keep list order', async t => {
  const { backend } = catalog(t, 605)
  const reads: number[] = []
  const result = await readFilmSelection(backend, { source: library }, { progress: done => reads.push(done) })
  assert.equal(result?.entries.length, 605)
  assert.deepEqual(result?.entries[0], { libraryId: 1, videoId: 605 })
  assert.deepEqual(result?.entries.at(-1), { libraryId: 1, videoId: 1 })
  assert.deepEqual(result?.source, library)
  assert.deepEqual(reads, [200, 400, 600, 605])
  const selected = await readFilmSelection(backend, { source: library, selection: [2, 604, 201] })
  assert.deepEqual(selected?.entries.map(item => item.videoId), [604, 201, 2])
  assert.equal(selected?.source, undefined)
})

test('cancellation and catalog changes between windows cannot yield a partial or mixed selection', async t => {
  const { backend, db } = catalog(t, 405)
  const abort = new AbortController()
  await assert.rejects(readFilmSelection(backend, { source: library }, {
    signal: abort.signal, progress: () => abort.abort()
  }), { name: 'AbortError' })
  await assert.rejects(readFilmSelection(backend, { source: library }, {
    progress: done => { if (done === 200) db.exec("UPDATE videos SET code='MOVED' WHERE id=1") }
  }), /列表已变化/)
})

test('only a complete source follows changes, while effective search, extra filters and discovery are frozen', async t => {
  const { backend } = catalog(t)
  for (const query of [{ search: 'ID-' }, { year: 2024 }, { resourceKinds: ['none' as const] }]) {
    const result = await readFilmSelection(backend, { source: { ...library, query } })
    assert.equal(result?.source, undefined)
  }
  const plain = await readFilmSelection(backend, { source: { ...library,
    query: { scrapedStatus: 'all', year: 'all', sortBy: 'code', sortDir: 'asc', resourceKinds: [] } } })
  assert.ok(plain?.source)
  const batch = [{ videoId: 4, libraryId: 1 }, { videoId: 2, libraryId: 1 }]
  const snapshot = await readFilmSelection(backend, { source: { kind: 'snapshot', entries: batch } })
  batch.reverse()
  assert.deepEqual(snapshot?.entries.map(item => item.videoId), [4, 2])
  assert.equal(snapshot?.source, undefined)
})

test('selection queries return only ordered identities with a stable revision, and distinguish a removed library from an empty one', async t => {
  const { backend, db } = catalog(t)
  const page = (offset: number) => backend.queries.videoSelectionPage({ source: library, offset, limit: 2 })
  const first = await page(0)
  assert.deepEqual(first?.items, [{ videoId: 4, libraryId: 1 }, { videoId: 3, libraryId: 1 }])
  assert.ok(first?.readRevision)
  assert.equal((await page(2))?.readRevision, first.readRevision)
  db.exec('UPDATE library_video_memberships SET is_hidden=1')
  assert.equal((await page(0))?.total, 0)
  assert.notEqual((await page(0))?.readRevision, first.readRevision)
  assert.equal(await readFilmSelection(backend, { source: { ...library, scope: { kind: 'library', libraryId: 99 } } }), null)
})

test('a playlist preserves manual order, resolves the current global library, and keeps unmatched films visible', async t => {
  const { db, backend } = catalog(t)
  db.exec(`INSERT INTO videos(id,code) VALUES (5,'NO-LIBRARY');
    INSERT INTO media_libraries(id,name) VALUES(2,'Other');
    INSERT INTO library_video_memberships(library_id,video_id,discovery_key,added_at) VALUES (2,3,3,'2099-03-01');
    INSERT INTO playlists(id,name,default_sort) VALUES(11,'顺序','manual');
    INSERT INTO playlist_video(playlist_id,video_id,position) VALUES(11,3,0),(11,5,1),(11,2,2)`)
  const source = { kind: 'playlist' as const, playlistId: 11 }
  const result = await readFilmSelection(backend, { source })
  assert.deepEqual(result?.entries, [{ videoId: 3, libraryId: 2 }, { videoId: 5, libraryId: null }, { videoId: 2, libraryId: 1 }])
  assert.ok(result?.source)
  const filtered = await readFilmSelection(backend, { source: { ...source, resourceKinds: ['none'] } })
  assert.equal(filtered?.source, undefined)
  db.exec('DELETE FROM playlists WHERE id=11')
  assert.equal(await readFilmSelection(backend, { source }), null)
})

test('actor and classification works follow their own tie breakers until the parent is removed', async t => {
  const { db, backend } = catalog(t)
  db.exec(`INSERT INTO actresses(id,main_name) VALUES(8,'演员');
    INSERT INTO video_actress(video_id,actress_id) VALUES(1,8),(3,8),(4,8);
    UPDATE videos SET release_date='2020-04-04', add_time='2020-04-05' WHERE id IN (1,3);
    UPDATE videos SET release_date='2023-02-01' WHERE id=4;
    INSERT INTO directors(id,main_name) VALUES(9,'导演');
    UPDATE videos SET director_id=9 WHERE id IN (1,4)`)
  const actor = { kind: 'actress', actressId: 8 } as const
  const director = { kind: 'catalog', scope: { kind: 'all' }, works: true, query: { directorId: 9, sortBy: 'release_date' } } as const
  const result = await readFilmSelection(backend, { source: actor })
  assert.deepEqual(result?.entries.map(entry => entry.videoId), [4, 1, 3])
  assert.deepEqual(result?.source, actor)
  const works = await readFilmSelection(backend, { source: director })
  assert.deepEqual(works?.entries.map(entry => entry.videoId), [4, 1])
  assert.deepEqual(works?.source, director)
  db.exec('DELETE FROM actresses WHERE id=8; UPDATE videos SET director_id=NULL; DELETE FROM directors WHERE id=9')
  assert.equal(await readFilmSelection(backend, { source: actor }), null)
  assert.equal(await readFilmSelection(backend, { source: director }), null)
})

test('recent playback snapshots its order before history changes, while recent additions stay bounded by the home section', async t => {
  const { backend, dir, db } = catalog(t)
  const recent = createRecentPlayback(backend, path.join(dir, 'recent.json'), () => {})
  recent.started(1)
  recent.started(3)
  recent.started(2)
  const list = await readFilmSelection(backend, { source: { kind: 'recent' } }, { recent })
  recent.started(1)
  recent.clear()
  assert.deepEqual(list?.entries.map(item => item.videoId), [2, 3, 1])
  assert.equal(list?.source, undefined)
  db.exec("UPDATE library_video_memberships SET added_at='2099-04-30' WHERE video_id=3")
  const area = { kind: 'recentAdded' as const, limit: 2 }
  const additions = await readFilmSelection(backend, { source: area })
  assert.deepEqual(additions?.entries.map(item => item.videoId), [3, 4])
  assert.deepEqual(additions?.source, area)
})

test('switching resolves the default in the chosen library at play time and never guesses a replacement for a pin', async t => {
  const { backend, db } = catalog(t)
  db.exec(`INSERT INTO video_resources(id,library_id,video_id,kind,locator,resource_key,is_primary,source_identity) VALUES
    (51,1,1,'local','/tmp/a.mp4','a',1,'a'),(52,1,1,'local','/tmp/b.mp4','b',0,'b'),
    (53,1,2,'web','https://example.org/','web',1,NULL)`)
  const entry = { videoId: 1, libraryId: 1 }
  assert.deepEqual(await filmPlaybackTarget(backend, entry), { ...entry, resourceId: 51 })
  db.exec('UPDATE video_resources SET is_primary=0 WHERE id=51; UPDATE video_resources SET is_primary=1 WHERE id=52')
  assert.deepEqual(await filmPlaybackTarget(backend, entry), { ...entry, resourceId: 52 })
  assert.deepEqual(await filmPlaybackTarget(backend, { ...entry, resourceId: 51 }), { ...entry, resourceId: 51 })
  db.exec('DELETE FROM video_resources WHERE id=51')
  await assert.rejects(filmPlaybackTarget(backend, { ...entry, resourceId: 51 }), /指定版本/)
  await assert.rejects(filmPlaybackTarget(backend, { ...entry, libraryId: 9 }), /媒体库/)
  await assert.rejects(filmPlaybackTarget(backend, { ...entry, videoId: 2 }), /内置播放/)
})

function listening(t: TestContext, count = 4, changed?: (state: import('@shared/desktop/filmQueue').FilmQueueState) => void) {
  const workspace = catalog(t, count)
  const { backend, db, dir } = workspace
  const file = path.join(dir, 'media.mp4')
  fs.writeFileSync(file, 'synthetic')
  db.prepare(`INSERT INTO video_resources(id,library_id,video_id,kind,locator,resource_key,is_primary,source_identity)
    SELECT id,1,id,'local',?,code,1,code FROM videos`).run(file)
  let clock = 0, now = 0
  const session = createPlaybackSession({
    now: () => now, films: { backend, changed }, ...createPlaybackSourceResolver(backend),
    native: { create() {}, load() {}, destroy() {}, render() {}, viewport() {}, command() {}, addSubtitle() {},
      read: () => ({ alive: true, loadedFiles: 1, seekable: true, duration: 100, 'time-pos': ++clock / 10, presentedFrames: clock }) },
    awake() {}, windowSize: () => ({ width: 1024, height: 720 }),
    changed() {}, presentation() {}, started: async () => {}
  })
  t.after(() => session.stop())
  return { ...workspace, session, films: session.films, advance: (ms: number) => { now += ms; session.tick() }, confirm: () => { session.tick(); session.tick() } }
}

test('an ordinary click takes only the chosen film by default and inherits the full origin only with autoplay enabled', async t => {
  const { session, films, confirm } = listening(t)
  const target = { libraryId: 1, videoId: 3, resourceId: 3 }
  await session.open(target, { source: library })
  confirm()
  assert.deepEqual(films.queue.saveIds(), [3])
  films.configure({ autoQueue: true })
  await session.open(target, { source: library })
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2, 1])
  assert.equal(films.queue.index, 1)
  await films.step(1)
  confirm()
  assert.equal(session.snapshot()?.target.resourceId, 2)
  await session.open(target)
  confirm()
  assert.deepEqual(films.queue.saveIds(), [3])
})

test('explicit group playback uses the visible order even with ordinary autoplay off, and can be cancelled without replacing it', async t => {
  const { films, confirm, session } = listening(t, 410)
  await films.start({ source: library, selection: [3, 1, 4] })
  confirm()
  assert.deepEqual(films.queue.saveIds(), [4, 3, 1])
  assert.equal(session.snapshot()?.target.videoId, 4)
  const pending = films.start({ source: library })
  films.cancelBuild()
  assert.equal(await pending, false)
  assert.deepEqual(films.queue.saveIds(), [4, 3, 1])
  const late = films.start({ source: library })
  films.playNext([{ videoId: 407, libraryId: 1 }])
  assert.equal(await late, false)
  assert.deepEqual(films.queue.saveIds(), [4, 407, 3, 1])
  await films.start({ source: library }, true)
  confirm()
  assert.equal(films.queue.shuffle, true)
  assert.equal(films.queue.entries.length, 410)
  assert.equal(films.queue.index, 0)
  assert.equal(films.queue.entries[0].videoId, session.snapshot()?.target.videoId)
})

test('an in-flight list click cannot overtake a newer click and refresh never overwrites a manual edit', async t => {
  const { films, session, confirm, db } = listening(t, 410)
  films.configure({ autoQueue: true })
  const late = session.open({ libraryId: 1, videoId: 4, resourceId: 4 }, { source: library })
  await session.open({ libraryId: 1, videoId: 1, resourceId: 1 })
  assert.equal(await late, false)
  confirm()
  assert.deepEqual(films.queue.saveIds(), [1])
  await films.start({ source: library })
  confirm()
  db.exec("UPDATE videos SET code='ZZZ' WHERE id=2")
  await films.refresh()
  assert.equal(films.queue.entries[0].videoId, 2)
  db.exec("UPDATE videos SET code='YYY' WHERE id=3")
  const pending = films.refresh()
  films.move([5], 2)
  await pending
  assert.equal(films.queue.entries[0].videoId, 5)
  assert.equal(films.queue.source, undefined)
})

test('the next command refreshes the original source, drops a vanished source silently and keeps the last members', async t => {
  const { films, confirm, db, session } = listening(t)
  db.exec(`INSERT INTO playlists(id,name,default_sort) VALUES (8,'分享','manual');
    INSERT INTO playlist_video(playlist_id,video_id,position) VALUES (8,1,1),(8,2,2),(8,3,3)`)
  await films.start({ source: { kind: 'playlist', playlistId: 8 } })
  confirm()
  db.exec('DELETE FROM playlist_video WHERE playlist_id=8 AND video_id=2')
  await films.step(1)
  confirm()
  assert.equal(session.snapshot()?.target.videoId, 3)
  db.exec('DELETE FROM playlists WHERE id=8')
  await films.refresh()
  assert.equal(films.queue.source, undefined)
  assert.deepEqual(films.queue.saveIds(), [1, 3])
})

test('refreshing a fixed list drops deleted films but retains missing resources, pins and archived memberships', async t => {
  const { films, db, confirm } = listening(t)
  await films.start({ source: library, selection: [4, 3, 2, 1] })
  confirm()
  db.exec(`DELETE FROM videos WHERE id=1;
    UPDATE video_resources SET is_missing=1 WHERE video_id=2;
    UPDATE library_video_memberships SET is_hidden=1 WHERE video_id=3`)
  await films.refresh()
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2])
  assert.equal(films.queue.entries[1].libraryId, 1)
})

test('device pages show only the requested window, distinguish an invalid pin and search without moving the cursor', async t => {
  const { films, db, confirm } = listening(t)
  await films.start({ source: library })
  confirm()
  db.exec("UPDATE videos SET title='夏天',duration_seconds=91 WHERE id=3")
  films.playNext([{ libraryId: 1, videoId: 3, resourceId: 999 }])
  const visible = await films.page({ offset: 1, limit: 1 })
  assert.equal(visible.total, 4)
  assert.equal(visible.items.length, 1)
  assert.equal(visible.items[0].id, 3)
  assert.equal(visible.items[0].durationSeconds, 91)
  assert.equal(visible.items[0].position, 2)
  assert.match(visible.items[0].unavailable!, /指定版本/)
  assert.doesNotMatch(JSON.stringify(visible), /media\.mp4|locator|source_identity|secret/)
  assert.deepEqual((await films.page({ search: '夏' })).items.map(item => item.id), [3])
  assert.deepEqual((await films.page({ search: 'id-00002' })).items.map(item => item.id), [2])
  assert.equal(films.queue.index, 0)
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2, 1])
})

test('saving the selected queue members creates a shared manual playlist without pins or the temporary shuffle order', async t => {
  const { films, confirm, backend } = listening(t)
  await films.start({ source: library })
  confirm()
  await films.version({ videoId: 2, libraryId: 1, resourceId: 2 })
  films.mode({ shuffle: true })
  const saved = await films.saveSelection({ name: 'Tonight' }, [1, 2, 4])
  assert.equal(saved.added, 3)
  const detail = await backend.playlists.get({ playlistId: saved.playlistId })
  assert.equal(detail?.default_sort, 'manual')
  assert.deepEqual(detail?.videos.map(row => row.id), [4, 2, 1])
  assert.equal(films.queue.shuffle, true)
  assert.equal(films.queue.current?.videoId, 4)
})

test('windowed shift selection spans both endpoints in list order even when the anchor is on another page', async t => {
  const { films } = listening(t, 605)
  const range = await films.range(library, 2, 604)
  assert.equal(range.length, 603)
  assert.deepEqual(range.slice(0, 3), [604, 603, 602])
  assert.equal(range.at(-1), 2)
  assert.equal(films.state().total, 0)
  await assert.rejects(films.range(library, 606, 1), /列表已变化/)
})

test('progress is cancellable on the first large-list window and no partial queue escapes', async t => {
  const updates: Array<[number, number] | null> = []
  const { films, session } = listening(t, 405, state => {
    updates.push(state.build ? [state.build.done, state.build.total] : null)
    if (state.build) films.cancelBuild()
  })
  assert.equal(await films.start({ source: library }), false)
  assert.deepEqual(updates, [[200, 405], null])
  assert.equal(films.state().total, 0)
  assert.equal(session.snapshot(), null)
})

test('queue observers receive one countdown per displayed second, plus cancellation, independent of the playback clock', async t => {
  const seconds: Array<number | null> = []
  const { films, advance, confirm } = listening(t, 4, state => seconds.push(state.countdown?.seconds ?? null))
  await films.start({ source: library, selection: [4, 3] })
  confirm()
  seconds.length = 0
  await films.ended()
  for (let i = 0; i < 24; i++) { advance(100); films.tick() }
  films.cancelCountdown()
  assert.deepEqual(seconds, [5, 4, 3, null])
})

test('changing the playing version waits for successful start and keeps all other films and the player presentation', async t => {
  const { db, dir, films, session, confirm } = listening(t)
  db.prepare(`INSERT INTO video_resources(id,library_id,video_id,kind,locator,resource_key,is_primary,source_identity)
    VALUES(8,1,4,'local',?,'NV',0,'NV')`).run(path.join(dir, 'media.mp4'))
  await films.start({ source: library })
  confirm()
  session.control(session.snapshot()!.sessionId, { kind: 'presentation', value: 'docked' })
  await assert.rejects(films.version({ videoId: 4, libraryId: 1, resourceId: 99 }), /指定版本/)
  assert.deepEqual(films.queue.source, library)
  await films.version({ videoId: 4, libraryId: 1, resourceId: 8 })
  assert.equal(films.queue.current?.resourceId, undefined)
  confirm()
  assert.equal(films.queue.current?.resourceId, 8)
  assert.equal(session.snapshot()?.target.resourceId, 8)
  assert.equal(session.snapshot()?.presentation, 'docked')
  assert.equal(films.queue.source, undefined)
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2, 1])
})

test('card and version menu playback retain their list origin while only an explicit version pins the resource', async t => {
  const { session, films, confirm, backend } = listening(t)
  const { createPlayerService } = await import('../services/playerService')
  films.configure({ autoQueue: true })
  const service = createPlayerService({ catalog: backend, readPlayerPreference: async () => 'builtin',
    openBuiltin: async (target, options) => ({ ok: await session.open(target, options) }) })
  assert.equal((await service.playVideo(1, 3, 'card', library)).ok, true)
  confirm()
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2, 1])
  assert.equal(films.queue.current?.resourceId, undefined)
  assert.equal((await service.openResource(1, 2, 2, undefined, library)).ok, true)
  confirm()
  assert.deepEqual(films.queue.current, { libraryId: 1, videoId: 2, resourceId: 2 })
  assert.deepEqual(films.queue.saveIds(), [4, 3, 2, 1])
  await films.refresh()
  assert.equal(films.queue.current?.resourceId, 2)
})

test('automatic failure limits publish a pause to observers and a successful manual switch clears the warning', async t => {
  const published: import('@shared/desktop/filmQueue').FilmQueueState[] = []
  const { session, films, confirm } = listening(t, 7, state => published.push(state))
  const inactive = Array.from({ length: 5 }, (_, i) => ({ libraryId: 1, videoId: i + 2, resourceId: 99 }))
  const item = { libraryId: 1, videoId: 1, resourceId: 1 }
  films.configure({ countdown: false })
  await session.open(item, { list: { entries: [item, ...inactive, { libraryId: 1, videoId: 7 }] } })
  confirm()
  await films.ended()
  assert.equal(published.at(-1)?.blocked, true)
  assert.equal(published.at(-1)?.failures.length, 5)
  await films.pick(7)
  confirm()
  assert.equal(published.at(-1)?.blocked, false)
  assert.deepEqual(published.at(-1)?.failures, [])
})

test('two clicks racing before native dispatch cannot let an older player preference reply replace the new film', async t => {
  const { session, films, confirm, backend } = listening(t)
  const { createPlayerService } = await import('../services/playerService')
  let allow!: (preference: 'builtin') => void
  const slow = new Promise<'builtin'>(resolve => { allow = resolve })
  let reads = 0
  const service = createPlayerService({ catalog: backend, readPlayerPreference: () => reads++ ? Promise.resolve('builtin') : slow,
    openBuiltin: async (target, options) => ({ ok: await session.open(target, options) }) })
  const first = service.playVideo(1, 1, 'card', library)
  assert.equal((await service.openResource(1, 4, 4)).ok, true)
  confirm()
  allow('builtin')
  assert.equal((await first).ok, false)
  confirm()
  assert.equal(films.queue.current?.videoId, 4)
  assert.equal(session.snapshot()?.target.videoId, 4)
})

test('searching or paging through a large queue loads display cards only for visible matches', async t => {
  const { backend, db, films, confirm } = listening(t, 605)
  await films.start({ source: library })
  confirm()
  const cards: number[] = []
  const readCards = backend.queries.videoSelectionCards
  backend.queries.videoSelectionCards = (input, options) => {
    cards.push(...input.entries.map(item => item.videoId))
    return readCards(input, options)
  }
  const first = await films.page({ search: 'ID-00', offset: 602, limit: 2 })
  assert.equal(first.total, 605)
  assert.deepEqual(first.items.map(row => [row.videoId, row.position]), [[3, 603], [2, 604]])
  assert.deepEqual(cards, [3, 2])
  assert.equal((await films.page({ search: 'not found' })).total, 0)
  assert.deepEqual(cards, [3, 2])
  db.exec("UPDATE videos SET title='更新片名' WHERE id=602")
  await films.refresh()
  const updated = await films.page({ search: '更新' })
  assert.deepEqual(updated.items.map(row => row.position), [4])
  assert.deepEqual(cards, [3, 2, 602])
})

test('the countdown previews the first playable film and never offers a known missing file', async t => {
  const { films, session, confirm, db } = listening(t)
  await films.start({ source: library })
  confirm()
  db.exec('UPDATE video_resources SET is_missing=1 WHERE video_id IN (3,1)')
  await films.ended()
  assert.equal(films.countdown?.target.videoId, 2)
  assert.deepEqual(films.failures.map(item => item.videoId), [3])
  assert.equal(session.snapshot()?.target.videoId, 4)
  await films.playNow()
  confirm()
  assert.equal(session.snapshot()?.target.videoId, 2)
  assert.deepEqual(films.failures.map(item => item.videoId), [3])
  await films.ended()
  assert.equal(films.countdown, undefined)
  assert.equal(films.state().ended, true)
  assert.deepEqual(films.failures.map(item => item.videoId), [1])
})

test('explicit stop releases a current film removed by its source without starting its successor', async t => {
  const { films, session, confirm, db } = listening(t)
  await films.start({ source: library })
  confirm()
  db.exec('UPDATE library_video_memberships SET is_hidden=1 WHERE video_id=4')
  await films.refresh()
  assert.equal(films.state().current?.videoId, 4)
  session.stop()
  assert.deepEqual(films.queue.saveIds(), [3, 2, 1])
  assert.equal(films.state().current?.videoId, 3)
  assert.equal(session.snapshot(), null)
})

test('rapid Next clicks keep their request order even if the first membership needs a lookup', async t => {
  const { films } = listening(t)
  const schedule = (videoId: number, libraryId: number | null) =>
    films.schedule({ source: { kind: 'snapshot', entries: [{ videoId, libraryId }] } })
  assert.deepEqual(await Promise.all([schedule(4, null), schedule(2, 1), schedule(1, null)]), [true, true, true])
  assert.deepEqual(films.queue.entries, [4, 2, 1].map(videoId => ({ videoId, libraryId: 1 })))
  assert.equal(films.state().current?.videoId, 4)
})

test('clearing a queue cancels both a pending membership lookup and the next scheduled insertion', async t => {
  const { films } = listening(t)
  const schedule = (videoId: number) =>
    films.schedule({ source: { kind: 'snapshot', entries: [{ videoId, libraryId: null }] } })
  const pending = [schedule(1), schedule(2)]
  films.clear()
  assert.deepEqual(await Promise.all(pending), [false, false])
  assert.equal(films.state().total, 0)
})

test('fixed queue observers receive a new page revision for metadata edits even when membership stays unchanged', async t => {
  const revisions: number[] = []
  const { films, confirm, db } = listening(t, 4, state => revisions.push(state.revision))
  await films.start({ source: library, selection: [4, 3] })
  confirm()
  const revision = films.state().revision
  db.exec('UPDATE video_resources SET is_missing=1 WHERE video_id=3')
  await films.refresh()
  assert.ok(revisions.at(-1)! > revision)
  assert.ok((await films.page({ videoId: 3 })).items[0].unavailable)
  assert.deepEqual(films.queue.saveIds(), [4, 3])
})


test('seeking or replaying while a remote next film is being checked prevents a late countdown or handoff', async t => {
  const { films, session, confirm } = listening(t)
  await films.start({ source: library })
  confirm()
  const playing = session.snapshot()!
  for (const countdown of [true, false]) {
    films.configure({ countdown })
    const pending = films.ended()
    session.control(playing.sessionId, { kind: 'restart' })
    await pending
    assert.equal(films.state().countdown, undefined)
    assert.equal(session.snapshot()?.sessionId, playing.sessionId)
    assert.equal(films.state().current?.videoId, playing.target.videoId)
  }
})

test('a later failed save batch reports the confirmed count and can resume by appending without reordering earlier films', async t => {
  const { films, db, backend, confirm } = listening(t, 405)
  await films.start({ source: library })
  confirm()
  const ids = films.queue.saveIds()
  db.exec('DELETE FROM videos WHERE id=10')
  const result = await films.saveSelection({ name: 'Long queue' })
  assert.equal(result.incomplete, true)
  assert.equal(result.added, 200)
  const playlistId = result.playlistId
  const order = async () => (await backend.playlists.get({ playlistId }))!.videos.map(row => row.id)
  assert.deepEqual(await order(), ids.slice(0, 200))
  await films.refresh()
  const resumed = await films.saveSelection({ playlistId, ...result.versions.P })
  assert.equal(resumed.incomplete, undefined)
  assert.equal(resumed.added, 204)
  assert.deepEqual(await order(), ids.filter(id => id !== 10))
})

test('stepping between scheduled films before playback remembers the selection without opening a session', async t => {
  const { films, session, backend, dir } = listening(t)
  const file = path.join(dir, 'queue.json')
  films.connect(new FilmQueueStore(file), backend.identity, 'available')
  for (const videoId of [1, 2, 3]) films.playNext([{ videoId, libraryId: 1 }])
  assert.equal(films.state().current?.videoId, 1)
  await films.step(1)
  assert.equal(session.snapshot(), null)
  films.connect(new FilmQueueStore(file), backend.identity, 'available')
  assert.equal(films.state().current?.videoId, 2)
  await films.step(-1)
  assert.equal(films.state().current?.videoId, 1)
  assert.equal(session.snapshot(), null)
})

test('manual failures keep the previous selection and allow a metadata-only recheck without starting playback', async t => {
  const { films, db, session } = listening(t)
  films.playNext([1, 2].map(videoId => ({ videoId, libraryId: 1 })))
  db.exec('UPDATE video_resources SET is_missing=1')
  await assert.rejects(films.pick(2))
  assert.equal(films.state().current?.videoId, 1)
  assert.equal(films.state().manualFailure?.videoId, 2)
  await assert.rejects(films.pick(1))
  assert.equal(films.state().allUnavailable, true)
  db.exec('UPDATE video_resources SET is_missing=0 WHERE id=2')
  await films.recheck()
  assert.equal(films.state().allUnavailable, false)
  assert.equal(session.snapshot(), null)
  assert.equal(films.state().current?.videoId, 1)
})

test('waiting progress uses the same local file identity as playback, without a granted stream', async t => {
  const { backend } = listening(t)
  const resolver = createPlaybackSourceResolver(backend)
  const target = { libraryId: 1, videoId: 1, resourceId: 1 }
  const source = await resolver.resolve(target)
  assert.equal(await resolver.resumeKey(target), source.resumeKey)
})

test('a disconnected device keeps only its own queue and revocation erases its local selection', t => {
  const { films, dir } = listening(t)
  const filename = path.join(dir, 'offline.json')
  const store = new FilmQueueStore(filename)
  const a = { mode: 'remote', catalogId: 'cat', serverId: 'alpha' } as const
  const b = { ...a, serverId: 'beta' }
  films.connect(store, a, 'available')
  films.playNext([{ videoId: 3, libraryId: 1 }])
  films.connect(store, a, 'disconnected')
  assert.equal(films.state().current?.videoId, 3)
  assert.equal(films.state().offline, true)
  films.connect(store, b, 'available')
  assert.equal(films.state().total, 0)
  films.connect(store, a, 'available')
  assert.equal(films.state().offline, false)
  assert.equal(films.state().current?.videoId, 3)
  films.connect(store, a, 'authInvalid')
  assert.equal(films.state().total, 0)
  films.connect(new FilmQueueStore(filename), a, 'available')
  assert.equal(films.state().total, 0)
})

test('reading unavailable rows marks a fully checked queue without probing the rest or moving playback', async t => {
  const { films, db, session } = listening(t)
  films.playNext([1, 2].map(videoId => ({ videoId, libraryId: 1 })))
  db.exec('UPDATE video_resources SET is_missing=1')
  await films.page({ videoId: 1, waiting: true })
  assert.equal(films.state().allUnavailable, false)
  const next = await films.page({ next: true })
  assert.deepEqual(next.items.map(row => row.videoId), [2])
  assert.equal(films.state().allUnavailable, true)
  db.exec('UPDATE video_resources SET is_missing=0 WHERE id=1')
  await films.page({ videoId: 1, waiting: true })
  assert.equal(films.state().allUnavailable, false)
  assert.equal(films.state().current?.videoId, 1)
  assert.equal(session.snapshot(), null)
})
