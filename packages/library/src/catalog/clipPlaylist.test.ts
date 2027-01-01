import { releasedV26Database } from '../testFixtures/releasedV26Database'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it } from 'node:test'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { videoNoteService as notes } from './videoNoteService'

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-clips-'))
  initDatabaseAtPath(path.join(root, 'catalog.db'))
})

afterEach(() => {
  closeDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

it('reopens a named manual clip playlist after restarting the catalog', () => {
  const saved = notes.changePlaylist({ action: 'create', name: '转场', description: '光影与列车' })
  closeDatabase()
  initDatabaseAtPath(path.join(root, 'catalog.db'))
  const [first] = notes.playlists()
  assert.deepEqual([first.id, first.name, first.description, first.revision], [saved.id, '转场', '光影与列车', 1])
})

function film(code = 'TEST-1') {
  const { videoId, fileId } = insertTestVideoWithFile(getDb(), { code, filePath: path.join(root, code + '.mp4') })
  return { videoId, resourceId: fileId, startMs: 135000, endMs: 147000 }
}

it('keeps the first position of each note even for identical intervals across pages', () => {
  const train = film()
  const shot = notes.create({ ...train, title: '构图' })
  const music = notes.create({ ...train, title: '配乐' })
  const last = notes.create(film('TEST-2'))
  const list = notes.changePlaylist({ action: 'create', name: '转场' })
  const added = notes.changePlaylist({ action: 'add', playlist: list, ids: [music.id, shot.id, music.id] })
  notes.changePlaylist({ action: 'add', playlist: added, ids: [last.id, music.id] })
  const page = notes.list({ playlistId: list.id, offset: 1, limit: 2 })
  assert.deepEqual([page.total, page.items.map(item => item.id)], [3, [shot.id, last.id]])
})

it('rejects an entire addition containing a point until its end is set', () => {
  const disc = film()
  const point = notes.create({ ...disc, endMs: undefined })
  const range = notes.create(disc)
  const playlist = notes.changePlaylist({ action: 'create', name: '列车' })
  assert.throws(() => notes.changePlaylist({ action: 'add', playlist, ids: [range.id, point.id] }), { code: 'INVALID_INPUT', message: /时间段/ })
  assert.equal(notes.list({ playlistId: playlist.id }).total, 0)
})
it('acknowledges simultaneous duplicate adds but rolls back any new member from a stale editor', () => {
  const disc = film()
  const a = notes.create(disc)
  const b = notes.create(disc)
  const playlist = notes.changePlaylist({ action: 'create', name: '转场' })
  const first = notes.changePlaylist({ action: 'add', playlist, ids: [a.id] })
  assert.deepEqual(notes.changePlaylist({ action: 'add', playlist, ids: [a.id] }), first)
  assert.throws(() => notes.changePlaylist({ action: 'add', playlist, ids: [a.id, b.id] }), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(notes.list({ playlistId: playlist.id }).items.map(n => n.id), [a.id])
})

it('reserves a trashed clip’s position, restores its live duration and drops it only on purge', () => {
  const disc = film()
  const a = notes.create(disc)
  const b = notes.create(disc)
  const list = notes.changePlaylist({ action: 'create', name: '列车' })
  notes.changePlaylist({ action: 'add', playlist: list, ids: [b.id, a.id] })
  const deleted = notes.trash(b)
  const rows = () => notes.list({ playlistId: list.id }).items
  assert.deepEqual(rows().map(n => [n.id, !!n.deletedAt]), [[b.id, true], [a.id, false]])
  function stats() {
    const [entry] = notes.playlists()
    return [entry.total, entry.durationMs, entry.unavailable]
  }
  assert.deepEqual(stats(), [2, 12000, 1])
  const restored = notes.restore(deleted)
  const shorter = notes.update({ id: b.id, revision: restored.revision, patch: { startMs: 139000 } })
  assert.deepEqual(stats(), [2, 20000, 0])
  assert.equal(rows()[0].startMs, 139000)
  notes.purge(notes.trash(shorter))
  assert.deepEqual(stats(), [1, 12000, 0])
})

it('upgrades the released schema 26 directly to 27 with playable clips and pending image work intact', () => {
  closeDatabase()
  const filename = path.join(root, 'released.db')
  const previous = releasedV26Database(filename)
  let disc: ReturnType<typeof insertTestVideoWithFile>
  try {
    disc = insertTestVideoWithFile(previous, { code: 'V26', filePath: path.join(root, 'old.mp4') })
    previous.exec(`INSERT INTO tags(name) VALUES ('转场');
      INSERT INTO catalog_image_uploads(upload_id,purpose,content_type,writer_epoch,catalog_id,status,created_at,expires_at,updated_at)
        VALUES ('eda351df-3d45-44ad-a181-93df0f643820','videoCover','image/jpeg',1,'bd442c3f-2640-4d9b-84e5-e18d0c8f4a3e',
          'ready','2026-12-30','2030-01-01','2026-12-30');
      INSERT INTO catalog_image_file_jobs(job_id,kind,upload_id,rel_path,status,created_at,updated_at)
        SELECT '41064e79-ff1f-45c1-826a-30a099e8be69','uploadWrite',upload_id,'pending/img.jpg','pending',created_at,updated_at
        FROM catalog_image_uploads;`)
    assert.throws(() => previous.exec("UPDATE catalog_image_uploads SET purpose='noteScreenshot'"), /CHECK constraint/)
  } finally { previous.close() }
  const db = initDatabaseAtPath(filename)
  assert.equal(db.pragma('user_version', { simple: true }), 27)
  assert.deepEqual(db.prepare(`SELECT purpose, j.status FROM catalog_image_uploads JOIN catalog_image_file_jobs j USING(upload_id)`).get(),
    { purpose: 'videoCover', status: 'pending' })
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  const target = { videoId: disc.videoId, resourceId: disc.fileId }
  assert.ok(notes.source(target)?.key)
  const { id, revision } = notes.create({ ...target, startMs: 135000, endMs: 147000, title: '列车', tags: ['转场'] })
  notes.update({ id, revision, patch: { favorite: true } })
  const playlist = notes.changePlaylist({ action: 'create', name: '转场', ids: [id] })
  notes.changePlaylist({ action: 'delete', playlist })
  closeDatabase()
  initDatabaseAtPath(filename)
  assert.deepEqual(notes.playlists(), [])
  const item = notes.get(id)!
  assert.deepEqual([item.startMs, item.endMs, item.favorite, item.tags, item.revision], [135000, 147000, true, ['转场'], 2])
  assert.equal(notes.list({ section: 'trash' }).total, 0)
})

it('re-evaluates a saved range filter in its saved order and intersects temporary filters on every page', () => {
  const disc = film()
  notes.create({ ...disc, endMs: undefined, tags: ['转场'] })
  notes.create({ ...disc, title: '其他', tags: ['构图'] })
  const a = notes.create({ ...disc, title: '晨光', tags: ['转场'] })
  const list = notes.changePlaylist({ action: 'create', name: '光影', rule: { tags: ['转场'], sort: 'duration' } })
  const b = notes.create({ ...disc, title: '晨光', tags: ['转场'], startMs: 100000 })
  notes.create({ ...disc, tags: ['转场'], startMs: 130000 })
  const matches = notes.list({ playlistId: list.id, search: '晨光', limit: 1 })
  assert.deepEqual([matches.total, matches.items[0].id], [2, b.id])
  assert.equal(notes.list({ playlistId: list.id, offset: 2 }).items[0].id, a.id)
  assert.equal(notes.playlists()[0].durationMs, 76000)
  assert.throws(() => notes.changePlaylist({ action: 'add', playlist: list, ids: [a.id] }), { code: 'INVALID_INPUT' })
})

it('follows a renamed tag but flags a deleted criterion even if a new tag uses the old name', () => {
  const disc = film()
  const tagged = notes.create({ ...disc, tags: ['夜景'] })
  const list = notes.changePlaylist({ action: 'create', name: '夜景', rule: { tags: ['夜景'] } })
  getDb().exec("UPDATE tags SET name='夜色' WHERE name='夜景'")
  assert.deepEqual(notes.playlists()[0].rule?.tags, ['夜色'])
  assert.equal(notes.list({ playlistId: list.id }).items[0].id, tagged.id)
  notes.update({ id: tagged.id, revision: 1, patch: { tags: [] } })
  notes.create({ ...disc, tags: ['夜景', '夜色'] })
  const [invalid] = notes.playlists()
  assert.deepEqual([invalid.invalidRule, invalid.total], [true, 0])
  assert.equal(notes.list({ playlistId: list.id }).total, 0)
})

it('flags a deleted library in a multi-library filter instead of returning partial matches', () => {
  const db = getDb()
  db.exec("INSERT INTO media_libraries(id, name, position) VALUES (2, '乙', 1)")
  notes.create(film())
  const rule = { libraryIds: [1, 2] }
  notes.changePlaylist({ action: 'create', name: '两地', rule })
  assert.equal(notes.playlists()[0].total, 1)
  db.exec('DELETE FROM media_libraries WHERE id = 2')
  const [entry] = notes.playlists()
  assert.deepEqual([entry.invalidRule, entry.total, entry.rule], [true, 0, rule])
})

it('saves a new interval into multiple lists as one edit, with no orphan note on conflict', () => {
  const disc = film()
  const first = notes.changePlaylist({ action: 'create', name: '转场' })
  const second = notes.changePlaylist({ action: 'create', name: '列车' })
  const changed = notes.changePlaylist({ action: 'add', playlist: second, ids: [notes.create(disc).id] })
  assert.throws(() => notes.create({ ...disc, body: '进站', playlists: [first, second] }), { code: 'VERSION_CONFLICT' })
  assert.equal(notes.list({}).total, 1)
  assert.equal(notes.list({ playlistId: first.id }).total, 0)
  const saved = notes.create({ ...disc, body: '进站', playlists: [first, changed] })
  for (const { id } of [first, second]) assert.equal(notes.list({ playlistId: id }).items.at(-1)?.id, saved.id)
})

it('saves a queue atomically and accepts only a full permutation when persisting a temporary order', () => {
  const disc = film()
  const ids = ['明', '暗', '静'].map(title => notes.create({ ...disc, title }).id)
  const [a, b, c] = ids
  const playlist = notes.changePlaylist({ action: 'create', name: '回顾', ids: [a, b, a, c] })
  const order = () => notes.list({ playlistId: playlist.id }).items.map(note => note.id)
  assert.deepEqual(order(), ids)
  for (const partial of [[b, c], [a, b, b], [b, a, notes.create(disc).id]]) {
    assert.throws(() => notes.changePlaylist({ action: 'reorder', playlist, ids: partial }), { code: 'INVALID_INPUT' })
  }
  const next = notes.changePlaylist({ action: 'reorder', playlist, ids: [c, a, b] })
  assert.throws(() => notes.changePlaylist({ action: 'reorder', playlist, ids }), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(order(), [c, a, b])
  notes.changePlaylist({ action: 'remove', playlist: next, ids: [b, c] })
  assert.deepEqual(order(), [a])
  assert.equal(notes.get(c)?.title, '静')
})

it('moves only new entries by default and can also remove existing entries from the source on request', () => {
  const disc = film()
  const [a, b, c] = [1, 2, 3].map(startMs => notes.create({ ...disc, startMs }).id)
  const source = notes.changePlaylist({ action: 'create', name: '草选', ids: [a, b, c] })
  const target = notes.changePlaylist({ action: 'create', name: '精选', ids: [c, a] })
  const selected = [a, b]
  const existing = notes.playlists({ ids: selected }).find(row => row.id === target.id)!
  assert.deepEqual(existing.included, [a])
  const next = notes.changePlaylist({ action: 'move', playlist: source, target, ids: selected })
  const order = (playlistId: string) => notes.list({ playlistId }).items.map(note => note.id)
  assert.deepEqual(order(source.id), [a, c])
  assert.deepEqual(order(target.id), [c, a, b])
  assert.throws(() => notes.changePlaylist({ action: 'move', playlist: next, target, ids: [a], removeExisting: true }),
    { code: 'VERSION_CONFLICT' })
  const latest = notes.playlists().find(row => row.id === target.id)!
  notes.changePlaylist({ action: 'move', playlist: next, target: { id: latest.id, revision: latest.revision },
    ids: [a], removeExisting: true })
  assert.deepEqual(order(source.id), [c])
  assert.deepEqual(order(target.id), [c, a, b])
})

it('edits and duplicates a smart rule with a duration filter without overwriting another editor', () => {
  const disc = film()
  const first = notes.create(disc)
  const second = notes.create({ ...disc, startMs: 146000 })
  const playlist = notes.changePlaylist({ action: 'create', name: '镜头', rule: {} })
  const rule = { minDurationMs: 500, maxDurationMs: 1500, sort: 'position' as const }
  const saved = notes.changePlaylist({ action: 'edit', playlist, name: '快切', description: '一秒左右', rule })
  assert.throws(() => notes.changePlaylist({ action: 'edit', playlist, name: '误改', rule: {} }), { code: 'VERSION_CONFLICT' })
  const copy = notes.changePlaylist({ action: 'copy', playlist: saved, name: '再次筛选' })
  const selected = () => notes.list({ playlistId: copy.id }).items.map(item => item.id)
  assert.deepEqual(selected(), [second.id])
  assert.equal(notes.playlists().find(item => item.id === playlist.id)?.name, '快切')
  notes.update({ id: first.id, revision: 1, patch: { startMs: 146500 } })
  assert.deepEqual(selected(), [second.id, first.id])
  assert.deepEqual(notes.list({ ...rule, kind: 'range' }).items.map(item => item.id), [second.id, first.id])
})

it('takes a complete filtered queue across the 200 boundary and leaves it fixed when the list changes', () => {
  const disc = film()
  const ids = Array.from({ length: 202 }, (_, index) => notes.create({
    ...disc, title: index === 101 ? '旁白' : '转场 ' + index, startMs: index * 10, endMs: index * 10 + 9
  }).id)
  const playlist = notes.changePlaylist({ action: 'create', name: '全部', ids: [...ids].reverse() })
  const queue = notes.queue({ playlistId: playlist.id, search: '转场' })
  notes.changePlaylist({ action: 'remove', playlist, ids: [ids[0], ids[201]] })
  assert.equal(queue.length, 201)
  assert.deepEqual(queue.map(row => row.id), [...ids].reverse().filter(id => id !== ids[101]))
  assert.deepEqual([queue[0].title, queue[0].resourceId, queue[0].startMs, queue[0].endMs],
    ['转场 201', disc.resourceId, 2010, 2019])
  assert.equal(notes.queue({ playlistId: playlist.id }).length, 200)
})

it('applies all the picker changes together, including explicit removals', () => {
  const { id } = notes.create(film())
  const first = notes.changePlaylist({ action: 'create', name: '旧清单', ids: [id] })
  const next = notes.changePlaylist({ action: 'create', name: '下一份' })
  const both = [{ playlist: first, remove: true }, { playlist: next }]
  const edit = notes.changePlaylist({ action: 'edit', playlist: next, name: '改名' })
  assert.throws(() => notes.changePlaylist({ action: 'collect', ids: [id], changes: both }), { code: 'VERSION_CONFLICT' })
  assert.equal(notes.list({ playlistId: first.id }).total, 1)
  notes.changePlaylist({ action: 'collect', ids: [id], changes: [both[0], { playlist: edit }] })
  assert.equal(notes.list({ playlistId: first.id }).total, 0)
  assert.deepEqual(notes.playlists({ ids: [id] }).find(item => item.id === next.id)?.included, [id])
})

it('adds the point being extended only if the range and the destination commit together', () => {
  const point = notes.create({ ...film(), endMs: undefined })
  const list = notes.changePlaylist({ action: 'create', name: '初版' })
  const edited = notes.changePlaylist({ action: 'edit', playlist: list, name: '新版' })
  const ref = { id: point.id, revision: point.revision }
  assert.throws(() => notes.update({ ...ref, patch: { endMs: 140000, playlists: [list] } }), { code: 'VERSION_CONFLICT' })
  assert.equal(notes.get(point.id)?.endMs, null)
  const range = notes.update({ ...ref, patch: { endMs: 140000, playlists: [edited] } })
  assert.equal(notes.queue({ playlistId: list.id })[0].endMs, range.endMs)
})

it('keeps a fixed time target after moving and deleting the copied note, but never follows a replaced source', () => {
  const { videoId, resourceId, ...range } = film()
  const input = { videoId, resourceId }
  const ref = notes.create({ ...input, ...range })
  const source = notes.source(input)!
  assert.equal(source.code, 'TEST-1')
  assert.match(source.key, /^[a-f0-9]{32}$/)
  assert.equal(JSON.stringify(source).includes(root), false)
  const moved = notes.update({ id: ref.id, revision: ref.revision, patch: { startMs: 136000 } })
  notes.trash(moved)
  const fixed = { ...input, key: source.key }
  assert.equal(notes.source(fixed)?.resourceId, resourceId)
  assert.equal(notes.source({ ...fixed, key: '0'.repeat(32) }), null)
  getDb().prepare('UPDATE video_resources SET size_bytes = 123 WHERE id = ?').run(resourceId)
  assert.equal(notes.source(fixed), null)
  assert.notEqual(notes.source(input)?.key, source.key)
})

it('selects the first playable range for automatic artwork when notes have no display image', () => {
  const start = notes.create(film())
  const other = notes.create(film('TEST-2'))
  notes.changePlaylist({ action: 'create', name: '封面', ids: [start.id, other.id] })
  assert.equal(notes.playlists()[0].coverFrame?.id, start.id)
  notes.trash(start)
  const { id, revision, generation } = notes.get(other.id)!
  assert.deepEqual(notes.playlists()[0].coverFrame, { id, revision, generation })
})

it('warns about distinct notes sharing a range in a picker without treating them as duplicate members', () => {
  const train = film()
  const a = notes.create(train)
  const b = notes.create(train)
  const other = notes.create(film('TEST-2'))
  const playlist = notes.changePlaylist({ action: 'create', name: '车次', ids: [a.id] })
  const match = (ids: string[]) => notes.playlists({ ids })[0].sameRange
  assert.equal(match([a.id, other.id]), false)
  assert.equal(match([b.id]), true)
  const range = { resourceId: train.resourceId, startMs: train.startMs, endMs: train.endMs }
  assert.equal(notes.playlists({ range })[0].sameRange, true)
  notes.changePlaylist({ action: 'remove', playlist, ids: [a.id] })
  assert.equal(match([b.id]), false)
  assert.equal(match([a.id, b.id]), true)
})

it('keeps the original range in trash and offers the cumulative offset when it is restored', () => {
  const train = film()
  const a = notes.create(train)
  const past = notes.trash(notes.create({ ...train, body: '02:19 保持原样' }))
  for (const offsetMs of [31000, -1000]) {
    const query = { resourceId: train.resourceId, offsetMs }
    const { items, token } = notes.previewShift(query)
    assert.deepEqual(items.map(row => row.id), [a.id])
    notes.shift({ ...query, token })
  }
  const trashed = notes.get(past.id)!
  const restored = notes.restore(trashed)
  assert.deepEqual([restored.startMs, restored.endMs, restored.status, restored.reviewOffsetMs, restored.body],
    [135000, 147000, 'review', 30000, '02:19 保持原样'])
  const fixed = notes.update({ id: restored.id, revision: restored.revision, patch: { startMs: 165000, endMs: 177000 } })
  assert.equal(fixed.status, 'available')
  assert.ok(fixed.reviewOffsetMs == null)
})

it('tracks the time basis for unfinished clips without invalidating fixed references', () => {
  const train = film()
  notes.create(train)
  const { videoId, resourceId } = train
  const before = notes.source({ videoId, resourceId })!
  const query = { resourceId, offsetMs: 30000 }
  notes.shift({ ...query, token: notes.previewShift(query).token })
  const current = notes.source({ videoId, resourceId, key: before.key })!
  assert.equal(current.offsetMs - before.offsetMs, 30000)
  assert.equal(current.key, before.key)
})

it('collects broken ranges and manual tombstones in one attention view without ordinary points', () => {
  const disc = film()
  const broken = notes.create(disc)
  notes.create({ ...disc, endMs: undefined })
  const lost = notes.create(film('TEST-2'))
  const missing = notes.create(film('TEST-3'))
  const deleted = notes.create(disc)
  const review = notes.create(film('TEST-4'))
  notes.trash(notes.create(disc))
  for (const name of ['拾遗', '备选']) {
    notes.changePlaylist({ action: 'create', name, ids: [broken.id, deleted.id, lost.id, review.id] })
  }
  notes.update({ id: broken.id, revision: 1, patch: { endMs: null } })
  notes.trash(deleted)
  getDb().prepare('UPDATE video_resources SET is_missing = 1 WHERE id = ?').run(missing.resourceId)
  getDb().prepare('UPDATE video_resources SET duration_seconds = 44 WHERE id = ?').run(review.resourceId)
  getDb().prepare('DELETE FROM video_resources WHERE id = ?').run(lost.resourceId)
  const page = notes.list({ section: 'attention' })
  assert.deepEqual(page.items.map(item => item.id).sort(), [broken, lost, missing, deleted, review].map(item => item.id).sort())
})

it('batch relinks only detached clips from one original resource and checks all versions atomically', () => {
  const disc = film()
  const other = film('OTHER')
  const target = film('NEW')
  const a = notes.create(disc)
  const b = notes.create({ ...disc, startMs: 22, endMs: undefined })
  const c = notes.create(other)
  getDb().prepare('DELETE FROM video_resources WHERE id IN (?, ?)').run(disc.resourceId, other.resourceId)
  const refs = [a, b, c].map(row => {
    const { id, generation, revision } = notes.get(row.id)!
    return { id, generation, revision }
  })
  const relink = (selected: typeof refs) => notes.bulk({ action: 'relink', notes: selected,
    videoId: target.videoId, resourceId: target.resourceId })
  assert.throws(() => relink(refs), { code: 'INVALID_INPUT' })
  assert.throws(() => relink([refs[0], { ...refs[1], revision: 1 }]), { code: 'VERSION_CONFLICT' })
  assert.equal(notes.get(a.id)!.status, 'detached')
  assert.deepEqual(relink(refs.slice(0, 2)), { changed: 2, skipped: 0 })
  assert.deepEqual(notes.list({ resourceId: target.resourceId, sort: 'position' }).items.map(row =>
    [row.id, row.startMs, row.endMs, row.status]), [[b.id, 22, null, 'available'], [a.id, 135000, 147000, 'available']])
  assert.equal(notes.get(c.id)!.status, 'detached')
})
