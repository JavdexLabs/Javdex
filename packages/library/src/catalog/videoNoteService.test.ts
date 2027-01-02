import { applyScrapeResult } from './videoScrapeApplyService'
import { videoMaintenanceService } from './videoMaintenanceService'
import { createVideoLifecycleRepo } from '@library/db/videoLifecycleRepo'
import { randomUUID } from 'node:crypto'
import { deleteResourceLessVideos } from './resourceLessVideoCleanupService'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it } from 'node:test'
import { releasedV26Database } from '../testFixtures/releasedV26Database'
import { closeDatabase, getDb, initDatabaseAtPath } from '@library/db/database'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { addManualVideoTag, mergeVideoIntoExistingCode, mergeVideoRecords, removeManualVideoTag, removeVideoResourceRecord, splitVideoResourceRecord } from '@library/db/videoRepo'
import { pruneUnusedTags } from '@library/db/tagRepo'
import { tagQueryService } from './tagQueryService'
import { videoNoteService as notes } from './videoNoteService'

let root: string
let videoId: number
let resourceId: number

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-notes-'))
  const db = initDatabaseAtPath(path.join(root, 'catalog.db'))
  const film = insertTestVideoWithFile(db, { code: 'TEST-001', title: '夜车', filePath: path.join(root, 'CD2.mp4') })
  videoId = film.videoId
  resourceId = film.fileId
})

afterEach(() => {
  closeDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

it('can reopen a film note by its permanent identity after restarting the catalog', () => {
  const saved = notes.create({ videoId, title: '观后感', body: '**夜景**\n第二次看' })
  closeDatabase()
  initDatabaseAtPath(path.join(root, 'catalog.db'))
  const found = notes.get(saved.id)
  assert.deepEqual([found?.videoId, found?.title, found?.body], [videoId, '观后感', '**夜景**\n第二次看'])
})

it('can write a note for an existing film after upgrading a released schema 26 catalog', () => {
  closeDatabase()
  const file = path.join(root, 'released.db')
  const previous = releasedV26Database(file)
  try {
    previous.exec("INSERT INTO videos(id, code) VALUES (42, 'OLDER-042')")
  } finally {
    previous.close()
  }
  initDatabaseAtPath(file)
  const note = notes.create({ videoId: 42, body: '旧片新记' })
  assert.equal(notes.get(note.id)?.videoId, 42)
})

it('keeps a custom clip frame separate from attachments across restarts and time shifts', () => {
  const clip = notes.create({ videoId, resourceId, startMs: 2000, endMs: 4100, body: '保留备注', tags: ['窗外'] })
  const changed = notes.update({ id: clip.id, revision: clip.revision, patch: { coverMs: 3600 } })
  closeDatabase()
  initDatabaseAtPath(path.join(root, 'catalog.db'))
  assert.deepEqual(notes.get(clip.id), changed)
  assert.equal(changed.coverMs, 3600)
  assert.equal(changed.screenshots, undefined)
  assert.equal(notes.list({ hasScreenshots: true }).total, 0)
  const query = { resourceId, offsetMs: 700 }
  notes.shift({ ...query, token: notes.previewShift(query).token })
  const shifted = notes.get(clip.id)!
  assert.equal(shifted.coverMs, 4300)
  assert.equal(notes.update({ id: clip.id, revision: shifted.revision, patch: { endMs: 4000 } }).coverMs, null)
})

it('only accepts a cover frame inside a clip, with an exclusive end', () => {
  const input = { videoId, resourceId, startMs: 2000 }
  assert.throws(() => notes.create({ ...input, coverMs: 2000 }), { code: 'INVALID_INPUT' })
  assert.throws(() => notes.create({ ...input, endMs: 3000, coverMs: 3000 }), { code: 'INVALID_INPUT' })
  const saved = notes.create({ ...input, endMs: 3000, coverMs: 2100 })
  const ref = { id: saved.id, revision: saved.revision }
  assert.throws(() => notes.update({ ...ref, patch: { coverMs: 1999 } }), { code: 'INVALID_INPUT' })
  assert.equal(notes.update({ ...ref, patch: { coverMs: null } }).coverMs, null)
})

it('keeps overlapping markers on the same disc independent, including a point at zero', () => {
  const point = notes.create({ videoId, resourceId, startMs: 0 })
  const range = notes.create({ videoId, resourceId, startMs: 0, endMs: 12345 })
  const overlap = notes.create({ videoId, resourceId, startMs: 0, endMs: 12345 })
  const list = notes.list({ videoId, resourceId })
  assert.equal(new Set(list.items.map(note => note.id)).size, 3)
  assert.deepEqual([point, range, overlap].map(({ id }) => {
    const saved = notes.get(id)!
    return [saved.resourceId, saved.startMs, saved.endMs]
  }), [[resourceId, 0, null], [resourceId, 0, 12345], [resourceId, 0, 12345]])
})

it('rejects empty film notes and malformed time ranges without leaving partial records', () => {
  for (const input of [
    { title: '　', body: ' ' }, { startMs: 0 }, { resourceId }, { resourceId, endMs: 100 },
    { resourceId, startMs: -1 }, { resourceId, startMs: 0.5 }, { resourceId, startMs: 50, endMs: 50 },
    { resourceId, startMs: 50, endMs: 10 }, { body: '合法文字', endMs: 10 }
  ]) {
    assert.throws(() => notes.create({ videoId, ...input }), { code: 'INVALID_INPUT' })
  }
  assert.equal(notes.list({ videoId }).total, 0)
})

it('requires the original film and its own disc, and checks known duration before saving', () => {
  const db = getDb()
  const other = insertTestVideoWithFile(db, { code: 'TEST-002', filePath: path.join(root, 'other.mp4') })
  db.prepare('UPDATE video_resources SET duration_seconds = 600 WHERE id = ?').run(resourceId)
  for (const input of [
    { videoId: 999, title: '无影片' }, { videoId, resourceId: other.fileId, startMs: 0 },
    { videoId, resourceId, startMs: 600001 }, { videoId, resourceId, startMs: 0, endMs: 600001 }
  ]) {
    assert.throws(() => notes.create(input), { code: 'INVALID_INPUT' })
  }
  assert.equal(notes.create({ videoId, resourceId, startMs: 599900, endMs: 600000 }).endMs, 600000)
})

it('shows shared film notes once and only the selected libraries’ clips with current disc information', () => {
  const db = getDb()
  db.exec("INSERT INTO media_libraries(id, name, position) VALUES (2, '乙', 1)")
  ensureVideoMembership({ libraryId: 2, videoId, addedVia: 'shared' }, db)
  db.prepare("UPDATE video_resources SET version_key='dual', version_label='完整版', part_number=2 WHERE id=?").run(resourceId)
  const film = notes.create({ videoId, body: '所有版本' })
  const clip = notes.create({ videoId, resourceId, startMs: 135000 })
  assert.deepEqual(notes.list({ libraryIds: [2] }).items.map(note => note.id), [film.id])
  assert.equal(notes.list({ libraryIds: [1, 2] }).total, 2)
  const found = notes.get(clip.id)!
  assert.deepEqual([found.videoTitle, found.code, found.libraryId, found.versionKey, found.versionLabel, found.partNumber],
    ['夜车', 'TEST-001', 1, 'dual', '完整版', 2])
})

it('limits labels to clips and allows only a memo on a bookmark', () => {
  assert.throws(() => notes.create({ videoId, body: '全片', tags: ['镜头'] }), { code: 'INVALID_INPUT' })
  assert.throws(() => notes.create({ videoId, resourceId, startMs: 100, title: '标题' }), { code: 'INVALID_INPUT' })
  const point = notes.create({ videoId, resourceId, startMs: 100, body: '从这里看' })
  const ref = { id: point.id, revision: point.revision }
  assert.throws(() => notes.update({ ...ref, patch: { tags: ['镜头'] } }), { code: 'INVALID_INPUT' })
  assert.throws(() => notes.bulk({ notes: [{ ...ref, generation: point.generation }], action: 'addTags', tags: ['镜头'] }), { code: 'INVALID_INPUT' })
})

it('accepts a clip with tags and keeps its labels independent of film tags', () => {
  const note = notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: [' 构图 ', '构图', '夜景'] })
  assert.deepEqual(notes.get(note.id)?.tags, ['夜景', '构图'])
  assert.deepEqual(tagQueryService.filterOptions({ libraryId: 1 }).items, [])
  assert.deepEqual(tagQueryService.manualOptions({}).items, [])
})

it('retains a shared word through film tag removal and bulk unused-tag cleanup', () => {
  addManualVideoTag(videoId, '构图')
  const [tag] = tagQueryService.listManual()
  const saved = notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: ['构图'] })
  removeManualVideoTag(videoId, tag.id)
  pruneUnusedTags()
  assert.deepEqual(notes.get(saved.id)?.tags, ['构图'])
  assert.deepEqual(tagQueryService.manualOptions({}).items, [])
})

it('keeps bookmarks and clips independent at the same position when editing', () => {
  const point = notes.create({ videoId, resourceId, startMs: 0 })
  const range = notes.create({ videoId, resourceId, startMs: 0, endMs: 2500, tags: ['声音'], coverMs: 100 })
  for (const [note, endMs] of [[point, 2500], [range, null]] as const) {
    assert.throws(() => notes.update({ id: note.id, revision: note.revision, patch: { endMs } }), { code: 'INVALID_INPUT' })
    assert.deepEqual(notes.get(note.id), note)
  }
})

it('rejects a stale edit without overwriting the first device’s words or tags', () => {
  const original = notes.create({ videoId, resourceId, startMs: 0, endMs: 500, body: '初稿' })
  const target = { id: original.id, revision: original.revision }
  const first = notes.update({ ...target, patch: { body: '甲', tags: ['已审'] } })
  assert.throws(() => notes.update({ ...target, patch: { body: '乙', tags: [] } }), { code: 'VERSION_CONFLICT' })
  assert.deepEqual(notes.get(original.id), first)
})

it('validates the resulting note before an edit and keeps the last valid revision on failure', () => {
  const film = notes.create({ videoId, body: '不能变成空白' })
  const clip = notes.create({ videoId, resourceId, startMs: 100, endMs: 200 })
  for (const patch of [{ body: '' }, { startMs: 0 }, { endMs: 200 }]) {
    assert.throws(() => notes.update({ id: film.id, revision: 1, patch }), { code: 'INVALID_INPUT' })
  }
  assert.throws(() => notes.update({ id: clip.id, revision: 1, patch: { startMs: 300 } }), { code: 'INVALID_INPUT' })
  assert.deepEqual(notes.get(film.id), film)
  assert.deepEqual(notes.get(clip.id), clip)
})

it('permanently deletes a current revision and its labels, including after restart', () => {
  const saved = notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, title: '保留', tags: ['只在笔记'] })
  assert.equal('deletedAt' in saved, false)
  const edited = notes.update({ id: saved.id, revision: saved.revision, patch: { title: '替换' } })
  assert.throws(() => notes.purge(saved), { code: 'VERSION_CONFLICT' })
  notes.purge(edited)
  assert.equal(notes.get(saved.id), null)
  assert.equal(tagQueryService.list().length, 0)
  closeDatabase()
  initDatabaseAtPath(path.join(root, 'catalog.db'))
  assert.equal(notes.list({}).total, 0)
})

it('pages notes newest first with a stable tie-breaker when timestamps coincide', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) })
  const first = notes.create({ videoId, title: '第一条' })
  const second = notes.create({ videoId, title: '第二条' })
  const newest = notes.create({ videoId, title: '第三条' })
  assert.deepEqual(notes.list({ limit: 2 }), { items: [newest, second], total: 3 })
  assert.deepEqual(notes.list({ limit: 2, offset: 2 }), { items: [first], total: 3 })
  assert.throws(() => notes.list({ limit: 201 }), { code: 'INVALID_INPUT' })
})

it('offers the full tag vocabulary to notes with separate counts, and hides note-only words from film pickers', () => {
  addManualVideoTag(videoId, 'film')
  addManualVideoTag(videoId, 'both')
  notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: ['both', 'clip'] })
  notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: ['both'] })
  notes.purge(notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: ['clip'] }))
  assert.deepEqual(tagQueryService.filterOptions({}).items.map(row => row.label), ['both', 'film'])
  assert.deepEqual(notes.tags({}).items.map(({ name, videoCount, noteCount }) => [name, videoCount, noteCount]),
    [['both', 1, 2], ['clip', 0, 1], ['film', 1, 0]])
  assert.deepEqual(notes.tags({ search: 'CL' }).items.map(row => row.name), ['clip'])
})

it('does not replace an existing tag identity when changing the other labels on a note', () => {
  const note = notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: ['保留', '去掉'] })
  const original = notes.tags({ search: '保留' }).items[0]
  notes.update({ id: note.id, revision: note.revision, patch: { tags: ['保留', '新增'] } })
  assert.deepEqual(notes.tags({ search: '保留' }).items[0], original)
  assert.equal(notes.tags({ search: '去掉' }).items.length, 0)
})

it('preserves a resource-less film with active notes during cleanup, then permits cleanup after deletion', () => {
  const id = Number(getDb().prepare("INSERT INTO videos(code) VALUES ('EMPTY-NOTE')").run().lastInsertRowid)
  const saved = notes.create({ videoId: id, body: '留存' })
  assert.equal(deleteResourceLessVideos(), 0)
  notes.purge(saved)
  assert.equal(deleteResourceLessVideos(), 1)
  assert.equal(notes.get(saved.id), null)
})

it('merges same-code films without collapsing identical notes and keeps markers on the original disc', () => {
  const other = insertTestVideoWithFile(getDb(), { code: 'TEST-001', filePath: path.join(root, 'other.mp4') })
  const first = notes.create({ videoId, body: '同文' })
  const second = notes.create({ videoId: other.videoId, body: '同文' })
  const clip = notes.create({ videoId: other.videoId, resourceId: other.fileId, startMs: 1111 })
  mergeVideoRecords({ retainedVideoId: videoId, sourceVideoId: other.videoId })
  assert.deepEqual(new Set(notes.list({ videoId }).items.map(n => n.id)), new Set([first.id, second.id, clip.id]))
  assert.equal(notes.get(clip.id)?.resourceId, other.fileId)
  assert.equal(notes.get(clip.id)?.startMs, 1111)
})

it('splits a non-primary resource with its own clip, leaving the film notes behind', () => {
  const other = insertTestVideoWithFile(getDb(), { code: 'TEST-001', filePath: path.join(root, 'extra.mp4') })
  mergeVideoRecords({ retainedVideoId: videoId, sourceVideoId: other.videoId })
  const film = notes.create({ videoId, body: '整片' })
  const mark = notes.create({ videoId, resourceId: other.fileId, startMs: 135000 })
  const split = splitVideoResourceRecord(1, videoId, other.fileId)
  assert.deepEqual(notes.list({ videoId }).items, [film])
  const [moved] = notes.list({ videoId: split.videoId }).items
  assert.deepEqual([moved.id, moved.startMs, moved.resourceId], [mark.id, 135000, other.fileId])
})

it('also preserves film and clip notes when consolidating a matching code during import', () => {
  const old = insertTestVideoWithFile(getDb(), { code: 'TEST-001', filePath: path.join(root, 'import.mp4') })
  notes.create({ videoId: old.videoId, title: '新版本' })
  notes.create({ videoId: old.videoId, resourceId: old.fileId, startMs: 200 })
  mergeVideoIntoExistingCode(old.videoId, videoId)
  assert.equal(notes.list({ videoId }).total, 2)
})

it('requires explicit disc and time when relinking a detached clip, and accepts a different film', () => {
  const clip = notes.create({ videoId, resourceId, startMs: 35, endMs: 120, body: '旧片段' })
  removeVideoResourceRecord(1, resourceId)
  const lost = notes.get(clip.id)!
  const other = insertTestVideoWithFile(getDb(), { code: 'NEW-001', filePath: path.join(root, 'new.mp4') })
  const relink = (target: { videoId: number; resourceId?: number; startMs?: number; endMs?: number }) =>
    notes.update({ id: clip.id, revision: lost.revision, patch: { relink: target } })
  assert.throws(() => relink({ videoId: other.videoId }), { code: 'INVALID_INPUT' })
  assert.throws(() => relink({ videoId: other.videoId, resourceId: other.fileId }), { code: 'INVALID_INPUT' })
  const linked = relink({ videoId: other.videoId, resourceId: other.fileId, startMs: 150, endMs: 235 })
  assert.deepEqual([linked.id, linked.videoId, linked.code, linked.status, linked.body, linked.startMs],
    [clip.id, other.videoId, 'NEW-001', 'available', '旧片段', 150])
  assert.equal(notes.list({ section: 'detached' }).total, 0)
})

it('previews the old and new times on a 10 minute disc without applying an out-of-bounds shift', () => {
  getDb().prepare('UPDATE video_resources SET duration_seconds = 600 WHERE id = ?').run(resourceId)
  const note = notes.create({ videoId, resourceId, startMs: 60000 })
  notes.create({ videoId, resourceId, startMs: 590000 })
  const preview = notes.previewShift({ resourceId, offsetMs: 30000 })
  assert.deepEqual(preview.items.map(row => [row.startMs, row.nextStartMs, row.outOfBounds]), [
    [60000, 90000, false], [590000, 620000, true]
  ])
  assert.equal(notes.get(note.id)?.startMs, 60000)
})

it('shifts only valid time ranges on the chosen resource and leaves exceptions for correction', () => {
  const first = notes.create({ videoId, resourceId, startMs: 1 })
  const second = notes.create({ videoId, resourceId, startMs: 5000, endMs: 9700, body: '原文' })
  const query = { resourceId, offsetMs: -100 }
  const { token } = notes.previewShift(query)
  assert.deepEqual(notes.shift({ ...query, token }), { changed: 1, skipped: 1 })
  assert.deepEqual(notes.get(first.id), first)
  const saved = notes.get(second.id)!
  assert.deepEqual([saved.startMs, saved.endMs, saved.body, saved.revision], [4900, 9600, '原文', 2])
})

it('requires a fresh shift preview after another device changes any selected note', () => {
  const saved = notes.create({ videoId, resourceId, startMs: 1000 })
  const query = { resourceId, offsetMs: 100 }
  const { token } = notes.previewShift(query)
  notes.update({ id: saved.id, revision: 1, patch: { body: '其他设备修改' } })
  assert.throws(() => notes.shift({ ...query, token }), { code: 'VERSION_CONFLICT' })
  assert.equal(notes.get(saved.id)?.startMs, 1000)
})

it('adds and removes labels across pages without changing existing text or time', () => {
  const first = notes.create({ videoId, resourceId, startMs: 1330, endMs: 2100, tags: ['已有'] })
  const second = notes.create({ videoId, resourceId, startMs: 0, endMs: 1200, body: '感想', tags: ['已有', '另一项'] })
  const selected = () => [0, 1].map(offset => {
    const { id, revision, generation } = notes.list({ limit: 1, offset }).items[0]
    return { id, revision, generation }
  })
  notes.bulk({ notes: selected(), action: 'addTags', tags: ['重点', '已有'] })
  notes.bulk({ notes: selected(), action: 'removeTags', tags: ['已有'] })
  assert.deepEqual(notes.get(first.id)?.tags, ['重点'])
  assert.deepEqual(notes.get(second.id)?.tags, ['另一项', '重点'])
  assert.deepEqual([notes.get(first.id)?.startMs, notes.get(second.id)?.body], [1330, '感想'])
})

it('previews only active notes and stops deletion if another device adds a marker after the preview', () => {
  const lifecycle = createVideoLifecycleRepo(getDb(), { isLocalAccessible: fs.existsSync })
  notes.create({ videoId, body: '保留' })
  notes.purge(notes.create({ videoId, body: '已删除' }))
  const plan = lifecycle.previewDeleteGlobally(videoId)
  assert.equal(plan.noteCount, 1)
  const added = notes.create({ videoId, resourceId, startMs: 555 })
  assert.throws(() => lifecycle.deleteGlobally({ videoId, operationId: randomUUID(), expectedRevision: plan.revision }),
    { code: 'REVISION_CONFLICT' })
  assert.equal(notes.get(added.id)?.resourceId, resourceId)
  const updated = lifecycle.previewDeleteGlobally(videoId)
  assert.equal(updated.noteCount, 2)
  lifecycle.deleteGlobally({ videoId, operationId: randomUUID(), expectedRevision: updated.revision })
  assert.equal(notes.list({ section: 'detached' }).total, 2)
})

it('finds both CD2 transitions as separate hits, by tag, film name or code in either search', () => {
  const first = notes.create({ videoId, resourceId, startMs: 135000, endMs: 136000, title: '转场到车站' })
  const second = notes.create({ videoId, resourceId, startMs: 1120000, endMs: 1123000, body: '转场到夜景', tags: ['光影'] })
  notes.create({ videoId, body: '其他段落' })
  const search = (text: string, global = false) => notes.list({ search: text, global }).items.map(note => note.id)
  assert.deepEqual(search('转场', true), [second.id, first.id])
  assert.deepEqual(search('光影', true), [second.id])
  assert.deepEqual(search('光影'), [second.id])
  assert.equal(search('夜车').length, 3)
  assert.equal(search('test-001').length, 3)
  assert.equal(search('夜车', true).length, 3)
  assert.deepEqual(search('%'), [])
})

it('combines type, all tags, text, date and source state in each query before paging', () => {
  const point = notes.create({ videoId, resourceId, startMs: 1000 })
  const range = notes.create({ videoId, resourceId, startMs: 10, endMs: 8000, title: '声音', tags: ['镜头', '声音'] })
  const film = notes.create({ videoId, body: '整片' })
  const match = notes.list({ kind: 'range', tags: ['声音', '镜头'], hasText: false, status: 'available',
    createdFrom: '2000-01-01T00:00:00.000Z', createdBefore: '2100-01-01T00:00:00.000Z', limit: 1 })
  assert.equal(match.total, 1)
  assert.equal(match.items[0].id, range.id)
  assert.equal(notes.list({ tags: ['声音', '镜头'] }).total, 1)
  assert.equal(notes.list({ kind: 'point', hasText: false }).items[0].id, point.id)
  assert.equal(notes.list({ kind: 'film' }).items[0].id, film.id)
  assert.equal(notes.list({ createdBefore: point.createdAt }).total, 0)
  getDb().prepare('UPDATE video_resources SET is_missing = 1 WHERE id = ?').run(resourceId)
  assert.equal(notes.list({ status: 'missing' }).total, 2)
  assert.equal(notes.list({ status: 'available' }).total, 1)
})

it('sorts clips by the current version, disc and local time, or by duration across films with deterministic ties', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) })
  const early = notes.create({ videoId, resourceId, startMs: 50, endMs: 250 })
  const longest = notes.create({ videoId, resourceId, startMs: 100, endMs: 4000 })
  const point = notes.create({ videoId, resourceId, startMs: 90 })
  const film = notes.create({ videoId, title: '总评' })
  const timeline = notes.list({ videoId, kind: 'clip', sort: 'position' })
  assert.deepEqual(timeline.items.map(row => row.id), [early.id, point.id, longest.id])
  assert.deepEqual(notes.list({ sort: 'duration', limit: 2 }).items.map(row => row.id), [longest.id, early.id])
  assert.equal(notes.list({ sort: 'created', direction: 'asc' }).items[0].id, early.id)
  t.mock.timers.tick(10)
  notes.update({ id: point.id, revision: 1, patch: { body: '修改' } })
  assert.equal(notes.list({ sort: 'updated' }).items[0].id, point.id)
  assert.equal(notes.list({ sort: 'video' }).items[0].id, film.id)
})

it('only returns positions for the markers-only filter, excluding a film reflection', () => {
  notes.create({ videoId, body: '留白' })
  const marker = notes.create({ videoId, resourceId, startMs: 0 })
  notes.create({ videoId, resourceId, startMs: 23456, body: '镜头' })
  assert.deepEqual(notes.list({ hasText: false }).items.map(note => note.id), [marker.id])
})

it('labels unnamed versions like film detail even after the default switches and does not expose any file paths', () => {
  const db = getDb()
  const other = insertTestVideoWithFile(db, { code: 'TEST-002', filePath: path.join(root, 'original.mp4') })
  db.prepare('UPDATE video_resources SET video_id = ?, is_primary = 0 WHERE id = ?').run(videoId, other.fileId)
  const a = notes.create({ videoId, resourceId, startMs: 10, endMs: 2000, title: '夜灯' })
  const b = notes.create({ videoId, resourceId: other.fileId, startMs: 20, endMs: 2000, title: '白天' })
  assert.equal(a.versionLabel, '版本 1')
  assert.equal(b.versionLabel, '版本 2')
  db.prepare('UPDATE video_resources SET is_primary = (id = ?) WHERE video_id = ?').run(other.fileId, videoId)
  assert.equal(notes.get(a.id)?.versionLabel, '版本 2')
  const result = notes.list({ global: true, search: '夜灯' }).items[0]
  assert.deepEqual([result.versionLabel, result.resourceId], ['版本 2', resourceId])
})

it('orders the current default version first and keeps its discs together even across page boundaries', () => {
  const db = getDb()
  const disc2 = insertTestVideoWithFile(db, { code: 'TEST-002', filePath: path.join(root, 'partB.mp4') })
  const disc1 = insertTestVideoWithFile(db, { code: 'TEST-003', filePath: path.join(root, 'partA.mp4') })
  db.prepare('UPDATE video_resources SET is_primary = 0 WHERE id = ?').run(resourceId)
  const group = db.prepare("UPDATE video_resources SET video_id = ?, is_primary = ?, version_key = 'pair', part_number = ? WHERE id = ?")
  group.run(videoId, 1, 1, disc1.fileId)
  group.run(videoId, 0, 2, disc2.fileId)
  const single = notes.create({ videoId, resourceId, startMs: 10 })
  const first = notes.create({ videoId, resourceId: disc1.fileId, startMs: 2000 })
  const second = notes.create({ videoId, resourceId: disc2.fileId, startMs: 50 })
  assert.deepEqual([0, 1, 2].map(offset =>
    notes.list({ videoId, sort: 'position', limit: 1, offset }).items[0].id), [first.id, second.id, single.id])
})

it('never saves a point at the exact end of a disc where playback cannot start, while allowing a range to end there', () => {
  getDb().prepare('UPDATE video_resources SET duration_seconds = 10 WHERE id = ?').run(resourceId)
  assert.throws(() => notes.create({ videoId, resourceId, startMs: 10000 }), { code: 'INVALID_INPUT' })
  const point = notes.create({ videoId, resourceId, startMs: 9999 })
  const range = notes.create({ videoId, resourceId, startMs: 0, endMs: 9999 })
  const shifted = notes.previewShift({ resourceId, offsetMs: 1 })
  assert.equal(shifted.items.find(row => row.id === point.id)?.outOfBounds, true)
  assert.equal(shifted.items.find(row => row.id === range.id)?.outOfBounds, false)
})

it('flags only positions beyond a newly probed duration, including when the recording had no known length yet', () => {
  const a = notes.create({ videoId, resourceId, startMs: 59000, endMs: 60000 })
  const b = notes.create({ videoId, resourceId, startMs: 60000 })
  const c = notes.create({ videoId, resourceId, startMs: 59000, endMs: 65000 })
  getDb().prepare('UPDATE video_resources SET duration_seconds = 60 WHERE id = ?').run(resourceId)
  assert.deepEqual(notes.list({ status: 'available' }).items.map(note => note.id), [a.id])
  assert.deepEqual(new Set(notes.list({ status: 'review' }).items.map(note => note.id)), new Set([b.id, c.id]))
  assert.throws(() => notes.update({ id: b.id, revision: b.revision, patch: { title: '过期窗口' } }),
    { code: 'VERSION_CONFLICT' })
})

it('retains each original version number when deleting an entire multi-version film with unnamed sources', () => {
  const db = getDb()
  const other = insertTestVideoWithFile(db, { code: 'ALT-002', filePath: path.join(root, 'other.mp4') })
  db.prepare('UPDATE video_resources SET video_id = ?, is_primary = 0 WHERE id = ?').run(videoId, other.fileId)
  const first = notes.create({ videoId, resourceId, startMs: 10 })
  const second = notes.create({ videoId, resourceId: other.fileId, startMs: 20 })
  const lifecycle = createVideoLifecycleRepo(db, { isLocalAccessible: fs.existsSync })
  const plan = lifecycle.previewDeleteGlobally(videoId)
  lifecycle.deleteGlobally({ videoId, operationId: randomUUID(), expectedRevision: plan.revision })
  assert.deepEqual([first, second].map(note => notes.get(note.id)?.versionLabel), ['版本 1', '版本 2'])
})

it('preserves the visible version and disc on removing just CD2', () => {
  const db = getDb()
  const other = insertTestVideoWithFile(db, { code: 'ALT-B', filePath: path.join(root, 'other.mp4') })
  db.prepare("UPDATE video_resources SET video_id = ?, is_primary = 0, version_key = 'pair', part_number = 2 WHERE id = ?")
    .run(videoId, other.fileId)
  const marker = notes.create({ videoId, resourceId: other.fileId, startMs: 6500 })
  removeVideoResourceRecord(1, other.fileId)
  const restored = notes.get(marker.id)!
  assert.deepEqual([restored.versionLabel, restored.partNumber, restored.startMs, restored.status],
    ['版本 2', 2, 6500, 'detached'])
})

it('keeps hidden and archived memberships out of library-scoped and global search, keeping shared film notes visible elsewhere', () => {
  const db = getDb()
  db.exec("INSERT INTO media_libraries(id, name, position) VALUES (2, '另一个库', 1)")
  ensureVideoMembership({ libraryId: 2, videoId, addedVia: 'shared' }, db)
  const film = notes.create({ videoId, title: '场景' })
  const clip = notes.create({ videoId, resourceId, startMs: 100, endMs: 2000, title: '场景' })
  db.exec('UPDATE library_video_memberships SET is_hidden = 1 WHERE library_id = 1')
  assert.deepEqual(notes.list({ global: true, search: '场景' }).items.map(row => row.id), [film.id])
  assert.equal(notes.list({ libraryIds: [1] }).total, 0)
  db.exec("UPDATE media_libraries SET status = 'archived' WHERE id = 2")
  assert.equal(notes.list({ global: true, search: '场景', libraryIds: [1, 2] }).total, 0)
  assert.equal(notes.list({ global: true, includeHidden: true }).total, 2)
  assert.equal(notes.list({ global: true, kind: 'range', includeHidden: true, libraryIds: [2] }).total, 0)
  assert.equal(notes.get(clip.id)?.startMs, 100)
})

it('applies the tag name limit on note creation and editing so every saved name can be filtered', () => {
  const tag = '字'.repeat(200)
  const tooLong = tag + '多'
  assert.throws(() => notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: [tooLong] }), { code: 'INVALID_INPUT' })
  const note = notes.create({ videoId, resourceId, startMs: 0, endMs: 1000, tags: [tag] })
  assert.equal(notes.list({ tags: [tag] }).total, 1)
  assert.throws(() => notes.update({ id: note.id, revision: 1, patch: { tags: [tooLong] } }), { code: 'INVALID_INPUT' })
})

it('keeps detached records with the same original film together between same-title films during pagination', () => {
  const second = insertTestVideoWithFile(getDb(), { code: 'TEST-002', title: '夜车', filePath: path.join(root, 'b.mp4') })
  notes.create({ videoId, title: '第一次' })
  notes.create({ videoId: second.videoId, title: '另一个影片' })
  notes.create({ videoId, title: '第二次' })
  const lifecycle = createVideoLifecycleRepo(getDb(), { isLocalAccessible: fs.existsSync })
  for (const film of [videoId, second.videoId]) {
    const { revision } = lifecycle.previewDeleteGlobally(film)
    lifecycle.deleteGlobally({ videoId: film, operationId: randomUUID(), expectedRevision: revision })
  }
  const codes = [0, 1, 2].map(offset => notes.list({ section: 'detached', sort: 'video', limit: 1, offset }).items[0].code)
  assert.deepEqual(codes, ['TEST-001', 'TEST-001', 'TEST-002'])
})

it('rejects unsafe shifts before they can round an exact millisecond or break the preview contract', () => {
  const saved = notes.create({ videoId, resourceId, startMs: 500, endMs: 2000 })
  assert.throws(() => notes.previewShift({ resourceId, offsetMs: Number.MAX_SAFE_INTEGER - 1500 }),
    { code: 'INVALID_INPUT', message: /偏移/ })
  assert.equal(notes.get(saved.id)?.endMs, 2000)
})

it('keeps film reflections and clip tags through rescraping and clearing film metadata', () => {
  const film = notes.create({ videoId, body: '个人感想' })
  const clip = notes.create({ videoId, resourceId, startMs: 320, endMs: 2345, tags: ['调色'] })
  for (const tags of [['调色'], ['片头']]) {
    const result = applyScrapeResult(videoId, { code: 'TEST-001', title: '新标题', tags }, null,
      new Map(), [], ['title', 'tags'], 'test', 'replace')
    assert.equal(result.applied, true)
    assert.equal(notes.get(clip.id)?.videoTitle, '新标题')
    assert.deepEqual(notes.get(clip.id)?.tags, ['调色'])
  }
  assert.equal(videoMaintenanceService.clearMetadata(videoId), true)
  assert.deepEqual(notes.get(clip.id), { ...clip, videoTitle: null })
  assert.deepEqual(notes.get(film.id), { ...film, videoTitle: null })
})

it('uses the same whitespace rules for the text filter and the editor without changing the Markdown', () => {
  const spacing = '\u3000\t\n\u00a0'
  const marker = notes.create({ videoId, resourceId, startMs: 1234, body: spacing })
  const comment = notes.create({ videoId, resourceId, startMs: 4567, body: spacing + '转场' })
  assert.deepEqual(notes.list({ hasText: false }).items.map(note => note.id), [marker.id])
  assert.deepEqual(notes.list({ hasText: true }).items.map(note => note.id), [comment.id])
  assert.equal(notes.get(marker.id)?.body, spacing)
})

it('edits a detached clip without inventing a new source or losing its original interval', () => {
  const saved = notes.create({ videoId, resourceId, startMs: 15, endMs: 1000 })
  getDb().prepare('DELETE FROM video_resources WHERE id = ?').run(resourceId)
  const lost = notes.get(saved.id)!
  const ref = { id: lost.id, revision: lost.revision }
  const edited = notes.update({ ...ref, patch: { title: '线索', body: '寻找原片' } })
  assert.deepEqual([edited.status, edited.startMs, edited.endMs, edited.body], ['detached', 15, 1000, '寻找原片'])
  assert.throws(() => notes.update({ id: lost.id, revision: edited.revision, patch: { startMs: 2 } }), { code: 'INVALID_INPUT' })
})
