import assert from 'node:assert/strict'
import { afterEach, before, it } from 'node:test'
import { setMaxListeners } from 'node:events'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { MemoryRouter } from 'react-router-dom'
import { FixedSizeGrid } from 'react-window'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ActressCard } from '@shared/cardProjection'
import type { VideoCard } from '@shared/videoTypes'
import { DEFAULT_SETTINGS, type SettingsSnapshot } from '@shared/settingsTypes'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    setTimeout, clearTimeout,
    api: {
      settings: {
        get: async () => ({
          coverDisplayMode: 'portrait',
          coverSizePreset: 'md',
          listLoadMode: 'scroll',
          listPageSize: 100,
          showVideoResourceTypeBadges: false
        }),
        update: async (patch: Record<string, unknown>) => patch
      }
    }
  })
})
setMaxListeners(0, window)
Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), {
  documentElement: {}, activeElement: null,
  body: { nodeType: 1, children: [], appendChild() {}, createNodeMock: () => null },
  createElement: () => ({ style: {}, offsetWidth: 100, appendChild() {}, remove() {} })
}) })
Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: () => ({ getPropertyValue: () => '' }) })
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 0 })
Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, value: () => {} })

let Grid: typeof import('./VirtualPosterGrid')['default']
let renderer: TestRenderer.ReactTestRenderer | undefined
let client: QueryClient
const viewport = { getBoundingClientRect: () => ({ width: 900, height: 600 }), scrollTo() {} }
before(async () => { Grid = (await import('./VirtualPosterGrid')).default })
afterEach(() => { act(() => renderer?.unmount()); client?.clear() })
const video = (id: number): VideoCard => ({ id, code: `TEST-${id}`, title: '测试影片', cover_path: null, scraped_status: 1 })

it('syncs saved switches to mounted cards without leaking hidden labels or applying failed saves', async () => {
  const { DisplayModeProvider } = await import('./DisplayModeContext')
  const { default: Appearance } = await import('./settings/AppearanceSettingsPanel')
  const settings: SettingsSnapshot = {
    ...DEFAULT_SETTINGS, mediaAssetsResolvedPath: '', recoveryNotice: null,
    llmSecretStorage: { protection: 'unavailable', backend: 'test' }
  }
  const film: VideoCard = { ...video(1), default_quality: '4K', resource_kinds: ['local', 'direct', 'web'] }
  client = new QueryClient()
  let saved = false
  await act(async () => {
    renderer = TestRenderer.create(<QueryClientProvider client={client}><MemoryRouter>
      <DisplayModeProvider>
        <Appearance tab="theme" settings={settings} appearance={settings} onAppearanceChange={() => {}}
          onPatchSettings={() => saved} onOpenAvatarBatchDetails={() => {}} scrapeBatchActive={false} />
        <Grid videos={[film]} />
      </DisplayModeProvider>
    </MemoryRouter></QueryClientProvider>, { createNodeMock: () => viewport })
  })
  const label = () => renderer!.root.findByProps({ 'data-video-card': true }).props['aria-label']
  const badgeSettings = renderer!.root.findByProps({ title: '影片卡片标签' })
  assert.deepEqual(badgeSettings.findAllByType('input').map(node => node.props['aria-label']).slice(-2), ['资源类型', '版本数量'])
  const toggle = async (name: string, checked: boolean) => {
    const control = renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === name)!
    await act(async () => control.props.onChange({ target: { checked } }))
  }
  assert.equal(label(), 'TEST-1 · 测试影片 · 4K')
  await toggle('清晰度', false)
  assert.equal(label(), 'TEST-1 · 测试影片 · 4K')
  saved = true
  await toggle('资源类型', true)
  assert.equal(label(), 'TEST-1 · 测试影片 · 4K · 资源类型：本地')
  await toggle('清晰度', false)
  assert.equal(label(), 'TEST-1 · 测试影片 · 资源类型：本地')
  await toggle('资源类型', false)
  assert.equal(label(), 'TEST-1 · 测试影片')
})

it('preserves the local release date and its recorded precision in film cards', async () => {
  const cases = [
    ['2024-02-29T23:00:00-08:00', '2024-02-29'],
    ['2025年3月', '2025-03'],
    ['2024年2月29日', '2024-02-29'],
    ['2023', '2023'],
    ['2025-02-29', null],
    ['2025日', null],
    [null, null]
  ] as const
  const videos = cases.map(([release_date], index) => ({ ...video(index + 1), release_date }))
  client = new QueryClient()
  await act(async () => {
    renderer = TestRenderer.create(<QueryClientProvider client={client}><MemoryRouter>
      <Grid videos={videos} />
    </MemoryRouter></QueryClientProvider>, { createNodeMock: () => viewport })
  })
  for (const [index, [, date]] of cases.entries()) {
    const card = renderer!.root.findByProps({ 'aria-label': `TEST-${index + 1} · 测试影片` })
    assert.deepEqual(card.findAllByType('time').map(time => time.props.dateTime), date ? [date] : [])
    assert.equal(card.props['aria-description'], date ? `发行日期 ${date}` : undefined)
  }
})

it('resizes film cards while keeping actress cards and columns stable at the same viewport width', async () => {
  const { DisplayModeProvider } = await import('./DisplayModeContext')
  const { default: CoverSizeSwitch } = await import('./CoverSizeSwitch')
  const { default: ActressGrid } = await import('./VirtualActressGrid')
  const actress: ActressCard = { id: 1, main_name: '测试演员', avatar_path: null, gender: 'female', scraped_status: 1, video_count: 1 }
  const noop = () => {}
  client = new QueryClient()
  await act(async () => {
    renderer = TestRenderer.create(<QueryClientProvider client={client}><MemoryRouter><DisplayModeProvider>
      <CoverSizeSwitch />
      <Grid videos={[video(1)]} />
      <ActressGrid actresses={[actress]} selectedIds={new Set()} selectionMode={false} hasMore={false}
        loadingMore={false} loadMoreFailed={false} onLoadMore={noop} onRetryLoadMore={noop}
        onToggleSelect={noop} onOpen={noop} onDelete={noop} scrollMemoryKey="actresses:size-test" />
    </DisplayModeProvider></MemoryRouter></QueryClientProvider>, { createNodeMock: () => viewport })
  })
  const actressLayout = () => {
    const { columnWidth, rowHeight, columnCount } = renderer!.root.findByType(ActressGrid).findByType(FixedSizeGrid).props
    return { columnWidth, rowHeight, columnCount }
  }
  const baseline = actressLayout()
  const filmWidth = () => renderer!.root.findByType(Grid).findByType(FixedSizeGrid).props.columnWidth
  const standard = filmWidth()
  for (const title of ['小封面', '大封面', '特大封面']) {
    const button = renderer!.root.findAllByType('button').find(node => node.props.title === title)!
    await act(async () => button.props.onClick())
    assert.equal(title === '小封面' ? filmWidth() < standard : filmWidth() > standard, true)
    assert.deepEqual(actressLayout(), baseline)
  }
})

it('keeps the same avatar mounted across selection, row count and position changes', async () => {
  const { default: ActressGrid } = await import('./VirtualActressGrid')
  const actresses = Array.from({ length: 12 }, (_, id): ActressCard => ({
    id, main_name: String(id), avatar_path: `avatars/${id}.jpg`, gender: 'female', scraped_status: 1, video_count: 1
  }))
  const noop = () => {}
  const render = (items: ActressCard[], selectedIds = new Set<number>()) =>
    <ActressGrid actresses={items} selectedIds={selectedIds} selectionMode={false} hasMore={false}
      loadingMore={false} loadMoreFailed={false} onLoadMore={noop} onRetryLoadMore={noop}
      onToggleSelect={noop} onOpen={noop} onDelete={noop} scrollMemoryKey="actresses:retain" />
  await act(async () => {
    renderer = TestRenderer.create(render(actresses.slice(0, 2)), { createNodeMock: () => viewport })
  })
  const avatar = () => renderer!.root.findAllByType('img').find(node => node.props.alt === '1')
  const original = avatar()
  assert.ok(original)
  act(() => renderer!.update(render(actresses, new Set([1]))))
  assert.equal(avatar(), original)
  act(() => renderer!.update(render([actresses[1], actresses[0]])))
  assert.equal(avatar(), original)
})

it('retains card buttons and open menus through parent updates, count changes and reordering', async () => {
  client = new QueryClient()
  const render = (videos: VideoCard[], selectedIds = new Set<number>(), selectionMode = false) => <QueryClientProvider client={client}>
    <MemoryRouter><Grid videos={videos} builtinActions="all" selectedIds={selectedIds} selectionMode={selectionMode} onDelete={() => {}} /></MemoryRouter>
  </QueryClientProvider>
  await act(async () => { renderer = TestRenderer.create(render([video(1), video(2)]), { createNodeMock: () => viewport }) })
  const favorite = () => renderer!.root.findAllByType('button').filter(button => button.props['aria-label'] === '加入收藏')
  const original = favorite()[0]
  assert.ok(original)
  const menu = renderer!.root.findAllByType('button').find(button => button.props['aria-haspopup'] === 'menu')!
  act(() => menu.props.onClick({ stopPropagation() {} }))
  assert.equal(renderer!.root.findAllByProps({ role: 'menu' }).length, 1)
  act(() => renderer!.update(render([video(1), video(2)], new Set([1]))))
  assert.equal(favorite()[0], original, 'updating grid data must not remount its cell type')
  assert.equal(renderer!.root.findAllByProps({ role: 'menu' }).length, 1, 'keep the card interaction state')
  act(() => renderer!.update(render(Array.from({ length: 10 }, (_, index) => video(index + 1)))))
  assert.equal(favorite()[0], original, 'changing inner height must not replace the grid inner component')
  act(() => renderer!.update(render([video(2), video(1)])))
  assert.equal(favorite()[1], original, 'card identity follows the video rather than its grid position')
  act(() => renderer!.update(render([video(2), video(1)], new Set([1]), true)))
  assert.equal(favorite().length, 0)
  act(() => renderer!.update(render([video(2), video(1)])))
  assert.equal(renderer!.root.findAllByProps({ role: 'menu' }).length, 0, 'return to browsing with the menu dismissed')
})

it('renders pagination controls in paged mode and slices items by page size', async () => {
  const { DisplayModeProvider, useDisplayMode } = await import('./DisplayModeContext')
  const allVideos = Array.from({ length: 120 }, (_, index) => video(index + 1))

  function PagedHarness(): JSX.Element {
    const { setListLoadMode, setListPageSize } = useDisplayMode()
    React.useEffect(() => {
      setListLoadMode('paged')
      setListPageSize(50)
    }, [setListLoadMode, setListPageSize])
    return <Grid videos={allVideos} scrollMemoryKey="library:1:paged-test" />
  }

  client = new QueryClient()
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <DisplayModeProvider>
            <PagedHarness />
          </DisplayModeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
      { createNodeMock: () => viewport }
    )
  })

  const nav = renderer!.root.findByProps({ 'data-list-pagination': true })
  assert.ok(nav)
  const pageButtons = nav.findAllByType('button')
  const page2Btn = pageButtons.find((btn) => btn.props['aria-label'] === '第 2 页')
  assert.ok(page2Btn)
  await act(async () => {
    page2Btn.props.onClick()
  })
  assert.equal(
    renderer!.root.findByProps({ 'aria-label': '第 2 页' }).props['aria-current'],
    'page'
  )
})
