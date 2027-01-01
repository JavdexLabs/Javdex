import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import '../../apps/desktop/src/renderer/src/styles/global.css'

window.React = React
window.fixtureCommands = []
window.fixtureViewports = []
window.subtitleRequests = []
const query = new URLSearchParams(location.search)
const fullscreen = query.has('fullscreen')
const paused = !query.has('playing')
const surface = query.get('surface')
let revision = 1
const listeners = new Set()
let snapshot = {
  sessionId: 'settings-fixture', target: { libraryId: 1, videoId: 2, resourceId: 3 }, title: 'Synthetic settings',
  source: 'local', presentation: fullscreen ? 'fullscreen' : 'expanded',
  presentationRevision: 1, phase: paused ? 'paused' : 'playing', paused, seeking: false,
  ...(surface ? { sharedTextureSurface: surface === 'cpu' ? 'cpu:settings-fixture' : 'settings-fixture' } : {}),
  position: 1, duration: 120, seekable: true, volume: 50, muted: false, speed: 1, subtitleDelay: 0, subtitleSize: 55,
  tracks: [
    { type: 'audio', id: 1, title: 'Main', language: 'eng', codec: 'aac', channelCountHint: 2, selected: true },
    { type: 'audio', id: 2, title: 'Dub', language: 'jpn', codec: 'ac3', channelCountHint: 6, selected: false },
    { type: 'sub', id: 3, title: 'Styled', language: 'eng', codec: 'ass', selected: true },
    { type: 'sub', id: 4, title: 'Plain', language: 'eng', codec: 'subrip', selected: false },
    { type: 'sub', id: 5, title: 'Bitmap', language: 'eng', codec: 'hdmv_pgs_subtitle', selected: false }
  ],
  chapters: [{ title: 'Opening', time: 0 }, { title: 'Middle', time: 12 }, { title: 'Ending', time: 24 }],
  error: null, resumePosition: null, recordingProgress: false, progressError: null,
  info: { videoCodec: 'fixture', audioCodec: null, width: 640, height: 360, hardwareDecoder: null, audioOutput: null, droppedFrames: null }
}
const savedAiSubtitle = query.get('aiSubtitle') === 'saved'
let aiSubtitle = query.has('aiSubtitle') ? {
  sessionId: snapshot.sessionId, supported: !savedAiSubtitle, installed: !savedAiSubtitle, enabled: false, phase: 'idle',
  activeStart: null, recognizedSeconds: 0, translatedSeconds: 0, recognizedUntil: null,
  translatedUntil: null, duration: snapshot.duration, display: 'bilingual', fontSize: 32, error: null,
  ...(savedAiSubtitle ? { savedSubtitle: { output: 'bilingual', active: false } } : {})
} : null
window.api = {
  desktop: { pointerTiming: async () => ({ doubleClickMs: Number(query.get('doubleClickMs') || 500), source: 'chromium' }) },
  settings: { onLocalModelsChanged: () => () => {}, getLocalModels: async () => { throw new Error('No synthetic model store') } },
  playback: {
    bindSharedTextureSurface: () => () => {},
    snapshot: async () => snapshot,
    observation: async () => ({ snapshot, revision }),
    onChanged: callback => { listeners.add(callback); return () => listeners.delete(callback) },
    subtitleTasks: async () => ({ tasks: [], error: null }),
    refreshSubtitles: async id => { window.subtitleRequests.push({ refresh: id }) },
    subtitleFiles: async () => {
      window.subtitleRequests.push('files')
      return { files: [], error: null }
    },
    openOnlineSubtitles: async target => {
      window.subtitleRequests.push(target)
      return { id: 'online', name: 'ABC-123-CD2.mp4', code: 'ABC-123', version: '版本 1', disc: 2, providers: ['xunlei'] }
    },
    closeOnlineSubtitles: async () => { window.subtitleRequests.push('close') },
    searchOnlineSubtitles: async (_, provider, keyword) => {
      window.subtitleRequests.push({ provider, keyword })
      return []
    },
    aiSubtitleSnapshot: async () => aiSubtitle, onAiSubtitleChanged: () => () => {},
    aiSubtitleCommand: async (id, command) => {
      if (!aiSubtitle || id !== snapshot.sessionId || !['start', 'stop'].includes(command.action)) {
        throw new Error('Unexpected fixture subtitle command')
      }
      const enabled = command.action === 'start'
      aiSubtitle = { ...aiSubtitle, enabled, phase: enabled ? 'ready' : 'idle',
        ...(savedAiSubtitle ? { savedSubtitle: { ...aiSubtitle.savedSubtitle, active: enabled } } : {}) }
      return aiSubtitle
    },
    viewport: async value => { window.fixtureViewports.push(value); if (window.fixtureViewports.length > 100) window.fixtureViewports.shift() },
    control: async (id, command) => {
      if (id !== snapshot.sessionId) throw new Error('Wrong fixture session')
      window.fixtureCommands.push(command)
      switch (command.kind) {
        case 'track': snapshot = { ...snapshot, tracks: snapshot.tracks.map(track => track.type === command.type
          ? { ...track, selected: track.id === command.id } : track) }; break
        case 'speed': snapshot = { ...snapshot, speed: command.value }; break
        case 'seek': {
          const position = command.relative ? snapshot.position + command.seconds : command.seconds
          snapshot = { ...snapshot, position: Math.max(0, Math.min(snapshot.duration, position)) }
          break
        }
        case 'pause': snapshot = { ...snapshot, paused: command.paused, phase: command.paused ? 'paused' : 'playing' }; break
        case 'volume': snapshot = { ...snapshot, volume: command.value }; break
        case 'mute': snapshot = { ...snapshot, muted: command.muted }; break
        case 'presentation': snapshot = { ...snapshot, presentation: command.value, presentationRevision: snapshot.presentationRevision + 1 }; break
        case 'stop': snapshot = null; break
        case 'subtitle-size': snapshot = { ...snapshot, subtitleSize: command.value }; break
        case 'subtitle-delay': snapshot = { ...snapshot, subtitleDelay: command.seconds }; break
        default: throw new Error(`Unexpected fixture command: ${command.kind}`)
      }
      revision++
      for (const callback of listeners) callback(snapshot, revision)
    }
  },
  videos: { get: async () => ({ activeLibraryId: 1, resources: [{ id: 3, library_id: 1, video_id: 2, kind: 'local', display_name: 'Fixture' }] }) }
}
const [{ default: PlaybackPanel }, { ToastProvider }, { OverlayHistoryProvider }] = await Promise.all([
  import('../../apps/desktop/src/renderer/src/playback/PlaybackPanel'),
  import('../../apps/desktop/src/renderer/src/components/Toast'),
  import('../../apps/desktop/src/renderer/src/interaction/OverlayHistoryContext')
])
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ToastProvider><OverlayHistoryProvider>
  <PlaybackPanel />
</OverlayHistoryProvider></ToastProvider></MemoryRouter></QueryClientProvider>)
