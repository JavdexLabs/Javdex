import { continuousViewport } from '../test/continuousViewport'
import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PlaylistPage, PlaylistMetadata, PlaylistVideosPage, PlaylistPageQuery } from '@shared/playlistTypes'
import type { Video } from '@shared/videoTypes'
import type { ElectronApi } from '../../../preload/index'
import { LIST_PARAM } from '../listView/listQueryParams'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const requests: Array<{ id: number; query: PlaylistPageQuery } & ReturnType<typeof deferred<PlaylistVideosPage | null>>> = []
const metadataRequests: number[] = []
let metadataResponse: ((id: number, sortBy?: string, sortDir?: string) => Promise<PlaylistMetadata | null>) | undefined
let removal = deferred<boolean>()
const fakeApi = {
  playlists: {
    metadata: async (id: number, sortBy?: string, sortDir?: string) => {
      metadataRequests.push(id)
      if (metadataResponse) return metadataResponse(id, sortBy, sortDir)
      const { videos: _videos, total: _total, filteredTotal: _filtered, limit: _limit, offset: _offset, ...metadata } = page(id)
      return metadata
    },
    videoPage: (id: number, query: PlaylistPageQuery) => {
      const request = { id, query, ...deferred<PlaylistVideosPage | null>() }
      requests.push(request)
      return request.promise
    },
    removeVideo: () => removal.promise
  },
  playlistImport: { onSnapshotChanged: () => () => {} }
} as unknown as ElectronApi
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), { api: fakeApi, requestAnimationFrame: (fn: () => void) => fn() })
})
Object.defineProperty(globalThis, 'document', {
  configurable: true, value: { body: { style: { overflow: '' } }, activeElement: null }
})

let viewport = continuousViewport()
let renderer: TestRenderer.ReactTestRenderer | undefined
let client: QueryClient | undefined
let navigate: NavigateFunction
let url = ''
function NavigationProbe(): null { navigate = useNavigate(); url = useLocation().pathname + useLocation().search; return null }

function page(id: number, offset = 0, total = 120): PlaylistPage {
  return {
    id, generation:1,revision:1,name: `Playlist ${id}`, description: null, cover_path: null, preview_cover_path: null,
    created_at: '2026', updated_at: null, links: [], total, filteredTotal: total, offset, limit: 60,
    videos: offset < total ? [{
      id: id * 1000 + offset, code: `VIDEO-${id}-${offset}`, title: null, cover_path: null,
      scraped_status: 0, resource_kinds: []
    } as unknown as Video] : []
  }
}
async function mount(initial = '/playlists/1'): Promise<void> {
  viewport = continuousViewport()
  const PlaylistDetailPage = (await import('./PlaylistDetailPage')).default
  const { PlaylistImportProvider } = await import('../components/playlistImport/PlaylistImportContext')
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client!}>
        <MemoryRouter initialEntries={[initial]}>
          <PlaylistImportProvider>
            <NavigationProbe />
            <Routes>
              <Route path="/playlists/:playlistId" element={<PlaylistDetailPage />}>
                <Route path=":id" element={<div>Nested video</div>} />
              </Route>
            </Routes>
          </PlaylistImportProvider>
        </MemoryRouter>
      </QueryClientProvider>, { createNodeMock: viewport.createNodeMock }
    )
  })
}
function text(node: TestRenderer.ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : text(child)).join('')
}
async function resolveRequest(index: number, value: PlaylistPage): Promise<void> {
  await act(async () => { requests[index].resolve({videos: value.videos, total: value.total, filteredTotal: value.filteredTotal, limit: value.limit, offset: value.offset}); await Promise.resolve() })
}
async function click(label: string): Promise<void> {
  if (label === '下一页') { await viewport.scroll(renderer!, 60); return }
  await act(async () => {
    const button = renderer!.root.findAllByType('button').find(node => text(node) === label || node.props['aria-label'] === label)
    assert.ok(button, label)
    assert.equal(Boolean(button.props.disabled), false)
    button.props.onClick()
  })
}
async function startRemoval(): Promise<void> {
  const PosterCard = (await import('../components/PosterCard')).default
  const Modal = (await import('../components/Modal')).default
  await act(async () => renderer!.root.findByType(PosterCard).props.onRemove())
  await act(async () => renderer!.root.findByType(Modal).props.onConfirm())
}
afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  client?.clear()
  requests.length = 0
  metadataRequests.length = 0
  metadataResponse = undefined
  delete (fakeApi.playlists as Partial<ElectronApi['playlists']>).update
  removal = deferred<boolean>()
  url = ''
  delete (fakeApi as Partial<ElectronApi>).filmQueue
  delete (fakeApi as Partial<ElectronApi>).recentPlayback
})

it('shows filtered and full counts only on the visible playlist detail', async () => {
  await mount('/playlists/1?resources=local')
  await resolveRequest(0, { ...page(1), filteredTotal: 8 })
  const titles = () => renderer!.root.findAllByProps({ 'data-detail-title': true })
  assert.equal(titles().length, 1)
  assert.match(text(titles()[0]), /Playlist 1匹配 8 \/ 共 120 部/)
  await act(async () => navigate('/playlists/1/1000?resources=local'))
  assert.equal(titles().length, 0)
  await act(async () => navigate(-1))
  assert.match(text(titles()[0]), /匹配 8 \/ 共 120 部/)
})

it('uses device-only history for the virtual list and confirms clear without catalog writes', async () => {
  let clears = 0, removes = 0
  Object.assign(fakeApi, { recentPlayback: {
    metadata: async () => ({ ...page(0), name: '最近播放', local_kind: 'recently_played', video_count: 120, contains_video: false }),
    page: (query: PlaylistPageQuery) => {
      const request = { id: 0, query, ...deferred<PlaylistVideosPage | null>() }
      requests.push(request); return request.promise
    },
    remove: async () => { removes++ }, clear: async () => { clears++ }, onChanged: () => () => {}
  } })
  await mount('/playlists/0?resources=none')
  await resolveRequest(0, page(0))
  assert.deepEqual(metadataRequests, [])
  assert.match(text(renderer!.root), /按最近播放 · 最新在前/)
  assert.doesNotMatch(text(renderer!.root), /从网页导入|编辑|加入清单|资源筛选/)
  assert.doesNotMatch(url, /resources=/)
  assert.ok(requests.every(request => request.query.resourceKinds?.length === 0))
  await click('清空历史')
  const Modal = (await import('../components/Modal')).default
  assert.equal(renderer!.root.findByType(Modal).props.title, '清空本机最近播放')
  assert.equal(clears, 0, 'opening confirmation does not clear history')
  await act(async () => renderer!.root.findByType(Modal).props.onConfirm())
  assert.equal(clears, 1)
  assert.equal(removes, 0)
  assert.deepEqual(metadataRequests, [])
})

it('keeps import and resource filtering for custom lists but only filtering for favorites', async () => {
  await mount()
  await resolveRequest(0, page(1))
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '从网页导入' }).length > 0, true)
  assert.match(text(renderer!.root), /资源筛选/)
  metadataResponse = async id => ({ ...page(id), system_kind: 'favorites', name: '收藏' })
  await act(async () => navigate('/playlists/2?resources=none'))
  await resolveRequest(1, page(2))
  assert.doesNotMatch(text(renderer!.root), /从网页导入|播放后移除/)
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '从网页导入' }).length, 0)
  assert.match(text(renderer!.root), /资源筛选/)
  assert.deepEqual(requests[1].query.resourceKinds, ['none'])
  assert.match(url, /resources=none/)
})

it('a saved manual playlist opens in its arranged order and can switch sort fields like any custom list', async () => {
  metadataResponse = async id => ({ ...page(id), name: '稍后观看', default_sort: 'manual' })
  await mount('/playlists/2?resources=none')
  assert.deepEqual(requests[0].query.resourceKinds, ['none'])
  assert.equal(requests[0].query.sortBy, 'manual')
  await resolveRequest(0, page(2))
  assert.doesNotMatch(text(renderer!.root), /播放后移除/)
  assert.equal(renderer!.root.findByProps({ title: '手动排序' }).props['aria-pressed'], true)
  assert.ok(renderer!.root.findAllByProps({ 'aria-label': '从网页导入' }).length)
  await click('加入')
  assert.equal(requests.at(-1)?.query.sortBy, 'added_at')
  await resolveRequest(requests.length - 1, page(2))
  await click('手动')
  assert.equal(requests.at(-1)?.query.sortBy, 'manual')
})

it('shows a retryable recent-history read error instead of an endless loading state', async () => {
  let fail = true
  Object.assign(fakeApi, { recentPlayback: {
    metadata: async () => { if (fail) throw new Error('history unreadable'); return { ...page(0), name: '最近播放', local_kind: 'recently_played', video_count: 0 } },
    page: async () => ({ videos: [], total: 0, filteredTotal: 0, limit: 60, offset: 0 }), onChanged: () => () => {}
  } })
  await mount('/playlists/0')
  assert.match(text(renderer!.root), /本机最近播放加载失败/)
  assert.match(text(renderer!.root), /history unreadable/)
  fail = false
  await click('重试')
  assert.match(text(renderer!.root), /在本机播放影片后会自动出现在这里/)
  assert.deepEqual(metadataRequests, [])
})

it('retains the loaded recent-history grid after an automatic refresh fails and allows retry', async () => {
  let fail = false
  let changed!: () => void
  Object.assign(fakeApi, { recentPlayback: {
    metadata: async () => { if (fail) throw new Error('history unreadable'); return { ...page(0), name: '最近播放', local_kind: 'recently_played', video_count: 120 } },
    page: async () => ({ videos: [{ ...page(0).videos[0], id: 1 }], total: 120, filteredTotal: 120, limit: 60, offset: 0 }),
    onChanged: (listener: () => void) => { changed = listener; return () => {} }
  } })
  await mount('/playlists/0')
  const grid = renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' })
  fail = true
  await act(async () => changed())
  assert.equal(renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' }), grid)
  assert.match(text(renderer!.root), /正在显示上次读取的记录/)
  assert.doesNotMatch(text(renderer!.root), /本机最近播放加载失败/)
  fail = false
  await click('重试')
  assert.equal(renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' }), grid)
  assert.doesNotMatch(text(renderer!.root), /最近播放更新失败/)
})

it('ignores an old playlist response arriving after navigation', async () => {
  await mount()
  assert.equal(requests[0].id, 1)
  await act(async () => navigate('/playlists/2'))
  assert.equal(requests[1].id, 2)
  await resolveRequest(1, page(2))
  await resolveRequest(0, page(1))
  assert.match(text(renderer!.root), /Playlist 2/)
  assert.doesNotMatch(text(renderer!.root), /Playlist 1/)
})

it('requests a bounded thumbnail for a playlist card', async () => {
  await mount()
  const result = page(1)
  result.videos[0].cover_path = 'covers/card.jpg'
  await resolveRequest(0, result)
  assert.ok(renderer!.root.findAllByType('img').some(image => image.props.src === 'media://covers/card.jpg?size=640'))
})

it('keeps built-in artwork and custom cover priority without redundant cover labels', async () => {
  metadataResponse = async id => ({ ...page(id), system_kind: 'favorites',
    cover_path: id === 2 ? 'playlist_covers/custom.png' : null, preview_cover_path: 'covers/video.jpg' })
  await mount()
  await resolveRequest(0, page(1))
  assert.ok(renderer!.root.findAllByType('img').some(image => /playlist-favorites\.png$/.test(image.props.src)))
  assert.doesNotMatch(text(renderer!.root), /默认封面|暂无简介/)
  assert.doesNotMatch(text(renderer!.root), /自动封面/)
  await act(async () => navigate('/playlists/2'))
  await resolveRequest(1, page(2))
  assert.ok(renderer!.root.findAllByType('img').some(image => image.props.src === 'media://playlist_covers/custom.png'))
  assert.doesNotMatch(text(renderer!.root), /自定义封面/)
})

it('does not refresh an old playlist when its removal finishes after navigation', async () => {
  await mount()
  await resolveRequest(0, page(1))
  await startRemoval()
  await act(async () => navigate('/playlists/2'))
  await resolveRequest(1, page(2))
  await act(async () => { removal.resolve(true); await Promise.resolve() })
  assert.deepEqual(requests.map(request => request.id), [1, 2])
  assert.match(text(renderer!.root), /Playlist 2/)
})

it('returns to the previous page when deleting the only item on the last page', async () => {
  await mount()
  await resolveRequest(0, page(1, 0, 61))
  await click('下一页')
  assert.equal(requests[1].query.offset, 60)
  assert.match(url, /relatedVideoOffset=60/)
  await resolveRequest(1, page(1, 60, 61))
  await startRemoval()
  await act(async () => { removal.resolve(true); await Promise.resolve() })
  await resolveRequest(2, page(1, requests[2].query.offset, 60))
  if (requests[3]) await resolveRequest(3, page(1, requests[3].query.offset, 60))
  const ContinuousGrid = (await import('../components/ContinuousGrid')).default
  assert.equal(renderer!.root.findByType(ContinuousGrid).props.window.total, 60)
  assert.doesNotMatch(url, /relatedVideoOffset/)
})

it('keeps the existing grid mounted during refresh after closing a nested video', async () => {
  await mount()
  await resolveRequest(0, page(1))
  const grid = renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' })
  await act(async () => navigate('/playlists/1/1000'))
  await act(async () => navigate('/playlists/1'))
  assert.equal(requests.length, 2)
  assert.equal(renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' }), grid)
  await resolveRequest(1, page(1))
  assert.equal(renderer!.root.findByProps({ role: 'group', 'aria-label': '影片' }), grid)
})

it('keeps the latest sort response when requests for the same playlist finish out of order', async () => {
  await mount()
  await resolveRequest(0, page(1))
  const SortSwitch = (await import('../components/SortSwitch')).default
  await act(async () => renderer!.root.findByType(SortSwitch).props.onChange('release_date', 'asc'))
  await act(async () => renderer!.root.findByType(SortSwitch).props.onChange('release_date', 'desc'))
  assert.equal(requests[1].query.sortDir, 'asc')
  assert.equal(requests[2].query.sortDir, 'desc')
  await resolveRequest(2, { ...page(1), videos: [{ ...page(1).videos[0], code: 'LATEST-SORT' }] })
  await resolveRequest(1, { ...page(1), videos: [{ ...page(1).videos[0], code: 'OBSOLETE-SORT' }] })
  assert.match(text(renderer!.root), /LATEST-SORT/)
  assert.doesNotMatch(text(renderer!.root), /OBSOLETE-SORT/)
})


it('reuses metadata while paging but refreshes it after a playlist mutation', async () => {
  await mount()
  await resolveRequest(0, page(1, 0, 61))
  assert.equal(metadataRequests.length, 1)
  await click('下一页')
  assert.match(url, /relatedVideoOffset=60/)
  await resolveRequest(1, page(1, 60, 61))
  assert.equal(metadataRequests.length, 1)
  await startRemoval()
  await act(async () => { removal.resolve(true); await Promise.resolve() })
  assert.equal(metadataRequests.length, 2)
  await resolveRequest(2, page(1, requests[2].query.offset, 60))
  if (requests[3]) await resolveRequest(3, page(1, requests[3].query.offset, 60))
  assert.equal(metadataRequests.length, 2)
})


it('does not reuse stale metadata when filtering interrupts a forced refresh', async () => {
  await mount()
  await resolveRequest(0, page(1))
  const forced = deferred<PlaylistMetadata | null>()
  const filtered = deferred<PlaylistMetadata | null>()
  let calls = 0
  metadataResponse = () => (++calls === 1 ? forced.promise : filtered.promise)
  await act(async () => navigate('/playlists/1/1000'))
  await act(async () => navigate('/playlists/1'))
  await act(async () => navigate(`/playlists/1?${LIST_PARAM.resources}=none`))
  assert.equal(metadataRequests.length, 3, 'filtering must fetch fresh metadata after invalidation')
  await act(async () => {
    filtered.resolve({ ...page(1), name: 'Fresh metadata' })
    requests[1].resolve({ videos: page(1).videos, total: 120, filteredTotal: 120, limit: 60, offset: 0 })
  })
  await act(async () => {
    forced.resolve({ ...page(1), name: 'Obsolete metadata' })
  })
  assert.match(text(renderer!.root), /Fresh metadata/)
  assert.doesNotMatch(text(renderer!.root), /Obsolete metadata/)
})

it('shows not found when a refreshed metadata read reports a deleted playlist', async () => {
  metadataResponse = async () => null
  await mount()
  await resolveRequest(0, page(1))
  assert.match(text(renderer!.root), /未找到该清单/)
  assert.doesNotMatch(text(renderer!.root), /Playlist 1/)
  assert.equal(renderer!.root.findAllByProps({ role: 'group', 'aria-label': '影片' }).length, 0)
})


it('refreshes the fallback cover with the new sort instead of reusing the old metadata', async () => {
  metadataResponse = async (id, sortBy = 'added_at', sortDir) => ({
    ...page(id), preview_cover_path: `covers/${sortBy}-${sortDir}.jpg`
  })
  await mount()
  await resolveRequest(0, page(1))
  assert.ok(renderer!.root.findAllByType('img').some(node => node.props.src === 'media://covers/added_at-desc.jpg'))
  const SortSwitch = (await import('../components/SortSwitch')).default
  await act(async () => renderer!.root.findByType(SortSwitch).props.onChange('release_date', 'asc'))
  await resolveRequest(1, page(1))
  assert.ok(renderer!.root.findAllByType('img').some(node => node.props.src === 'media://covers/release_date-asc.jpg'))
})

it('distinguishes a playlist read error from a missing record and retries the same route', async () => {
  metadataResponse = async () => { throw new Error('playlist timeout') }
  await mount('/playlists/1?q=keep')
  assert.match(text(renderer!.root), /清单读取失败.*playlist timeout/)
  assert.doesNotMatch(text(renderer!.root), /未找到该清单|已被删除/)
  metadataResponse = async id => page(id)
  await click('重试')
  await resolveRequest(requests.length - 1, page(1))
  assert.equal(url, '/playlists/1?q=keep')
  assert.match(text(renderer!.root), /Playlist 1/)
  assert.doesNotMatch(text(renderer!.root), /playlist timeout/)
})

it('plays the filtered list in its displayed sort and retains a failed multi-selection until it succeeds', async () => {
  const commands: unknown[] = []
  let success = true
  Object.assign(fakeApi, { filmQueue: {
    state: async () => ({ catalogId: 'a' }),
    command: async (command: unknown) => { commands.push(command); return { ok: success } }
  } })
  await mount('/playlists/1?resources=local')
  await resolveRequest(0, { ...page(1), filteredTotal: 12 })
  await click('播放结果')
  const source = { kind: 'playlist', playlistId: 1, resourceKinds: ['local'], sortBy: 'added_at', sortDir: 'desc' }
  assert.deepEqual(commands.at(-1), { action: 'start', catalogId: 'a', selection: { source } })
  const button = (name: string) => renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === name)
  await act(async () => { button('选择 VIDEO-1-0')!.props.onClick({ stopPropagation() {} }) })
  assert.equal(button('播放 VIDEO-1-0'), undefined)
  success = false
  await click('播放所选')
  assert.deepEqual(commands.at(-1), { action: 'start', catalogId: 'a', selection: { source, selection: [1000] } })
  success = true
  await click('播放所选')
  assert.ok(button('播放 VIDEO-1-0'))
})

function deviceQueue(total: number) {
  const commands: Array<{ action: string; videoId?: number }> = []
  const state = { catalogId: 'test', revision: 1, total, index: total ? 0 : -1, current: total ? { videoId: 11, libraryId: 2 } : null,
    ended: false, shuffle: false, repeat: 'off', failures: [], blocked: false }
  Object.assign(fakeApi, { filmQueue: {
    state: async () => state, onChanged: () => () => {},
    page: async ({ offset }: { offset: number }) => ({ total, offset,
      items: Array.from({ length: total }, (_, i) => ({ libraryId: 2, id: 11 + i, videoId: 11 + i, code: 'QUE-' + (11 + i),
        title: '短片', cover_path: null, position: i + 1, scraped_status: 1, versionName: '原版', durationSeconds: 80 })) }),
    command: async (command: typeof commands[number]) => { commands.push(command); return { ok: true } }
  } })
  return { state, commands }
}

it('opens an empty device queue without requesting a shared playlist or offering metadata and history actions', async () => {
  const { commands } = deviceQueue(0)
  await mount('/playlists/-1')
  assert.match(text(renderer!.root), /正在播放/)
  assert.match(text(renderer!.root), /暂无待播放影片/)
  assert.match(text(renderer!.root), /下一部播放/)
  assert.doesNotMatch(text(renderer!.root), /清空历史|编辑|删除播放清单|从网页导入/)
  assert.deepEqual(metadataRequests, [])
  assert.equal(requests.length, 0)
  assert.deepEqual(commands.map(item => item.action), ['refresh'])
})

it('the now playing grid highlights the current film and issues in-queue actions, with an explicit clear confirmation', async () => {
  const { commands } = deviceQueue(2)
  await mount('/playlists/-1')
  assert.match(text(renderer!.root), /第 1 部.*共 2 部/)
  const cards = renderer!.root.findAllByProps({ 'data-video-card': true })
  assert.equal(cards.length, 2)
  assert.equal(cards[0].props['aria-current'], 'true')
  await act(async () => cards[1].props.onClick())
  assert.deepEqual(commands.at(-1), { action: 'pick', catalogId: 'test', videoId: 12 })
  await click('清空队列')
  const Modal = (await import('../components/Modal')).default
  const dialog = () => renderer!.root.findByType(Modal)
  assert.equal(dialog().props.title, '清空播放队列并停止播放？')
  await act(async () => dialog().props.onCancel())
  assert.equal(commands.at(-1)?.action, 'pick')
  await click('清空队列')
  await act(async () => dialog().props.onConfirm())
  assert.equal(commands.at(-1)?.action, 'clear')
  assert.deepEqual(metadataRequests, [])
  assert.equal(requests.length, 0)
})

it('now playing offers continue, shuffle, repeat and group editing without marking played items', async () => {
  const { commands } = deviceQueue(2)
  await mount('/playlists/-1')
  await click('继续播放')
  assert.deepEqual(commands.at(-1), { action: 'pick', catalogId: 'test', videoId: 11 })
  await click('随机播放')
  assert.deepEqual(commands.at(-1), { action: 'mode', catalogId: 'test', shuffle: true })
  await click('循环播放')
  assert.deepEqual(commands.at(-1), { action: 'mode', catalogId: 'test', repeat: 'all' })
  for (const id of [12, 11]) {
    const button = renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === '选择 QUE-' + id)
    assert.ok(button)
    await act(async () => { button.props.onClick({ stopPropagation() {} }) })
  }
  await click('移至队尾')
  assert.deepEqual(commands.at(-1), { action: 'move', catalogId: 'test', videoIds: [12, 11], beforeId: null })
  assert.doesNotMatch(text(renderer!.root), /已选择|已播放|从这里连播/)
})

it('saves the chosen films only to a custom playlist with its observed revision, never a system destination', async () => {
  deviceQueue(2)
  const saves: unknown[] = []
  Object.assign(fakeApi.filmQueue, { save: async (input: unknown) => {
    saves.push(input)
    return { added: 1, playlistId: 21, versions: { P: { generation: 3, revision: 8 } } }
  } })
  Object.assign(fakeApi.playlists, { listPage: async ({ kind }: { kind: string }) => {
    assert.equal(kind, 'custom')
    return { items: [{ id: 21, name: '周末', revision: 7, generation: 3, video_count: 2 }], offset: 0, total: 1 }
  } })
  await mount('/playlists/-1')
  const select = renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === '选择 QUE-12')!
  await act(async () => select.props.onClick({ stopPropagation() {} }))
  await click('保存为清单')
  assert.doesNotMatch(text(renderer!.root), /收藏|最近播放/)
  await click('追加')
  assert.deepEqual(saves, [{ catalogId: 'test', destination: { playlistId: 21, generation: 3, revision: 7 }, videoIds: [12] }])
  assert.doesNotMatch(text(renderer!.root), /已选择|追加/)
})
