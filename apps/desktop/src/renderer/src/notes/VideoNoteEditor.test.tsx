import { structuredError } from '@shared/protocol/errors'
import type { NotePlaybackCommand, NotePreviewCommand } from '@shared/desktop/playback'
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { VideoNote, VideoNoteQuery } from '@shared/videoNotes'

import assert from 'node:assert/strict'
import { afterEach, before, test } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { renderedText } from '../test/renderedText'

const data = new Map<string, string>()
const storage = {
  get length() { return data.size },
  key: (index: number) => [...data.keys()][index] ?? null,
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, value),
  removeItem: (key: string) => data.delete(key)
}
const library = { activeLibraryId: 1, libraries: [{ libraryId: 1, name: '甲库' }] }
const api = {
  assets: { getPathForFile: (file: File) => file.name },
  home: { search: async () => ({ items: [], total: 0 }) },
  playback: {} as { snapshot?(): Promise<unknown>; captureNote?(command: unknown): Promise<unknown>
    playNotes?(input: NotePlaybackCommand): Promise<{ ok: boolean }>; notePreview?(command: NotePreviewCommand): Promise<string | null> },
  notes: {},
  mediaLibraries: { list: async () => [{ id: 1, name: '甲库' }, { id: 2, name: '乙库' }] },
  videos: { get: async () => ({ ...library, resources: [{ id: 29, kind: 'local', version_label: '原片', part_number: 1 }] }), list: async () => ({ items: [{ id: 7, title: '夜车', code: 'TEST-001' }], total: 1 }) }
}
Object.defineProperties(globalThis, {
  React: { value: React, configurable: true },
  localStorage: { value: storage, configurable: true },
  window: { value: { api, localStorage: storage, addEventListener() {}, removeEventListener() {} }, configurable: true },
  document: { value: { body: { style: {} }, addEventListener() {}, removeEventListener() {}, activeElement: null }, configurable: true }
})
let Editor: typeof import('./VideoNoteEditor').default
let view: TestRenderer.ReactTestRenderer
before(async () => { Editor = (await import('./VideoNoteEditor')).default })
const base = { catalogId: 'a', videoId: 1, onCancel() {}, onSaved() {} }
const mount = async (props = {}) => {
  await act(async () => { view = TestRenderer.create(<QueryClientProvider client={client}><Editor {...base} {...props} /></QueryClientProvider>) })
}
const button = (name: string) => view.root.findAllByType('button').find(node =>
  renderedText(node) === name || node.props['aria-label'] === name)!
async function click(name: string) {
  const control = button(name)
  assert.ok(control && !control.props.disabled, name)
  await act(async () => { await control.props.onClick({}) })
}
const change = (label: string, value: string) => act(() => {
  const node = view.root.findAll(node => node.props['aria-label'] === label && typeof node.props.onChange === 'function')[0]
  node.props.onChange({ target: { value }, currentTarget: { value } })
})
afterEach(async () => {
  await act(async () => { view?.unmount() })
  client.clear()
  data.clear()
  api.notes = {}
  api.playback = { snapshot: async () => null }
})

test('Markdown preview renders formatting while blocking remote images, HTML and automatic navigation', async () => {
  await mount()
  change('笔记正文', '**夜色**\n\n![位置](https://example.invalid/private.jpg) <img src="https://example.invalid/tracking">')
  await click('预览')
  assert.equal(renderedText(view.root.findByType('strong')), '夜色')
  assert.equal(view.root.findAllByType('img').length, 0)
  assert.match(renderedText(view.root), /位置/)
  await click('编辑')
  assert.match(view.root.findByType('textarea').props.value, /private.jpg/)
})

const saved = { id: '89aeddc7-0dd9-4c69-8354-871446af41cf', generation: 1, revision: 1 }

test('a film reflection has Markdown but no tags, cover control or timeline', async () => {
  const writes: unknown[] = []
  api.notes = { async create(catalog: string, input: unknown) { writes.push([catalog, input]); return saved } }
  await mount()
  assert.ok(button('保存笔记')?.props.disabled)
  change('笔记标题', '夜车')
  change('笔记正文', '**光影**')
  assert.equal(view.root.findAllByProps({ 'aria-label': '添加标签' }).length, 0)
  assert.equal(view.root.findAllByProps({ 'aria-label': '片段封面位置' }).length, 0)
  await click('保存笔记')
  assert.deepEqual(writes, [['a', { videoId: 1, title: '夜车', body: '**光影**', tags: [] }]])
})

test('selects a specific disc and nudges an interval by a tenth of a second without rounding away milliseconds', async () => {
  let sent: unknown
  api.notes = { async create(_catalog: string, input: unknown) { sent = input; return saved } }
  await mount({ resourceId: 7, range: true, resources: [{ id: 7, version_label: '单盘' }, { id: 8, version_label: '原版', part_number: 2 }] })
  change('版本与分盘', '8')
  assert.ok(!button('书签') && !button('片段'))
  change('起点', '18:40.125')
  assert.equal(button('保存片段').props.disabled, true)
  change('终点', '18:39')
  assert.equal(button('保存片段').props.disabled, true)
  change('终点', '18:41')
  await click('起点后移 0.1 秒')
  await click('保存片段')
  assert.deepEqual(sent, { videoId: 1, resourceId: 8, startMs: 1120225, endMs: 1121000, title: '', body: '', tags: [] })
})

test('reopening a clip draft before the end is set keeps the choice and cannot silently save a bookmark', async () => {
  const props = { resourceId: 7, range: true, initialRange: { startMs: 1000 } }
  await mount(props)
  change('备注', '等下一幕')
  await act(async () => view.unmount())
  await mount(props)
  assert.ok(!button('书签'))
  assert.equal(view.root.findByProps({ 'aria-label': '终点' }).props.value, '')
  assert.ok(button('保存片段').props.disabled)
  change('终点', '00:03')
  assert.ok(!button('保存片段').props.disabled)
  await act(async () => view.unmount())
  await mount({ ...props, range: false })
  assert.equal(view.root.findByType('textarea').props.value, '')
  assert.equal(view.root.findAllByProps({ 'aria-label': '终点' }).length, 0)
})

test('recovers an unfinished draft only in the same catalog and clears it after saving', async () => {
  await mount()
  change('笔记标题', '草稿')
  change('笔记正文', '未提交的感想')
  await act(async () => view.unmount())
  await mount({ catalogId: 'different' })
  assert.equal(view.root.findByType('textarea').props.value, '')
  await act(async () => view.unmount())
  await mount()
  assert.match(renderedText(view.root), /已恢复本机草稿/)
  assert.equal(view.root.findByType('textarea').props.value, '未提交的感想')
  api.notes = { async create() { return saved } }
  await click('保存笔记')
  await act(async () => view.unmount())
  await mount()
  assert.equal(view.root.findByType('textarea').props.value, '')
})

const original = {
  ...saved, title: '原始', body: '旧记录', videoId: 1, resourceId: null, startMs: null, endMs: null,
  tags: [], status: 'available', videoTitle: null, code: '',
  libraryId: null, versionKey: null, versionLabel: null, partNumber: null, createdAt: '', updatedAt: ''
} satisfies VideoNote
const taggedClip = { ...original, resourceId: 7, startMs: 12000, endMs: 20000, tags: ['光线'] }

test('keeps a conflict draft, shows the latest text, and saves a separate copy with the old draft revision intact', async () => {
  let copied: unknown
  let attempted: unknown
  const latest = { ...original, revision: 2, body: '甲的修改' }
  api.notes = {
    async update(_id: string, ref: unknown) { attempted = ref; throw Object.assign(new Error('笔记已修改'), { code: 'VERSION_CONFLICT' }) },
    async get() { return latest },
    async create(_id: string, input: unknown) { copied = input; return { ...saved, id: crypto.randomUUID() } }
  }
  await mount({ note: original })
  assert.equal(view.root.findByType('textarea').props.value, '旧记录')
  change('笔记正文', '乙的修改')
  await act(async () => view.unmount())
  await mount({ note: latest })
  await click('保存笔记')
  assert.deepEqual(attempted, saved)
  await click('查看最新版')
  assert.match(renderedText(view.root), /甲的修改/)
  assert.equal(view.root.findByType('textarea').props.value, '乙的修改')
  await click('另存为新笔记')
  assert.deepEqual(copied, { videoId: 1, title: '原始', body: '乙的修改', tags: [] })
})

test('a bookmark only edits its position and plain memo, even inside the player', async () => {
  let written: unknown
  api.notes = { async create(_catalog: string, input: unknown) { written = input; return saved } }
  await mount({ resourceId: 7, initialRange: { startMs: 12000 }, positionMs: 15000 })
  for (const label of ['片段标题', '笔记标题', '笔记正文', '添加标签', '片段封面位置', '终点']) {
    assert.equal(view.root.findAllByProps({ 'aria-label': label }).length, 0, label)
  }
  assert.equal(button('插入图片'), undefined)
  assert.equal(button('插入时间引用'), undefined)
  change('备注', '从这里继续')
  await click('保存书签')
  assert.deepEqual(written, { videoId: 1, resourceId: 7, startMs: 12000, title: '', body: '从这里继续', tags: [] })
})

test('a clip can choose and reset a cover but cannot attach a screenshot or insert Markdown', async () => {
  let patch: unknown
  api.notes = { async update(_catalog: string, _ref: unknown, input: unknown) { patch = input; return saved } }
  await mount({ note: taggedClip, positionMs: 15500 })
  const frame = () => view.root.findByProps({ 'aria-label': '片段封面位置' }).props.value
  assert.equal(button('插入图片'), undefined)
  assert.equal(button('插入时间引用'), undefined)
  assert.equal(frame(), 12000)
  await click('用当前画面')
  assert.equal(frame(), 15500)
  await click('恢复默认')
  assert.equal(frame(), 12000)
  await click('用当前画面')
  change('备注', '列车进站')
  await click('保存片段')
  assert.deepEqual(patch, { title: '原始', body: '列车进站', tags: ['光线'], coverMs: 15500 })
})

test('editing a saved clip keeps both boundaries and never offers conversion', async () => {
  await mount({ note: taggedClip })
  assert.equal(view.root.findByProps({ 'aria-label': '终点' }).props.value, '00:20')
  assert.ok(!button('书签') && !button('片段'))
})

const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })

async function waitUntil(check: () => boolean) {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  assert.ok(check(), renderedText(view.root))
}

test('film detail only queries reflections and uses the standard count and compact write action', async () => {
  const { default: VideoNotes } = await import('./VideoNotes')
  const queries: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    queries.push(query)
    return { items: [original], total: 1 }
  } }
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}>
      <VideoNotes catalogId="a" videoId={1} libraryId={4} />
    </QueryClientProvider>)
  })
  await waitUntil(() => renderedText(view.root).includes('旧记录'))
  const section = view.root.findByType('section')
  assert.equal(section.props['aria-label'], '笔记')
  assert.match(renderedText(section), /笔记\s*1\s*条/)
  assert.equal(renderedText(button('写笔记')), '')
  assert.doesNotMatch(renderedText(section), /书签|片段|导出|导入/)
  assert.deepEqual(queries, [{ videoId: 1, libraryIds: [4], kind: 'film', offset: 0, limit: 50 }])
})

test('writes from film detail, refreshes the count, expands the result and confirms deleting it permanently', async () => {
  const { default: VideoNotes } = await import('./VideoNotes')
  let visible = false
  const body = '长段落'.repeat(72)
  api.notes = {
    async playlists() { return [] },
    async list(query: VideoNoteQuery) {
      const items = query.kind === 'film' && visible ? [{ ...original, body }] : []
      return { items, total: items.length }
    },
    async create(_id: string, input: { body: string }) { visible = input.body === body; return saved },
    async purge(_id: string, ref: unknown) { assert.deepEqual(ref, saved); visible = false; return { ...saved, revision: 2 } }
  }
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}>
      <VideoNotes catalogId="a" videoId={1} libraryId={4} />
    </QueryClientProvider>)
  })
  await click('写笔记')
  change('笔记正文', body)
  await click('保存笔记')
  await waitUntil(() => !!button('展开全部'))
  await click('展开全部')
  assert.ok(renderedText(view.root).includes(body))
  await click('删除笔记')
  assert.equal(visible, true)
  await waitUntil(() => renderedText(view.root).includes('不影响片段清单'))
  await click('永久删除')
  await waitUntil(() => !visible && renderedText(view.root).includes('暂无笔记'))
})

test('opens the editor with the latest note revision after a list refresh', async () => {
  const { default: NoteList } = await import('./NoteList')
  const edits: unknown[] = []
  api.notes = { async update(_id: string, ref: unknown, patch: unknown) { edits.push([ref, patch]); return { ...saved, revision: 2 } } }
  const render = (revision: number) => <QueryClientProvider client={client}>
    <NoteList catalogId="a" items={[{ ...original, revision }]} />
  </QueryClientProvider>
  await act(async () => { view = TestRenderer.create(render(1)) })
  await act(async () => view.update(render(2)))
  await click('编辑笔记')
  change('笔记标题', '第二版')
  await click('保存笔记')
  assert.deepEqual(edits[0], [{ ...saved, revision: 2 }, { title: '第二版', body: '旧记录', tags: [] }])
})

async function center(initial = '/notes') {
  const { ToastProvider } = await import('../components/Toast')
  const { default: NotesPage } = await import('./NotesPage')
  const { default: NoteTasks } = await import('../tasks/NoteTasks')
  let navigate!: NavigateFunction
  function Surface() {
    navigate = useNavigate()
    return useLocation().pathname === '/tasks' ? <NoteTasks catalogId="a" /> : <NotesPage catalogId="a" />
  }
  api.playback.notePreview ??= async () => null
  api.notes = { draftShots: async () => [], ...api.notes }
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}><MemoryRouter initialEntries={[initial]}>
      <ToastProvider><Surface /></ToastProvider>
    </MemoryRouter></QueryClientProvider>)
  })
  return {
    openTasks: () => act(async () => { navigate('/tasks?tab=notes') }),
    goBack: () => act(async () => { navigate(-1) })
  }
}

async function scrollClips(index: number) {
  await waitUntil(() => view.root.findAllByType('article').length > 0)
  const surface = view.root.findAllByType('div').find(node => node.props['data-size'] && node.props.onScroll)!
  await act(async () => surface.props.onScroll({ currentTarget: { scrollTop: index * 243 } }))
}

async function menu(identity: string, label: string) {
  const { RowActionMenu } = await import('../components/RowActionMenu')
  const row = view.root.findAllByType(RowActionMenu).find(node => node.props.identity === identity)
  const item = row?.props.items.find((option: { label: string }) => option.label === label || option.label.startsWith(label + ' · '))
  assert.ok(item, identity + ' · ' + label)
  await act(async () => { await item.run() })
}

test('the empty notes center explains where to write the first note', async () => {
  api.notes = { async list() { return { total: 0, items: [] } } }
  await center()
  await waitUntil(() => renderedText(view.root).includes('还没有片段'))
  assert.match(renderedText(view.root), /按 I 标记起点.*按 O 标记终点/)
})

test('opens the notes center at a saved page and restarts a search on page one with the film context visible', async () => {
  const calls: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    calls.push(query)
    return { total: 51, items: [{ ...original, title: query.search || '目标笔记', videoTitle: '夜车', code: 'TEST-001' }] }
  } }
  await center('/notes?kind=film&noteOffset=50')
  await waitUntil(() => renderedText(view.root).includes('目标笔记'))
  assert.match(renderedText(view.root), /夜车/)
  assert.equal(calls[0].offset, 0)
  assert.equal(calls[0].kind, 'range')
  assert.ok(!button('笔记') && !button('书签') && !button('下一页'))
  change('搜索片段', '新关键词')
  await waitUntil(() => calls.some(call => call.search === '新关键词' && call.offset === 0))
  await waitUntil(() => renderedText(view.root).includes('新关键词'))
})

test('combines filter chips, grouping and grid preferences, remembers them on reopen and clears them explicitly', async () => {
  const calls: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    if (query.section === 'active') calls.push(query)
    return { total: 1, items: [{ ...original, videoTitle: '夜车' }] }
  } }
  await center('/notes?kind=point&tags=A,B&libraries=1,2&status=review')
  await waitUntil(() => renderedText(view.root).includes('旧记录'))
  assert.deepEqual(calls[0].tags, ['A', 'B'])
  assert.deepEqual(calls[0].libraryIds, [1, 2])
  assert.equal(calls[0].status, 'review')
  assert.equal(calls[0].kind, 'range')
  change('片段排序', 'video')
  await click('缩略图网格')
  await waitUntil(() => calls.at(-1)?.sort === 'video')
  await act(async () => view.unmount())
  await center()
  await waitUntil(() => renderedText(view.root).includes('旧记录'))
  assert.equal(button('缩略图网格').props['aria-pressed'], true)
  assert.equal(calls.at(-1)?.sort, 'video')
  assert.deepEqual(calls.at(-1)?.tags, ['A', 'B'])
  await click('清除全部')
  await waitUntil(() => !calls.at(-1)?.tags?.length)
})

test('filters the center by multiple libraries, one film, tags, a local date range and markers without text', async () => {
  const calls: VideoNoteQuery[] = []
  api.notes = {
    async list(query: VideoNoteQuery) { calls.push(query); return { items: [], total: 0 } },
    async tags() { return { items: [{ id: 1, name: '解说', videoCount: 0, noteCount: 1 }], hasMore: false } }
  }
  await center()
  await click('筛选')
  await waitUntil(() => renderedText(view.root).includes('甲库') && renderedText(view.root).includes('解说'))
  const visible = (label: string) => !!view.root.findAllByProps({ 'aria-label': label }).length
  assert.ok(!visible('笔记类型'))
  assert.ok(visible('片段标签') && !visible('笔记截图'))
  change('片段备注', 'no')
  change('创建起日', '2026-10-01')
  change('创建止日', '2026-10-02')
  change('甲库', '1')
  change('乙库', '2')
  change('标签 解说', '解说')
  change('按影片查找', '夜车')
  await waitUntil(() => !!button('TEST-001 · 夜车'))
  await click('TEST-001 · 夜车')
  await click('查看结果')
  await waitUntil(() => calls.at(-1)?.videoId === 7)
  const q = calls.at(-1)!
  assert.equal(q.hasScreenshots, undefined)
  assert.deepEqual([q.libraryIds, q.tags, q.hasText, q.kind], [[1, 2], ['解说'], false, 'range'])
  assert.equal(q.createdFrom, new Date(2026, 9, 1).toISOString())
  assert.equal(q.createdBefore, new Date(2026, 9, 3).toISOString())
})

test('retains selection across pages and tags the same clip revisions in list order', async () => {
  const other = { ...saved, id: '36caa073-e1ba-4b02-9c97-2f513088c140', generation: 2 }
  let applied: unknown
  api.notes = {
    async list(query: VideoNoteQuery) {
      const item = query.offset ? { ...taggedClip, ...other, title: '后一条' } : { ...taggedClip, title: '前一条' }
      return { items: [item], total: 51 }
    },
    async bulk(_id: string, patch: unknown) { applied = patch; return { changed: 2, skipped: 0 } }
  }
  await center()
  await scrollClips(50)
  await waitUntil(() => renderedText(view.root).includes('后一条'))
  change('选择 后一条', '1')
  await scrollClips(0)
  await waitUntil(() => renderedText(view.root).includes('前一条'))
  change('选择 前一条', '1')
  assert.match(renderedText(view.root), /已选 2/)
  await click('标签')
  change('添加标签', '色彩')
  await click('添加到所选笔记')
  assert.deepEqual(applied, { action: 'addTags', tags: ['色彩'], notes: [saved, other] })
  await waitUntil(() => !renderedText(view.root).includes('已选 2'))
})

test('batch labeling and confirmed deletion operate on checked notes only', async () => {
  const writes: unknown[] = []
  api.notes = {
    async playlists() { return [] },
    async list() { return { items: [taggedClip], total: 1 } },
    async bulk(_id: string, patch: unknown) { writes.push(patch); return { changed: 1, skipped: 0 } },
  }
  await center()
  await waitUntil(() => renderedText(view.root).includes('原始'))
  change('选择 原始', '1')
  await click('标签')
  change('添加标签', '色彩')
  await click('添加到所选笔记')
  assert.deepEqual(writes[0], { notes: [saved], action: 'addTags', tags: ['色彩'] })
  change('选择 原始', '1')
  assert.ok(!button('导出'))
  await click('删除')
  assert.equal(writes.length, 1)
  await waitUntil(() => renderedText(view.root).includes('不影响片段清单'))
  await click('永久删除')
  assert.deepEqual(writes[1], { notes: [saved], action: 'purge' })
})

test('reattaches a detached clip only after selecting a film and confirming its disc and time', async () => {
  let patch: unknown
  api.notes = {
    async list() { return { total: 1, items: [{ ...original, status: 'detached', videoId: null, code: 'OLD',
      startMs: 135000, endMs: 142000, versionLabel: '完整版', partNumber: 2 }] } },
    async update(_catalog: string, _ref: unknown, value: unknown) { patch = value; return saved }
  }
  await center('/tasks?tab=notes&status=detached')
  await waitUntil(() => renderedText(view.root).includes('OLD'))
  assert.ok(button('编辑片段') && !button('仅播放此段'))
  await click('重新关联')
  change('按影片查找', '夜车')
  await waitUntil(() => !!button('TEST-001 · 夜车'))
  await click('TEST-001 · 夜车')
  await waitUntil(() => !!button('确认关联'))
  assert.ok(button('确认关联').props.disabled)
  change('关联分盘', '29')
  change('终点', '')
  assert.ok(button('确认关联').props.disabled)
  change('终点', '02:22')
  change('起点', '02:16')
  await click('确认关联')
  assert.deepEqual(patch, { relink: { videoId: 7, resourceId: 29, startMs: 136000, endMs: 142000 } })
})

test('shows the new times and exceptions before a resource-wide correction', async () => {
  const shifts: unknown[] = []
  api.notes = {
    async list() { return { items: [{ ...original, resourceId: 7, startMs: 60000, status: 'review' }], total: 1 } },
    async previewShift() { return { token: 'preview', durationMs: 600000, items: [
      { id: saved.id, startMs: 60000, endMs: null, nextStartMs: 90000, nextEndMs: null, outOfBounds: false },
      { id: '2', startMs: 590000, endMs: null, nextStartMs: 620000, nextEndMs: null, outOfBounds: true }
    ] } },
    async shift(_catalog: string, input: unknown) { shifts.push(input); return { changed: 1, skipped: 1 } }
  }
  await center()
  await waitUntil(() => renderedText(view.root).includes('位置待确认'))
  await menu('原始', '批量校时')
  change('偏移秒数', '30')
  await click('预览校时')
  assert.match(renderedText(view.root), /01:00.*01:30.*09:50.*10:20.*越界/)
  assert.equal(shifts.length, 0)
  await click('调整 1 条')
  assert.deepEqual(shifts, [{ resourceId: 7, offsetMs: 30000, token: 'preview' }])
})

test('reviewed positions need explicit confirmation and can be kept without changing their times', async () => {
  let patch: unknown
  api.notes = { async update(_catalog: string, _ref: unknown, input: unknown) { patch = input; return saved } }
  await mount({ note: { ...original, status: 'review', resourceId: 2, startMs: 12000, endMs: 18000 } })
  await click('确认原位置有效')
  assert.deepEqual(patch, { confirmPosition: true })
})

test('detail pages past fifty reflections and can return to page one', async () => {
  const { default: VideoNotes } = await import('./VideoNotes')
  api.notes = { async list({ offset = 0, kind }: VideoNoteQuery) {
    assert.equal(kind, 'film')
    const total = 51
    return { total, items: Array.from({ length: Math.min(50, total - offset) }, (_, i) =>
      ({ ...original, id: crypto.randomUUID(), title: '感想' + (offset + i + 1) })) }
  } }
  await act(async () => { view = TestRenderer.create(<QueryClientProvider client={client}>
    <VideoNotes catalogId="a" videoId={1} libraryId={4} />
  </QueryClientProvider>) })
  await waitUntil(() => renderedText(view.root).includes('感想50'))
  await click('下一页')
  await waitUntil(() => renderedText(view.root).includes('感想51'))
  assert.ok(button('下一页').props.disabled)
  await click('上一页')
  await waitUntil(() => renderedText(view.root).includes('感想50'))
})

test('removing the final result of a page returns the notes center to a nonempty page', async () => {
  let total = 51
  api.notes = {
    async playlists() { return [] },
    async list({ offset = 0 }: VideoNoteQuery) {
      return { total, items: offset >= total ? [] : [{ ...original, title: offset ? '末页仅有的一条' : '第一页' }] }
    },
    async purge() { total = 50; return { ...saved, revision: 2 } }
  }
  await center()
  await scrollClips(50)
  await waitUntil(() => renderedText(view.root).includes('末页仅有的一条'))
  await menu('末页仅有的一条', '删除笔记')
  await waitUntil(() => renderedText(view.root).includes('不影响片段清单'))
  await click('永久删除')
  await waitUntil(() => renderedText(view.root).includes('第一页'))
})

test('selection in detached notes only offers deletion for a single note', async () => {
  api.notes = { async list() { return { total: 1, items: [{ ...original, videoId: null, status: 'detached' }] } } }
  await center('/tasks?tab=notes&status=detached')
  await waitUntil(() => !!button('重新关联'))
  change('选择 原始', '1')
  assert.ok(button('删除') && !button('导出') && !button('导出笔记'))
  assert.equal(!!button('标签'), false)
})

async function mountSearch(url: string) {
  const { default: GlobalSearchPage } = await import('../pages/GlobalSearchPage')
  const { DesktopSessionContext, useDesktopSession } = await import('../desktop/DesktopSessionContext')
  function Search() {
    const value = useDesktopSession()
    return <DesktopSessionContext.Provider value={{ ...value, session: { ...value.session, catalogId: 'a' } }}>
      <GlobalSearchPage />
    </DesktopSessionContext.Provider>
  }
  await act(async () => { view = TestRenderer.create(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[url]}><Search /></MemoryRouter>
  </QueryClientProvider>) })
}

test('global search separates clips, bookmarks and notes with one row of counts and a shared search scope', async () => {
  const queries: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    queries.push(query)
    if (query.kind === 'film') return { total: 1, items: [{ ...original, title: '观后记录' }] }
    if (query.kind === 'point') return { total: 0, items: [] }
    return { total: 2, items: ['变焦', '逆光'].map((title, i) => ({
      ...taggedClip, id: crypto.randomUUID(), videoTitle: '夜车', title, resourceId: 9,
      versionLabel: '修复版', partNumber: 2, startMs: 12000 + i * 1000
    })) }
  } }
  api.playback = { notePreview: async () => null }
  await mountSearch('/search?q=光线&libraries=2,1')
  const tabs = view.root.findAllByType('button').filter(node => node.props['aria-label']?.endsWith('结果'))
  assert.deepEqual(tabs.map(node => node.props['aria-label']), ['影片结果', '片段结果', '书签结果', '笔记结果'])
  assert.equal(button('影片结果').props['aria-pressed'], true)
  await waitUntil(() => renderedText(button('片段结果')) === '片段2')
  assert.equal(renderedText(button('书签结果')), '书签0')
  assert.equal(renderedText(button('笔记结果')), '笔记1')
  await click('片段结果')
  await waitUntil(() => renderedText(view.root).includes('逆光'))
  assert.match(renderedText(view.root), /变焦.*夜车.*修复版.*CD2.*00:12.*逆光.*夜车.*00:13/)
  assert.equal(view.root.findAllByProps({ 'aria-label': '笔记分类' }).length, 0)
  await click('书签结果')
  await waitUntil(() => renderedText(view.root).includes('没有匹配的书签'))
  assert.doesNotMatch(renderedText(view.root), /逆光|观后记录/)
  await click('笔记结果')
  await waitUntil(() => renderedText(view.root).includes('观后记录'))
  assert.deepEqual(queries.filter(query => query.limit !== 1).map(query => query.kind), ['range', 'point', 'film'])
  for (const query of queries) {
    assert.deepEqual(query.libraryIds, [1, 2])
    assert.equal(query.global, true)
    assert.equal(query.search, '光线')
  }
})

test('switching search categories clears incompatible filters and paging while reset keeps the current category', async () => {
  const queries: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    if (query.limit !== 1) queries.push(query)
    return { total: 100, items: [] }
  } }
  await mountSearch('/search?category=clips&libraries=1&noteOffset=50&tags=光线&minSec=5&text=no')
  await waitUntil(() => queries.at(-1)?.kind === 'range')
  assert.equal(queries.at(-1)?.offset, 50)
  assert.deepEqual(queries.at(-1)?.tags, ['光线'])
  await click('书签结果')
  await waitUntil(() => queries.at(-1)?.kind === 'point')
  const bookmark = queries.at(-1)!
  assert.equal(bookmark.offset, 0)
  assert.equal(bookmark.search, '')
  assert.equal(bookmark.tags, undefined)
  assert.equal(bookmark.minDurationMs, undefined)
  assert.equal(bookmark.hasText, false)
  await click('笔记结果')
  await waitUntil(() => queries.at(-1)?.kind === 'film')
  assert.equal(queries.at(-1)?.hasText, undefined)
  assert.deepEqual(queries.at(-1)?.libraryIds, [1])
  await click('清除全部')
  await waitUntil(() => queries.at(-1)?.libraryIds?.length === 0)
  assert.equal(queries.at(-1)?.kind, 'film')
  assert.equal(button('笔记结果').props['aria-pressed'], true)
  assert.ok(!button('全部播放'))
})

test('the note grid loads only available clips, can refresh the thumbnail and leaves the text readable after a failed frame', async () => {
  const frames: NotePreviewCommand[] = []
  api.playback = { async notePreview(command: NotePreviewCommand) {
    if (command.action === 'read') frames.push(command)
    return frames.length === 1 ? 'data:image/jpeg;base64,anBn' : null
  } }
  const clip = { ...original, startMs: 1000, resourceId: 3, title: '转场' }
  api.notes = { async list() { return { total: 3, items: [clip, { ...original, id: crypto.randomUUID() },
    { ...clip, id: crypto.randomUUID(), status: 'missing', title: '缺失' }] } } }
  await center()
  await waitUntil(() => renderedText(view.root).includes('转场'))
  assert.equal(button('缩略图网格').props['aria-pressed'], true)
  await waitUntil(() => view.root.findAllByType('img').length === 1)
  assert.equal(view.root.findByType('img').props.src, 'data:image/jpeg;base64,anBn')
  assert.equal(frames.length, 1)
  assert.ok(frames[0].action === 'read')
  assert.deepEqual(frames[0].ref, saved)
  await click('重新生成起点缩略图')
  await waitUntil(() => frames.length === 2 && !view.root.findAllByType('img').length)
  assert.ok(frames[1].action === 'read' && frames[1].regenerate)
  assert.match(renderedText(view.root), /转场.*缺失/)
})

test('note rows open the original marker by revision and only offer range playback for playable intervals', async () => {
  const { default: NoteList } = await import('./NoteList')
  const commands: NotePlaybackCommand[] = []
  api.playback = { async playNotes(request) { commands.push(request); return { ok: true } } }
  const clip = { ...original, resourceId: 3, startMs: 13000, endMs: 70000, versionLabel: '导演版', partNumber: 2 }
  const render = (changes = {}) => <QueryClientProvider client={client}>
    <NoteList catalogId="a" items={[{ ...clip, ...changes }]} />
  </QueryClientProvider>
  await act(async () => { view = TestRenderer.create(render()) })
  await click('从起点播放')
  await click('仅播放此段')
  await click('循环播放')
  assert.deepEqual(commands, ['jump', 'once', 'loop'].map(mode => ({ mode, catalogId: 'a', notes: [saved] })))
  await act(async () => view.update(render({ endMs: null })))
  assert.ok(button('从起点播放') && !button('仅播放此段') && !button('循环播放'))
  await act(async () => view.update(render({ status: 'review' })))
  assert.equal(button('从起点播放'), undefined)
  assert.match(renderedText(view.root), /导演版.*CD2.*位置待确认/)
})

test('starts a queue in visible list order across pages, with only the selected intervals', async () => {
  const commands: NotePlaybackCommand[] = []
  const other = { ...saved, id: crypto.randomUUID(), generation: 2 }
  api.playback = { async playNotes(request) { commands.push(request); return { ok: true } } }
  api.notes = { async list({ offset }: VideoNoteQuery) {
    const interval = { ...original, resourceId: 3, startMs: 0, endMs: 5000 }
    return { total: 51, items: offset ? [{ ...interval, ...other, videoId: 9, title: '第二部' }]
      : [{ ...interval, title: '第一部' }, { ...original, id: crypto.randomUUID(), title: '全片' }] }
  } }
  await center()
  await scrollClips(50)
  await waitUntil(() => renderedText(view.root).includes('第二部'))
  change('选择 第二部', '1')
  await scrollClips(0)
  await waitUntil(() => renderedText(view.root).includes('第一部'))
  change('选择 全片', '1')
  change('选择 第一部', '1')
  await click('播放所选')
  assert.deepEqual(commands.map(({ mode, catalogId, notes }) => ({ mode, catalogId,
    notes: notes.map(({ id, revision, generation }) => ({ id, revision, generation })) })),
  [{ mode: 'queue', catalogId: 'a', notes: [saved, other] }])
  assert.deepEqual(commands[0].notes.map(entry => 'endMs' in entry && entry.endMs), [5000, 5000])
})

test('film detail does not show unfinished playback ranges, which stay available in drafts', async () => {
  const { default: VideoNotes } = await import('./VideoNotes')
  api.notes = { list: async () => ({ items: [], total: 0 }) }
  await mount({ resourceId: 8, initialRange: { startMs: 5000, endMs: 7400 } })
  change('备注', '还没有写完')
  await act(async () => view.unmount())
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}>
      <VideoNotes catalogId="a" videoId={1} libraryId={4} />
    </QueryClientProvider>)
  })
  await waitUntil(() => renderedText(view.root).includes('暂无笔记'))
  assert.doesNotMatch(renderedText(view.root), /草稿|还没有写完|书签与片段/)
  await act(async () => view.unmount())
  await center('/tasks?tab=notes&status=drafts')
  await waitUntil(() => !!button('继续编辑 片段 · 00:05–00:07.4'))
  await click('继续编辑 片段 · 00:05–00:07.4')
  assert.equal(view.root.findByType('textarea').props.value, '还没有写完')
})

test('an interrupted selection keeps the range even when no title or comment was typed', async () => {
  const selection = { resourceId: 8, initialRange: { startMs: 100, endMs: 1000 } }
  await mount(selection)
  await act(async () => view.unmount())
  await mount(selection)
  assert.match(renderedText(view.root), /已恢复本机草稿/)
  await click('丢弃草稿')
  await act(async () => view.unmount())
  await mount(selection)
  assert.doesNotMatch(renderedText(view.root), /已恢复本机草稿/)
})

test('both discs of an unnamed cut share its number in the detail editor after changing the default', async () => {
  const resources = [
    { id: 5, is_primary: 0, version_label: null, display_name: 'sample.mp4' },
    { id: 7, is_primary: 0, version_key: 'two', part_number: 2, display_name: 'B' },
    { id: 8, is_primary: 1, version_key: 'two', part_number: 1, display_name: 'A' }
  ]
  await mount({ resourceId: 8, resources })
  assert.match(renderedText(view.root), /版本 1 · CD1/)
  change('版本与分盘', '7')
  assert.match(renderedText(view.root), /版本 1 · CD2/)
  change('版本与分盘', '5')
  assert.match(renderedText(view.root), /版本 2/)
})

test('short notes in the center show readable Markdown without loading images in either view', async () => {
  const note = { ...original, body: '**转场** ![场记](https://example.invalid/tracker.jpg)' }
  api.notes = { async list() { return { total: 1, items: [note] } } }
  await center()
  await waitUntil(() => renderedText(view.root).includes('转场'))
  function checkPreview() {
    const row = view.root.findByType('article')
    assert.ok(row.findAllByType('strong').some(node => renderedText(node) === '转场'))
    assert.equal(row.findAllByType('img').length, 0)
    assert.doesNotMatch(renderedText(row), /tracker\.jpg/)
  }
  checkPreview()
  await click('缩略图网格')
  checkPreview()
})

test('an open notes center follows source changes after a scan and a manual library edit', async () => {
  const { invalidateAllLibraryQueries, invalidateVideoLibraryQueries } = await import('../query/invalidateLibraryQueries')
  let source = 'available'
  api.notes = { async list() {
    return { total: 1, items: [{ ...original, resourceId: 9, startMs: 1000, status: source }] }
  } }
  await center()
  await waitUntil(() => !!button('从起点播放'))
  source = 'missing'
  await act(async () => invalidateAllLibraryQueries(client))
  await waitUntil(() => renderedText(view.root).includes('来源缺失'))
  assert.ok(button('查看来源'))
  assert.equal(button('从起点播放'), undefined)
  source = 'review'
  await act(async () => invalidateVideoLibraryQueries(client))
  await waitUntil(() => renderedText(view.root).includes('位置待确认'))
  assert.ok(button('核对位置'))
  assert.equal(button('查看来源'), undefined)
})

test('detached notes remain reachable while the regular list remembers the selected film, library and resource state', async () => {
  const requests: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    requests.push(query)
    return { items: [], total: 0 }
  }, async tags() { return { items: [], hasMore: false } } }
  const { openTasks, goBack } = await center('/notes?libraries=1&film=7&status=available')
  await waitUntil(() => requests.length > 0)
  await openTasks()
  await click('失去关联')
  await waitUntil(() => requests.at(-1)?.section === 'detached')
  const detached = requests.at(-1)!
  assert.deepEqual([detached.libraryIds, detached.videoId, detached.status], [undefined, undefined, undefined])
  await click('筛选')
  assert.doesNotMatch(renderedText(view.root), /资源状态|媒体库/)
  await click('查看结果')
  await goBack()
  await waitUntil(() => requests.at(-1)?.section === 'active')
  assert.deepEqual(requests.at(-1)?.libraryIds, [1])
  assert.equal(requests.at(-1)?.videoId, 7)
  assert.equal(requests.at(-1)?.status, 'available')
})

test('a selection beyond the direct batch limit can play but cannot edit or delete', async () => {
  const items = Array.from({ length: 201 }, (_, i) => ({
    ...original, id: crypto.randomUUID(), generation: i + 1, body: '', title: '第' + (i + 1) + '段',
    startMs: i * 1000, endMs: i * 1000 + 500, resourceId: 4
  }))
  api.notes = {
    async list({ offset = 0, limit = 50 }: VideoNoteQuery) {
      return { items: items.slice(offset, offset + limit), total: items.length }
    },
  }
  await center()
  for (let offset = 0; offset < items.length; offset += 50) {
    if (offset) await scrollClips(offset)
    await waitUntil(() => renderedText(view.root).includes(items[offset].title))
    const checks = view.root.findAllByType('input').filter(el => el.props.type === 'checkbox')
    act(() => { for (const node of checks) if (!node.props.checked) node.props.onChange({}) })
  }
  assert.match(renderedText(view.root), /已选 201 条/)
  const deleteDisabled = () => button('删除').props.disabled
  assert.ok(deleteDisabled() && button('标签').props.disabled && !button('播放所选').props.disabled)
  assert.match(renderedText(view.root), /200/)
  change('选择 第201段', '')
  assert.ok(!deleteDisabled() && !button('播放所选').props.disabled)
})

test('shows the structured catalog conflict message when someone else reattaches a note first', async () => {
  api.notes = {
    async list() { return { items: [{ ...original, videoId: null, status: 'detached' }], total: 1 } },
    async update() {
      throw structuredError('VERSION_CONFLICT', '笔记已被修改，请查看最新版或另存为新笔记')
    }
  }
  await center('/tasks?tab=notes&status=detached')
  await waitUntil(() => !!button('重新关联'))
  await click('重新关联')
  change('按影片查找', '夜车')
  await waitUntil(() => !!button('TEST-001 · 夜车'))
  await click('TEST-001 · 夜车')
  await click('确认关联')
  assert.match(renderedText(view.root), /笔记已被修改/)
})

test('a shared vocabulary name containing a comma is one tag through filtering, reopening and removal', async () => {
  const name = '巴黎, 1960'
  const calls: VideoNoteQuery[] = []
  api.notes = {
    async list(query: VideoNoteQuery) { calls.push(query); return { total: 0, items: [] } },
    async tags() { return { items: [{ id: 5, name, noteCount: 2, videoCount: 3 }], hasMore: false } }
  }
  await center()
  await click('筛选')
  await waitUntil(() => renderedText(view.root).includes(name))
  change('标签 ' + name, '1')
  await click('查看结果')
  assert.deepEqual(calls.at(-1)?.tags, [name])
  await act(async () => view.unmount())
  await center()
  await waitUntil(() => renderedText(view.root).includes('#' + name))
  await click('清除全部')
  await waitUntil(() => !calls.at(-1)?.tags?.length)
})

test('grouping detached notes keeps distinct original films separate even after the IDs have been cleared', async () => {
  const detached = { ...original, status: 'detached', videoId: null }
  api.notes = { async list() { return { items: [
    { ...detached, videoTitle: '冬夜', code: 'WIN-01' },
    { ...detached, videoTitle: '冬夜', code: 'WIN-01', id: crypto.randomUUID() },
    { ...detached, videoTitle: '夏雨', code: 'SUM-02', id: crypto.randomUUID() }
  ], total: 3 } } }
  await center('/tasks?tab=notes&status=detached&sort=video')
  await waitUntil(() => view.root.findAllByType('article').length === 3)
  assert.deepEqual(view.root.findAllByType('h3').map(renderedText), ['冬夜', '夏雨'])
})

test('explains the tag name limit while editing and keeps the entire draft for correction', async () => {
  await mount({ note: taggedClip })
  change('备注', '写到一半')
  change('添加标签', '记'.repeat(201))
  assert.equal(button('保存片段').props.disabled, true)
  assert.match(renderedText(view.root), /每个标签最多 200 个字符/)
  change('添加标签', '记'.repeat(200))
  assert.ok(!button('保存片段').props.disabled)
  assert.equal(view.root.findByType('textarea').props.value, '写到一半')
})

test('batch tag editing flags an oversized label before applying it to the selection', async () => {
  api.notes = { async list() { return { items: [taggedClip], total: 1 } } }
  await center()
  await waitUntil(() => renderedText(view.root).includes('原始'))
  change('选择 原始', '1')
  await click('标签')
  change('添加标签', '夜景，' + '记'.repeat(201))
  assert.ok(button('添加到所选笔记').props.disabled)
  assert.ok(button('从所选笔记移除').props.disabled)
  assert.match(renderedText(view.root), /每个标签最多 200 个字符/)
  change('添加标签', '夜景')
  assert.ok(!button('添加到所选笔记').props.disabled)
})

test('compares the latest disc and range when a different device moves a marker under review', async () => {
  const note = { ...original, status: 'review', resourceId: 7, startMs: 1000, endMs: 4200 }
  api.notes = {
    async update() { throw structuredError('VERSION_CONFLICT', '笔记已修改') },
    async get() { return { ...note, status: 'available', revision: 2, versionLabel: '加长版',
      partNumber: 2, startMs: 32100, endMs: 53300 } }
  }
  await mount({ note })
  await click('确认原位置有效')
  await click('查看最新版')
  assert.match(renderedText(view.root), /加长版.*CD2.*00:32\.1–00:53\.3/)
  assert.equal(view.root.findByProps({ 'aria-label': '起点' }).props.value, '00:01')
})

test('relinking a clip uses the same version number for both parts and identifies missing discs', async () => {
  const previous = api.videos.get
  api.videos.get = async () => ({ ...library, resources: [
    { id: 4, kind: 'local', version_label: '单盘', part_number: 1, is_primary: 0 },
    { id: 5, kind: 'local', version_label: '', part_number: 2, is_primary: 0, version_key: 'pair', is_missing: 1 },
    { id: 6, kind: 'local', version_label: '', part_number: 1, is_primary: 1, version_key: 'pair' }
  ] })
  try {
    api.notes = { async list() { return { total: 1, items: [{ ...original, status: 'detached',
      videoId: null, code: 'OLD', startMs: 135000 }] } } }
    await center('/tasks?tab=notes&status=detached')
    await waitUntil(() => !!button('重新关联'))
    await click('重新关联')
    change('按影片查找', '夜车')
    await waitUntil(() => !!button('TEST-001 · 夜车'))
    await click('TEST-001 · 夜车')
    await waitUntil(() => !!button('确认关联'))
    change('关联分盘', '5')
    await waitUntil(() => !button('确认关联').props.disabled)
    assert.match(renderedText(view.root), /版本 1 · CD2 · 缺失/)
  } finally { api.videos.get = previous }
})

test('a pending save holds the note dialog open and leaves the full draft editable again on failure', async () => {
  let reject!: (reason: Error) => void
  api.notes = { create: () => new Promise((_, fail) => { reject = fail }) }
  const { default: NoteEditorModal } = await import('./NoteEditorModal')
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}>
      <NoteEditorModal catalogId="a" videoId={1} onCancel={() => assert.fail('dismissed before save')} />
    </QueryClientProvider>)
  })
  change('笔记正文', '山路上的雨')
  await act(async () => { void button('保存笔记').props.onClick({}) })
  assert.ok(button('关闭').props.disabled)
  assert.ok(view.root.findByType('textarea').props.disabled)
  await waitUntil(() => typeof reject === 'function')
  await act(async () => reject(new Error('连接断开')))
  assert.ok(!button('关闭').props.disabled && !view.root.findByType('textarea').props.disabled)
  assert.equal(view.root.findByType('textarea').props.value, '山路上的雨')
  assert.match(renderedText(view.root), /连接断开/)
})

test('the clips menu only saves playlists and does not load issues or drafts', async () => {
  const requests: VideoNoteQuery[] = []
  let draftReads = 0
  api.notes = {
    async list(query: VideoNoteQuery) { requests.push(query); return { items: [taggedClip], total: 1 } },
    async draftShots() { draftReads++; return [] }
  }
  await center()
  await waitUntil(() => !!button('#光线'))
  const { RowActionMenu } = await import('../components/RowActionMenu')
  const menu = view.root.findAllByType(RowActionMenu).find(node => node.props.identity === '片段')!
  assert.deepEqual(menu.props.items.map((item: { label: string }) => item.label), ['保存为手动清单', '保存为智能清单'])
  assert.ok(requests.every(query => query.kind === 'range' && query.section === 'active'))
  assert.equal(draftReads, 0)
})

test('a full draft store still lets the user explicitly save text and retry the same request', async () => {
  const previous = storage.setItem
  const attempts: string[] = []
  api.notes = { async create(_id: string, _input: unknown, operationId: string) {
    attempts.push(operationId)
    if (attempts.length === 1) throw new Error('连接中断')
    return saved
  } }
  try {
    storage.setItem = () => { throw new Error('QuotaExceeded') }
    await mount()
    change('笔记正文', '不能丢失')
    assert.match(renderedText(view.root), /草稿保存失败/)
    await click('保存笔记')
    await click('保存笔记')
    assert.equal(attempts.length, 2)
    assert.ok(attempts[0] && attempts[1] === attempts[0])
  } finally { storage.setItem = previous }
})

test('previews the selected detached clips together before confirming one new disc', async () => {
  const other = { ...saved, id: crypto.randomUUID() }
  const source = { ...original, status: 'detached', videoId: null, detachedSource: 'the-original-disc', code: 'OLD' }
  const items = [{ ...source, startMs: 900 }, { ...source, ...other, startMs: 15500, endMs: 20500, title: '光线' }]
  let written: unknown
  api.notes = {
    async list() { return { items, total: 2 } },
    async bulk(_id: string, change: unknown) { written = change; return { changed: 2, skipped: 0 } }
  }
  await center('/tasks?tab=notes')
  await waitUntil(() => renderedText(view.root).includes('OLD'))
  change('选择 原始', '1')
  change('选择 光线', '1')
  await click('批量重新关联')
  change('按影片查找', '夜车')
  await waitUntil(() => !!button('TEST-001 · 夜车'))
  await click('TEST-001 · 夜车')
  change('关联分盘', '29')
  await waitUntil(() => !button('预览关联').props.disabled)
  await click('预览关联')
  assert.match(renderedText(view.root), /保留原时间.*00:00.9.*00:15.5–00:20.5/)
  assert.equal(written, undefined)
  await click('确认关联 2 条')
  assert.deepEqual(written, { action: 'relink', notes: [saved, other], videoId: 7, resourceId: 29 })
})

const capturedDisc = {
  key: 'a'.repeat(32), libraryId: 1, offsetMs: 0, code: 'TEST-001', partNumber: null, versionLabel: null
}

test('inserting frames writes inline Markdown, preserving only pictures used in the body in reading order', async () => {
  const frames = [3000, 7500, 9500].map(timeMs => ({
    id: crypto.randomUUID(), draftId: crypto.randomUUID(), caption: '', imagePath: null, bytes: 512,
    origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, videoTitle: '夜车', resourceId: 7, timeMs }
  }))
  const staged: string[][] = [], discarded: string[][] = []
  const writes: string[] = []
  api.notes = {
    async stageDraftShots(_catalog: string, ids: string[]) {
      staged.push(ids)
      return ids.map(id => ({ id, uploadId: crypto.randomUUID() }))
    },
    async create(_catalog: string, input: { body: string }) { writes.push(input.body); return saved },
    async discardDraftShots(_catalog: string, ids: string[]) { discarded.push(ids) }
  }
  let index = 0
  api.playback = {
    snapshot: async () => ({ sessionId: 'current', phase: 'playing', target: { videoId: 1, resourceId: 7 }, position: 3 }),
    captureNote: async () => frames[index++]
  }
  Object.assign(api.notes, { draftImage: async () => 'data:image/jpeg;base64,frame' })
  await mount()
  const insert = button('插入图片')
  assert.equal(insert.props.title, '插入图片')
  assert.equal(renderedText(insert), '')
  const text = () => view.root.findByType('textarea').props.value
  change('笔记正文', '列车驶入')
  async function addFrame() {
    const before = text()
    await click('插入图片')
    await waitUntil(() => !button('当前画面').props.disabled && !button('插入正文').props.disabled)
    assert.equal(text(), before)
    await click('插入正文')
  }
  await addFrame()
  assert.equal(text(), '列车驶入![画面 00:03](#1)')
  await addFrame()
  await addFrame()
  assert.doesNotMatch(renderedText(view.root), /附件|关联信息/)
  assert.equal(button('插入附件'), undefined)
  change('笔记正文', '![远景](#3) ![站台](#1) ![近景](#3) `![示例](#2)`')
  await click('保存笔记')
  const [first, second, third] = frames.map(frame => frame.id)
  assert.deepEqual(staged, [[third, first]])
  assert.deepEqual(discarded, [[third, first, second]])
  assert.deepEqual(writes, [`![远景](attachments/${third}.jpg) ![站台](attachments/${first}.jpg) ![近景](attachments/${third}.jpg) ` + '`![示例](#2)`'])
})

test('image picker ignores other films and captures the selected clip cover on confirmation', async () => {
  const commands: unknown[] = []
  const { key } = capturedDisc
  api.playback = {
    snapshot: async () => ({ sessionId: 'other', phase: 'playing', target: { videoId: 2, resourceId: 29 }, position: 4 }),
    notePreview: async () => null,
    async captureNote(command) {
      commands.push(command)
      return { id: crypto.randomUUID(), draftId: crypto.randomUUID(), bytes: 512,
        origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, videoTitle: '夜车', resourceId: 7, timeMs: 15300 } }
    }
  }
  api.notes = {
    async source(query: { resourceId: number }) { return { ...query, key, durationMs: 30000 } },
    async list(query: VideoNoteQuery) {
      assert.equal(query.videoId, 1)
      return { items: [{ ...taggedClip, title: '桥上', coverMs: 15300 }], total: 1 }
    }
  }
  await mount()
  await click('插入图片')
  await waitUntil(() => !!button('当前画面')?.props.disabled && !button('插入正文').props.disabled)
  change('画面时间', '00:30')
  assert.ok(button('插入正文').props.disabled)
  await click('书签与片段')
  await waitUntil(() => !!button('选择标记 桥上'))
  await click('选择标记 桥上')
  await waitUntil(() => !button('插入正文').props.disabled)
  assert.deepEqual(commands, [])
  await click('插入正文')
  assert.deepEqual(commands, [{ catalogId: 'a', videoId: 1, resourceId: 7, key, timeMs: 15300,
    draftId: (commands[0] as { draftId: string }).draftId }])
  assert.equal(view.root.findByType('textarea').props.value, '![画面 00:15.3](#1)')
})

test('canceling the current image discards the temporary frame and leaves the body unchanged', async () => {
  const id = crypto.randomUUID()
  const discarded: string[] = []
  api.playback = {
    snapshot: async () => ({ sessionId: 'current', phase: 'paused', target: { videoId: 1, resourceId: 7 }, position: 3 }),
    captureNote: async () => ({ id, draftId: crypto.randomUUID(), origin: { videoId: 1, timeMs: 3000 } })
  }
  api.notes = { draftImage: async () => 'data:image/jpeg;base64,frame',
    discardDraftShots: async (_catalog: string, ids: string[]) => discarded.push(...ids) }
  await mount()
  change('笔记正文', '原文')
  await click('插入图片')
  await waitUntil(() => !!button('当前画面')?.props['aria-pressed'] && !button('插入正文').props.disabled)
  const cancel = view.root.findAllByType('button').filter(node => renderedText(node) === '取消').at(-1)!
  await act(async () => cancel.props.onClick({}))
  assert.deepEqual(discarded, [id])
  assert.equal(view.root.findByType('textarea').props.value, '原文')
})

test('reuploads preserved draft frames after an expired upload instead of retrying stale handles forever', async () => {
  const shot = { id: crypto.randomUUID(), draftId: crypto.randomUUID(), caption: '站台', bytes: 1024, imagePath: null,
    origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, resourceId: 7, videoTitle: '夜车', timeMs: 3200 } }
  const attempts: string[] = []
  const removed: string[][] = []
  api.notes = {
    async draftImage() { return 'data:image/jpeg;base64,AA==' },
    async stageDraftShots(_catalog: string, ids: string[], operationId: string) {
      assert.deepEqual(ids, [shot.id])
      attempts.push(operationId)
      return [{ id: shot.id, origin: shot.origin, uploadId: operationId }]
    },
    async create(_catalog: string, input: { screenshots: { uploadId: string }[] }) {
      if (input.screenshots[0].uploadId === attempts[0]) throw structuredError('UPLOAD_EXPIRED', '上传已过期')
      return saved
    },
    async discardDraftShots(_catalog: string, ids: string[]) { removed.push(ids) }
  }
  await mount({ initialShots: [shot] })
  await click('保存笔记')
  assert.match(renderedText(view.root), /上传已过期/)
  assert.deepEqual(removed, [])
  await click('保存笔记')
  assert.equal(new Set(attempts).size, 2)
  assert.deepEqual(removed, [[shot.id]])
})

test('a lost response uses the very same operation after restarting with an unchanged screenshot draft', async () => {
  const shot = { id: crypto.randomUUID(), draftId: crypto.randomUUID(), caption: '', imagePath: null, bytes: 512,
    origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, videoTitle: '夜车', resourceId: 7, timeMs: 4000 } }
  const attempts: string[] = []
  api.notes = {
    async draftImage() { return 'data:image/jpeg;base64,AA==' },
    async stageDraftShots(_catalog: string, ids: string[], operationId: string) {
      return ids.map(id => ({ id, origin: shot.origin, uploadId: operationId }))
    },
    async create(_catalog: string, _input: unknown, op: string) {
      attempts.push(op)
      if (attempts.length === 1) throw new Error('连接中断')
      return saved
    },
    async discardDraftShots() {}
  }
  await mount({ initialShots: [shot] })
  change('笔记标题', '夜车')
  await click('保存笔记')
  assert.match(renderedText(view.root), /连接中断/)
  await act(async () => view.unmount())
  await mount()
  assert.match(renderedText(view.root), /已恢复本机草稿/)
  await click('保存笔记')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0], attempts[1])
})

test('a collapsed excerpt never exposes a cut-off internal time or image destination', async () => {
  const { default: NoteList } = await import('./NoteList')
  const items = ['[画外音](javdex-note:' + 'a'.repeat(32) + '/1/2/00:03)',
    '![车站](attachments/' + crypto.randomUUID() + '.jpg)'].map((link, index) =>
    ({ ...original, id: crypto.randomUUID(), title: '旅途' + index, body: '文'.repeat(120) + link + '进入下一幕' }))
  api.notes = { async source() { return null } }
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}><NoteList catalogId="a" items={items} /></QueryClientProvider>)
  })
  assert.doesNotMatch(renderedText(view.root), /javdex-note:|attachments\/|进入下一幕/)
  await click('展开全部')
  assert.match(renderedText(view.root), /画外音.*进入下一幕/)
})

test('an unreadable screenshot is labelled as missing without losing its note or the other attachments', async () => {
  const { default: NoteList } = await import('./NoteList')
  const screenshots = ['进站', '离站'].map(caption => ({
    id: crypto.randomUUID(), imagePath: 'note_screenshots/' + crypto.randomUUID() + '.jpg', caption, bytes: 1024,
    origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, videoTitle: '夜车', resourceId: 7, timeMs: 3200 }
  }))
  await act(async () => {
    view = TestRenderer.create(<QueryClientProvider client={client}>
      <NoteList catalogId="a" items={[{ ...original, screenshots,
        body: '旧记录 ' + screenshots.map(shot => `![${shot.caption}](attachments/${shot.id}.jpg)`).join(' ') }]} />
    </QueryClientProvider>)
  })
  const first = button('查看截图 1').findByType('img')
  act(() => { first.props.onError?.({ currentTarget: { src: first.props.src } }) })
  assert.ok(view.root.findAll(n => n.props['aria-label'] === '截图缺失').length)
  assert.equal(button('查看截图 2').findByType('img').props.alt, '离站')
  assert.match(renderedText(view.root), /旧记录/)
})

for (const outcome of ['lost response', 'playlist conflict']) test('preserves new note intent on ' + outcome + ' in a playlist save', async () => {
  const id = crypto.randomUUID()
  const requests: unknown[] = []
  api.notes = {
    async source() { return null },
    async playlists() { return [{ id, name: '列车', revision: requests.length + 1, total: requests.length }] },
    async create(_catalog: string, input: unknown, op: string) {
      requests.push({ input, op })
      if (requests.length === 1) {
        if (outcome === 'playlist conflict') throw structuredError('VERSION_CONFLICT', '片段清单已变化')
        throw new Error('未收到响应')
      }
      return saved
    }
  }
  const open = () => mount({ resourceId: 7, initialRange: { startMs: 1000, endMs: 8000 } })
  await open()
  change('片段标题', '车窗')
  async function submit() {
    await click('保存并加入清单')
    await waitUntil(() => renderedText(view.root).includes('列车'))
    const checkbox = view.root.findAllByType('input').find(el => el.props['aria-label'] === '列车')!
    act(() => checkbox.props.onChange({ target: { checked: true } }))
    await click('保存并加入')
  }
  await submit()
  await waitUntil(() => renderedText(view.root).includes(outcome === 'playlist conflict' ? '片段清单已变化' : '未收到响应'))
  await act(async () => view.unmount())
  await open()
  await submit()
  await waitUntil(() => requests.length === 2)
  if (outcome === 'lost response') assert.deepEqual(requests[1], requests[0])
  else {
    const second = requests[1] as { op: string; input: { playlists: unknown[] } }
    assert.deepEqual(second.input.playlists, [{ id, revision: 2 }])
    assert.notEqual(second.op, (requests[0] as { op: string }).op)
  }
})

test('time references search and page only through playable markers on the edited film', async () => {
  const queries: VideoNoteQuery[] = []
  const clip = { ...taggedClip, videoId: 42, title: '进站' }
  const mark = { ...clip, id: crypto.randomUUID(), resourceId: 8, title: '', body: '车窗', endMs: null }
  const key = 'b'.repeat(32)
  api.notes = {
    async list(query: VideoNoteQuery) {
      queries.push(query)
      return { items: [query.offset || query.search ? mark : clip], total: query.search ? 1 : 13 }
    },
    async source(query: { videoId: number; resourceId: number }) { return { ...query, key, durationMs: 30000 } }
  }
  await mount({ videoId: 42 })
  await click('插入时间引用')
  await waitUntil(() => !!button('选择标记 进站'))
  assert.ok(button('当前时间').props.disabled)
  await click('选择标记 进站')
  await waitUntil(() => !button('插入引用').props.disabled)
  assert.equal(button('选择标记 进站').props['aria-pressed'], true)
  await click('下一页')
  await waitUntil(() => !!button('选择标记 车窗'))
  assert.ok(button('插入引用').props.disabled)
  change('查找书签与片段', '车窗')
  await waitUntil(() => queries.at(-1)?.search === '车窗' && !!button('选择标记 车窗'))
  assert.equal(queries.at(-1)?.offset, 0)
  assert.ok(queries.some(q => q.offset === 12))
  assert.ok(queries.every(q => q.videoId === 42 && q.kind === 'clip' && q.status === 'available' && !q.resourceId))
  await click('选择标记 车窗')
  await waitUntil(() => !button('插入引用').props.disabled)
  change('引用文字', '窗外')
  await click('插入引用')
  assert.equal(view.root.findByType('textarea').props.value, '[窗外](javdex-note:' + key + '/42/8/00:12)')
})

test('time links do not report the source as unavailable before the library answers', async () => {
  let reply!: (value: null) => void
  api.notes = { source: () => new Promise(resolve => { reply = resolve }) }
  await mount()
  change('笔记正文', '[风景](javdex-note:' + 'b'.repeat(32) + '/1/2/00:07)')
  await click('预览')
  const link = () => button('回看 00:07')
  assert.ok(link().props.disabled)
  assert.match(link().props.title, /正在确认/)
  await act(async () => reply(null))
  await waitUntil(() => renderedText(link()).includes('不可定位'))
  assert.ok(link().props.disabled)
  assert.match(link().props.title, /无法确认原始资源/)
})

test('discarding an uncertain draft allows a new note with the same content', async () => {
  const created = new Set<string>()
  let disconnected = true
  api.notes = { async create(_catalog: string, _input: unknown, operationId: string) {
    created.add(operationId)
    if (disconnected) throw new Error('连接中断')
    return saved
  } }
  await mount()
  change('笔记正文', '重复记录')
  await click('保存笔记')
  assert.match(renderedText(view.root), /连接中断/)
  await click('丢弃草稿')
  disconnected = false
  change('笔记正文', '重复记录')
  await click('保存笔记')
  assert.equal(created.size, 2)
})

for (const scenario of ['lost reply', 'lost reply with cover', 'expired cover']) {
  test(`manual retry creates only one playlist after a failed request (${scenario})`, async () => {
    const cover = scenario.includes('cover')
    const expired = scenario === 'expired cover'
    const { default: Dialog } = await import('./ClipPlaylistDialog')
    const writes = new Map<string, typeof saved>()
    let created: { id: string } | undefined
    const uploads: string[] = []
    api.notes = {
      async stageClipCover() {
        const uploadId = crypto.randomUUID()
        uploads.push(uploadId)
        return { uploadId }
      },
      async changePlaylist(_catalog: string, input: { cover?: { uploadId: string } }, operationId = crypto.randomUUID()) {
        if (expired && input.cover?.uploadId === uploads[0]) throw structuredError('UPLOAD_EXPIRED', '上传已过期')
        if (writes.has(operationId)) return writes.get(operationId)
        writes.set(operationId, { ...saved, id: crypto.randomUUID() })
        if (!expired && writes.size === 1) throw new Error('连接中断')
        return writes.get(operationId)
      }
    }
    await act(async () => {
      view = TestRenderer.create(<QueryClientProvider client={client}>
        <Dialog catalogId="a" close={value => { created = value }} />
      </QueryClientProvider>)
    })
    const name = view.root.findAllByType('input').find(node => node.props.id === 'clip-name')!
    act(() => name.props.onChange({ target: { value: '途中' } }))
    if (cover) {
      const picker = view.root.findAllByType('input').find(node => node.props.type === 'file')!
      act(() => picker.props.onChange({ target: { files: [new File(['cover'], 'night.jpg', { type: 'image/jpeg' })] } }))
    }
    await click('创建')
    assert.equal(created, undefined)
    await click('创建')
    assert.deepEqual(created, writes.values().next().value)
    assert.equal(writes.size, 1)
    assert.equal(uploads.length, expired ? 2 : cover ? 1 : 0)
  })
}

test('an automatic cover requests a start frame only after a display image fails to load', async () => {
  const { default: Cover } = await import('./ClipPlaylistCover')
  const frames: NotePreviewCommand[] = []
  api.playback = { async notePreview(command) {
    frames.push(command)
    return 'data:image/jpeg;base64,anBn'
  } }
  const item = { id: crypto.randomUUID(), name: '车站', description: '', revision: 1, updatedAt: '2027-01-01',
    rule: null, invalidRule: false, pinned: false, coverPath: 'note_screenshots/display.jpg', coverFrame: saved,
    total: 1, durationMs: 3500, unavailable: 0 }
  await act(async () => {
    view = TestRenderer.create(<Cover catalogId="a" item={item} />)
  })
  assert.equal(frames.length, 0)
  const image = () => view.root.findByType('img')
  assert.match(image().props.src, /display\.jpg/)
  await act(async () => image().props.onError?.())
  assert.equal(image().props.src, 'data:image/jpeg;base64,anBn')
  assert.equal(frames.length, 1)
})

test('removing the last draft frame still allows explicit discard and cleans that file', async () => {
  const shot = { id: crypto.randomUUID(), draftId: crypto.randomUUID(), caption: '', bytes: 100, imagePath: null,
    origin: { ...capturedDisc, catalogId: crypto.randomUUID(), videoId: 1, resourceId: 2, videoTitle: '山路', timeMs: 4500 } }
  const discarded: string[][] = []
  api.notes = {
    async draftImage() { return 'data:image/jpeg;base64,anBn' },
    async discardDraftShots(_catalog: string, ids: string[]) { discarded.push(ids) }
  }
  await mount({ initialShots: [shot] })
  assert.match(view.root.findByType('textarea').props.value, /画面 00:04.5/)
  change('笔记正文', '')
  assert.doesNotMatch(renderedText(view.root), /撤销移除|附件/)
  assert.equal(button('保存笔记').props.disabled, true)
  assert.deepEqual(discarded, [])
  await click('丢弃草稿')
  assert.deepEqual(discarded, [[shot.id]])
  assert.equal(button('丢弃草稿'), undefined)
})

test('opening an incomplete draft does not mix its text into the saved note or erase the local copy', async () => {
  const storageKey = 'unfinished'
  const incomplete = JSON.stringify({
    ref: saved, start: '', end: '', title: '未完成', body: '缺少附件记录',
    tags: { input: '', values: [] }, updatedAt: new Date().toISOString()
  })
  storage.setItem(storageKey, incomplete)
  await mount({ note: original, storageKey })
  assert.equal(view.root.findByType('textarea').props.value, original.body)
  assert.doesNotMatch(renderedText(view.root), /已恢复本机草稿/)
  assert.equal(storage.getItem(storageKey), incomplete)
})

test('the clip page remembers view and size but never the temporary search or the mixed tabs', async () => {
  const calls: VideoNoteQuery[] = []
  api.notes = { async list(q: VideoNoteQuery) { calls.push(q); return { total: 0, items: [] } } }
  await center()
  assert.ok(!button('书签') && !button('笔记'))
  assert.equal(button('缩略图网格').props['aria-pressed'], true)
  change('搜索片段', '夜车')
  change('片段尺寸', 'large')
  await waitUntil(() => calls.some(q => q.kind === 'range' && q.search === '夜车'))
  await act(async () => view.unmount())
  await center()
  assert.equal(view.root.findByProps({ 'aria-label': '片段尺寸' }).props.value, 'large')
  assert.equal(view.root.findByProps({ 'aria-label': '搜索片段' }).props.value, '')
})

test('an inline memo writes only the original bookmark revision and retains the input on failure', async () => {
  const point = { ...original, resourceId: 3, startMs: 900, title: '', body: '' }
  const writes: unknown[] = []
  api.notes = {
    async list() { return { total: 1, items: [point] } },
    async update(...args: unknown[]) {
      writes.push(args)
      if (writes.length === 1) throw new Error('连接失败')
      point.body = '灯光'
      return saved
    }
  }
  await center('/notes?kind=point')
  await waitUntil(() => !!button('添加备注'))
  await click('添加备注')
  change('书签备注', '灯光')
  await click('保存备注')
  assert.equal(view.root.findByType('article').findAllByType('input').find(node => node.props['aria-label'] === '书签备注')?.props.value, '灯光')
  await click('保存备注')
  await waitUntil(() => renderedText(view.root.findByType('article')).includes('灯光'))
  assert.deepEqual(writes, Array(2).fill(['a', saved, { body: '灯光' }]))
})

test('a center clip uses the cover for one segment and its timestamp for normal playback', async () => {
  const commands: NotePlaybackCommand[] = []
  api.playback = { async playNotes(command) { commands.push(command); return { ok: true } } }
  api.notes = { async list() { return { items: [taggedClip], total: 1 } } }
  await center('/notes?kind=range')
  await waitUntil(() => !!button('仅播放此段'))
  assert.match(renderedText(view.root.findByType('article')), /00:08/)
  await click('仅播放此段')
  await click('从起点播放')
  await menu('原始', '循环播放此段')
  assert.deepEqual(commands, ['once', 'jump', 'loop'].map(mode => ({ mode, catalogId: 'a', notes: [saved] })))
  await click('紧凑列表')
  assert.ok(button('仅播放此段'))
})

test('center tags select matching clips and the issue tabs restore the prior view and filters', async () => {
  const calls: VideoNoteQuery[] = []
  api.notes = { async list(query: VideoNoteQuery) {
    if (query.limit !== 1) calls.push(query)
    return { total: 1, items: [taggedClip] }
  } }
  const { openTasks, goBack } = await center('/notes?q=车站')
  await waitUntil(() => !!button('#光线'))
  await click('#光线')
  await waitUntil(() => calls.at(-1)?.kind === 'range')
  assert.deepEqual(calls.at(-1)?.tags, ['光线'])
  assert.equal(button('缩略图网格').props['aria-pressed'], true)
  await openTasks()
  await click('来源缺失')
  await waitUntil(() => calls.at(-1)?.status === 'missing')
  assert.equal(calls.at(-1)?.search, '')
  assert.equal(calls.at(-1)?.kind, undefined)
  await click('位置待确认')
  await waitUntil(() => calls.at(-1)?.status === 'review')
  change('搜索笔记', '光线')
  await waitUntil(() => calls.at(-1)?.search === '光线')
  assert.equal(calls.at(-1)?.section, 'attention')
  assert.equal(calls.at(-1)?.status, 'review')
  await goBack()
  await waitUntil(() => calls.at(-1)?.search === '车站')
  assert.equal(button('缩略图网格').props['aria-pressed'], true)
  assert.deepEqual(calls.at(-1)?.tags, ['光线'])
})

test('the draft count shows only local notes from the open catalog', async () => {
  const { draftPrefix, writeDraft } = await import('./screenshotDrafts')
  for (const catalog of ['a', 'b']) {
    writeDraft(draftPrefix + JSON.stringify([catalog, 1]), { start: '', end: '', body: '随手记', title: '灯',
      tags: { input: '', values: [] }, shots: [], removed: [] })
  }
  api.notes = { async list() { return { total: 0, items: [] } } }
  await center('/tasks?tab=notes')
  await waitUntil(() => !!button('未完成草稿 1'))
  await click('未完成草稿 1')
  assert.match(renderedText(view.root), /1 条草稿/)
})

test('task center shows the draft type and lists the most recent edit first', async () => {
  const { draftPrefix } = await import('./screenshotDrafts')
  for (const day of [1, 3, 2]) {
    const updatedAt = `2025-02-0${day}T12:00:00.000Z`
    localStorage.setItem(draftPrefix + JSON.stringify(['a', day]), JSON.stringify({
      disc: 4, start: '00:12', end: '', body: '车站', title: '', updatedAt, tags: { input: '', values: [] }, shots: [], removed: []
    }))
  }
  await center('/tasks?tab=notes&status=drafts')
  await waitUntil(() => !!button('继续编辑 书签 · 00:12'))
  assert.deepEqual(view.root.findAllByType('time').map(item => item.props.dateTime.slice(8, 10)), ['03', '02', '01'])
})

test('a draft of a permanently removed note can only be saved as a new note', async () => {
  let created = 0
  api.notes = { async create() { created++; return saved } }
  await mount({ note: original })
  change('笔记正文', '仅保留在本机')
  await act(async () => view.unmount())
  const storageKey = [...Array(localStorage.length)].map((_, i) => localStorage.key(i)!).find(key => key.includes(original.id))
  await mount({ orphan: true, storageKey })
  assert.match(renderedText(view.root), /原笔记已删除/)
  assert.equal(view.root.findByProps({ 'aria-label': '笔记正文' }).props.value, '仅保留在本机')
  assert.ok(button('保存笔记').props.disabled)
  assert.equal(created, 0)
  await click('另存为新笔记')
  assert.equal(created, 1)
})

test('a cancelled clip read cannot replace a retry or offer cancellation after playback starts', async () => {
  const row = { ...taggedClip, title: '取景' }
  const reads: Array<(notes: typeof row[]) => void> = []
  let started = 0
  let finish!: () => void
  api.playback = { async playNotes() {
    started++
    await new Promise<void>(resolve => { finish = resolve })
    return { ok: true }
  } }
  api.notes = {
    async list() { return { items: [row], total: 1 } },
    queue() { return new Promise(resolve => reads.push(resolve)) }
  }
  await center('/notes?q=取景')
  await waitUntil(() => !!button('播放结果') && !button('播放结果').props.disabled)
  await click('播放结果')
  await click('取消读取')
  await click('播放结果')
  await act(async () => reads[0]([row]))
  assert.equal(started, 0)
  assert.ok(button('取消读取'))
  await act(async () => reads[1]([row]))
  assert.equal(started, 1)
  assert.ok(!button('取消读取'))
  assert.ok(button('播放结果').props.disabled)
  await act(async () => finish())
  assert.ok(!button('播放结果').props.disabled)
})

test('a slow middle page cannot shift later clips into its selection positions', async () => {
  const rows = Array.from({ length: 350 }, (_, i) => ({ ...taggedClip, title: '远端' + i, id: crypto.randomUUID() }))
  let release!: () => void
  api.notes = {
    async list({ offset = 0, limit = 50 }: VideoNoteQuery) {
      if (offset === 200) await new Promise<void>(resolve => { release = resolve })
      return { items: rows.slice(offset, offset + limit), total: rows.length }
    }
  }
  const has = (i: number) => view.root.findAllByProps({ 'aria-label': '选择 远端' + i }).length > 0
  await center('/notes?q=远端')
  await scrollClips(200)
  await waitUntil(() => has(150) && !!release)
  assert.ok(!has(250))
  await act(async () => release())
  await waitUntil(() => has(200) && has(250))
})

test('fast scrolling coalesces intermediate clip windows and loads the final target', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...taggedClip, title: '滑动' + i, id: crypto.randomUUID() }))
  const reads: number[] = []
  api.notes = {
    async list({ offset = 0, limit = 50 }: VideoNoteQuery) {
      reads.push(offset)
      return { items: rows.slice(offset, offset + limit), total: rows.length }
    }
  }
  await center('/notes?q=滑动')
  await waitUntil(() => view.root.findAllByType('article').length > 0)
  const surface = view.root.findAllByType('div').find(node => node.props['data-size'] && node.props.onScroll)!
  for (const index of [150, 300, 450, 600]) {
    await act(async () => surface.props.onScroll({ currentTarget: { scrollTop: index * 243 } }))
  }
  await waitUntil(() => view.root.findAllByProps({ 'aria-label': '选择 滑动600' }).length > 0)
  assert.ok(reads.length <= 6, 'intermediate reads: ' + reads.join(','))
})

test('shift selects across unloaded rows and play all uses the entire matching clip snapshot', async () => {
  const rows = Array.from({ length: 350 }, (_, i) => ({ ...taggedClip, title: '条目' + i, id: crypto.randomUUID() }))
  const commands: NotePlaybackCommand[] = []
  api.playback = { async playNotes(command) { commands.push(command); return { ok: true } } }
  api.notes = {
    async list({ offset = 0, limit = 50 }: VideoNoteQuery) { return { items: rows.slice(offset, offset + limit), total: rows.length } },
    async queue() { return rows }
  }
  await center('/notes?q=夜')
  await waitUntil(() => !!button('播放结果') && !button('播放结果').props.disabled)
  await click('播放结果')
  assert.deepEqual(commands[0].notes.map(row => row.id), rows.map(row => row.id))
  change('选择 条目0', '1')
  await scrollClips(200)
  await waitUntil(() => view.root.findAllByProps({ 'aria-label': '选择 条目200' }).length > 0)
  await act(async () => view.root.findByProps({ 'aria-label': '选择 条目200' }).props.onChange({ nativeEvent: { shiftKey: true } }))
  await waitUntil(() => renderedText(view.root).includes('已选 201'))
  await click('播放所选')
  assert.deepEqual(commands[1].notes.map(row => row.id), rows.slice(0, 201).map(row => row.id))
})

test('a playlist cover and title start from that member without editing it', async () => {
  const { default: NoteList } = await import('./NoteList')
  const calls: string[] = []
  api.playback.notePreview = async () => null
  await act(async () => { view = TestRenderer.create(<QueryClientProvider client={client}>
    <NoteList items={[taggedClip as VideoNote]} catalogId="a"
      center={{ mixed: false, updated: false, start: note => calls.push(note.id) }} />
  </QueryClientProvider>) })
  await click('从此段播放')
  await click('原始')
  assert.deepEqual(calls, [saved.id, saved.id])
  await menu('原始', '编辑片段')
  assert.ok(button('保存片段'))
})
