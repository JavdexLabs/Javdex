import assert from 'node:assert/strict'
import { afterEach, before, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import type { VideoCard } from '@shared/videoTypes'
import { ToastProvider } from './Toast'
import { renderedText } from '../test/renderedText'

const requests: Array<{ resolve: (value: typeof memberships) => void; reject: (error: Error) => void }> = []
const writes: unknown[][] = []
const memberships = [
  { id: 27, system_kind: 'favorites', contains_video: false, generation: 2, revision: 9 }
]
let finishWrite: () => Promise<boolean> = async () => true
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { api: { playlists: {
  listForVideo: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  addVideo: (...args: unknown[]) => { writes.push(['add', ...args]); return finishWrite() },
  removeVideo: (...args: unknown[]) => { writes.push(['remove', ...args]); return finishWrite() }
} } }) })

let PlaylistButton: typeof import('./BuiltinPlaylistButton')['default']
let renderer: TestRenderer.ReactTestRenderer | undefined
let client: QueryClient
let subscriptions: Array<() => void> = []
let reads: string[] = []
const pageKey = ['videos', 'list', 'library:1', 'test', {}, 'window-page', 0]
before(async () => { PlaylistButton = (await import('./BuiltinPlaylistButton')).default })
afterEach(() => {
  act(() => renderer?.unmount())
  subscriptions.forEach(unsubscribe => unsubscribe())
  subscriptions = []
  client?.clear()
  renderer = undefined
  requests.length = 0
  writes.length = 0
  finishWrite = async () => true
  reads = []
})

const video: VideoCard = { id: 7, code: 'TEST-007', title: '测试影片', cover_path: null, scraped_status: 1, is_favorite: 0 }
async function mount(kind: 'favorites' | 'next', selected = false): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const item = { ...video, is_favorite: Number(selected) }
  const page = { items: [item, { ...item, id: 8 }], total: 2 }
  client.setQueryData(pageKey, page)
  client.setQueryData(['media-libraries', 'detail', 1], { id: 1, videoCount: 2 })
  for (const queryKey of [pageKey, ['media-libraries', 'detail', 1]]) {
    const observer = new QueryObserver(client, { queryKey, staleTime: Infinity,
      queryFn: async () => { reads.push(String(queryKey[0])); return client.getQueryData(queryKey)! } })
    subscriptions.push(observer.subscribe(() => {}))
  }
  await act(async () => { renderer = TestRenderer.create(<QueryClientProvider client={client}><ToastProvider>
    <PlaylistButton video={item} kind={kind} libraryId={1} />
    <PlaylistButton video={item} kind={kind} libraryId={1} />
  </ToastProvider></QueryClientProvider>) })
}
function buttons(): TestRenderer.ReactTestInstance[] {
  return renderer!.root.findAllByType('button').filter(button => button.props['aria-pressed'] !== undefined)
}

function messages(): string[] {
  return renderer!.root.findByProps({ role: 'status' }).children.map(renderedText)
}

{
  const kind = 'favorites'
  it(`${kind} keeps its icon stable and blocks duplicate clicks until the write succeeds`, async () => {
    await mount(kind)
    const original = buttons()[0]
    const icon = original.findByType('svg')
    const fill = icon.props.fill
    let complete!: (value: boolean) => void
    finishWrite = () => new Promise(resolve => { complete = resolve })
    let stopped = 0
    const event = { stopPropagation() { stopped++ } }
    let pending!: Promise<void>
    act(() => {
      pending = original.props.onClick(event)
      void original.props.onClick(event)
    })
    assert.equal(requests.length, 1, 'a same-frame second click must not start another request')
    assert.equal(stopped, 2, 'even blocked clicks must not open the card')
    assert.equal(buttons()[0].props.disabled, undefined, 'native disabled opacity must not dim the icon')
    assert.equal(buttons()[0].props['aria-disabled'], true)
    assert.equal(buttons()[0].props['aria-busy'], true)
    assert.equal(buttons()[0].props['aria-pressed'], false)
    assert.equal(buttons()[0].findByType('svg'), icon)
    assert.equal(icon.props.fill, fill)
    assert.deepEqual(messages(), [])
    await act(async () => requests[0].resolve(memberships))
    const target = memberships.find(item => item.system_kind === kind)!
    assert.deepEqual(writes, [['add', target.id, video.id, { P: { generation: target.generation, revision: target.revision } }]])
    assert.equal(buttons()[0].props['aria-busy'], true, 'remain locked through the write, not only the membership lookup')
    assert.deepEqual(messages(), [], 'a write still in flight must not announce success')
    await act(async () => { complete(true); await pending })
    assert.equal(buttons()[0], original, 'keep the same button mounted')
    assert.ok(buttons().every(button => button.props['aria-pressed'] === true), 'synchronize other copies after success')
    assert.equal(buttons()[0].props['aria-busy'], false)
    const name = '收藏'
    assert.deepEqual(messages(), [`TEST-007 已加入${name}`], 'only the initiating card announces the result')
    assert.deepEqual(reads, [], 'membership must not refetch the wall or unrelated library metadata')
    const page = client.getQueryData<{ items: VideoCard[]; total: number }>(pageKey)!
    assert.equal(page.items[0].is_favorite, 1)
    assert.equal(page.items[1].is_favorite, 0)
    assert.equal(page.total, 2, 'the library count must stay stable')

    finishWrite = async () => true
    act(() => { pending = buttons()[0].props.onClick(event) })
    await act(async () => { requests[1].resolve(memberships.map(item => ({ ...item, contains_video: true }))); await pending })
    assert.equal(writes[1][0], 'remove')
    assert.equal(writes[1][1], target.id)
    assert.ok(buttons().every(button => button.props['aria-pressed'] === false))
    assert.deepEqual(messages(), [`TEST-007 已移出${name}`], 'replace the previous confirmation for this film')
    assert.equal(client.getQueryData<{ items: VideoCard[] }>(pageKey)!.items[0].is_favorite, 0)
    assert.deepEqual(reads, [])
  })
}

it('keeps the confirmed selection on read/write failure, shows the error and permits retry', async () => {
  await mount('favorites', true)
  let pending!: Promise<void>
  const event = { stopPropagation() {} }
  act(() => { pending = buttons()[0].props.onClick(event) })
  await act(async () => { requests[0].reject(new Error('读取失败')); await pending })
  assert.equal(buttons()[0].props['aria-pressed'], true)
  assert.equal(buttons()[0].props['aria-busy'], false)
  assert.match(messages()[0], /TEST-007 更新收藏失败。读取失败/)
  finishWrite = async () => { throw new Error('保存失败') }
  act(() => { pending = buttons()[0].props.onClick(event) })
  await act(async () => { requests[1].resolve(memberships.map(item => ({ ...item, contains_video: true }))); await pending })
  assert.equal(buttons()[0].props['aria-pressed'], true)
  assert.equal(buttons()[0].props['aria-busy'], false)
  assert.match(messages()[1], /TEST-007 更新收藏失败。保存失败/)
  assert.equal(messages().length, 2)
  finishWrite = async () => true
  act(() => { pending = buttons()[0].props.onClick(event) })
  await act(async () => { requests[2].resolve(memberships.map(item => ({ ...item, contains_video: true }))); await pending })
  assert.equal(buttons()[0].props['aria-pressed'], false)
})

for (const selected of [false, true]) {
  it(`honors the displayed ${selected ? 'remove' : 'add'} action when membership has already changed elsewhere`, async () => {
    await mount('favorites', selected)
    let pending!: Promise<void>
    act(() => { pending = buttons()[0].props.onClick({ stopPropagation() {} }) })
    await act(async () => {
      requests[0].resolve(memberships.map(item => ({ ...item, contains_video: !selected })))
      await pending
    })
    assert.deepEqual(writes, [])
    assert.ok(buttons().every(button => button.props['aria-pressed'] === !selected))
    assert.deepEqual(messages(), [`TEST-007 已${selected ? '移出' : '加入'}收藏`])
  })
}

it('下一部播放 confirms each successful click with a single toast and no playlist write or selected state', async () => {
  const calls: unknown[] = []
  Object.assign(window.api, { filmQueue: {
    state: async () => ({ catalogId: 'device-a' }),
    command: async (command: unknown) => { calls.push(command); return { ok: true } }
  } })
  await mount('next')
  const button = () => renderer!.root.findAllByProps({ 'aria-label': '下一部播放' }).find(node => node.type === 'button')!
  const icon = button().findByType('svg')
  for (let n = 1; n <= 2; n++) {
    await act(async () => { await button().props.onClick({ stopPropagation() {} }) })
    assert.equal(button().props['aria-pressed'], undefined)
    assert.equal(button().findByType('svg'), icon)
    assert.equal(calls.length, n)
    assert.deepEqual(messages(), ['TEST-007 已加入播放队列'])
  }
  assert.deepEqual(calls[0], { catalogId: 'device-a', action: 'schedule',
    selection: { source: { kind: 'snapshot', entries: [{ libraryId: 1, videoId: 7 }] } } })
  assert.deepEqual(writes, [])
  assert.equal(requests.length, 0)
})

it('下一部播放 waits for the queue result and only reports the error on failure', async () => {
  let finish!: (result: { ok: boolean; error: string }) => void
  Object.assign(window.api, { filmQueue: {
    state: async () => ({ catalogId: 'device-a' }),
    command: () => new Promise(resolve => { finish = resolve })
  } })
  await mount('next')
  const button = renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === '下一部播放')!
  let pending!: Promise<void>
  await act(async () => { pending = button.props.onClick({ stopPropagation() {} }) })
  assert.deepEqual(messages(), [])
  await act(async () => {
    finish({ ok: false, error: '没有可安排的影片' })
    await pending
  })
  assert.equal(messages().length, 1)
  assert.match(messages()[0], /没有可安排的影片/)
})
