import assert from 'node:assert/strict'
import fs from 'node:fs'
import Database from 'better-sqlite3'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { savePlaylistSelection, updatePlaylist } from '../catalog/playlistService'
import { releasedV26Database } from '../testFixtures/releasedV26Database'
import { closeDatabase, initDatabaseAtPath } from './database'
import { addVideoToPlaylist, removeVideoFromPlaylist, getPlaylistDetail, listPlaylists, getPlaylistPage } from './playlistRepo'

function oldCatalog(t: TestContext, sql: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-upgrade-playlists-'))
  t.after(() => {
    closeDatabase()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const filename = path.join(directory, 'library.db')
  const db = releasedV26Database(filename)
  try { db.exec(sql) } finally { db.close() }
  initDatabaseAtPath(filename)
  return filename
}

test('opening a 0.10.2 catalog preserves the system selection under its original ID as an ordinary playlist', t => {
  const filename = oldCatalog(t, `
    INSERT INTO playlists (id,name) VALUES (3,'稍后观看');
    UPDATE playlists SET remove_after_play=1, description='保留', cover_path='covers/list.jpg',
      generation=3, revision=7 WHERE system_kind='watch_later';
    INSERT INTO playlist_links(playlist_id,label,url,normalized_url) VALUES (2,'资料','https://example.org/','https://example.org/');
    INSERT INTO videos(id,code) VALUES (1,'FIRST'),(2,'SECOND'),(3,'THIRD'),(4,'LAST');
    INSERT INTO playlist_video(playlist_id,video_id,position,added_at) VALUES
      (2,4,0,'2026-12-11'),(2,3,4,'2026-12-10'),(2,2,4,'2026-12-10'),(2,1,2,'2026-12-10'),(3,4,0,'2026-09-01');
  `)
  const list = getPlaylistDetail(2)!
  assert.equal(list.system_kind, null)
  assert.equal(list.name, '稍后观看')
  assert.equal(list.description, '保留')
  assert.equal(list.cover_path, 'covers/list.jpg')
  assert.equal(list.links[0].label, '资料')
  assert.deepEqual([list.generation, list.revision], [3, 7])
  assert.equal('remove_after_play' in list, false)
  assert.deepEqual(list.videos.map(video => video.id), [1, 2, 3, 4])
  assert.deepEqual(getPlaylistPage(2, { offset: 1, limit: 2 })!.videos.map(video => video.id), [2, 3])
  assert.deepEqual(getPlaylistDetail(3)!.videos.map(video => video.id), [4])
  assert.deepEqual(listPlaylists().filter(row => row.system_kind).map(row => row.name), ['收藏'])
  closeDatabase()
  initDatabaseAtPath(filename)
  assert.deepEqual(getPlaylistDetail(2), list)
})

test('an empty legacy system list survives only when it has custom metadata, independent of the old playback switch', t => {
  oldCatalog(t, "UPDATE playlists SET remove_after_play=1 WHERE system_kind='watch_later'")
  assert.deepEqual(listPlaylists().map(list => list.name), ['收藏'])
  for (const update of [
    "UPDATE playlists SET description='说明' WHERE id=2",
    "UPDATE playlists SET cover_path='covers/2.jpg' WHERE id=2",
    "INSERT INTO playlist_links(playlist_id,label,url,normalized_url) VALUES (2,'网站','https://example.org/','https://example.org/')"
  ]) {
    closeDatabase()
    oldCatalog(t, update)
    const list = getPlaylistDetail(2)!
    assert.equal(list.system_kind, null)
    assert.equal(list.default_sort, 'manual')
    assert.equal(list.videos.length, 0)
    assert.ok(list.description || list.cover_path || list.links.length)
  }
})

test('saving films creates an ordinary manual playlist and appends new members in request order', t => {
  oldCatalog(t, "INSERT INTO videos(id,code,cover_path) VALUES (1,'A','a.jpg'),(2,'B','b.jpg'),(3,'C','c.jpg'),(4,'D','d.jpg')")
  const created = savePlaylistSelection({ name: ' 周末 ', videoIds: [3, 1, 3] }, {})
  assert.equal(created.added, 2)
  const first = getPlaylistPage(created.playlistId)!
  assert.equal(first.name, '周末')
  assert.equal(first.default_sort, 'manual')
  assert.equal(first.system_kind, null)
  assert.equal(first.preview_cover_path, 'c.jpg')
  assert.deepEqual(first.videos.map(row => row.id), [3, 1])
  const appended = savePlaylistSelection({ playlistId: first.id, videoIds: [4, 3, 2] }, created.versions)
  assert.equal(appended.added, 2)
  assert.deepEqual(getPlaylistDetail(first.id)!.videos.map(row => row.id), [3, 1, 4, 2])
  assert.equal(savePlaylistSelection({ playlistId: first.id, videoIds: [2, 3] }, appended.versions).added, 0)
  assert.deepEqual(getPlaylistDetail(first.id)!.videos.map(row => row.id), [3, 1, 4, 2])
})

test('a stale append cannot overwrite another selection or append to favorites, and missing films roll back the save', t => {
  oldCatalog(t, "INSERT INTO videos(id,code) VALUES (1,'A'),(2,'B'),(3,'C')")
  const created = savePlaylistSelection({ name: '清单', videoIds: [1] }, {})
  const playlistId = created.playlistId
  savePlaylistSelection({ playlistId, videoIds: [2] }, created.versions)
  assert.throws(() => savePlaylistSelection({ playlistId, videoIds: [3] }, created.versions), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(getPlaylistDetail(playlistId)!.videos.map(row => row.id), [1, 2])
  assert.throws(() => savePlaylistSelection({ playlistId: 1, videoIds: [3] }, { P: { generation: 1, revision: 1 } }))
  assert.throws(() => savePlaylistSelection({ name: '不完整', videoIds: [3, 404] }, {}))
  assert.equal(listPlaylists().length, 2)
})

test('ordinary membership edits invalidate a pending save without changing an existing list’s default sort', t => {
  oldCatalog(t, "INSERT INTO videos(id,code) VALUES(1,'A'),(2,'B'),(3,'C'); INSERT INTO playlists(id,name) VALUES (4,'原清单')")
  const append = { playlistId: 4, videoIds: [1] }
  const saved = savePlaylistSelection(append, { P: { generation: 1, revision: 1 } })
  addVideoToPlaylist({ playlistId: 4, videoId: 2 })
  assert.throws(() => savePlaylistSelection(append, saved.versions), { code: 'VERSION_CONFLICT' })
  const latest = getPlaylistDetail(4)!
  assert.equal(latest.default_sort, 'added_at')
  assert.deepEqual(latest.videos.map(video => video.id), [2, 1])
  assert.deepEqual(getPlaylistDetail(4, { sortBy: 'manual' })!.videos.map(video => video.id), [1, 2])
  removeVideoFromPlaylist({ playlistId: 4, videoId: 2 })
  assert.notEqual(getPlaylistDetail(4)!.revision, latest.revision)
})

test('an incomplete development schema cannot silently open with the retired playlist shape', t => {
  const file = oldCatalog(t, '')
  closeDatabase()
  const db = new Database(file)
  try { db.exec('ALTER TABLE playlists DROP COLUMN default_sort') } finally { db.close() }
  assert.throws(() => initDatabaseAtPath(file), /incomplete schema 27/)
})

test('editing playlist metadata invalidates an outstanding save to that playlist', t => {
  oldCatalog(t, "INSERT INTO videos(id,code) VALUES(1,'A'),(2,'B')")
  const created = savePlaylistSelection({ name: '旧清单', videoIds: [1] }, {})
  updatePlaylist(created.playlistId, { name: '新清单' })
  assert.throws(() => savePlaylistSelection({ playlistId: created.playlistId, videoIds: [2] }, created.versions),
    { code: 'VERSION_CONFLICT' })
  assert.deepEqual(getPlaylistDetail(created.playlistId)?.videos.map(video => video.id), [1])
})
