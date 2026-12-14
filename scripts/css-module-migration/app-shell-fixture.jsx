import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '../../apps/desktop/src/renderer/src/styles/global.css'

window.React = React
const theme = new URLSearchParams(location.search).get('theme')
const libraries = Array.from({ length: 12 }, (_, index) => ({
  id: index + 3, name: index === 0 ? '当前媒体库：用于检查长名称截断' : `媒体库 ${index + 1}`,
  status: 'active', icon: index % 2 ? 'folder' : 'film', color: '#7c82bf',
  pendingRemovalRootCount: index === 0 ? 2 : 0, pendingScanGroupCount: index === 0 ? 3 : 0
}))
window.fixtureShellState = 'ready'
window.api = {
  metadataTranslation: { list: async () => ({ total: 0, running: 0, attention: 0 }) },
  mediaLibraries: { list: async () => {
    if (window.fixtureShellState === 'loading') return new Promise(() => {})
    if (window.fixtureShellState === 'error') throw new Error('Synthetic library failure')
    return window.fixtureShellState === 'empty' ? [] : [...libraries, { ...libraries[0], id: 99, name: '已归档', status: 'archived', pendingScanGroupCount: 0 }]
  } },
  actressScrape: { conflictSummary: async () => ({ groupCount: 2 }) },
  scrape: { countPending: async () => 4, listPlugins: async () => [], listPluginDetails: async () => [] },
  settings: { get: async () => ({ theme, privacyModeEnabled: false, privacyModeScopes: ['globalBackground'] }), update: async patch => patch },
  assetCrypto: { onProgress: () => () => {} },
  desktop: { pointerTiming: async () => ({ doubleClickMs: 500, source: 'chromium' }) },
  playback: {
    observation: async () => ({ snapshot: null, revision: 0 }),
    onChanged: () => () => {},
    onQualityChanged: () => () => {},
    onAiSubtitleChanged: () => () => {},
    subtitleTasks: async () => ({ tasks: [], error: null })
  }
}
const { default: Layout } = await import('../../apps/desktop/src/renderer/src/components/Layout')
const { default: DetailPane } = await import('../../apps/desktop/src/renderer/src/components/DetailPane')
const { default: DetailScrollBody } = await import('../../apps/desktop/src/renderer/src/components/DetailScrollBody')
const { VideoDetailPrimaryMeta } = await import('../../apps/desktop/src/renderer/src/components/VideoDetailMeta')
const { default: VideoDetailRatings } = await import('../../apps/desktop/src/renderer/src/components/VideoDetailRatings')
const { AppBackgroundProvider, useAppBackground } = await import('../../apps/desktop/src/renderer/src/components/AppBackgroundContext')
const { ImagePreviewOverlayProvider, useImagePreviewOverlay } = await import('../../apps/desktop/src/renderer/src/components/ImagePreviewOverlayContext')
const { OverlayHistoryProvider } = await import('../../apps/desktop/src/renderer/src/interaction/OverlayHistoryContext')
const { ThemeProvider, useTheme } = await import('../../apps/desktop/src/renderer/src/components/ThemeProvider')
const { ToastProvider } = await import('../../apps/desktop/src/renderer/src/components/Toast')
const query = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })

function Shell() {
  const [reading, setReading] = useState(false)
  const [rating, setRating] = useState(3)
  const route = useLocation()
  const navigate = useNavigate()
  const background = useAppBackground()
  const preview = useImagePreviewOverlay()
  const { syncPrivacyMode, setAppearance } = useTheme()
  useEffect(() => {
    window.fixtureShell = {
      navigate, background, preview, setReading,
      appearance: (appearanceMode, glassTone) => setAppearance({ theme, appearanceMode, glassTone }),
      privacy: enabled => syncPrivacyMode({ privacyModeEnabled: enabled, privacyModeScopes: ['globalBackground'] }),
      state: async state => {
        window.fixtureShellState = state
        await query.resetQueries({ queryKey: ['media-libraries'] })
      }
    }
  }, [navigate, background, preview, setAppearance, syncPrivacyMode])
  if (reading) return <Layout><DetailPane><DetailScrollBody>
    <VideoDetailRatings video={{ rating, external_stats: [] }} onRatingChange={setRating} />
    <VideoDetailPrimaryMeta video={{ release_date: '2026-09-20' }} />
    <div style={{ height: 1400 }}>详情阅读区</div>
  </DetailScrollBody></DetailPane></Layout>
  return <Layout><div data-fixture-content style={{ padding: 24, overflow: 'auto', flex: 1 }}>
    <h1>应用壳回检</h1><p data-fixture-route>{route.pathname}{route.search}</p>
    <p>保留侧栏导航、媒体库滚动区域、底部徽标、背景层和内容区域。</p>
    <div style={{ height: 1100 }}>内容滚动边界</div>
  </div></Layout>
}
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={query}><MemoryRouter initialEntries={['/libraries/3/video/1?q=ABC']}>
    <ThemeProvider><ToastProvider><AppBackgroundProvider><OverlayHistoryProvider>
      <ImagePreviewOverlayProvider><Shell /></ImagePreviewOverlayProvider>
    </OverlayHistoryProvider></AppBackgroundProvider></ToastProvider></ThemeProvider>
  </MemoryRouter></QueryClientProvider>
)
