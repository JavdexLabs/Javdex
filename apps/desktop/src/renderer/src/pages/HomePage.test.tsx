import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import TestRenderer, { act } from 'react-test-renderer'
import type { ElectronApi } from '../../../preload/index'
import type { GlobalSearchInput, HomeSnapshot, ScopedVideo } from '@shared/catalogTypes'
import type { PlaylistListQuery } from '@shared/playlistTypes'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })

let renderer: TestRenderer.ReactTestRenderer | null = null
let queryClient: QueryClient | null = null
let currentLocation = ''
let searchInputs: GlobalSearchInput[] = []
let homeLoadSeeds: string[] = []
let favoritesCount = 1
let recentCount = 1

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function fakeScopedVideo(id: number): ScopedVideo {
  const addedAt = '2026-08-29T00:00:00.000Z'
  return {
    id,
    code: `DISC-${id}`,
    title: null,
    summary: null,
    cover_path: null,
    poster_path: null,
    original_title: null,
    rating: 0,
    release_date: null,
    maker: null,
    publisher: null,
    maker_organization_id: null,
    publisher_organization_id: null,
    series: null,
    director: null,
    series_id: null,
    director_id: null,
    duration_seconds: null,
    scraped_status: 0,
    last_scraped_at: null,
    updated_at: null,
    add_time: addedAt,
    preferredLibraryId: 1,
    membershipAddedAt: addedAt,
    libraries: [
      {
        libraryId: 1,
        name: '测试媒体库',
        icon: 'library',
        color: 'blue'
      }
    ]
  }
}

let queueUpdate: ((value: { catalogId: string; total: number }) => void) | undefined
const fakeApi = {
  filmQueue: {
    state: async () => ({ catalogId: 'home', total: 2 }),
    onChanged: (cb: typeof queueUpdate) => { queueUpdate = cb; return () => { queueUpdate = undefined } }
  },
  playlists: {
    listPage: async ({ kind }: PlaylistListQuery) => {
      assert.equal(kind, 'builtin')
      return { total: 1, items: [
        { id: 48, system_kind: 'favorites', name: '我喜欢', video_count: favoritesCount }
      ] }
    }
  },
  recentPlayback: {
    metadata: async () => ({ id: 0, local_kind: 'recently_played', name: '最近播放', video_count: recentCount }),
    onChanged: () => () => {}
  },
  home: {
    load: async ({ seed }: { seed: string }) => {
      homeLoadSeeds.push(seed)
      return {
        seed,
        recent: [],
        discovery: [fakeScopedVideo(homeLoadSeeds.length)],
        libraries: []
      }
    },
    search: async (input: GlobalSearchInput) => {
      searchInputs.push(input)
      return { items: [], total: 0 }
    }
  }
} as unknown as ElectronApi

const windowEvents = new EventTarget()
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    api: fakeApi,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  }
})

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { platform: 'Win32' }
})

function LocationProbe(): null {
  const location = useLocation()
  currentLocation = `${location.pathname}${location.search}`
  return null
}

function ReturnHomeButton(): JSX.Element {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>返回首页</button>
}

function nodeText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : nodeText(child)))
    .join('')
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
  assert.fail('home search did not settle')
}

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
  queryClient?.clear()
  queryClient = null
  currentLocation = ''
  searchInputs = []
  homeLoadSeeds = []
  favoritesCount = 1
  recentCount = 1
})

describe('HomePage', () => {
  it('opens the shared builtin playlists from the home footer and updates their counts', async () => {
    const HomePage = (await import('./HomePage')).default
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={queryClient!}>
          <MemoryRouter initialEntries={['/']}>
            <LocationProbe />
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/playlists/:playlistId" element={<ReturnHomeButton />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      )
    })
    const cards = () => renderer!.root.findByProps({ 'aria-label': '内置清单' }).findAllByProps({ 'data-playlist-card': true })
    await waitFor(() => cards().length === 2)
    assert.deepEqual(cards().map(nodeText), ['收藏1 部影片', '最近播放1 部影片 · 仅此设备'])
    assert.equal(renderer!.root.findAllByType('section').at(-1)!.props['aria-label'], '内置清单')
    await act(async () => queueUpdate?.({ catalogId: 'home', total: 0 }))
    assert.equal(cards().length, 2)
    favoritesCount = 2
    await act(async () => { windowEvents.dispatchEvent(new CustomEvent('builtin-playlist-changed', { detail: { videoId: 1, kind: 'favorites', selected: true } })) })
    await waitFor(() => nodeText(cards()[0]) === '收藏2 部影片')
    recentCount = 0
    const { invalidateVideoLibraryQueries } = await import('../query/invalidateLibraryQueries')
    await act(async () => invalidateVideoLibraryQueries(queryClient!))
    await waitFor(() => nodeText(cards()[1]) === '最近播放0 部影片 · 仅此设备')
    for (const [index, id] of [48, 0].entries()) {
      await act(async () => cards()[index].props.onClick())
      assert.equal(currentLocation, `/playlists/${id}`)
      await act(async () => renderer!.root.findByType(ReturnHomeButton).findByType('button').props.onClick())
      await waitFor(() => currentLocation === '/' && cards().length === 2)
    }
  })

  it('searches in place while typing and restores discovery when cleared', async () => {
    const HomePage = (await import('./HomePage')).default
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={queryClient!}>
          <MemoryRouter initialEntries={['/']}>
            <LocationProbe />
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/search" element={<ReturnHomeButton />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      )
      await Promise.resolve()
    })

    assert.ok(renderer)
    assert.equal(renderer.root.findAllByType('form').length, 0)
    assert.equal(
      renderer.root.findAllByType('button').some((candidate) => nodeText(candidate) === '搜索'),
      false
    )

    const input = renderer.root.findByProps({ 'aria-label': '跨媒体库搜索' })
    await act(async () => {
      input.props.onChange({ target: { value: 'ABC-123' } })
    })

    assert.equal(currentLocation, '/')
    assert.match(nodeText(renderer.root), /搜索中…/)
    const filterButton = () => renderer!.root.findAllByType('button').find(button => nodeText(button) === '按媒体库筛选')!
    assert.equal(filterButton().props.disabled, true, 'the current search must be in history before leaving home')
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '内置清单' }).length, 0)

    await waitFor(() => searchInputs.length === 1 && currentLocation === '/?q=ABC-123')
    assert.deepEqual(searchInputs, [{ search: 'ABC-123', limit: 120, offset: 0 }])
    await waitFor(() => Boolean(renderer && nodeText(renderer.root).includes('没有匹配的影片')))
    assert.equal(filterButton().props.disabled, false)
    await act(async () => filterButton().props.onClick())
    assert.equal(currentLocation, '/search?q=ABC-123')
    await act(async () => renderer!.root.findByType(ReturnHomeButton).findByType('button').props.onClick())
    assert.equal(currentLocation, '/?q=ABC-123')
    assert.equal(renderer.root.findByProps({ 'aria-label': '跨媒体库搜索' }).props.value, 'ABC-123')

    await act(async () => {
      renderer?.root
        .findByProps({ 'aria-label': '跨媒体库搜索' })
        .props.onChange({ target: { value: '' } })
    })
    assert.match(nodeText(renderer.root), /随机发现/)
    await waitFor(() => currentLocation === '/')
  })

  it('keeps discovery stable through refreshes and remounts until replaced', async t => {
    const commands: unknown[] = []
    const clicks: unknown[][] = []
    Object.assign(fakeApi.filmQueue, { command: async (command: unknown) => { commands.push(command); return { ok: true } } })
    Object.assign(fakeApi, { player: { play: async (...args: unknown[]) => { clicks.push(args); return { ok: true } } } })
    t.after(() => { Reflect.deleteProperty(fakeApi, 'player') })
    const HomePage = (await import('./HomePage')).default
    const renderHome = async (): Promise<void> => {
      queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      await act(async () => {
        renderer = TestRenderer.create(
          <QueryClientProvider client={queryClient!}>
            <MemoryRouter initialEntries={['/']}>
              <HomePage />
            </MemoryRouter>
          </QueryClientProvider>
        )
        await Promise.resolve()
      })
    }

    await renderHome()
    await waitFor(
      () =>
        homeLoadSeeds.length === 1 &&
        Boolean(renderer && nodeText(renderer.root).includes('DISC-1'))
    )
    const discovery = () => renderer!.root.findByProps({ 'aria-labelledby': 'home-discovery-title' })
    const playAll = () => discovery().findAllByType('button').find(node => nodeText(node) === '全部播放')!
    assert.ok(playAll())
    await act(async () => { await playAll().props.onClick() })
    const source = { kind: 'snapshot', entries: [{ videoId: 1, libraryId: 1 }] }
    assert.deepEqual(commands[0], { catalogId: 'home', action: 'start', selection: { source } })
    const quick = discovery().findAllByType('button').find(node => node.props['aria-label'] === '播放 DISC-1')!
    await act(async () => { await quick.props.onClick({ stopPropagation() {} }) })
    assert.deepEqual(clicks[0], [1, 1, 'card', source])
    assert.equal(discovery().findAllByProps({ 'aria-label': '选择 DISC-1' }).length, 0)
    const initialSeed = homeLoadSeeds[0]
    const initialSnapshot = queryClient!.getQueryData<HomeSnapshot>([
      'home',
      'snapshot',
      initialSeed
    ])
    assert.ok(initialSnapshot)
    const initialDiscoveryCode = initialSnapshot.discovery[0]?.code
    assert.doesNotMatch(nodeText(renderer!.root), /测试媒体库/)

    await act(async () => {
      await queryClient!.invalidateQueries({ queryKey: ['home'] })
    })
    await waitFor(() => homeLoadSeeds.length === 2)
    assert.equal(homeLoadSeeds[1], initialSeed)
    assert.equal(
      queryClient!.getQueryData<HomeSnapshot>(['home', 'snapshot', initialSeed])?.discovery[0]
        ?.code,
      initialDiscoveryCode
    )
    assert.match(nodeText(renderer!.root), /DISC-1/)

    const replaceButton = renderer!.root
      .findAllByType('button')
      .find((candidate) => nodeText(candidate) === '换一批')
    assert.ok(replaceButton)
    await act(async () => {
      replaceButton.props.onClick()
      await Promise.resolve()
    })
    // The previous batch stays playable until React renders the replacement.
    await waitFor(() => homeLoadSeeds.length === 3 && nodeText(discovery()).includes('DISC-3'))
    const replacedSeed = homeLoadSeeds[2]
    assert.notEqual(replacedSeed, initialSeed)
    const replacedDiscoveryCode = queryClient!.getQueryData<HomeSnapshot>([
      'home',
      'snapshot',
      replacedSeed
    ])?.discovery[0]?.code
    assert.notEqual(replacedDiscoveryCode, initialDiscoveryCode)
    assert.equal(commands.length, 1)
    const random = discovery().findAllByType('button').find(node => node.props['aria-label'] === '随机播放')!
    assert.equal(Boolean(random), false)
    await act(async () => { await playAll().props.onClick() })
    assert.deepEqual(commands[1], { catalogId: 'home', action: 'start',
      selection: { source: { kind: 'snapshot', entries: [{ videoId: 3, libraryId: 1 }] } } })

    await act(async () => renderer?.unmount())
    renderer = null
    queryClient?.clear()
    queryClient = null

    await renderHome()
    await waitFor(() => homeLoadSeeds.length === 4 && nodeText(discovery()).includes('DISC-3'))
    assert.equal(homeLoadSeeds[3], replacedSeed)
    assert.equal(
      queryClient!.getQueryData<HomeSnapshot>(['home', 'snapshot', replacedSeed])?.discovery[0]
        ?.code,
      replacedDiscoveryCode
    )
  })

  it('reserves both rows until settled, retries failures and keeps cards while replacing a batch', async (t) => {
    const HomePage = (await import('./HomePage')).default
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const first = deferred()
    const replacement = deferred()
    let calls = 0
    const load = fakeApi.home.load
    t.mock.method(fakeApi.home, 'load', async (input: Parameters<typeof load>[0]) => {
      if (++calls === 1) {
        await first.promise
        throw new Error('offline')
      }
      if (calls === 3) await replacement.promise
      return load(input)
    })
    await act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={queryClient!}>
          <MemoryRouter><HomePage /></MemoryRouter>
        </QueryClientProvider>
      )
    })
    const button = (name: string) => renderer!.root.findAllByType('button').find(b => nodeText(b) === name)!
    const placeholders = () => renderer!.root.findAllByProps({ 'data-poster-skeleton': true })
    const cards = () => renderer!.root.findAllByProps({ 'data-video-card': true })
    assert.equal(placeholders().length, 2)
    assert.ok(placeholders().every(node => node.props['aria-hidden'] === 'true' && node.props.tabIndex == null))
    assert.equal(cards().length, 0)
    assert.equal(button('换一批').props.disabled, true)
    await act(async () => first.resolve())
    await waitFor(() => Boolean(button('重新加载')))
    assert.equal(placeholders().length, 0)
    await act(async () => { button('重新加载').props.onClick() })
    await waitFor(() => cards().length === 1)
    assert.match(nodeText(renderer!.root), /还没有近期添加/)
    const previous = cards()[0]
    await act(async () => { button('换一批').props.onClick() })
    await waitFor(() => calls === 3)
    assert.equal(cards()[0], previous)
    assert.equal(placeholders().length, 0)
    await act(async () => replacement.resolve())
    await waitFor(() => !button('换一批').props.disabled)
    assert.equal(cards().length, 1)
  })
})

it('home and global search limit group playback to the displayed query and active library filter', async t => {
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: () => ({ getPropertyValue: () => '' }) })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: {}, body: { style: {}, appendChild() {} },
    createElement: () => ({ style: {}, offsetWidth: 100, appendChild() {}, remove() {} }) } })
  const { default: Global } = await import('./GlobalSearchPage')
  const { default: Home } = await import('./HomePage')
  const commands: unknown[] = []
  Object.assign(fakeApi.filmQueue, { command: async (command: unknown) => { commands.push(command); return { ok: true } } })
  Object.assign(fakeApi, { mediaLibraries: { list: async () => [] } })
  t.mock.method(fakeApi.home, 'search', async (input: GlobalSearchInput) => {
    searchInputs.push(input)
    return { items: [fakeScopedVideo(8)], total: 1 }
  })
  for (const [Page, route, search, libraryIds] of [
    [Home, '/?q=ABC', 'ABC', undefined],
    [Global, '/search?q=ABC&libraries=1,3', 'ABC', [1, 3]],
    [Global, '/search', undefined, undefined],
    [Global, '/search?libraries=1,3', undefined, [1, 3]]
  ] as const) {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => {
      renderer = TestRenderer.create(<QueryClientProvider client={queryClient!}>
        <MemoryRouter initialEntries={[route]}><Page /></MemoryRouter></QueryClientProvider>)
    })
    const action = search || libraryIds ? '播放结果' : '全部播放'
    const play = () => renderer!.root.findAllByType('button').find(button => nodeText(button) === action)
    await waitFor(() => Boolean(play() && !play()!.props.disabled))
    assert.equal(searchInputs.at(-1)?.search, search)
    assert.deepEqual(searchInputs.at(-1)?.libraryIds, libraryIds)
    await act(async () => play()!.props.onClick())
    assert.deepEqual(commands.at(-1), { catalogId: 'home', action: 'start',
      selection: { source: { kind: 'catalog', scope: libraryIds ? { kind: 'all', libraryIds } : { kind: 'all' },
        query: { search, sortBy: 'add_time', sortDir: 'desc' } } } })
    await act(async () => renderer!.unmount())
    renderer = null
    queryClient.clear()
  }
})
