import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { LibraryOverviewStats } from '@shared/libraryTypes'
import type { SettingsSnapshot } from '@shared/settingsTypes'
import type { WebAccessStatus } from '@shared/webTypes'
import { overviewStatsKeys } from '../../query/queryKeys'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })

function collectText(node: TestRenderer.ReactTestInstance | string): string {
  if (typeof node === 'string') return node
  return node.children.map((child) => collectText(child as TestRenderer.ReactTestInstance)).join('')
}

const settings = {
  defaultScraper: 'javlibrary',
  defaultActressScraper: 'gfriends',
  proxyUrlEnabled: false,
  proxyUrl: '',
  llmProxyUrlEnabled: false,
  llmProxyUrl: '',
  mediaAssetsPath: '',
  mediaAssetsResolvedPath: 'C:/assets',
  assetEncryption: false
} as SettingsSnapshot

const running: WebAccessStatus = {
  enabled: true,
  running: true,
  port: 8096,
  username: 'viewer',
  hasPassword: true,
  urls: ['http://127.0.0.1:8096', 'http://192.168.1.20:8096'],
  devices: [],
  pairingUntil: 0,
  pairingActivity: [],
  sessions: 1,
  error: null
}

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    api: {
      settings: {
        getModelManagement: async () => ({
          connections: [],
          models: [],
          validationErrors: [],
          assignments: []
        }),
        getOverviewStats: async () => ({
          videos: { total: 0, personal: 0, eligible: 0, scraped: 0, unscraped: 0, failed: 0 },
          actresses: { total: 0, female: 0, male: 0, scraped: 0, failed: 0, unscraped: 0 },
          playlists: 0,
          tags: 0,
          galleryAssets: 0,
          facets: { directors: 0, makers: 0, publishers: 0, series: 0 }
        })
      },
      webAccess: {
        status: async () => running
      }
    }
  }
})

let renderer: TestRenderer.ReactTestRenderer | undefined
let client: QueryClient | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
  client?.clear()
  renderer = undefined
})

async function renderOverview(videos?: LibraryOverviewStats['videos']) {
  const { default: SettingsOverviewPanel } = await import('./SettingsOverviewPanel')
  const navigated: Array<[string, string?, string?]> = []
  const openedLibrary: number[] = []
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (videos) {
    const stats = await window.api.settings.getOverviewStats()
    client.setQueryData(overviewStatsKeys.detail(), { ...stats, videos })
  }
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client!}>
        <SettingsOverviewPanel
          settings={settings}
          theme="graphite"
          themeLabel="石墨"
          notices={[]}
          videoPluginCount={1}
          actressPluginCount={1}
          videoBatch={null}
          actressBatch={null}
          anyBatchActive={false}
          videoBatchPct={0}
          actressPct={0}
          actressConflictGroupCount={0}
          mediaLibraryCount={1}
          mediaLibraryRootCount={1}
          mediaLibrariesStatus="success"
          onNavigate={(group, tab, hash) => navigated.push([group, tab, hash])}
          onOpenMediaLibrarySettings={() => openedLibrary.push(1)}
          onOpenAgentTool={() => {}}
          onStartVideoBatchDefault={() => {}}
          onStartActressBatchDefault={() => {}}
          onOpenVideoBatchAdvanced={() => {}}
          onOpenActressBatchAdvanced={() => {}}
          onOpenVideoBatchDetails={() => {}}
          onOpenActressBatchDetails={() => {}}
          onOpenActressConflicts={() => {}}
          onPauseVideoBatch={async () => {}}
          onPauseActressBatch={async () => {}}
          onResumeBatch={async () => {}}
          onDiscardVideoBatch={async () => {}}
          onDiscardActressBatch={async () => {}}
        />
      </QueryClientProvider>
    )
  })
  await act(async () => {
    await Promise.resolve()
  })
  const root = renderer!.root
  const video = root.findAllByType('section').find(node => node.props['aria-label'] === '影片刮削概览')
  assert.ok(video)
  return { root, video, navigated, openedLibrary }
}

it('uses studio coverage and allows only advanced scraping when all studio videos are scraped', async () => {
  const { video } = await renderOverview({
    total: 455, personal: 55, eligible: 400, scraped: 400, unscraped: 0, failed: 0
  })
  const text = collectText(video)
  assert.match(text, /共 455 部 · 个人拍摄 55 部/)
  assert.match(text, /400\/400 · 100% · 未刮削 0/)
  assert.match(text, /如需更新已有影片资料，可使用高级刮削/)
  const [quick, advanced] = video.findAllByType('button')
  assert.equal(quick.props.disabled, true)
  assert.equal(advanced.props.disabled, false)
})

it('hides video scrape controls and idle instructions for personal-only catalogs', async () => {
  const { video } = await renderOverview({
    total: 55, personal: 55, eligible: 0, scraped: 0, unscraped: 0, failed: 0
  })
  assert.match(collectText(video), /个人拍摄影片无需刮削/)
  assert.doesNotMatch(collectText(video), /批量任务|刮削覆盖|添加路径/)
  assert.equal(video.findAllByType('button').length, 0)
})

it('keeps pending reviews in the coverage denominator without enabling batch actions', async () => {
  const { video } = await renderOverview({
    total: 3, personal: 1, eligible: 0, scraped: 1, unscraped: 0, failed: 0
  })
  assert.match(collectText(video), /1\/2 · 50% · 未刮削 0 · 暂不可刮削 1/)
  const bar = video.findByProps({ role: 'img' })
  assert.equal(bar.props['aria-label'], '已刮削 50%，未刮削 0%，暂不可刮削 50%')
  assert.deepEqual(video.findAllByType('button').map(button => button.props.disabled), [true, true])
})

it('places LAN access after the library card and jumps each status card to its settings tab', async () => {
  const { root, navigated, openedLibrary } = await renderOverview()
  const cards = root
    .findByProps({ 'data-settings-status-grid': true })
    .findAllByType('button')
  const labels = cards.map((card) =>
    collectText(card.findByProps({ 'data-settings-status-label': true }))
  )
  assert.deepEqual(labels, [
    '媒体库',
    '网页服务',
    '影片刮削',
    '演员刮削',
    '网络代理',
    '默认 LLM',
    '外观',
    '存储'
  ])
  const lan = cards[1]
  assert.ok(collectText(lan).includes('运行中'))
  assert.ok(collectText(lan).includes('192.168.1.20:8096'))
  assert.equal(lan.props.title, 'http://192.168.1.20:8096')
  for (const card of cards) act(() => card.props.onClick())
  assert.deepEqual(openedLibrary, [1])
  assert.deepEqual(navigated, [
    ['network', 'web', undefined],
    ['plugins', 'video', undefined],
    ['plugins', 'actress', undefined],
    ['network', 'proxy', undefined],
    ['models', 'usage', undefined],
    ['appearance', 'theme', undefined],
    ['storage', 'assets', undefined]
  ])
})
