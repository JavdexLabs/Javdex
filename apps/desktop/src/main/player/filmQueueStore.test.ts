import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { test, type TestContext } from 'node:test'
import { FilmQueueStore } from './filmQueueStore'

const remote = { mode: 'remote', serverId: 'server-A', catalogId: 'same-numbers' } as const
const local = { mode: 'local', catalogId: 'same-numbers' } as const
const source = { kind: 'playlist', playlistId: 7, sortBy: 'manual' } as const
const entries = [{ videoId: 5, libraryId: 1 }, { videoId: 4, libraryId: 2, resourceId: 21 }, { videoId: 7, libraryId: 1 }]

function file(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-film-device-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'film-queues.json')
}

test('reopening keeps both orders, versions, cursor and source on this device only, with one device-wide mode', t => {
  const filename = file(t)
  const storage = new FilmQueueStore(filename)
  const films = storage.get(remote)
  films.replace(entries, 4, source)
  films.setShuffle(true)
  films.setRepeat('all')
  films.select(films.entries[1].videoId)
  storage.save(remote)
  const restarted = new FilmQueueStore(filename)
  const restored = restarted.get(remote)
  assert.deepEqual(restored.entries, films.entries)
  assert.deepEqual(restored.saveIds(), [5, 4, 7])
  assert.deepEqual(restored.current, films.current)
  assert.deepEqual(restored.source, source)
  assert.equal(restored.index, 1)
  assert.equal(restarted.get(local).entries.length, 0)
  assert.equal(restarted.get(local).repeat, 'all')
  assert.equal(restarted.get(local).shuffle, true)
  assert.equal(restarted.get({ ...remote, serverId: 'server-B' }).entries.length, 0)
  assert.equal(new FilmQueueStore(file(t)).get(remote).entries.length, 0)
})

test('disabling memory clears every saved queue at once, keeps running queues and ignores later writes', t => {
  const filename = file(t)
  const storage = new FilmQueueStore(filename)
  for (const identity of [remote, local]) {
    storage.get(identity).replace(entries, 4, source)
    storage.save(identity)
  }
  storage.remember(false)
  assert.equal(storage.get(remote).current?.videoId, 4)
  storage.get(local).setRepeat('one')
  storage.save(local)
  const fresh = new FilmQueueStore(filename)
  assert.equal(fresh.get(remote).entries.length, 0)
  assert.equal(fresh.get(local).entries.length, 0)
  assert.equal(fresh.get(local).repeat, 'one')
  storage.remember(true)
  storage.save(remote)
  storage.forget(remote)
  storage.save(remote)
  assert.equal(storage.get(remote).entries.length, 0)
  assert.equal(new FilmQueueStore(filename).get(remote).entries.length, 0)
  assert.equal(storage.get(local).entries.length, 3)
})

test('device files contain only validated identifiers and restorable source rules and tolerate damaged files', t => {
  const filename = file(t)
  const storage = new FilmQueueStore(filename)
  const dirty = { ...entries[0], locator: '/private/movie.mp4', cover_path: 'private.jpg', token: 'secret' }
  const films = storage.get(remote)
  films.replace([dirty], 5, { kind: 'catalog', scope: { kind: 'library', libraryId: 1 }, query: { search: 'private' } })
  storage.save(remote)
  const contents = fs.readFileSync(filename, 'utf8')
  assert.doesNotMatch(contents, /private|locator|cover_path|token|secret|same-numbers|server-A/)
  if (process.platform !== 'win32') assert.equal(fs.statSync(filename).mode & 0o777, 0o600)
  const reopened = new FilmQueueStore(filename).get(remote)
  assert.deepEqual(reopened.entries, [entries[0]])
  assert.equal(reopened.source, undefined)
  for (const invalid of ['{', '{"catalogs":[]}']) {
    fs.writeFileSync(filename, invalid)
    assert.equal(new FilmQueueStore(filename).get(remote).entries.length, 0)
  }
})

test('turning memory on again keeps the current in-memory selections even when playback stays idle', t => {
  const filename = file(t)
  const store = new FilmQueueStore(filename)
  store.remember(false)
  store.get(local).replace(entries, 4, source)
  store.save(local)
  assert.equal(new FilmQueueStore(filename).get(local).entries.length, 0)
  store.remember(true)
  assert.deepEqual(new FilmQueueStore(filename).get(local).entries, entries)
})
