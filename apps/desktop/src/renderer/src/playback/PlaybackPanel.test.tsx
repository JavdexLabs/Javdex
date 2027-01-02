import type { VideoNote } from '@shared/videoNotes'
import type { FilmQueueCommand, FilmQueueState, FilmQueueRow } from '@shared/desktop/filmQueue'
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { afterEach, test, type TestContext } from 'node:test'
import React from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import TestRenderer, { act } from 'react-test-renderer'
import type { PlaybackSnapshot, PlaybackTarget, PlaybackControl, PlaybackViewport, PlaybackObservation } from '@shared/desktop/playback'
import type { AiSubtitleCommand, AiSubtitleSnapshot } from '@shared/desktop/aiSubtitles'
import type { LocalModelSnapshot } from '@shared/desktop/localModels'
import type { ScopedVideoDetail } from '@shared/catalogTypes'
import type { ElectronApi } from '../../../preload/index'
import { OverlayHistoryProvider } from '../interaction/OverlayHistoryContext'
import { interactionLayers, type InteractionLayer } from '../interaction/interactionLayers'
import { renderedText } from '../test/renderedText'

const target: PlaybackTarget = { libraryId: 1, videoId: 2, resourceId: 3 }
const snapshot = (sessionId = 'first'): PlaybackSnapshot => ({
  sessionId, target, title: 'Synthetic', source: 'remote', presentation: 'expanded', presentationRevision: 1,
  phase: 'playing', paused: false, seeking: false, position: 1, duration: 120, seekable: true,
  volume: 50, muted: false, speed: 1, subtitleDelay: 0, subtitleSize: 55, tracks: [], chapters: [],
  error: null, resumePosition: null, recordingProgress: false, progressError: null,
  info: { videoCodec: null, audioCodec: null, width: null, height: null, hardwareDecoder: null, audioOutput: null, droppedFrames: null }
})
function detail(ids = [3, 4]): ScopedVideoDetail {
  return { activeLibraryId: 1, resources: [
    ...ids.map(id => ({ id, library_id: 1, video_id: 2, kind: 'local', display_name: `File ${id}` })),
    { id: 5, library_id: 1, video_id: 2, kind: 'web', display_name: 'Website' },
    { id: 6, library_id: 9, video_id: 2, kind: 'local', display_name: 'Other library' },
    { id: 7, library_id: 1, video_id: 9, kind: 'local', display_name: 'Other video' }
  ] } as ScopedVideoDetail
}
let changed: (value: PlaybackSnapshot | null) => void = () => {}
let playbackRevision = 0
const opened: PlaybackTarget[] = []
const external: unknown[][] = []
const controls: Array<{ id: string; command: PlaybackControl }> = []
let sendControl = async (_id: string, _command: PlaybackControl): Promise<void> => {}
let currentLocation = ''
function LocationProbe(): null {
  const location = useLocation()
  currentLocation = location.pathname + location.search + location.hash
  return null
}
const queried: unknown[][] = []
const viewports: PlaybackViewport[] = []
const boundSurfaces: string[] = [], releasedSurfaces: string[] = []
let getDetail = async (): Promise<ScopedVideoDetail | null> => detail()
let open = async () => ({ ok: true })
let openExternal = async () => ({ ok: true })
const aiSnapshot = (): AiSubtitleSnapshot => ({ sessionId: null, supported: false, installed: false, enabled: false,
  phase: 'idle', activeStart: null, recognizedSeconds: 0, translatedSeconds: 0, recognizedUntil: null, translatedUntil: null, duration: null,
  display: 'bilingual', fontSize: 42, error: null })
let aiState = aiSnapshot()
let aiChanged: (value: AiSubtitleSnapshot) => void = () => {}
let aiCommand = async (_id?: string, _command?: AiSubtitleCommand): Promise<AiSubtitleSnapshot> => aiState
const localModels = (): LocalModelSnapshot => ({
  revision: 'fixture', supported: false, directory: '/fixture/models', defaultDirectory: '/fixture/models', downloadSource: 'official',
  translation: 'app-default', translationModel: 'qwen3', models: [], operation: null, activeModel: null, activeVariant: null,
  downloadBytes: 0, downloadTotal: 0, downloadLabel: null, error: null,
  usage: { subtitleRecognition: { model: 'kotoba', variant: 'fixture' }, subtitleTranslation: { model: 'qwen3', variant: 'fixture' },
    textTranslation: { model: 'qwen3', variant: 'fixture', mode: 'app-default' } }
})
const fake = {
  desktop: { pointerTiming: async () => ({ doubleClickMs: 500, source: 'chromium' }) },
  settings: { getLocalModels: async () => localModels(), onLocalModelsChanged: () => () => {} },
  playback: {
    sharedTextureConsumer: 'video' as const,
    bindSharedTextureSurface: (token: string) => { boundSurfaces.push(token); return () => { releasedSurfaces.push(token) } },
    aiSubtitleSnapshot: async () => aiState,
    onAiSubtitleChanged: (listener: typeof aiChanged) => { aiChanged = listener; return () => { aiChanged = () => {} } },
    aiSubtitleCommand: (id: string, command: AiSubtitleCommand) => aiCommand(id, command),
    snapshot: async () => snapshot(),
    observation: async () => { const revision = playbackRevision; return { revision, snapshot: await fake.playback.snapshot() } },
    onChanged: (listener: (value: PlaybackSnapshot | null, revision: number) => void) => {
      changed = value => listener(value, ++playbackRevision)
      return () => { changed = () => {} }
    },
    open: async (value: PlaybackTarget) => { opened.push(value); return open() },
    seekPreview: async () => null,
    notePreview: async () => null,
    control: async (id: string, command: PlaybackControl) => { controls.push({ id, command }); await sendControl(id, command) },
    viewport: async (value: PlaybackViewport) => { viewports.push(value) }
  },
  player: { openResource: async (...args: unknown[]) => { external.push(args); return openExternal() } },
  videos: { get: async (...args: unknown[]) => { queried.push(args); return getDetail() } }
} as unknown as ElectronApi
const history = {
  state: null as unknown,
  pushState(state: unknown) { this.state = state },
  replaceState(state: unknown) { this.state = state },
  go() { this.state = null; queueMicrotask(() => window.dispatchEvent(Object.assign(new Event('popstate'), { state: null }))) }
}
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
  api: fake, location: { href: 'http://localhost/' }, history, setTimeout, clearTimeout, setInterval, clearInterval
}) })
Object.defineProperty(globalThis, 'document', { configurable: true, value: {
  body: { style: { overflow: '' } }, activeElement: null, visibilityState: 'visible', hasFocus: () => true, querySelectorAll: () => []
} })
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
let renderer: TestRenderer.ReactTestRenderer | undefined
let Select: typeof import('../components/SelectControl').default
async function mount(options?: TestRenderer.TestRendererOptions, entry = '/'): Promise<void> {
  const Panel = (await import('./PlaybackPanel')).default
  Select = (await import('../components/SelectControl')).default
  const { DesktopSessionContext, useDesktopSession } = await import('../desktop/DesktopSessionContext')
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } })
  function Player() {
    const value = useDesktopSession()
    return <DesktopSessionContext.Provider value={{ ...value, session: { ...value.session, catalogId: fake.notes ? 'catalog' : null } }}>
      <Panel />
    </DesktopSessionContext.Provider>
  }
  await act(async () => { renderer = TestRenderer.create(<QueryClientProvider client={client}><MemoryRouter initialEntries={[entry]}>
    <LocationProbe /><OverlayHistoryProvider><Player /></OverlayHistoryProvider></MemoryRouter></QueryClientProvider>, options) })
}
function button(label: string) {
  const result = renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === label || renderedText(node) === label)
  assert.ok(result, label)
  return result
}
async function options(): Promise<void> { await act(async () => button('播放设置').props.onClick()) }
function source() { return renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '播放来源')! }
function seekKey(key: string, modifiers: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean } = {}) {
  const event = { key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers,
    nativeEvent: { isComposing: modifiers.isComposing ?? false }, defaultPrevented: false, propagationStopped: false,
    preventDefault: () => { event.defaultPrevented = true }, stopPropagation: () => { event.propagationStopped = true } }
  return event
}
afterEach(async () => {
  await act(async () => renderer?.unmount())
  assert.equal(getEventListeners(window, 'keydown').length, 0, 'unmount releases player keyboard listeners')
  renderer = undefined
  opened.length = external.length = controls.length = queried.length = viewports.length = 0
  getDetail = async () => detail(); open = openExternal = async () => ({ ok: true }); history.state = null
  aiState = aiSnapshot(); aiCommand = async () => aiState
  sendControl = async () => {}; currentLocation = ''
  Reflect.deleteProperty(fake, 'notes')
  Reflect.deleteProperty(fake, 'filmQueue')
  playbackRevision = 0
  boundSurfaces.length = releasedSurfaces.length = 0
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`system back docks ${presentation} playback with settings open and retains the detail route`, async () => {
  await mount(undefined, '/libraries/1/video/2')
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  const current = { ...snapshot(), presentation }
  await act(async () => changed(current))
  await options()
  await act(async () => history.go())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }])
  assert.equal(currentLocation, '/libraries/1/video/2')
  await act(async () => changed({ ...current, presentation: 'docked' }))
  assert.equal(renderer!.root.findByProps({ 'aria-label': '内置播放器' }).props.role, 'region')
  assert.deepEqual(opened, [])
  assert.deepEqual(external, [])
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`header Back docks ${presentation} playback without leaving the underlying page`, async () => {
  await mount(undefined, '/libraries/1/video/2')
  await act(async () => changed({ ...snapshot(), presentation }))
  await options()
  const header = renderer!.root.findByType('header')
  assert.deepEqual(header.findAllByType('button').map(node => node.props['aria-label']), ['返回'])
  await act(async () => button('返回').props.onClick())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }])
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  assert.equal(currentLocation, '/libraries/1/video/2')
  assert.equal(renderer!.root.findAllByType('header').length, 0)
  assert.equal(button('播放 更多操作').props['aria-haspopup'], 'menu')
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '停止播放' }).length, 0)
})

test('header Back closes a failed session that cannot dock', async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), phase: 'error', error: '播放失败' }))
  await act(async () => button('返回').props.onClick())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'stop' } }])
})

test('restoring the panel preserves an existing overlay through clock updates, but a new session remains an explicit action', async () => {
  const removeImage = interactionLayers.register({ id: 'existing-image', modal: true, root: () => null })
  try {
    await mount()
    assert.equal(interactionLayers.isTop('existing-image'), true)
    await act(async () => changed({ ...snapshot(), position: 2 }))
    assert.equal(interactionLayers.isTop('existing-image'), true, 'ordinary ticks cannot reorder the restored player')
    await act(async () => changed(snapshot('new-session')))
    assert.equal(interactionLayers.isTop('existing-image'), false, 'a newly committed session is not restoration')
  } finally { removeImage() }
})
test('each consecutive explicit session aligns keyboard ownership with its top history position', async () => {
  await mount()
  await act(async () => changed(snapshot('second')))
  let imageDismissals = 0
  const removeImage = interactionLayers.register({ id: 'existing-image', modal: true, root: () => null, dismiss: () => { imageDismissals++ } })
  try {
    await act(async () => changed(snapshot('third')))
    assert.equal((history.state as { avOverlay: { kind: string } }).avOverlay.kind, 'playback-expanded')
    assert.equal(interactionLayers.isTop('existing-image'), false, 'false → false restoration flags must still activate a new session')
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: false })) })
    assert.equal(imageDismissals, 0)
    assert.deepEqual(controls, [{ id: 'third', command: { kind: 'presentation', value: 'docked' } }])
  } finally { removeImage() }
})

test('a surviving-session event before the initial RPC response restores ownership without stealing the image', async () => {
  const originalSnapshot = fake.playback.snapshot
  fake.playback.snapshot = () => new Promise(() => {})
  history.state = { avOverlay: { kind: 'image-preview', token: 'image' }, avOverlayParents: [{ kind: 'playback-expanded', token: 'player' }] }
  const removeImage = interactionLayers.register({ id: 'existing-image', modal: true, root: () => null })
  try {
    await mount()
    await act(async () => changed(snapshot()))
    assert.equal(interactionLayers.isTop('existing-image'), true)
    assert.equal((history.state as { avOverlay: { token: string } }).avOverlay.token, 'image')
  } finally { fake.playback.snapshot = originalSnapshot; removeImage() }
})
test('a fresh snapshot does not replay its older presentation changes as new history actions', async context => {
  let resolve!: (value: PlaybackObservation) => void
  context.mock.method(fake.playback, 'observation', () => new Promise<PlaybackObservation>(done => { resolve = done }))
  history.state = { avOverlay: { kind: 'playback-expanded', token: 'surviving-player' } }
  let traversals = 0
  context.mock.method(history, 'go', () => { traversals++ })
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'docked', presentationRevision: 2 }))
  const latest = { ...snapshot(), presentationRevision: 3 }
  await act(async () => changed(latest))
  assert.equal(traversals, 0)
  await act(async () => resolve({ snapshot: latest, revision: playbackRevision }))
  assert.equal(traversals, 0, 'an up-to-date initial snapshot cannot replay an obsolete dock and traverse history')
  assert.equal((history.state as { avOverlay: { token: string } }).avOverlay.token, 'surviving-player')
  assert.deepEqual(controls, [])
})
for (const stopped of [false, true]) test(`initial observation orders replacement/null state across sessions (stopped: ${stopped})`, async context => {
  let resolve!: (value: PlaybackObservation) => void
  let emit!: (value: PlaybackSnapshot | null, revision: number) => void
  context.mock.method(fake.playback, 'observation', () => new Promise<PlaybackObservation>(done => { resolve = done }))
  context.mock.method(fake.playback, 'onChanged', (listener: typeof emit) => { emit = listener; return () => {} })
  history.state = { avOverlay: { kind: 'playback-expanded', token: 'surviving-player' } }
  let traversals = 0
  const originalGo = history.go.bind(history)
  context.mock.method(history, 'go', () => { traversals++; originalGo() })
  await mount()
  await act(async () => emit(snapshot('old'), 1))
  await act(async () => emit(null, 2))
  await act(async () => resolve({ snapshot: stopped ? null : snapshot('replacement'), revision: 3 }))
  await act(async () => emit(snapshot('old'), 1))
  assert.equal(traversals, 0, 'obsolete events and initial state cannot traverse on mount')
  await act(async () => history.go())
  assert.deepEqual(controls, stopped ? [] : [{ id: 'replacement', command: { kind: 'presentation', value: 'docked' } }])
})
test('a state published after the captured RPC baseline is retained even with the same presentation revision', async context => {
  let resolve!: (value: PlaybackObservation) => void
  let emit!: (value: PlaybackSnapshot | null, revision: number) => void
  context.mock.method(fake.playback, 'observation', () => new Promise<PlaybackObservation>(done => { resolve = done }))
  context.mock.method(fake.playback, 'onChanged', (listener: typeof emit) => { emit = listener; return () => {} })
  history.state = { avOverlay: { kind: 'playback-expanded', token: 'surviving-player' } }
  await mount()
  await act(async () => emit({ ...snapshot(), phase: 'error', error: 'synthetic decoder stopped' }, 2))
  await act(async () => resolve({ snapshot: snapshot(), revision: 1 }))
  await act(async () => history.go())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'stop' } }])
})
test('a surviving playing event before the initial snapshot cannot invent a viewing entry', async context => {
  let resolve!: (value: PlaybackSnapshot | null) => void
  context.mock.method(fake.playback, 'snapshot', () => new Promise<PlaybackSnapshot | null>(done => { resolve = done }))
  await mount()
  await act(async () => changed({ ...snapshot(), position: 10 }))
  assert.equal(history.state, null)
  await act(async () => resolve(snapshot()))
  assert.equal(history.state, null, 'the initial snapshot identifies the early notification as an existing session')
  assert.deepEqual(controls, [])
})
test('an early new session after an empty initial snapshot still creates one viewing entry', async context => {
  let resolve!: (value: PlaybackSnapshot | null) => void
  context.mock.method(fake.playback, 'snapshot', () => new Promise<PlaybackSnapshot | null>(done => { resolve = done }))
  await mount()
  await act(async () => changed(snapshot('new-session')))
  assert.equal(history.state, null, 'notifications wait for their initial baseline before changing history')
  await act(async () => resolve(null))
  assert.equal((history.state as unknown as { avOverlay: { kind: string } }).avOverlay.kind, 'playback-expanded')
  await act(async () => history.go())
  assert.deepEqual(controls, [{ id: 'new-session', command: { kind: 'presentation', value: 'docked' } }])
})
test('after a failed initial snapshot the first notification establishes a baseline without taking image ownership', async context => {
  context.mock.method(fake.playback, 'snapshot', async () => { throw new Error('Initial snapshot unavailable') })
  const removeImage = interactionLayers.register({ id: 'existing-image', modal: true, root: () => null })
  try {
    await mount()
    await act(async () => changed(snapshot()))
    await act(async () => changed({ ...snapshot(), position: 10 }))
    assert.equal(history.state, null)
    assert.equal(interactionLayers.isTop('existing-image'), true)
    await act(async () => changed(snapshot('new-session')))
    assert.equal((history.state as unknown as { avOverlay: { kind: string } }).avOverlay.kind, 'playback-expanded')
    assert.equal(interactionLayers.isTop('existing-image'), false, 'a later explicit new session still opens normally')
  } finally { removeImage() }
})
for (const replacement of [false, true]) test(`initial RPC failure preserves pending explicit viewing transitions (new session: ${replacement})`, async context => {
  let reject!: (reason: Error) => void
  context.mock.method(fake.playback, 'snapshot', () => new Promise<PlaybackSnapshot | null>((_resolve, fail) => { reject = fail }))
  await mount()
  await act(async () => changed(snapshot()))
  if (!replacement) await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  const latest = snapshot(replacement ? 'second' : 'first')
  await act(async () => changed(latest))
  assert.equal(history.state, null, 'pending initialization must not write viewing history')
  await act(async () => reject(new Error('Initial snapshot unavailable')))
  await act(async () => changed({ ...latest, position: 12 }))
  assert.equal((history.state as unknown as { avOverlay?: { kind: string } })?.avOverlay?.kind, 'playback-expanded')
  await act(async () => history.go())
  assert.deepEqual(controls, [{ id: latest.sessionId, command: { kind: 'presentation', value: 'docked' } }])
})

test('remounting the playback panel releases the old history callback and docks the current session', async context => {
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  const marker = history.state
  context.mock.method(fake.playback, 'snapshot', async () => snapshot('replacement'))
  const Panel = (await import('./PlaybackPanel')).default
  await act(async () => renderer!.update(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><LocationProbe /><OverlayHistoryProvider><Panel key="replacement" /></OverlayHistoryProvider></MemoryRouter>
  </QueryClientProvider>))
  assert.equal(history.state, marker, 'lifecycle cleanup must not navigate or create a new viewing entry')
  await act(async () => history.go())
  assert.deepEqual(controls, [{ id: 'replacement', command: { kind: 'presentation', value: 'docked' } }])
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`Escape retains layered dismissal in ${presentation} playback`, async () => {
  await mount()
  const current = { ...snapshot(), presentation }
  await act(async () => changed(current))
  await options()
  const escape = () => window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: false }))
  await act(async () => { escape() })
  assert.equal(button('播放设置').props['aria-expanded'], false)
  assert.deepEqual(controls, [], 'first Escape only closes settings')
  if (presentation === 'fullscreen') {
    await act(async () => { escape() })
    assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'expanded' } }])
    await act(async () => changed({ ...current, presentation: 'expanded' }))
    controls.length = 0
  }
  await act(async () => { escape() })
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }])
  assert.deepEqual(opened, [])
  assert.deepEqual(external, [])
})

for (const eventFirst of [true, false]) test(`subtitle settings wait for asynchronous history traversal (event first: ${eventFirst})`, async context => {
  const stack: unknown[] = [null]
  let index = 0
  const traversals: number[] = []
  context.mock.method(history, 'pushState', (state: unknown) => {
    stack.splice(++index); stack.push(state); history.state = state
  })
  context.mock.method(history, 'go', (delta: number) => { traversals.push(delta) })
  let acknowledge!: () => void
  sendControl = () => new Promise<void>(resolve => { acknowledge = resolve })
  await mount(undefined, '/libraries/1/video/2')
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  await options()
  await act(async () => button('字幕模型设置').props.onClick())
  if (eventFirst) await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => acknowledge())
  assert.equal(currentLocation, '/libraries/1/video/2', 'navigation must not race history.go')
  if (!eventFirst) await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  while (traversals.length) {
    await act(async () => {
      index += traversals.shift()!
      history.state = stack[index]
      window.dispatchEvent(Object.assign(new Event('popstate'), { state: history.state }))
    })
  }
  assert.equal(currentLocation, '/settings/models/usage#ai-subtitles')
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }])
})

test('expanded and docked modes use the same video title and the docked link preserves playback', async () => {
  const label = `TEST-002 ${'一个较长的影片标题'.repeat(12)}`
  getDetail = async () => ({ ...detail(), code: 'TEST-002', title: '一个较长的影片标题'.repeat(12) })
  await mount(undefined, '/libraries/9')
  assert.ok(renderer!.root.findAllByType('span').some(node => node.props.title === label && renderedText(node) === label))
  await act(async () => changed({ ...snapshot(), presentation: 'docked', title: '影片播放' }))
  const link = renderer!.root.findByType('a')
  assert.equal(renderedText(link), label)
  assert.equal(link.props.title, label)
  assert.equal(link.props.draggable, false)
  assert.equal(link.props.href, '/libraries/1/video/2')
  await act(async () => link.props.onClick({ button: 0, defaultPrevented: false, preventDefault() {} }))
  assert.equal(currentLocation, '/libraries/1/video/2')
  assert.deepEqual(controls, [], 'opening detail keeps the docked playback session unchanged')
})

test('late docked metadata cannot overwrite the replacement video title', async () => {
  let finish!: (value: ScopedVideoDetail) => void
  getDetail = () => new Promise(resolve => { finish = resolve })
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  const first = finish
  await act(async () => changed({ ...snapshot('second'), target: { ...target, videoId: 8 }, presentation: 'docked', title: 'New video' }))
  await act(async () => first({ ...detail(), code: 'OLD-002', title: 'Old video' }))
  assert.equal(renderedText(renderer!.root.findByType('a')), 'New video')
})

test('subtitle model navigation survives settings unmount before docking acknowledgement', async () => {
  let acknowledge!: () => void
  sendControl = () => new Promise(resolve => { acknowledge = resolve })
  await mount(); await options()
  await act(async () => button('字幕模型设置').props.onClick())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }])
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  assert.equal(renderer!.root.findAllByType('button').some(node => node.props['aria-label'] === '字幕模型设置'), false)
  await act(async () => acknowledge())
  assert.equal(currentLocation, '/settings/models/usage#ai-subtitles')
})

test('a stale docking acknowledgement cannot navigate after playback session replacement', async () => {
  let acknowledge!: () => void
  sendControl = () => new Promise(resolve => { acknowledge = resolve })
  await mount(); await options()
  await act(async () => button('字幕模型设置').props.onClick())
  await act(async () => changed({ ...snapshot('second'), presentation: 'docked' }))
  await act(async () => acknowledge())
  assert.equal(currentLocation, '/')
})

test('a rejected viewing traversal stays on detail and the next activation can navigate', async context => {
  await mount(undefined, '/libraries/1/video/2')
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  const rejected = context.mock.method(history, 'go', () => { throw new Error('history unavailable') })
  await options()
  await act(async () => button('字幕模型设置').props.onClick())
  assert.equal(currentLocation, '/libraries/1/video/2')
  rejected.mock.restore()
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  await options()
  assert.equal(button('字幕模型设置').props.disabled, false)
  await act(async () => button('字幕模型设置').props.onClick())
  assert.equal(currentLocation, '/settings/models/usage#ai-subtitles')
})

test('AI subtitle command results cannot overwrite newer subtitle events', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  let finish!: (value: AiSubtitleSnapshot) => void
  aiCommand = () => new Promise(resolve => { finish = resolve })
  await mount(); await options()
  const display = () => renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === 'AI 字幕显示')!
  await act(async () => display().props.onChange({ target: { value: 'japanese' } }))
  await act(async () => aiChanged({ ...aiState, display: 'chinese' }))
  await act(async () => finish({ ...aiState, display: 'japanese' }))
  assert.equal(display().props.value, 'chinese')
  assert.equal(display().props.disabled, false)
})

test('subtitle delay controls respect the selected track and clamp half-second steps at both limits', async () => {
  await mount()
  await options()
  const earlier = () => button('提前 0.5 秒')
  const later = () => button('延后 0.5 秒')
  assert.equal(earlier().props.disabled, true)
  assert.equal(later().props.disabled, true)
  const withTrack = (subtitleDelay: number | null): PlaybackSnapshot => ({
    ...snapshot(), subtitleDelay,
    tracks: [{ id: 3, type: 'sub', title: 'Plain', codec: 'subrip', selected: true, language: null, channelCountHint: null }]
  })
  await act(async () => changed(withTrack(-59.9)))
  await act(async () => earlier().props.onClick())
  assert.deepEqual(controls.at(-1)?.command, { kind: 'subtitle-delay', seconds: -60 })
  await act(async () => changed(withTrack(-60)))
  assert.equal(earlier().props.disabled, true)
  assert.equal(later().props.disabled, false)
  await act(async () => changed(withTrack(59.9)))
  await act(async () => later().props.onClick())
  assert.deepEqual(controls.at(-1)?.command, { kind: 'subtitle-delay', seconds: 60 })
  await act(async () => changed(withTrack(60)))
  assert.equal(later().props.disabled, true)
  assert.equal(earlier().props.disabled, false)
  await act(async () => changed(withTrack(null)))
  assert.equal(button('重置延迟').props.disabled, true)
  assert.equal(earlier().props.disabled, true)
  assert.equal(later().props.disabled, true)
})

test('subtitle settings ignore late events from a replaced playback session', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true, sessionId: 'first', enabled: true, phase: 'ready' }
  const AiSettings = (await import('./AiSubtitleSettings')).default
  const component = (id: string) => <MemoryRouter><OverlayHistoryProvider><AiSettings playback={snapshot(id)} onOpenModels={async () => {}} /></OverlayHistoryProvider></MemoryRouter>
  await act(async () => { renderer = TestRenderer.create(component('first')) })
  await act(async () => renderer!.update(component('second')))
  await act(async () => aiChanged({ ...aiState, sessionId: 'second', phase: 'preparing', error: null }))
  assert.equal(sidebarSwitch().props.title, '停止 AI 字幕')
  assert.equal(sidebarSwitch().props.disabled, false)
  assert.equal(button('清除本片缓存').props.disabled, true)
  await act(async () => aiChanged({ ...aiState, error: 'old session display error' }))
  assert.equal(sidebarSwitch().props.disabled, false)
  assert.equal(renderer!.root.findAll(node => node.props.role === 'alert').some(node => renderedText(node).includes('old session')), false)
})

test('a replacement playback session releases AI subtitle busy state and rejects the previous result', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  let finish!: (value: AiSubtitleSnapshot) => void
  aiCommand = () => new Promise(resolve => { finish = resolve })
  const AiSettings = (await import('./AiSubtitleSettings')).default
  const component = (id: string) => <MemoryRouter><OverlayHistoryProvider><AiSettings playback={snapshot(id)} onOpenModels={async () => {}} /></OverlayHistoryProvider></MemoryRouter>
  await act(async () => { renderer = TestRenderer.create(component('first')) })
  await act(async () => sidebarSwitch().props.onChange())
  assert.equal(sidebarSwitch().props.checked, true)
  assert.equal(sidebarSwitch().props.title, '关闭 AI 字幕显示')
  assert.equal(sidebarSwitch().props.disabled, false, 'a pending start remains cancellable')
  await act(async () => renderer!.update(component('second')))
  assert.equal(sidebarSwitch().props.disabled, false)
  await act(async () => finish({ ...aiState, display: 'japanese', enabled: true, sessionId: 'first' }))
  assert.equal(sidebarSwitch().props.disabled, false)
  const SelectControl = (await import('../components/SelectControl')).default
  assert.equal(renderer!.root.findAllByType(SelectControl).find(node => node.props['aria-label'] === 'AI 字幕显示')!.props.value, 'bilingual')
})

test('options offer only files belonging to the playing video and open an explicitly selected source without session overrides', async () => {
  await mount(); await options()
  assert.deepEqual(queried, Array(2).fill([{ kind: 'library', libraryId: 1 }, 2]))
  assert.deepEqual(React.Children.toArray(source().props.children).map(child => (child as React.ReactElement).props.value), [3, 4])
  await act(async () => source().props.onChange({ target: { value: '3' } }))
  await act(async () => source().props.onChange({ target: { value: '6' } }))
  assert.equal(opened.length, 0)
  await act(async () => source().props.onChange({ target: { value: '4' } }))
  assert.deepEqual(opened, [{ ...target, resourceId: 4 }])
})

test('direct video links are selectable without a subtitle directory and web pages stay external', async () => {
  const video = detail()
  getDetail = async () => ({ ...video, resources: [...video.resources, {
    ...video.resources[0], id: 8, kind: 'direct', display_name: '测试片源'
  }] })
  await mount()
  await options()
  assert.deepEqual(React.Children.toArray(source().props.children).map(child => (child as React.ReactElement).props.value), [3, 4, 8])
  await act(async () => source().props.onChange({ target: { value: '8' } }))
  assert.deepEqual(opened, [{ ...target, resourceId: 8 }])
  await act(async () => changed({ ...snapshot(), target: { ...target, resourceId: 8 }, source: 'direct' }))
  assert.match(renderedText(renderer!.root), /视频直链/)
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '刷新同目录字幕' }).length, 0)
  assert.doesNotMatch(renderedText(renderer!.root), /字幕管理|在线字幕/)
  assert.ok(button('选择本机外挂字幕'))
})

test('offers STRM alongside local files and supports session AI subtitles on seekable streams', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  const commands: Array<{ id?: string; action?: string }> = []
  aiCommand = async (id, command) => {
    commands.push({ id, action: command?.action })
    return { ...aiState, sessionId: 'first', enabled: true, phase: 'ready', recognizedSeconds: 30 }
  }
  getDetail = async () => {
    const video = detail()
    return { ...video, resources: [...video.resources, {
      ...video.resources[0], id: 8, kind: 'web', strm_source_path: '/library/movie.strm', display_name: 'STRM'
    }] }
  }
  await mount()
  const stream = { ...snapshot(), source: 'strm' as const }
  await act(async () => changed({ ...stream, seekable: false, duration: null }))
  await options()
  assert.deepEqual(React.Children.toArray(source().props.children).map(child => (child as React.ReactElement).props.value), [3, 4, 8])
  assert.match(renderedText(renderer!.root), /STRM 视频流/)
  assert.equal(aiSwitch().props.disabled, true)
  assert.equal(sidebarSwitch().props.disabled, true)
  await act(async () => changed(stream))
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, true)
  assert.equal(button('导出已生成字幕').props.disabled, false)
  await act(async () => button('导出已生成字幕').props.onClick())
  assert.deepEqual(commands, [{ id: 'first', action: 'start' }, { id: 'first', action: 'export' }])
  assert.ok(button('字幕管理'))
  assert.ok(button('在线字幕'))
  assert.ok(button('刷新同目录字幕'))
  await act(async () => source().props.onChange({ target: { value: '8' } }))
  assert.deepEqual(opened, [{ ...target, resourceId: 8 }])
})

test('network previews survive buffering, seeking and fullscreen, but not opt-out or docking', async t => {
  const slider = Object.assign(new EventTarget(), {
    max: '120', parentElement: { getBoundingClientRect: () => ({ left: 0 }) },
    getBoundingClientRect: () => ({ left: 0, width: 132 })
  })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: () => ({ getPropertyValue: () => '12px' }) })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous)
    else Reflect.deleteProperty(globalThis, 'getComputedStyle')
  })
  const reads: Array<number | null> = []
  t.mock.method(fake.playback, 'seekPreview', async (_id: string, seconds: number | null) => {
    reads.push(seconds)
    return 'data:image/jpeg;base64,anBn'
  })
  await mount({ createNodeMock: element => element.props['aria-label'] === '播放进度' ? slider : null })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const state = { ...snapshot(), networkSeekPreview: true }
  const hover = async () => {
    await act(async () => {
      slider.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: 66 }))
      t.mock.timers.tick(600)
    })
  }
  const image = () => renderer!.root.findAllByProps({ 'data-seek-preview': '' })[0]?.findAllByType('img').length ?? 0
  await act(async () => changed(state))
  await hover()
  assert.deepEqual(reads, [60])
  assert.equal(image(), 1)
  for (const transient of [{ phase: 'buffering' as const }, { seeking: true }, { presentation: 'fullscreen' as const }]) {
    await act(async () => changed({ ...state, ...transient }))
    await act(async () => changed(state))
    await hover()
    assert.equal(image(), 1)
  }
  assert.deepEqual(reads, [60])
  for (const disabled of [{ networkSeekPreview: false }, { presentation: 'docked' as const }]) {
    await act(async () => changed({ ...state, ...disabled }))
    await hover()
    assert.equal(image(), 0)
    await act(async () => changed(state))
    await hover()
  }
  assert.deepEqual(reads, [60, 60, 60])
})

test('progress arrows after a pointer seek accumulate pending targets and never change pause intent', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  for (const paused of [false, true]) {
    const current = { ...snapshot(), position: 10, paused, phase: paused ? 'paused' as const : 'playing' as const }
    await act(async () => changed(current))
    controls.length = 0
    await act(async () => slider().props.onChange({ target: { value: '60' } }))
    await act(async () => slider().props.onPointerUp())
    const firstRight = seekKey('ArrowRight')
    await act(async () => slider().props.onKeyDown(firstRight))
    assert.equal(firstRight.defaultPrevented, true, 'avoid the browser default 0.1-second increment')
    assert.equal(firstRight.propagationStopped, true, 'one keypress must not also reach the player shortcut')
    assert.equal(slider().props.value, 65, 'start from the clicked target while its old clock remains pending')
    await act(async () => changed({ ...current, seeking: true, position: 12 }))
    assert.equal(slider().props.value, 65)
    await act(async () => slider().props.onKeyDown(seekKey('ArrowRight')))
    assert.equal(slider().props.value, 70)
    await act(async () => changed({ ...current, position: 65 }))
    assert.equal(slider().props.value, 70, 'the preceding keyboard seek acknowledgement cannot overwrite the latest preview')
    await act(async () => slider().props.onKeyDown(seekKey('ArrowLeft', { shiftKey: true })))
    assert.equal(slider().props.value, 40)
    await act(async () => { slider().props.onKeyUp(); slider().props.onBlur() })
    assert.deepEqual(controls, [60, 65, 70, 40].map(seconds => ({ id: 'first', command: { kind: 'seek', seconds } })),
      `keydown must commit once without pause or duplicate release commands while paused=${paused}`)
    await act(async () => changed({ ...current, position: 70 }))
    assert.equal(slider().props.value, 40)
    await act(async () => changed({ ...current, position: 40 }))
    await act(async () => changed({ ...current, position: 41 }))
    assert.equal(slider().props.value, 41, 'after the final acknowledgement the thumb follows the native clock again')
  }
})

test('progress keyboard focus reveals fullscreen controls and cancels their auto-hide timer', async context => {
  let nextTimer = 1
  const hideTimers = new Map<number, () => void>()
  context.mock.method(window, 'setTimeout', (callback: () => void, milliseconds: number) => {
    const id = nextTimer++
    if (milliseconds === 3000) hideTimers.set(id, callback)
    return id
  })
  context.mock.method(window, 'clearTimeout', (id: number) => { hideTimers.delete(id) })
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'fullscreen' }))
  const panel = () => renderer!.root.find(node => node.props['data-playback-session'] === 'first')
  const slider = renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  assert.equal(panel().props['data-controls-visible'], false)
  assert.equal(hideTimers.size, 1)
  await act(async () => slider.props.onKeyDown(seekKey('ArrowRight')))
  assert.equal(panel().props['data-controls-visible'], true)
  assert.equal(hideTimers.size, 0, 'focused keyboard adjustment must cancel auto-hide, rather than merely restart it')
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'seek', seconds: 6 } }])
})

test('progress keyboard seeks clamp both bounds and start from an uncommitted pointer draft', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  await act(async () => changed({ ...snapshot(), position: 60 }))
  await act(async () => slider().props.onChange({ target: { value: '3' } }))
  await act(async () => slider().props.onKeyDown(seekKey('ArrowLeft')))
  assert.equal(slider().props.value, 0)
  await act(async () => { slider().props.onPointerUp(); slider().props.onKeyUp(); slider().props.onBlur() })
  await act(async () => changed({ ...snapshot(), position: 0 }))
  await act(async () => changed({ ...snapshot(), position: 119 }))
  await act(async () => slider().props.onKeyDown(seekKey('ArrowRight', { shiftKey: true })))
  assert.equal(slider().props.value, 120)
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'seek', seconds: 0 } }, { id: 'first', command: { kind: 'seek', seconds: 120 } }])
})

test('keyboard seeks on the progress slider pass the full step to the session when crossing a disc boundary', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  await act(async () => changed({ ...snapshot(), position: 118, autoAdvance: true }))
  await act(async () => slider().props.onKeyDown(seekKey('ArrowRight')))
  await act(async () => changed({ ...snapshot('second'), target: { ...target, resourceId: 4 }, position: 3, autoAdvance: true }))
  await act(async () => slider().props.onKeyDown(seekKey('ArrowLeft', { shiftKey: true })))
  await act(async () => { slider().props.onKeyUp(); slider().props.onBlur() })
  assert.deepEqual(controls, [
    { id: 'first', command: { kind: 'seek', seconds: 5, relative: true } },
    { id: 'second', command: { kind: 'seek', seconds: -30, relative: true } }
  ])
})

test('progress keyboard handling leaves modified input, disabled seeking, child layers and volume alone', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
    const event = seekKey('ArrowRight', modifiers)
    await act(async () => slider().props.onKeyDown(event))
    assert.equal(event.defaultPrevented, false)
    assert.equal(event.propagationStopped, false)
  }
  for (const value of [{ ...snapshot(), seekable: false }, { ...snapshot(), phase: 'opening' as const },
    { ...snapshot(), resumePosition: 30 }, { ...snapshot(), duration: null }]) {
    await act(async () => changed(value))
    assert.equal(slider().props.disabled, true)
    const event = seekKey('ArrowRight')
    await act(async () => slider().props.onKeyDown(event))
    assert.equal(event.defaultPrevented, false)
  }
  await act(async () => changed(snapshot()))
  const removeChild = interactionLayers.register({ id: 'seek-test-child', root: () => null })
  try {
    const event = seekKey('ArrowRight')
    await act(async () => slider().props.onKeyDown(event))
    assert.equal(event.defaultPrevented, false)
  } finally { removeChild() }
  assert.deepEqual(controls, [], 'ignored input must not send seek or pause commands')
  const volume = renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '音量')!
  assert.equal(volume.props.onKeyDown, undefined, 'the volume range retains its own browser keyboard behavior')
  await act(async () => volume.props.onChange({ target: { value: '51' } }))
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'volume', value: 51 } }])
})

test('released seek thumb ignores stale clocks until native seek acknowledgement, then follows playback', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  await act(async () => slider().props.onChange({ target: { value: '60' } }))
  await act(async () => { slider().props.onPointerUp(); slider().props.onBlur() })
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'seek', seconds: 60 } }])
  assert.equal(slider().props.value, 60, 'accepting the command cannot reset the thumb')
  await act(async () => changed({ ...snapshot(), position: 2 }))
  assert.equal(slider().props.value, 60, 'the old native clock may arrive after pointer-up')
  await act(async () => changed({ ...snapshot(), seeking: true, position: 3 }))
  assert.equal(slider().props.value, 60)
  await act(async () => changed({ ...snapshot(), seeking: true, position: 60 }))
  assert.equal(slider().props.value, 60)
  await act(async () => changed({ ...snapshot(), seeking: false, position: 60.25 }))
  assert.equal(slider().props.value, 60.25)
  await act(async () => changed({ ...snapshot(), position: 61 }))
  assert.equal(slider().props.value, 61)
})

test('replacement seeks, drag cancellation and session replacement release only their own preview', async () => {
  await mount()
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
  await act(async () => slider().props.onChange({ target: { value: '60' } }))
  await act(async () => slider().props.onKeyUp())
  await act(async () => slider().props.onChange({ target: { value: '90' } }))
  await act(async () => changed({ ...snapshot(), position: 60 }))
  assert.equal(slider().props.value, 90, 'acknowledging the previous seek cannot overwrite a new drag')
  await act(async () => slider().props.onPointerUp())
  await act(async () => changed({ ...snapshot(), position: 61 }))
  assert.equal(slider().props.value, 90)
  await act(async () => changed({ ...snapshot(), position: 90.1 }))
  assert.equal(slider().props.value, 90.1)
  await act(async () => slider().props.onChange({ target: { value: '40' } }))
  await act(async () => slider().props.onPointerCancel())
  assert.equal(slider().props.value, 90.1)
  await act(async () => slider().props.onChange({ target: { value: '80' } }))
  await act(async () => slider().props.onPointerUp())
  await act(async () => changed(snapshot('replacement')))
  assert.equal(slider().props.value, 1)
})

test('a single playback source is readable without an inactive picker or a switching hint', async () => {
  getDetail = async () => detail([3])
  await mount()
  await options()
  const group = renderer!.root.findByProps({ 'aria-label': '播放来源' })
  assert.match(renderedText(group), /File 3/)
  assert.doesNotMatch(renderedText(group), /切换/)
  assert.equal(group.findAllByType(Select).length, 0)
  assert.ok(button('使用外部播放器打开'))
  assert.equal(renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '音轨')!.props.disabled, true)
})

test('playback information separates the active decoder from display mode and fallback diagnostics', async () => {
  await mount()
  await options()
  await act(async () => button('信息').props.onClick())
  const info = (): string => renderedText(renderer!.root.findByProps({ 'aria-label': '解码与输出' }))
  const current = snapshot()
  assert.match(info(), /视频解码未知/)
  const diagnostics = { decoding: 'software', decoderFallback: true, displayProbe: 'passed', fallbackReason: null } as const
  await act(async () => changed({ ...current, info: {
    ...current.info, playbackMode: 'gpu', hardwareDecoder: 'no', playbackDiagnostics: diagnostics
  } }))
  assert.match(info(), /播放模式GPU视频解码软件解码已从硬解切换/)
  assert.match(info(), /画面通道检查通过/)
  assert.doesNotMatch(info(), /CPU 兼容|自动回退|回退原因/)
  await act(async () => changed({ ...current, info: {
    ...current.info, playbackMode: 'cpu', playbackFallback: true, hardwareDecoder: 'no',
    playbackDiagnostics: { ...diagnostics, displayProbe: 'not-applicable', fallbackReason: 'GPU_PROCESS_EXITED' }
  } }))
  assert.match(info(), /CPU 兼容自动回退/)
  assert.match(info(), /回退原因GPU 进程退出/)
  assert.doesNotMatch(info(), /画面通道/)
})

test('source selection synchronously excludes duplicate opens while its request is pending', async () => {
  let finish!: (value: { ok: boolean }) => void
  open = () => new Promise(resolve => { finish = resolve })
  await mount(); await options()
  const select = source().props.onChange
  await act(async () => { select({ target: { value: '4' } }); select({ target: { value: '4' } }) })
  assert.equal(opened.length, 1)
  assert.equal(source().props.disabled, true)
  await act(async () => finish({ ok: true }))
})

test('external open is available during normal playback and stops that session only after a successful open', async () => {
  let finish!: (value: { ok: boolean }) => void
  openExternal = () => new Promise(resolve => { finish = resolve })
  await mount(); await options()
  const click = button('使用外部播放器打开').props.onClick
  await act(async () => { click(); click() })
  assert.deepEqual(external, [[1, 3, 2, 'external']])
  assert.equal(controls.length, 0)
  await act(async () => finish({ ok: true }))
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'stop' } }])
})

test('an old external request cannot stop a replacement playback session', async () => {
  let finish!: (value: { ok: boolean }) => void
  openExternal = () => new Promise(resolve => { finish = resolve })
  await mount(); await options()
  await act(async () => button('使用外部播放器打开').props.onClick())
  await act(async () => changed(snapshot('replacement')))
  await act(async () => finish({ ok: true }))
  assert.equal(controls.length, 0)
})

test('external open failure leaves the built-in playback running', async () => {
  openExternal = async () => ({ ok: false })
  await mount(); await options()
  await act(async () => button('使用外部播放器打开').props.onClick())
  assert.equal(external.length, 1)
  assert.equal(controls.length, 0)
})

test('source selection has no recording override, including when the current resource was removed', async () => {
  getDetail = async () => detail([4])
  await mount()
  await act(async () => changed({ ...snapshot(), recordingProgress: true }))
  await options()
  assert.equal(source().props.disabled, false)
  await act(async () => source().props.onChange({ target: { value: '4' } }))
  assert.deepEqual(opened, [{ ...target, resourceId: 4 }])
})

test('late source queries are discarded after session replacement', async () => {
  let finish!: (value: ScopedVideoDetail) => void
  getDetail = () => new Promise(resolve => { finish = resolve })
  await mount(); await options()
  assert.equal(source().props.disabled, true)
  const finishOldSession = finish
  await act(async () => changed(snapshot('replacement')))
  await act(async () => finishOldSession(detail([3, 99])))
  getDetail = async () => detail([3, 8])
  await options()
  assert.deepEqual(React.Children.toArray(source().props.children).map(child => (child as React.ReactElement).props.value), [3, 8])
})

test('source query failure keeps the current playback and can be retried by reopening options', async () => {
  getDetail = async () => { throw Error('Private server details') }
  await mount(); await options()
  assert.equal(source().props.disabled, true)
  assert.equal(JSON.stringify(renderer!.toJSON()).includes('Private server details'), false)
  assert.equal(controls.length, 0)
  const requests = queried.length
  await options()
  assert.equal(queried.length, requests, 'closing options does not query the catalog again')
  getDetail = async () => detail()
  await options()
  assert.equal(source().props.disabled, false)
})

test('Canvas keeps playing behind HTML toasts without resending native geometry', async context => {
  let poll = (): void => {}
  context.mock.method(window, 'setInterval', (callback: () => void) => { poll = callback; return 1 })
  context.mock.method(window, 'clearInterval', () => {})
  const video = { x: 10, y: 20, width: 100, height: 80, left: 10, top: 20, right: 110, bottom: 100 }
  let surfaceBounds = { left: 200, top: 20, right: 300, bottom: 60 }
  let surfaceVisible = true
  const surface = { getBoundingClientRect: () => surfaceBounds, checkVisibility: () => surfaceVisible }
  let surfaces: typeof surface[] = []
  context.mock.method(document, 'querySelectorAll', (selector: string) => {
    assert.equal(selector, '[data-playback-overlay-surface]')
    return surfaces
  })
  await mount({ createNodeMock: element => element.type === 'button' && String(element.props['aria-label']).startsWith('视频画面')
    ? { getBoundingClientRect: () => video, closest: () => null } : null })
  assert.deepEqual(viewports.map(value => value.visible), [true])
  surfaces = [surface]
  await act(async () => poll())
  assert.equal(viewports.length, 1, 'a disjoint toast does not hide video or resend unchanged geometry')
  surfaceBounds = { left: 109, top: 20, right: 200, bottom: 60 }
  await act(async () => { poll(); poll() })
  assert.deepEqual(viewports.map(value => value.visible), [true])
  surfaceVisible = false
  await act(async () => poll())
  assert.deepEqual(viewports.map(value => value.visible), [true])
  surfaceVisible = true
  await act(async () => poll())
  surfaces = []
  await act(async () => poll())
  assert.deepEqual(viewports.map(value => value.visible), [true])
  assert.ok(viewports.every(value => value.sessionId === 'first' && value.presentation === 'expanded'))
  assert.deepEqual(controls, [], 'visual occlusion neither pauses nor stops the decoder')
  assert.deepEqual(opened, [], 'restoring video does not reopen the source')
})

test('HTML dropdowns and nested modals preserve the Canvas surface', async context => {
  let poll = (): void => {}
  context.mock.method(window, 'setInterval', (callback: () => void) => { poll = callback; return 1 })
  context.mock.method(window, 'clearInterval', () => {})
  let playerLayer: InteractionLayer | undefined
  const register = interactionLayers.register.bind(interactionLayers)
  context.mock.method(interactionLayers, 'register', (layer: InteractionLayer) => {
    if (layer.modal && !layer.parentId) playerLayer = layer
    return register(layer)
  })
  const video = { x: 10, y: 20, width: 100, height: 80, left: 10, top: 20, right: 110, bottom: 100 }
  let menuBounds = { left: 200, top: 20, right: 300, bottom: 60 }
  const menu = { getBoundingClientRect: () => menuBounds, checkVisibility: () => true }
  let surfaces: typeof menu[] = []
  context.mock.method(document, 'querySelectorAll', () => surfaces)
  await mount({ createNodeMock: element => element.type === 'button' && String(element.props['aria-label']).startsWith('视频画面')
    ? { getBoundingClientRect: () => video, closest: () => null } : null })
  assert.ok(playerLayer)
  const removeSelect = register({ id: 'playback-dropdown', parentId: playerLayer.id, root: () => null })
  context.after(removeSelect)
  surfaces = [menu]
  await act(async () => poll())
  assert.equal(interactionLayers.isTop(playerLayer.id), false, 'dropdown owns Escape and keyboard input')
  assert.deepEqual(viewports.map(value => value.visible), [true], 'a dropdown in the option rail does not black out video')
  menuBounds = { left: 109, top: 20, right: 200, bottom: 60 }
  await act(async () => poll())
  assert.deepEqual(viewports.map(value => value.visible), [true])
  menuBounds = { left: 200, top: 20, right: 300, bottom: 60 }
  await act(async () => poll())
  const removeModal = register({ id: 'playback-confirmation', parentId: playerLayer.id, modal: true, root: () => null })
  context.after(removeModal)
  await act(async () => poll())
  removeModal()
  removeSelect()
  surfaces = []
  await act(async () => poll())
  assert.deepEqual(viewports.map(value => value.visible), [true])
  assert.deepEqual(controls, [], 'opening and closing menus does not pause or stop the decoder')
  assert.deepEqual(opened, [], 'the same playback source remains open')
})

test('Windows fullscreen uses the classic toolbar and the same three settings tabs', async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'fullscreen' }))
  assert.ok(button('退出全屏'))
  const quickSpeed = renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '快捷倍速')!
  assert.ok(quickSpeed)
  assert.equal(renderer!.root.findAllByType(Select).some(node => ['快捷音轨', '快捷字幕'].includes(node.props['aria-label'])), false)
  assert.ok(React.Children.toArray(quickSpeed.props.children).some(child => (child as React.ReactElement).props.value === 3))
  await options()
  assert.ok(source())
  const panels = () => renderer!.root.findAll(node => node.props.role === 'tabpanel')
  assert.equal(panels().filter(node => !node.props.hidden).length, 1)
  await act(async () => button('字幕').props.onClick())
  assert.equal(panels().find(node => String(node.props.id).endsWith('-subtitle'))!.props.hidden, false)
  await act(async () => button('信息').props.onClick())
  assert.equal(panels().find(node => String(node.props.id).endsWith('-info'))!.props.hidden, false)
  assert.deepEqual(controls, [], 'opening settings never replaces the native decoder or changes pause intent')
  await act(async () => button('关闭播放设置').props.onClick())
  assert.equal(button('播放设置').props['aria-expanded'], false)
})

test('fullscreen volume previews survive old snapshots and resume following confirmed volume', async () => {
  await mount()
  const current = { ...snapshot(), presentation: 'fullscreen' as const }
  await act(async () => changed(current))
  const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '音量')!
  await act(async () => slider().props.onChange({ target: { value: '75' } }))
  assert.equal(slider().props.value, 75)
  await act(async () => changed({ ...current, volume: 51 }))
  assert.equal(slider().props.value, 75)
  await act(async () => changed({ ...current, volume: 75 }))
  await act(async () => changed({ ...current, volume: 76 }))
  assert.equal(slider().props.value, 76)
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'volume', value: 75 } }])
})
test('a docked resume decision can always expand back to its resume controls', async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'docked', paused: true, phase: 'paused', resumePosition: 42 }))
  assert.equal(button('恢复展开').props.disabled, false)
  await act(async () => button('恢复展开').props.onClick())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'expanded' } }])
})

test('resume decisions offer continue and start only, without a per-session recording override', async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), paused: true, phase: 'paused', resumePosition: 42, recordingProgress: true }))
  const group = renderer!.root.findByProps({ 'aria-label': '选择续播方式' })
  assert.deepEqual(group.findAllByType('button').map(renderedText), ['继续 00:00:42', '从头播放'])
  await act(async () => button('从头播放').props.onClick())
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'resume', choice: 'start' } }])
  await act(async () => button('继续 00:00:42').props.onClick())
  assert.deepEqual(controls.at(-1), { id: 'first', command: { kind: 'resume', choice: 'continue' } })
  await options()
  await act(async () => button('信息').props.onClick())
  assert.doesNotMatch(renderedText(renderer!.root), /本次停止保存进度|本次不保存进度/)
})

test('fullscreen mouse hover reveals only its own edge, including while paused', async context => {
  setupNotes()
  let hide: (() => void) | undefined
  context.mock.method(window, 'setTimeout', (callback: () => void, ms: number) => { if (ms === 3000) hide = callback; return 1 })
  context.mock.method(window, 'clearTimeout', () => {})
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  await mount()
  const current = { ...snapshot(), presentation: 'fullscreen' as const }
  const panel = () => renderer!.root.find(node => node.props['data-playback-session'] === 'first')
  await act(async () => changed(current))
  assert.equal(panel().props['data-controls-visible'], false)
  assert.equal(panel().props['data-header-visible'], false)
  await act(async () => panel().props.onPointerMove({ clientY: 450 }))
  assert.equal(panel().props['data-controls-visible'], false, 'motion in the middle cannot summon chrome')
  await act(async () => panel().props.onPointerMove({ clientY: 8 }))
  assert.equal(panel().props['data-header-visible'], true)
  assert.equal(panel().props['data-controls-visible'], false)
  await act(async () => panel().props.onPointerMove({ clientY: 780 }))
  assert.equal(panel().props['data-controls-visible'], true)
  assert.equal(panel().props['data-header-visible'], false)
  await act(async () => panel().props.onPointerMove({ clientY: 400 }))
  assert.equal(panel().props['data-controls-visible'], false, 'HTML motion obeys the same regions')
  await act(async () => changed({ ...current, paused: true, phase: 'paused' }))
  assert.equal(panel().props['data-controls-visible'], false, 'pause does not bypass hover activation')
  await act(async () => changed({ ...current, paused: true, phase: 'paused' }))
  await act(async () => panel().props.onPointerMove({ clientY: 780 }))
  assert.equal(panel().props['data-controls-visible'], true)
  await act(async () => changed(current))
  await act(async () => { panel().props.onKeyDownCapture({ key: 'Tab' }); panel().props.onFocusCapture({ target: {} }) })
  await act(async () => hide!())
  assert.equal(panel().props['data-controls-visible'], true, 'keyboard focus keeps chrome reachable')
  await act(async () => { window.dispatchEvent(new Event('blur')); panel().props.onPointerMove({ clientY: 400 }) })
  await act(async () => hide!())
  assert.equal(panel().props['data-controls-visible'], false, 'window blur clears stale control focus')
  await act(async () => changed(current))
  await act(async () => panel().props.onPointerDownCapture())
  await act(async () => panel().props.onFocusCapture({ target: { closest: () => ({}) } }))
  assert.equal(panel().props['data-controls-visible'], true, 'an owned popup stays reachable')
  await act(async () => changed(current))
  await act(async () => panel().props.onPointerDownCapture())
  await options()
  assert.equal(panel().props['data-controls-visible'], true, 'settings keep their toolbar entry visible')
  assert.equal(panel().props['data-header-visible'], true, 'settings fill the reserved title bar region')
  await act(async () => button('关闭播放设置').props.onClick())
  assert.equal(panel().props['data-header-visible'], false, 'closing settings restores header hover activation')
  assert.equal(panel().props['data-controls-visible'], false, 'closing settings restores toolbar hover activation')
  await noteClick('书签面板')
  assert.equal(panel().props['data-controls-visible'], true)
  assert.equal(panel().props['data-header-visible'], true)
  await noteKey('Escape')
  assert.equal(button('书签面板').props['aria-expanded'], false)
  assert.equal(panel().props['data-controls-visible'], false)
  assert.equal(panel().props['data-header-visible'], false)
  assert.deepEqual(controls, [])
})

test('HTML popups preserve Canvas playback without native cutout commands', async context => {
  let poll = (): void => {}
  context.mock.method(window, 'setInterval', (callback: () => void) => { poll = callback; return 1 })
  context.mock.method(window, 'clearInterval', () => {})
  const video = { x: 10, y: 20, width: 100, height: 80, left: 10, top: 20, right: 110, bottom: 100 }
  const popup = { getBoundingClientRect: () => ({ left: 80, top: 70, right: 160, bottom: 140 }), checkVisibility: () => true }
  let surfaces: typeof popup[] = []
  context.mock.method(document, 'querySelectorAll', () => surfaces)
  await mount({ createNodeMock: element => element.type === 'button' && String(element.props['aria-label']).startsWith('视频画面')
    ? { getBoundingClientRect: () => video, closest: () => null } : null })
  await act(async () => changed({ ...snapshot() }))
  await act(async () => poll())
  surfaces = [popup]
  await act(async () => poll())
  assert.equal(viewports.at(-1)!.visible, true)
  surfaces = []
  await act(async () => poll())
  assert.deepEqual(controls, [])
})

function sidebarSwitch() { return renderer!.root.findByProps({ role: 'switch', 'aria-label': 'AI 日中字幕' }) }
function aiSwitch() { return renderer!.root.findByProps({ role: 'switch', 'aria-label': 'AI 字幕' }) }

test('the unconfigured toolbar switch opens a guide without enabling or starting subtitles; Escape only closes the guide', async () => {
  aiState = { ...aiSnapshot(), supported: true }
  let commands = 0
  aiCommand = async () => { commands++; return aiState }
  await mount()
  assert.equal(aiSwitch().props.checked, false)
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, false)
  assert.equal(commands, 0)
  assert.ok(button('前往配置'))
  assert.equal(renderer!.root.findAll(node => node.props.role === 'dialog' && node.props['data-playback-overlay-surface'] === true).length, 1)
  await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: false })) })
  assert.equal(aiSwitch().props['aria-expanded'], false)
  assert.deepEqual(controls, [])
})

for (const playbackSource of ['remote', 'strm'] as const) {
  test(`${playbackSource} toolbar and settings can show a saved AI subtitle without installed models`, async () => {
    aiState = { ...aiSnapshot(), savedSubtitle: { output: 'japanese', active: false } }
    const commands: string[] = []
    aiCommand = async (sessionId, command) => {
      commands.push(command!.action)
      const active = command!.action === 'start'
      return { ...aiState, sessionId: sessionId!, enabled: active, savedSubtitle: { output: 'japanese', active } }
    }
    await mount()
    await act(async () => changed({ ...snapshot(), source: playbackSource }))
    await act(async () => aiSwitch().props.onChange())
    assert.equal(aiSwitch().props.checked, true)
    assert.equal(aiSwitch().props['aria-expanded'], false)
    assert.equal(renderer!.root.findAllByProps({ 'aria-label': 'AI 字幕处理位置' }).length, 0)

    await options()
    assert.ok(renderer!.root.findAllByProps({ role: 'status' }).some(node => renderedText(node).includes('正在显示已保存的日语 AI 字幕')))
    await act(async () => sidebarSwitch().props.onChange())
    assert.equal(aiSwitch().props.checked, false)
    assert.deepEqual(commands, ['start', 'stop'])
  })
}

test('toolbar guide uses stable model navigation after docking unmounts the toolbar', async () => {
  aiState = { ...aiSnapshot(), supported: true }
  await mount(undefined, '/libraries/1/video/2')
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  await act(async () => aiSwitch().props.onChange())
  let finish!: () => void
  sendControl = () => new Promise(resolve => { finish = resolve })
  await act(async () => button('前往配置').props.onClick())
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => finish())
  assert.equal(currentLocation, '/settings/models/usage#ai-subtitles')
  assert.equal(aiState.enabled, false)
})

test('the toolbar and sidebar share start/stop state, and a late start acknowledgement cannot undo stop', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  const commands: string[] = []
  let startDone!: (value: AiSubtitleSnapshot) => void
  aiCommand = async (_id, command) => {
    commands.push(command!.action)
    if (command!.action === 'start') return new Promise(resolve => { startDone = resolve })
    return aiState
  }
  await mount(); await options()
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, true)
  assert.equal(aiSwitch().props.disabled, false)
  assert.equal(sidebarSwitch().props.disabled, false)
  await act(async () => sidebarSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, false)
  await act(async () => startDone({ ...aiState, sessionId: 'first', enabled: true, phase: 'preparing' }))
  assert.equal(aiSwitch().props.checked, false)
  assert.deepEqual(commands, ['start', 'stop'])
  await act(async () => aiChanged({ ...aiState, sessionId: 'first', enabled: true, phase: 'ready' }))
  assert.equal(aiSwitch().props.checked, true)
})

test('pausing the current task switches off both AI controls and the same switch starts it again', async () => {
  aiState = { ...aiSnapshot(), sessionId: 'first', supported: true, installed: true, enabled: true,
    phase: 'recognizing', taskId: 'current', taskStatus: 'running' }
  const commands: string[] = []
  aiCommand = async (_id, command) => {
    commands.push(command!.action)
    return { ...aiState, taskStatus: 'running' }
  }
  await mount(); await options()
  assert.equal(sidebarSwitch().props.checked, true)
  await act(async () => aiChanged({ ...aiState, enabled: false, phase: 'idle', taskId: undefined, taskStatus: undefined }))
  assert.equal(aiSwitch().props.checked, false)
  assert.equal(sidebarSwitch().props.checked, false)
  await act(async () => aiSwitch().props.onChange())
  assert.deepEqual(commands, ['start'])
  assert.equal(aiSwitch().props.checked, true)
  assert.equal(sidebarSwitch().props.checked, true)
})

test('the toolbar keeps AI on during a disc handoff without showing the previous timeline', async () => {
  aiState = { ...aiSnapshot(), sessionId: 'first', enabled: true, phase: 'ready', taskId: 'previous',
    recognizedUntil: 120, translatedUntil: 90, duration: 120 }
  await mount()
  await act(async () => changed({ ...snapshot('second'), phase: 'opening', previousDiscSessionId: 'first' }))
  assert.equal(aiSwitch().props.checked, true)
  const positions = renderer!.root.findByProps({ role: 'group', 'aria-label': 'AI 字幕处理位置' })
  assert.match(renderedText(positions), /识别至准备中翻译至准备中/)
  await act(async () => aiChanged({ ...aiState, enabled: false }))
  assert.equal(aiSwitch().props.checked, true)
  await act(async () => aiChanged({ ...aiSnapshot(), sessionId: 'second', enabled: true, phase: 'error', error: '当前盘没有已保存的字幕' }))
  await options()
  assert.equal(sidebarSwitch().props.disabled, false)
  assert.equal(button('重试未完成字幕').props.disabled, false)
  await act(async () => changed(snapshot('another-film')))
  assert.equal(aiSwitch().props.checked, false)
})

test('toolbar shows absolute recognition and translation endpoints, then contracts on stop', async () => {
  aiState = { ...aiSnapshot(), sessionId: 'first', supported: true, installed: true, enabled: true,
    phase: 'translating', recognizedSeconds: 30, translatedSeconds: 0, recognizedUntil: 1122, translatedUntil: 1116, duration: 4252 }
  aiCommand = async () => ({ ...aiState, enabled: false, sessionId: null })
  await mount()
  const positions = () => renderer!.root.findAll(node => node.props.role === 'group' && node.props['aria-label'] === 'AI 字幕处理位置')
  assert.match(renderedText(positions()[0]), /识别至00:18:42翻译至00:18:36/)
  await act(async () => aiChanged({ ...aiState, phase: 'ready', recognizedUntil: 4252, translatedUntil: 4252,
    recognizedSeconds: 4252, translatedSeconds: 4252 }))
  assert.equal(aiSwitch().props.checked, true, 'completion keeps subtitles enabled')
  assert.match(renderedText(positions()[0]), /识别至01:10:52翻译至01:10:52/)
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, false)
  assert.equal(positions().length, 0)
})

test('toolbar command failure stays off and exposes a recoverable guide', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  aiCommand = async () => { throw new Error('Synthetic start failure') }
  await mount()
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props.checked, false)
  assert.ok(renderer!.root.findAll(node => node.props.role === 'alert').some(node => renderedText(node).includes('Synthetic start failure')))
  assert.ok(button('前往配置'))
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`AI guide closes on session replacement in ${presentation}`, async () => {
  aiState = { ...aiSnapshot(), supported: true }
  await mount()
  await act(async () => changed({ ...snapshot(), presentation }))
  await act(async () => aiSwitch().props.onChange())
  assert.equal(aiSwitch().props['aria-expanded'], true)
  await act(async () => changed({ ...snapshot('second'), presentation }))
  assert.equal(aiSwitch().props['aria-expanded'], false)
  assert.equal(aiSwitch().props.checked, false)
})


test('a cancelled start rejection cannot reopen the toolbar error guide', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  let rejectStart!: (error: Error) => void
  aiCommand = async (_id, command) => command!.action === 'start'
    ? new Promise((_resolve, reject) => { rejectStart = reject }) : aiState
  await mount()
  await act(async () => aiSwitch().props.onChange())
  await act(async () => aiSwitch().props.onChange())
  await act(async () => rejectStart(new Error('cancelled old start')))
  assert.equal(aiSwitch().props.checked, false)
  assert.equal(aiSwitch().props['aria-expanded'], false)
  assert.equal(renderer!.root.findAll(node => node.props.role === 'alert').length, 0)
})

test('sidebar display failure does not open an unrelated toolbar guide', async () => {
  aiState = { ...aiSnapshot(), supported: true, installed: true }
  aiCommand = async () => { throw new Error('Synthetic display failure') }
  await mount(); await options()
  const display = renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === 'AI 字幕显示')!
  await act(async () => display.props.onChange({ target: { value: 'japanese' } }))
  assert.equal(aiSwitch().props['aria-expanded'], false)
  assert.ok(renderer!.root.findAll(node => node.props.role === 'alert').some(node => renderedText(node).includes('Synthetic display failure')))
})


test('playback settings always offer projection and show eye layout only when active', async () => {
  await mount()
  await act(async () => changed(snapshot()))
  await options()
  const setting = (label: string) => renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === label)
  assert.equal(setting('投影方式')?.props.value, 'flat')
  assert.equal(setting('画面布局'), undefined)
  for (const mode of ['vr180', 'vr360', 'flat'] as const) {
    await act(async () => setting('投影方式')!.props.onChange({ target: { value: mode } }))
    const vrView = { mode, layout: mode === 'vr180' ? 'sbs' as const : 'mono' as const, yaw: 0, pitch: 0 }
    assert.deepEqual(controls.at(-1), { id: 'first', command: { kind: 'vr-view', view: vrView } })
    await act(async () => changed({ ...snapshot(), vrView }))
    assert.equal(setting('投影方式')?.props.value, mode)
    assert.equal(setting('画面布局')?.props.value, mode === 'flat' ? undefined : vrView.layout)
  }
})

test('shared-texture video stays in the playback control and binds only to the current surface lifetime', async () => {
  await mount()
  assert.equal(renderer!.root.findAllByType('video').length, 0, 'legacy native surfaces are unchanged')
  const current = { ...snapshot(), sharedTextureSurface: 'first-surface' }
  await act(async () => changed(current))
  const canvas = renderer!.root.findByType('video')
  assert.equal(canvas.props['data-playback-surface'], 'first-surface')
  assert.equal(canvas.props['aria-hidden'], 'true')
  assert.equal(canvas.parent!.type, 'button', 'video controls retain their existing hit target')
  assert.deepEqual(boundSurfaces, ['first-surface'])
  await act(async () => changed({ ...current, position: 2 }))
  await act(async () => changed({ ...current, presentation: 'fullscreen' }))
  assert.deepEqual(boundSurfaces, ['first-surface'], 'clock and presentation changes preserve the mounted receiver')
  assert.equal(renderer!.root.findByType('video'), canvas, 'ordinary updates keep the same video stream')
  await act(async () => button('视频画面，单击播放或暂停，双击全屏').props.onClick())
  assert.deepEqual(controls.at(-1), { id: 'first', command: { kind: 'pause', paused: true } })
  await act(async () => changed({ ...snapshot('replacement'), sharedTextureSurface: 'second-surface' }))
  assert.deepEqual(releasedSurfaces, ['first-surface'])
  assert.deepEqual(boundSurfaces, ['first-surface', 'second-surface'])
  assert.notEqual(renderer!.root.findByType('video'), canvas, 'another surface cannot inherit an old video stream')
  await act(async () => changed({ ...snapshot('replacement'), sharedTextureSurface: 'second-surface', phase: 'error', error: 'GPU stopped' }))
  assert.equal(renderer!.root.findAllByType('video').length, 0)
  assert.deepEqual(releasedSurfaces, ['first-surface', 'second-surface'])
  await act(async () => changed({ ...snapshot('reopened'), sharedTextureSurface: 'third-surface' }))
  await act(async () => changed(null))
  assert.equal(renderer!.root.findAllByType('video').length, 0)
  assert.deepEqual(releasedSurfaces, ['first-surface', 'second-surface', 'third-surface'])
})

test('a clip handoff holds one frame across the hidden GPU probe and clears it on real video', async () => {
  let shown!: () => void
  let copies = 0
  const video = { videoWidth: 3840, videoHeight: 2160, readyState: 4, style: { opacity: '' },
    requestVideoFrameCallback(callback: () => void) { shown = callback; return 1 }, cancelVideoFrameCallback() {} }
  const canvas = { hidden: true, width: 0, height: 0, getContext: () => ({ drawImage() { copies++ } }) }
  await mount({ createNodeMock: node => node.type === 'video' ? video : node.type === 'canvas' ? canvas : null })
  const clip = { mode: 'queue' as const, queueId: 'queue', startMs: 1000, endMs: 3000, index: 0, total: 2, canReturn: false, ended: false }
  await act(async () => changed({ ...snapshot(), clip, sharedTextureSurface: 'first' }))
  await act(async () => changed({ ...snapshot('second'), clip: { ...clip, index: 1 }, sharedTextureSurface: 'second' }))
  assert.equal(copies, 1)
  assert.equal(canvas.width, 1920)
  video.style.opacity = '0'
  shown()
  assert.equal(canvas.hidden, false)
  video.style.opacity = ''
  shown()
  assert.equal(canvas.hidden, true)
  assert.equal(canvas.width, 0)
  await act(async () => changed({ ...snapshot('another'), clip: { ...clip, queueId: 'other' }, sharedTextureSurface: 'third' }))
  assert.equal(copies, 1, 'the last image cannot cross queue boundaries')
})

test('CPU recovery replaces the GPU video within the same playback session', async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), sharedTextureSurface: 'gpu-surface' }))
  const gpuCanvas = renderer!.root.findByType('video')
  await act(async () => changed({ ...snapshot(), sharedTextureSurface: 'cpu:software-surface' }))
  assert.notEqual(renderer!.root.findByType('video'), gpuCanvas)
  assert.deepEqual(releasedSurfaces, ['gpu-surface'])
  assert.deepEqual(boundSurfaces, ['gpu-surface', 'cpu:software-surface'])
})


test('shared-texture pointer gestures distinguish single-click pause from double-click fullscreen and cancel stale clicks', async context => {
  let timerId = 0
  const timers = new Map<number, () => void>()
  context.mock.method(window, 'setTimeout', (callback: () => void) => {
    const id = ++timerId
    timers.set(id, callback)
    return id
  })
  context.mock.method(window, 'clearTimeout', (id: number) => { timers.delete(id) })
  await mount()
  const current = { ...snapshot(), sharedTextureSurface: 'first-surface' }
  await act(async () => changed(current))
  const video = () => button('视频画面，单击播放或暂停，双击全屏')
  await act(async () => video().props.onClick({ detail: 1 }))
  assert.deepEqual(controls, [])
  assert.equal(timers.size, 1)
  await act(async () => { video().props.onClick({ detail: 2 }); video().props.onDoubleClick() })
  assert.equal(timers.size, 0)
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'fullscreen' } }])
  controls.length = 0
  await act(async () => video().props.onClick({ detail: 1 }))
  await act(async () => { const callback = [...timers.values()][0]; timers.clear(); callback() })
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'pause', paused: true } }])
  controls.length = 0
  await act(async () => video().props.onClick({ detail: 1 }))
  await act(async () => changed({ ...snapshot('replacement'), sharedTextureSurface: 'next-surface' }))
  assert.equal(timers.size, 0)
  assert.deepEqual(controls, [])
  await act(async () => video().props.onClick({ detail: 0 }))
  assert.deepEqual(controls, [{ id: 'replacement', command: { kind: 'pause', paused: true } }], 'keyboard activation remains immediate')
  controls.length = 0
  await act(async () => changed({ ...snapshot('replacement'), sharedTextureSurface: 'next-surface', presentation: 'docked' }))
  await act(async () => button('恢复展开播放器').props.onClick({ detail: 1 }))
  assert.deepEqual(controls, [{ id: 'replacement', command: { kind: 'presentation', value: 'expanded' } }], 'docked mouse activation remains immediate')
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`${presentation} seeks with arrows after focus falls outside the player without clicking video`, async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), presentation }))
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'ArrowRight', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false
    }))
  })
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'seek', relative: true, seconds: 5 } }])
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`${presentation} owns transport, mute and volume shortcuts after focus falls onto the page`, async () => {
  await mount()
  await act(async () => changed({ ...snapshot(), presentation }))
  const press = async (key: string): Promise<void> => {
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, repeat: false
    })) })
  }
  for (const key of [' ', 'f', 'm', 'ArrowUp', 'ArrowUp', 'ArrowDown']) await press(key)
  assert.deepEqual(controls, [
    { id: 'first', command: { kind: 'pause', paused: true } },
    { id: 'first', command: { kind: 'presentation', value: presentation === 'fullscreen' ? 'expanded' : 'fullscreen' } },
    { id: 'first', command: { kind: 'mute', muted: true } },
    { id: 'first', command: { kind: 'volume', value: 55 } },
    { id: 'first', command: { kind: 'volume', value: 60 } },
    { id: 'first', command: { kind: 'volume', value: 55 } }
  ])
})

test('page volume shortcuts clamp to 0–100 without sending duplicate boundary commands', async () => {
  await mount()
  const press = async (key: string): Promise<void> => {
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false
    })) })
  }
  await act(async () => changed({ ...snapshot(), volume: 98 }))
  await press('ArrowUp'); await press('ArrowUp'); await press('ArrowDown')
  assert.deepEqual(controls.map(item => item.command), [{ kind: 'volume', value: 100 }, { kind: 'volume', value: 95 }])
  controls.length = 0
  await act(async () => changed({ ...snapshot('second'), volume: 2 }))
  await press('ArrowDown'); await press('ArrowDown')
  assert.deepEqual(controls.map(item => item.command), [{ kind: 'volume', value: 0 }])
})

test('page-level arrow shortcuts respect disabled seeking, modifiers and child overlays', async () => {
  await mount()
  const key = (overrides: Record<string, unknown> = {}) => Object.assign(new Event('keydown', { cancelable: true }), {
    key: 'ArrowRight', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...overrides
  })
  for (const current of [{ ...snapshot(), seekable: false }, { ...snapshot(), phase: 'opening' as const },
    { ...snapshot(), resumePosition: 30 }]) {
    await act(async () => changed(current))
    await act(async () => { window.dispatchEvent(key()) })
  }
  await act(async () => changed(snapshot()))
  for (const overrides of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
    await act(async () => { window.dispatchEvent(key(overrides)) })
  }
  const removeChild = interactionLayers.register({ id: 'page-seek-child', root: () => null })
  try { await act(async () => { window.dispatchEvent(key()) }) } finally { removeChild() }
  assert.deepEqual(controls, [])
})

test('page-level playback shortcuts leave repeat toggles, modified keys, child layers and docked background alone', async () => {
  await mount()
  const press = async (key: string, overrides: Record<string, unknown> = {}): Promise<void> => {
    await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, repeat: false, ...overrides
    })) })
  }
  for (const key of [' ', 'f', 'm']) await press(key, { repeat: true })
  for (const key of [' ', 'f', 'm', 'ArrowUp', 'ArrowDown']) {
    await press(key, { ctrlKey: true }); await press(key, { metaKey: true }); await press(key, { altKey: true }); await press(key, { isComposing: true })
  }
  await press('ArrowUp', { shiftKey: true })
  assert.deepEqual(controls, [{ id: 'first', command: { kind: 'volume', value: 55 } }],
    'Shift does not disable the Up/Down volume shortcut')
  controls.length = 0
  await act(async () => changed({ ...snapshot(), resumePosition: 30 }))
  await press(' '); await press('ArrowLeft'); await press('f')
  await act(async () => changed(snapshot()))
  const removeChild = interactionLayers.register({ id: 'page-shortcut-child', root: () => null })
  try { for (const key of [' ', 'f', 'm', 'ArrowUp', 'ArrowDown']) await press(key) } finally { removeChild() }
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  for (const key of [' ', 'f', 'm', 'ArrowUp', 'ArrowDown']) await press(key)
  assert.deepEqual(controls, [])
})

for (const [surface, presentation] of [
  ['gpu-surface', 'expanded'], ['cpu:software-surface', 'fullscreen']
] as const) test(`${presentation} video click closes either side panel without changing ${surface} playback`, async context => {
  setupNotes()
  const timers = new Map<number, () => void>()
  let nextId = 0
  context.mock.method(window, 'setTimeout', (callback: () => void) => { const id = ++nextId; timers.set(id, callback); return id })
  context.mock.method(window, 'clearTimeout', (id: number) => { timers.delete(id) })
  await mount()
  await act(async () => changed({ ...snapshot(), sharedTextureSurface: surface, presentation }))
  const video = button('视频画面，单击播放或暂停，双击全屏')
  for (const label of ['播放设置', '书签面板']) {
    if (presentation === 'expanded') await act(async () => video.props.onClick({ detail: 1 }))
    await noteClick(label)
    assert.equal(button(label).props['aria-expanded'], true)
    assert.equal(video.props['aria-label'], '视频画面，关闭' + label)
    await act(async () => { video.props.onMouseDown({ button: 0, detail: 1 }); video.props.onClick({ detail: 1 }) })
    assert.equal(button(label).props['aria-expanded'], false, 'the first click closes the panel immediately')
    await act(async () => { for (const callback of [...timers.values()]) callback() })
    assert.deepEqual(controls, [], 'closing a panel never pauses, resumes or restarts playback')
  }
})

for (const surface of ['gpu-surface', 'cpu:software-surface']) {
  for (const phase of ['playing', 'paused', 'ended'] as const) test(`${surface} slow double-click preserves ${phase} state, including a held second press`, async context => {
    const paused = phase !== 'playing'
    let now = 0, nextId = 0
    const timers = new Map<number, { callback: () => void; due: number }>()
    context.mock.method(window, 'setTimeout', (callback: () => void, milliseconds: number) => {
      const id = ++nextId
      timers.set(id, { callback, due: now + milliseconds })
      return id
    })
    context.mock.method(window, 'clearTimeout', (id: number) => { timers.delete(id) })
    const advance = (milliseconds: number) => act(async () => {
      now += milliseconds
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now) { timers.delete(id); timer.callback() }
      }
    })
    await mount()
    const current = { ...snapshot(), sharedTextureSurface: surface, paused, phase }
    const singleCommand: PlaybackControl = phase === 'ended' ? { kind: 'restart' } : { kind: 'pause', paused: !paused }
    await act(async () => changed({ ...current, presentation: 'docked' }))
    await act(async () => changed(current))
    const video = () => button('视频画面，单击播放或暂停，双击全屏')
    for (const gap of [100, 350, 450, 490]) {
      controls.length = 0
      await act(async () => video().props.onClick({ detail: 1 }))
      await advance(gap)
      assert.deepEqual(controls, [], `${gap}ms must remain within the browser double-click window`)
      await act(async () => video().props.onMouseDown({ button: 0, detail: 2 }))
      await advance(800)
      assert.deepEqual(controls, [], 'holding the second press past the deadline must not toggle playback')
      await act(async () => { video().props.onClick({ detail: 2 }); video().props.onDoubleClick() })
      assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'fullscreen' } }])
    }
    controls.length = 0
    await act(async () => video().props.onClick({ detail: 1 }))
    await advance(600)
    assert.deepEqual(controls, [{ id: 'first', command: singleCommand }], 'an isolated click still activates exactly once')
    await advance(1000)
    assert.equal(controls.length, 1)
    controls.length = 0
    await act(async () => video().props.onClick({ detail: 1 }))
    await advance(525)
    await act(async () => video().props.onMouseDown({ button: 0, detail: 1 }))
    assert.deepEqual(controls, [{ id: 'first', command: singleCommand }], 'an independent new press confirms the previous single click')
    const afterSingle = { ...current, paused: phase === 'ended' ? false : !paused, phase: phase === 'playing' ? 'paused' as const : 'playing' as const }
    await act(async () => changed(afterSingle))
    await act(async () => video().props.onClick({ detail: 1 }))
    await advance(600)
    assert.deepEqual(controls, [{ id: 'first', command: singleCommand }, { id: 'first', command: { kind: 'pause', paused: !afterSingle.paused } }], 'two independent clicks must not be collapsed into one')
    await act(async () => changed(current))
    controls.length = 0
    await act(async () => video().props.onClick({ detail: 1 }))
    await act(async () => button(phase === 'ended' ? '从头重播' : paused ? '播放' : '暂停').props.onClick())
    await advance(600)
    assert.deepEqual(controls, [{ id: 'first', command: singleCommand }], 'a subsequent explicit control supersedes the pending video click')
    controls.length = 0
    await act(async () => video().props.onClick({ detail: 1 }))
    await act(async () => history.go())
    await advance(600)
    assert.deepEqual(controls, [{ id: 'first', command: { kind: 'presentation', value: 'docked' } }], 'history docking cancels the pending video click before its acknowledgement')
  })
}

for (const surface of ['gpu-surface', 'cpu:software-surface']) for (const paused of [false, true]) {
  test(`${surface} keeps a pending ${paused ? 'play' : 'pause'} across unrelated controls`, async context => {
    let nextId = 0
    const timers = new Map<number, () => void>()
    context.mock.method(window, 'setTimeout', (callback: () => void) => { const id = ++nextId; timers.set(id, callback); return id })
    context.mock.method(window, 'clearTimeout', (id: number) => { timers.delete(id) })
    await mount()
    const current: PlaybackSnapshot = { ...snapshot(), sharedTextureSurface: surface, paused, phase: paused ? 'paused' : 'playing' }
    const ensureOptions = async (): Promise<void> => { if (!button('播放设置').props['aria-expanded']) await options() }
    const cases: Array<{ action(): Promise<void>; command: PlaybackControl }> = [
      { action: () => act(async () => button('静音').props.onClick()), command: { kind: 'mute', muted: true } },
      { action: () => act(async () => button('前进 5 秒').props.onClick()), command: { kind: 'seek', relative: true, seconds: 5 } },
      { action: () => act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
        key: 'm', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false
      })) }), command: { kind: 'mute', muted: true } },
      { action: async () => { await ensureOptions(); await act(async () => renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '倍速')!.props.onChange({ target: { value: '1.5' } })) }, command: { kind: 'speed', value: 1.5 } },
      { action: () => act(async () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '音量')!.props.onChange({ target: { value: '25' } })), command: { kind: 'volume', value: 25 } },
      { action: async () => { await ensureOptions(); await act(async () => renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '音轨')!.props.onChange({ target: { value: 'no' } })) }, command: { kind: 'track', type: 'audio', id: null } },
      { action: async () => {
        const slider = () => renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '播放进度')!
        await act(async () => slider().props.onChange({ target: { value: '30' } }))
        await act(async () => slider().props.onPointerUp())
      }, command: { kind: 'seek', seconds: 30 } }
    ]
    for (const item of cases) {
      if (button('播放设置').props['aria-expanded']) await options()
      await act(async () => changed(current))
      controls.length = 0
      await act(async () => button('视频画面，单击播放或暂停，双击全屏').props.onClick({ detail: 1 }))
      await item.action()
      assert.deepEqual(controls, [{ id: 'first', command: item.command }])
      await act(async () => { for (const callback of [...timers.values()]) callback(); timers.clear() })
      assert.deepEqual(controls, [{ id: 'first', command: item.command }, { id: 'first', command: { kind: 'pause', paused: !paused } }])
    }
  })
}


test('GPU and CPU recovery mount separate video consumers with the same controls', async () => {
  fake.playback.sharedTextureConsumer = 'video'
  try {
    await mount()
    await act(async () => changed({ ...snapshot(), sharedTextureSurface: 'mac-gpu' }))
    const surface = renderer!.root.findByType('video')
    assert.equal(surface.props['data-playback-surface'], 'mac-gpu')
    assert.equal(surface.props.muted, true)
    assert.equal(surface.props.playsInline, true)
    assert.equal(surface.props.disablePictureInPicture, true)
    assert.equal(surface.parent!.type, 'button')
    assert.equal(renderer!.root.findAllByType('canvas').length, 0)
    await act(async () => changed({ ...snapshot(), sharedTextureSurface: 'mac-gpu', paused: true }))
    assert.equal(renderer!.root.findByType('video'), surface)
    await act(async () => changed({ ...snapshot(), sharedTextureSurface: 'cpu:mac-recovery' }))
    assert.equal(renderer!.root.findAllByType('canvas').length, 0)
    assert.equal(renderer!.root.findByType('video').props['data-playback-surface'], 'cpu:mac-recovery')
    assert.notEqual(renderer!.root.findByType('video'), surface)
    assert.deepEqual(releasedSurfaces, ['mac-gpu'])
  } finally { fake.playback.sharedTextureConsumer = 'video' }
})

for (const presentation of ['expanded', 'fullscreen'] as const) test(`disc menu lists only this version and preserves manual resume in ${presentation}`, async () => {
  getDetail = async () => {
    const video = detail([3, 4, 8])
    video.resources = video.resources.map(r => ({ ...r, version_key: r.id === 8 ? 'alternate' : 'main',
      part_number: r.id - 2, duration_seconds: 83 }))
    return video
  }
  await mount()
  await act(async () => changed({ ...snapshot(), presentation }))
  await act(async () => button('切换分盘，当前 CD1').props.onClick())
  const menu = renderer!.root.findByProps({ role: 'dialog', 'aria-label': '切换分盘' })
  const rows = menu.findAllByType('button')
  assert.deepEqual(rows.map(renderedText), ['CD11:23', 'CD21:23', 'CD3不可用'])
  assert.equal(rows[2].props.disabled, true)
  assert.equal(rows[0].props['aria-pressed'], true)
  const toggle = menu.findByType('input')
  assert.equal(toggle.props.checked, true)
  await act(async () => toggle.props.onChange({ target: { checked: false } }))
  await act(async () => rows[1].props.onClick())
  assert.deepEqual(controls.slice(-2), [
    { id: 'first', command: { kind: 'autoAdvance', enabled: false } },
    { id: 'first', command: { kind: 'disc', resourceId: 4 } }
  ])
  await act(async () => changed({ ...snapshot('second'), target: { ...target, resourceId: 4 }, presentation,
    previousDiscSessionId: 'first', resumePosition: 41, paused: true, phase: 'paused' }))
  assert.ok(button('从头播放'))
  assert.ok(button('继续 00:00:41'))
})

const markerRef = { id: '91e16605-0df7-43c1-ac4c-6a6bd8e4bcf5', revision: 1, generation: 1 }
function noteKey(key: string, props = {}) {
  return act(async () => {
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...props }))
  })
}
function noteClick(label: string) {
  return act(async () => { await button(label).props.onClick({}) })
}
function noteSwitch(label: string, checked: boolean) {
  const input = renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === label)
  assert.equal(input?.props.role, 'switch')
  return act(async () => input!.props.onChange({ target: { checked } }))
}
function setupNotes(overrides: Partial<ElectronApi['notes']> = {}) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } })
  fake.notes = { list: async () => ({ items: [], total: 0 }), ...overrides } as ElectronApi['notes']
  getDetail = async () => {
    const video = detail()
    Object.assign(video.resources[0], { version_key: 'edition', part_number: 2, version_label: '原版' })
    return video
  }
}

test('playback notes mark the actual current disc and position without interrupting playback and allow undo', async () => {
  const writes: unknown[] = []
  setupNotes({
    async create(catalog, input) { writes.push([catalog, input]); return markerRef },
    async purge(catalog, ref) { writes.push([catalog, ref]); return true }
  })
  await mount()
  await act(async () => changed({ ...snapshot(), position: 756.123, duration: 1800 }))
  const slider = renderer!.root.findByProps({ 'aria-label': '播放进度' })
  await act(async () => slider.props.onChange({ target: { value: '1200' } }))
  await noteKey('n')
  assert.deepEqual(writes, [['catalog', { videoId: 2, resourceId: 3, startMs: 756123 }]])
  assert.match(renderedText(renderer!.root), /CD2.*12:36\.123/)
  assert.equal(renderer!.root.findAllByType('button').some(node => renderedText(node) === '添加备注'), false)
  await noteClick('书签面板')
  assert.ok(button('添加备注'))
  await noteClick('撤销')
  assert.deepEqual(writes[1], ['catalog', markerRef])
  assert.deepEqual(controls, [])
})

const savedMarker = (overrides: Partial<VideoNote> = {}): VideoNote => ({
  ...markerRef, ...target, title: '', body: '', tags: [], startMs: 756000, endMs: null, partNumber: 2,
  versionKey: 'edition', versionLabel: '原版', videoTitle: '夜车', code: 'TEST-001', status: 'available',
  createdAt: '2026-12-30T12:00:00Z', updatedAt: '2026-12-30T12:00:00Z', ...overrides
})

test('playback notes pause for a delayed comment at the saved time and resume on save', async () => {
  const writes: unknown[] = []
  setupNotes({ async create() { return markerRef }, async get() { return savedMarker() },
    async update(catalog, ref, patch) { writes.push([catalog, ref, patch]); return { ...ref, revision: 2 } } })
  await mount()
  await act(async () => changed({ ...snapshot(), position: 756, duration: 1800 }))
  await noteClick('书签面板')
  await noteClick('记下此刻')
  await act(async () => changed({ ...snapshot(), position: 760, duration: 1800 }))
  await noteClick('添加备注')
  assert.deepEqual(controls.map(entry => entry.command), [{ kind: 'pause', paused: true }])
  assert.equal(renderer!.root.findByProps({ 'aria-label': '位置' }).props.value, '12:36')
  await act(async () => renderer!.root.findByType('textarea').props.onChange({ target: { value: '此刻' } }))
  await noteClick('保存书签')
  assert.deepEqual(writes, [['catalog', markerRef, { title: '', body: '此刻', tags: [] }]])
  assert.deepEqual(controls.at(-1)?.command, { kind: 'pause', paused: false })
})

test('transport has one bookmark toggle and the player only offers bookmarks and clips', async () => {
  setupNotes()
  await mount()
  const actions = ['快速标记', '记下此刻', '选取片段', '设置起点', '设置终点', '设为终点', '截图到笔记', '连续截图到同一笔记', '写笔记']
  const transport = renderer!.root.findByProps({ 'aria-label': '播放控制' })
  const labels = () => transport.findAllByType('button').map(node => node.props['aria-label'])
  assert.equal(labels().filter(label => label === '书签面板').length, 1)
  assert.equal(labels().some(label => actions.includes(label)), false)
  assert.equal(button('书签面板').props['aria-expanded'], false)
  await noteClick('书签面板')
  assert.equal(labels().some(label => actions.includes(label)), false)
  const panel = renderer!.root.findByProps({ 'aria-label': '书签与片段' })
  assert.match(renderedText(panel), /书签.*记下此刻.*选取片段/)
  assert.doesNotMatch(renderedText(panel), /写笔记|插入图片|合为一条/)
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '插入图片' }).length, 0)
  assert.equal(button('书签面板').props['aria-expanded'], true)
  assert.equal(panel.findAllByProps({ 'aria-label': '写笔记' }).length, 0)
  assert.equal(panel.findAllByProps({ 'aria-label': '查看笔记' }).length, 0)
  assert.deepEqual(controls, [])
})

test('playback notes I and O create an interval on the same disc, preserving the original play state', async () => {
  const writes: unknown[] = []
  setupNotes({ async create(catalog, input) { writes.push([catalog, input]); return markerRef } })
  await mount()
  await noteKey('i')
  assert.match(renderedText(renderer!.root), /已设起点.*00:01/)
  assert.equal(controls.length, 0)
  await act(async () => changed({ ...snapshot(), position: 7.080, paused: true, phase: 'paused' }))
  await noteKey('o')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '终点' }).props.value, '00:07.1')
  assert.equal(writes.length, 0)
  await noteClick('保存片段')
  assert.deepEqual(writes, [['catalog', { videoId: 2, resourceId: 3, startMs: 1000, endMs: 7080, title: '', body: '', tags: [] }]])
  assert.deepEqual(controls.map(entry => entry.command), [{ kind: 'pause', paused: false }])
})

test('playback notes discard an unfinished start at switch or stop, including a start at zero', async () => {
  const writes: unknown[] = []
  setupNotes({ async create(catalog, input) { writes.push([catalog, input]); return markerRef } })
  await mount()
  await act(async () => changed({ ...snapshot(), position: 0 }))
  await noteKey('i')
  const previews = () => renderer!.root.findAllByProps({ 'aria-label': '正在选取片段' })
  assert.equal(previews()[0].props.style['--clip-start'], '0%')
  await act(async () => changed({ ...snapshot(), position: 12, presentation: 'docked' }))
  assert.equal(previews().length, 0)
  assert.deepEqual(writes, [])
  await act(async () => changed({ ...snapshot('second'), target: { ...target, resourceId: 4 }, position: 2 }))
  assert.equal(previews().length, 0)
  assert.deepEqual(writes, [])
  await noteKey('i')
  await act(async () => changed(null))
  assert.deepEqual(writes, [])
  assert.equal(writes.length, 0)
})

test('playback notes Escape cancels an unfinished selection without closing fullscreen or leaving a marker', async () => {
  const writes: unknown[] = []
  setupNotes({ async create(_catalog, input) { writes.push(input); return markerRef } })
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'fullscreen' }))
  await noteKey('i')
  assert.equal(renderer!.root.findByProps({ 'data-playback-session': 'first' }).props['data-controls-visible'], true)
  assert.match(renderedText(renderer!.root.findByProps({ 'aria-label': '正在选取片段' })), /O 设为终点.*Esc 取消/)
  await noteKey('Escape')
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '正在选取片段' }).length, 0)
  assert.deepEqual(controls, [])
  assert.doesNotMatch(renderedText(renderer!.root), /已设起点/)
  await act(async () => changed(null))
  assert.deepEqual(writes, [])
})

test('the clip start stays pinned while the live range follows playback and uncommitted slider movement', async () => {
  setupNotes()
  await mount()
  const film = { ...snapshot(), duration: 8393, position: 18.542 }
  await act(async () => changed(film))
  await noteClick('书签面板')
  await noteSwitch('收起后仍显示标记', false)
  await noteClick('选取片段')
  const preview = () => renderer!.root.findByProps({ 'aria-label': '正在选取片段' })
  const slider = () => renderer!.root.findByProps({ 'aria-label': '播放进度' }).props
  const pin = preview().props.style['--clip-start']
  assert.equal(pin, preview().props.style['--clip-end'])
  assert.match(renderedText(preview()), /起点 CD2 · 00:18\.5.*等待终点/)
  assert.ok(preview().findByProps({ id: slider()['aria-describedby'] }))
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '拖动起点' }).length, 0)
  await act(async () => changed({ ...film, position: 28.042 }))
  assert.match(renderedText(preview()), /已选 00:09\.5/)
  const bounds = () => preview().findByProps({ 'aria-hidden': 'true' }).children
  assert.equal(bounds().length, 2, 'short selections keep the pin and the range')
  await act(async () => slider().onChange({ target: { value: '4196.5' } }))
  assert.equal(preview().props.style['--clip-start'], pin)
  assert.equal(preview().props.style['--clip-end'], '50%')
  assert.match(renderedText(preview()), /已选 01:09:38\.0/)
  await act(async () => slider().onChange({ target: { value: '5' } }))
  assert.match(renderedText(preview()), /请移到起点后/)
  assert.ok(button('设为终点').props.disabled)
  await noteKey('o')
  assert.equal(bounds().length, 1, 'only the pin remains')
  await act(async () => slider().onPointerCancel())
  await noteClick('重设起点')
  assert.match(renderedText(preview()), /起点 CD2 · 00:28\.0.*等待终点/)
  await noteClick('取消选段')
  assert.equal(slider()['aria-describedby'], undefined)
  assert.deepEqual(controls, [])
})

test('dragging the pending start previews the adjusted frame and keeps playback and the prospective end independent', async t => {
  setupNotes()
  const reads: number[] = []
  t.mock.method(fake.playback, 'seekPreview', async (_id: string, seconds: number) => {
    reads.push(seconds)
    return 'data:image/jpeg;base64,anBn'
  })
  const slider = Object.assign(new EventTarget(), {
    max: '120', parentElement: { getBoundingClientRect: () => ({ left: 50, width: 600 }) },
    getBoundingClientRect: () => ({ left: 50, width: 600 })
  })
  await mount({ createNodeMock: node => node.props['aria-label'] === '播放进度' ? slider : null })
  const film = { ...snapshot(), source: 'local' as const, position: 30 }
  await act(async () => changed(film))
  await noteClick('书签面板')
  await noteClick('选取片段')
  await act(async () => changed({ ...film, position: 18 }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const grip = () => renderer!.root.findByProps({ 'aria-label': '片段起点' }).props
  const bubble = () => renderer!.root.findAllByProps({ 'data-seek-preview': '' })[0]
  const down = { ...dragEvent(330), currentTarget: { parentElement: slider.parentElement,
    getBoundingClientRect: () => ({ width: 200 }), setPointerCapture(id: number) { assert.equal(id, 2) } } }
  await act(async () => grip().onPointerDown(down))
  assert.equal(grip()['aria-valuenow'], 30000)
  assert.ok(button('设为终点').props.disabled)
  await act(async () => grip().onPointerMove(dragEvent(270)))
  await act(async () => { t.mock.timers.tick(80) })
  assert.deepEqual(reads, [12])
  assert.ok(bubble().findByType('img'))
  assert.equal(renderedText(bubble().findByType('span')), '起点 · 00:12.0')
  assert.equal(grip()['aria-valuetext'], 'CD2 · 00:12.0')
  assert.match(renderedText(renderer!.root), /已设起点 CD2 · 00:12\.0.*已选 00:06\.0/)
  assert.equal(button('设为终点').props.disabled, false)
  await act(async () => grip().onPointerUp(dragEvent(260)))
  assert.ok(!bubble())
  assert.equal(grip()['aria-valuenow'], 9000)
  assert.deepEqual(controls, [])
  await noteKey('o')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '起点' }).props.value, '00:09.0')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '终点' }).props.value, '00:18.0')
})

test('pending start keyboard adjustment, pointer loss and dismissal respect the disc boundaries', async () => {
  setupNotes()
  const slider = Object.assign(new EventTarget(), {
    max: '120', parentElement: { getBoundingClientRect: () => ({ left: 0, width: 600 }) },
    getBoundingClientRect: () => ({ left: 0, width: 600 })
  })
  await mount({ createNodeMock: node => node.props['aria-label'] === '播放进度' ? slider : null })
  await noteKey('i')
  const grip = () => renderer!.root.findByProps({ 'aria-label': '片段起点' }).props
  const bubble = () => renderer!.root.findAllByProps({ 'data-seek-preview': '' })[0]
  const down = dragEvent(20)
  Object.assign(down.currentTarget, { parentElement: slider.parentElement })
  await act(async () => grip().onPointerDown(down))
  await act(async () => grip().onPointerMove(dragEvent(700)))
  assert.equal(grip()['aria-valuenow'], 119999)
  await act(async () => grip().onPointerMove(dragEvent(-50)))
  assert.equal(grip()['aria-valuenow'], 0)
  await act(async () => grip().onLostPointerCapture(down))
  assert.ok(!bubble())
  await act(async () => grip().onPointerMove(dragEvent(50)))
  assert.equal(grip()['aria-valuenow'], 0)
  const right = seekKey('ArrowRight')
  await act(async () => grip().onKeyDown(right))
  assert.ok(right.defaultPrevented && right.propagationStopped)
  assert.equal(grip()['aria-valuenow'], 100)
  assert.ok(bubble())
  await noteKey('Escape')
  assert.ok(!bubble())
  assert.deepEqual(controls, [])
})

test('playback notes in and out buttons pause the player and the editor can substitute the latest time for either boundary', async () => {
  setupNotes()
  await mount()
  await noteClick('书签面板')
  await noteClick('选取片段')
  assert.ok(button('设为终点').props.disabled)
  await noteClick('取消选段')
  assert.equal(controls.length, 0)
  await noteClick('选取片段')
  await act(async () => changed({ ...snapshot(), position: 12.05 }))
  assert.equal(button('设为终点').props.disabled, false)
  await noteClick('设为终点')
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '正在选取片段' }).length, 0)
  assert.deepEqual(controls.map(item => item.command), [{ kind: 'pause', paused: true }])
  await act(async () => changed({ ...snapshot(), phase: 'paused', paused: true, position: 2.091 }))
  await noteClick('用当前位置作为起点')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '起点' }).props.value, '00:02.1')
  await act(async () => changed({ ...snapshot(), phase: 'paused', paused: true, seeking: true }))
  assert.ok(button('用当前位置作为起点').props.disabled && button('用当前位置作为终点').props.disabled)
  await act(async () => changed({ ...snapshot(), phase: 'paused', paused: true, position: 23.5 }))
  assert.ok(!button('用当前位置作为终点').props.disabled)
  await noteClick('用当前位置作为终点')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '终点' }).props.value, '00:23.5')
})

function dragEvent(clientX: number, shiftKey = true) {
  return { clientX, shiftKey, pointerId: 2, button: 0, preventDefault() {}, stopPropagation() {},
    currentTarget: { setPointerCapture() {}, getBoundingClientRect: () => ({ left: 50, width: 400 }) } }
}

test('playback notes Shift drag in either direction selects a range, never seeking, while a normal drag still seeks', async () => {
  setupNotes()
  await mount()
  const slider = () => renderer!.root.findByProps({ 'aria-label': '播放进度' }).props
  await act(async () => slider().onPointerDown(dragEvent(350)))
  await act(async () => slider().onPointerMove(dragEvent(150)))
  const selected = () => renderer!.root.findByProps({ 'aria-label': '片段选区' })
  assert.equal(selected().props.title, '00:30.0–01:30.0')
  await act(async () => slider().onPointerUp(dragEvent(150)))
  assert.equal(selected().props.title, '00:30.0–01:30.0')
  assert.deepEqual(controls.map(item => item.command), [{ kind: 'pause', paused: true }])
  assert.equal(renderer!.root.findByProps({ 'aria-label': '起点' }).props.value, '00:30.0')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '终点' }).props.value, '01:30.0')
  await noteClick('取消')
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '片段选区' }).length, 0)
  await act(async () => slider().onPointerDown(dragEvent(250, false)))
  await act(async () => slider().onChange({ target: { value: 60 } }))
  await act(async () => slider().onPointerUp(dragEvent(250, false)))
  assert.deepEqual(controls.at(-1)?.command, { kind: 'seek', seconds: 60 })
})

async function waitForPlayer(test: () => boolean) {
  for (let attempt = 0; attempt < 50 && !test(); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  assert.ok(test(), renderedText(renderer!.root).slice(0, 280))
}

const overlapping = () => ['构图', '声音'].map(title => savedMarker({
  id: crypto.randomUUID(), title, startMs: 2000, endMs: 6000
}))

test('playback notes show every overlapping marker for the playing disc and highlight both only while inside', async () => {
  const items = overlapping()
  setupNotes({ async list(query) { return query.resourceId === 3
    ? { items, total: 2 } : { items: [savedMarker({ resourceId: 4, title: '其他盘' })], total: 1 } } })
  await mount()
  await act(async () => changed({ ...snapshot(), position: 3 }))
  const track = () => renderer!.root.findAll(node => node.props['aria-label'] === '书签与片段标记轨')[0]
  await waitForPlayer(() => !!track())
  const markers = () => track().findAllByType('button')
  assert.equal(markers().length, 2)
  assert.match(markers()[0].props['aria-label'], /构图/)
  assert.match(markers()[1].props['aria-label'], /声音/)
  assert.ok(markers().every(item => item.props['aria-current'] === 'time'))
  await act(async () => changed({ ...snapshot(), position: 6 }))
  assert.ok(markers().every(item => !item.props['aria-current']))
  await act(async () => changed({ ...snapshot('second'), target: { ...target, resourceId: 4 } }))
  await waitForPlayer(() => !!track() && markers().length === 1)
  assert.match(markers()[0].props['aria-label'], /其他盘/)
})

test('timeline previews show bookmark memos and clip text without requesting frames or changing playback', async t => {
  const items = [
    savedMarker({ startMs: 0, body: '第一声钟响' }),
    savedMarker({ id: crypto.randomUUID(), startMs: 10000, endMs: 16000, title: '站台', body: '列车入画', tags: ['构图', '转场'] }),
    savedMarker({ id: crypto.randomUUID(), startMs: 110000 })
  ]
  setupNotes({ async list() { return { items, total: items.length } } })
  const frames = t.mock.method(fake.playback, 'seekPreview', async () => null)
  await mount()
  const track = () => renderer!.root.findAllByProps({ 'aria-label': '书签与片段标记轨' })[0]
  await waitForPlayer(() => !!track())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const anchor = { parentElement: { getBoundingClientRect: () => ({ left: 0, width: 1200 }) } }
  const tooltip = () => track().findAllByProps({ role: 'tooltip' })[0]
  for (const [index, summary] of [/书签00:00第一声钟响/, /片段00:10–00:16站台列车入画#构图\s+#转场/, /书签01:50未添加备注/].entries()) {
    const marker = track().findAllByType('button')[index]
    assert.equal(marker.props.title, undefined)
    await act(async () => marker.props.onPointerEnter({ currentTarget: anchor, clientX: items[index].startMs! / 100 }))
    assert.ok(!tooltip())
    await act(async () => { t.mock.timers.tick(600) })
    assert.match(renderedText(tooltip()), summary)
    assert.equal(tooltip().findAllByType('img').length, 0)
    await act(async () => marker.props.onPointerLeave())
    assert.ok(!tooltip())
  }
  assert.equal(frames.mock.callCount(), 0)
  assert.deepEqual(controls, [])
})

test('the bookmark panel defaults to the active version, highlights current ranges and switches versions', async () => {
  const items = overlapping()
  const others = [savedMarker({ title: '第一盘', resourceId: 4, partNumber: 1 }), savedMarker({ title: '剪辑版笔记', resourceId: 8, versionKey: null })]
  setupNotes({ async list(query) {
    const rows = query.kind === 'film' ? [savedMarker({ title: '全片笔记', startMs: null, resourceId: null })] :
      items.concat(others).filter(item => !query.resourceId || item.resourceId === query.resourceId)
    return { total: rows.length, items: rows }
  } })
  getDetail = async () => {
    const result = detail([3, 4, 8])
    Object.assign(result.resources[0], { part_number: 2, version_key: 'edition', version_label: '原版' })
    Object.assign(result.resources[1], { part_number: 1, version_key: 'edition', version_label: '原版' })
    Object.assign(result.resources[2], { version_label: '剪辑版' })
    return result
  }
  await mount()
  await act(async () => changed({ ...snapshot(), position: 3 }))
  await noteClick('书签面板')
  const body = () => renderedText(renderer!.root)
  await waitForPlayer(() => body().includes('第一盘'))
  assert.match(body(), /第一盘.*构图.*声音/)
  assert.doesNotMatch(body(), /剪辑版笔记/)
  const cards = () => renderer!.root.findAllByType('button').filter(node => node.props['data-note-id'])
  assert.equal(cards().filter(row => row.props['aria-current'] === 'time').length, 2)
  assert.equal(renderer!.root.findAllByType('article').length, 0)
  await act(async () => cards().find(card => renderedText(card).includes('第一盘'))!.props.onClick())
  assert.ok(button('返回书签列表'))
  assert.match(body(), /第一盘/)
  assert.doesNotMatch(body(), /构图|声音/)
  await noteKey('Escape')
  assert.equal(cards().length, 3)
  const versions = renderer!.root.findAllByType(Select).find(node => node.props['aria-label'] === '书签播放版本')!
  await act(async () => versions.props.onChange({ target: { value: '8' } }))
  await waitForPlayer(() => body().includes('剪辑版笔记'))
  assert.doesNotMatch(body(), /第一盘/)
  assert.doesNotMatch(body(), /全片笔记/)
})

test('the notes panel always shows markers and remembers the collapsed preference without playback popups', async () => {
  setupNotes({ async list() {
    return { items: [savedMarker({ title: '入场', tags: ['光线'], body: '私下感想', startMs: 2000, endMs: 8000 })], total: 1 }
  } })
  const prefs = new Map<string, string>()
  Object.assign(localStorage, { getItem: (key: string) => prefs.get(key) ?? null,
    setItem: (key: string, value: string) => prefs.set(key, value) })
  await mount()
  const nodes = (label: string) => renderer!.root.findAll(node => node.props['aria-label'] === label)
  await waitForPlayer(() => !!nodes('书签与片段标记轨').length)
  assert.equal(button('书签面板').props['aria-expanded'], false)
  await noteClick('书签面板')
  const preference = () => nodes('书签与片段')[0].findByProps({ role: 'switch' })
  assert.equal(preference().props.checked, true)
  await noteSwitch('收起后仍显示标记', false)
  assert.equal(preference().props.checked, false)
  assert.equal(nodes('书签与片段标记轨').length, 1)
  await act(async () => changed({ ...snapshot(), position: 3 }))
  assert.equal(nodes('笔记画面提示').length, 0)
  assert.ok(nodes('书签与片段标记轨')[0].findByProps({ 'aria-current': 'time' }))
  await noteClick('关闭书签面板')
  assert.equal(nodes('书签与片段标记轨').length, 0)
  assert.deepEqual([...prefs], [['playback-notes:track', 'false']])
  await act(async () => renderer?.unmount())
  await mount()
  assert.equal(nodes('书签与片段').length, 0)
  assert.equal(nodes('书签与片段标记轨').length, 0)
  await noteClick('书签面板')
  await waitForPlayer(() => !!nodes('书签与片段标记轨').length)
  assert.equal(preference().props.checked, false)
  assert.equal(nodes('书签与片段标记轨').length, 1)
  await noteSwitch('收起后仍显示标记', true)
  await noteClick('书签面板')
  assert.equal(nodes('书签与片段标记轨').length, 1)
  assert.equal(prefs.get('playback-notes:track'), 'true')
})

async function markerMenu(index = 0) {
  const markers = () => renderer!.root.findAll(node => node.props['aria-label'] === '书签与片段标记轨')[0]?.findAllByType('button')
  await waitForPlayer(() => !!markers()?.length)
  await act(async () => markers()[index].props.onContextMenu({ preventDefault() {}, clientX: 0 }))
}

test('playback notes ask which overlapping interval to edit before pausing and save only that note', async () => {
  const items = overlapping()
  const updated: string[] = []
  setupNotes({ async list() { return { items, total: 2 } },
    async update(_id, ref) { updated.push(ref.id); return { ...ref, revision: 2 } } })
  await mount()
  await markerMenu()
  assert.equal(controls.length, 0)
  assert.ok(button('选择 构图'))
  await noteClick('选择 声音')
  await noteClick('编辑片段')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '片段标题' }).props.value, '声音')
  assert.deepEqual(controls[0].command, { kind: 'pause', paused: true })
  await noteClick('保存片段')
  assert.deepEqual(updated, [items[1].id])
})

test('playback notes require explicit confirmation before permanently deleting a marker', async () => {
  const removed: unknown[] = []
  setupNotes({ async list() { return { items: [savedMarker({ startMs: 200 })], total: 1 } },
    async playlists() { return [] },
    async purge(catalog, ref) { removed.push([catalog, ref]); return true } })
  await mount()
  await markerMenu()
  await noteClick('删除书签')
  assert.equal(removed.length, 0)
  await waitForPlayer(() => renderedText(renderer!.root).includes('不影响片段清单'))
  await noteClick('永久删除')
  assert.deepEqual(removed, [['catalog', markerRef]])
})

async function mountTrimPreview(t: TestContext, startMs: number, endMs: number) {
  const edits: unknown[] = []
  setupNotes({ async list() { return { items: [savedMarker({ startMs, endMs })], total: 1 } },
    async update(_catalog, _ref, patch) { edits.push(patch); return { ...markerRef, revision: 2 } } })
  const reads: number[] = []
  t.mock.method(fake.playback, 'seekPreview', async (_id: string, seconds: number) => {
    reads.push(seconds)
    return 'data:image/jpeg;base64,anBn'
  })
  const slider = Object.assign(new EventTarget(), {
    max: '120', parentElement: { getBoundingClientRect: () => ({ left: 50 }) },
    getBoundingClientRect: () => ({ left: 50, width: 400 })
  })
  await mount({ createNodeMock: node => node.props['aria-label'] === '播放进度' ? slider : null })
  await act(async () => changed({ ...snapshot(), source: 'local' }))
  await markerMenu()
  await noteClick('编辑片段')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const bubble = () => renderer!.root.findAllByProps({ 'data-seek-preview': '' })[0]
  return { reads, edits, bubble }
}

test('clip steppers preview the exact adjusted edge, reset the timeout and preserve milliseconds when saving', async t => {
  const { reads, edits, bubble } = await mountTrimPreview(t, 29937, 60024)
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms) })
  const value = (label: string) => renderer!.root.findByProps({ 'aria-label': label }).props.value
  assert.ok(!bubble())
  assert.equal(value('起点'), '00:29.9')
  assert.equal(value('终点'), '01:00.0')
  await noteClick('起点后移 0.1 秒')
  await tick(80)
  assert.ok(bubble().findByType('img'))
  assert.equal(bubble().findByType('span').props.children, '起点 · 00:30.0')
  assert.equal(value('起点'), '00:30.0')
  assert.match(renderedText(renderer!.root), /编辑片段.*00:30\.0–01:00\.0.*起点 · 00:30\.0/)
  assert.equal(reads.at(-1), 30.037)
  const x = () => parseFloat(bubble().props.style['--preview-x'])
  assert.ok(Math.abs(x() - 100.123) < 0.01)
  await tick(1000)
  await noteClick('终点前移 0.1 秒')
  await tick(80)
  assert.ok(bubble().findByType('img'))
  assert.equal(reads.at(-1), 59.924)
  assert.equal(bubble().findByType('span').props.children, '终点 · 00:59.9')
  assert.equal(value('终点'), '00:59.9')
  assert.ok(Math.abs(x() - 199.747) < 0.01)
  await tick(1000)
  assert.ok(bubble(), 'the first timeout cannot dismiss a later adjustment')
  await tick(600)
  assert.ok(!bubble())
  await noteClick('起点前移 0.1 秒')
  assert.ok(bubble())
  await noteClick('保存片段')
  assert.ok(!bubble())
  assert.deepEqual(edits, [{ title: '', body: '', tags: [], endMs: 59924 }])
  assert.ok(!controls.some(item => item.command.kind === 'seek'))
})

test('a clip step cannot cross the opposite edge or hide a later pointer preview', async t => {
  const { reads, bubble } = await mountTrimPreview(t, 29950, 30000)
  await noteClick('起点后移 0.1 秒')
  await act(async () => { t.mock.timers.tick(80) })
  assert.equal(reads.at(-1), 29.999)
  await noteClick('终点后移 0.1 秒')
  assert.equal(bubble().findByType('span').props.children, '终点 · 00:30.1')
  await act(async () => button('拖动起点').props.onPointerDown(dragEvent(150)))
  await act(async () => { t.mock.timers.tick(2000) })
  assert.equal(bubble().findByType('span').props.children, '起点 · 00:30.0')
  await act(async () => button('拖动起点').props.onPointerUp(dragEvent(150)))
  assert.ok(!bubble())
})

test('trim previews use each clamped boundary, clear on release or cancellation and never seek', async t => {
  const { reads, bubble } = await mountTrimPreview(t, 2000, 80000)
  const drag = async (edge: string, from: number, to: number) => {
    await act(async () => button('拖动' + edge).props.onPointerDown(dragEvent(from)))
    await act(async () => button('拖动' + edge).props.onPointerMove(dragEvent(to)))
    await act(async () => { t.mock.timers.tick(80) })
    assert.ok(bubble().findByType('img'))
    return bubble().findByType('span').props.children
  }
  assert.equal(await drag('起点', 57, 150), '起点 · 00:30.0')
  await act(async () => button('拖动起点').props.onPointerUp(dragEvent(150)))
  assert.ok(!bubble())
  assert.equal(await drag('终点', 317, 80), '终点 · 00:30.0')
  await act(async () => { t.mock.timers.tick(120) })
  assert.deepEqual(reads, [30, 30.001])
  await act(async () => button('拖动终点').props.onPointerCancel())
  assert.ok(!bubble() && !controls.some(item => item.command.kind === 'seek'))
})

test('playback notes drag handles only appear in the editor and adjust the selected boundary without seeking', async () => {
  const edits: unknown[] = []
  setupNotes({ async list() { return { items: [savedMarker({ startMs: 2000, endMs: 80000 })], total: 1 } },
    async update(_catalog, _ref, patch) { edits.push(patch); return { ...markerRef, revision: 2 } } })
  await mount({ createNodeMock: node => node.props['aria-label'] === '播放进度'
    ? { getBoundingClientRect: () => ({ left: 50, width: 400 }) } : null })
  const handle = (name: string) => renderer!.root.findAllByType('button').find(node => node.props['aria-label'] === name)
  await markerMenu()
  assert.equal(handle('拖动起点'), undefined)
  await noteClick('编辑片段')
  assert.ok(handle('拖动起点') && handle('拖动终点'))
  await act(async () => handle('拖动起点')!.props.onPointerDown(dragEvent(68)))
  await act(async () => handle('拖动起点')!.props.onPointerUp(dragEvent(68)))
  assert.equal(renderer!.root.findByProps({ 'aria-label': '起点' }).props.value, '00:02.0', 'clicking a handle does not retime it')
  await act(async () => handle('拖动起点')!.props.onPointerDown(dragEvent(60)))
  await act(async () => handle('拖动起点')!.props.onPointerMove(dragEvent(150)))
  await act(async () => handle('拖动起点')!.props.onPointerUp(dragEvent(150)))
  const editor = renderer!.root.findByProps({ 'aria-label': '编辑书签或片段' })
  assert.match(renderedText(editor), /00:30\.0–01:20\.0/)
  assert.equal(renderer!.root.findByProps({ 'aria-label': '片段选区' }).props.title, '00:30.0–01:20.0')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '起点' }).props.value, '00:30.0')
  await noteClick('保存片段')
  assert.deepEqual(edits, [{ title: '', body: '', tags: [], startMs: 30000 }])
  assert.ok(!handle('拖动起点') && !controls.some(item => item.command.kind === 'seek'))
})

test('playback notes can pick the last of a thousand coincident marks without a thousand focus stops', async () => {
  const all = Array.from({ length: 1000 }, (_, index) => savedMarker({
    id: crypto.randomUUID(), body: '同点 ' + (index + 1), startMs: 5000
  }))
  setupNotes({ async list({ offset = 0, limit = 50 }) {
    return { items: all.slice(offset, offset + limit), total: all.length }
  } })
  await mount()
  await waitForPlayer(() => !!renderer!.root.findAll(node => node.props['aria-label'] === '书签与片段标记轨').length)
  const track = renderer!.root.findByProps({ 'aria-label': '书签与片段标记轨' })
  assert.ok(track.findAllByType('button').length <= 3)
  await markerMenu()
  const filter = renderer!.root.findByProps({ 'aria-label': '查找重叠标记' })
  await act(async () => filter.props.onChange({ target: { value: '1000' } }))
  await noteClick('选择 同点 1000')
  await noteClick('编辑书签')
  assert.equal(renderer!.root.findByProps({ 'aria-label': '备注' }).props.value, '同点 1000')
})

test('marker navigation stays locked while editing a bookmark', async () => {
  const items = [...overlapping(), savedMarker({ startMs: 12000 })]
  const sent: unknown[] = []
  setupNotes({ async list() { return { items, total: items.length } } })
  fake.playback.playNotes = async input => { sent.push(input); return { ok: true } }
  await mount()
  await noteClick('书签面板')
  await noteSwitch('收起后仍显示标记', false)
  const markers = () => renderer!.root.findByProps({ 'aria-label': '书签与片段标记轨' }).findAllByType('button')
  await markerMenu(2)
  await noteClick('编辑书签')
  await act(async () => markers()[2].props.onClick({ preventDefault() {} }))
  assert.deepEqual(sent, [])
})

test('playback notes single clicks jump by note identity, overlapping clicks ask first, and the context menu also offers a loop', async () => {
  const items = overlapping().concat(savedMarker({ title: '末尾', startMs: 50000, endMs: 54000 }))
  const sent: unknown[] = []
  setupNotes({ async list() { return { items, total: items.length } } })
  fake.playback.playNotes = async input => { sent.push(input); return { ok: true } }
  await mount()
  const buttons = () => renderer!.root.findAll(node => node.props['aria-label'] === '书签与片段标记轨')[0]?.findAllByType('button')
  await waitForPlayer(() => buttons()?.length === 3)
  await act(async () => buttons()[2].props.onClick({ preventDefault() {} }))
  assert.deepEqual(sent[0], { catalogId: 'catalog', mode: 'jump', markerSessionId: 'first', notes: [markerRef] })
  await act(async () => buttons()[0].props.onClick({ preventDefault() {} }))
  assert.equal(sent.length, 1)
  await noteClick('选择 构图')
  assert.deepEqual(sent[1], { catalogId: 'catalog', mode: 'jump', markerSessionId: 'first', notes: [{ ...markerRef, id: items[0].id }] })
  await markerMenu(2)
  await noteClick('循环播放')
  assert.deepEqual(sent[2], { catalogId: 'catalog', mode: 'loop', notes: [markerRef] })
})

test('playback notes at the end of a temporary queue show the range, failed item, and transport choices', async () => {
  await mount()
  const clip = { mode: 'queue' as const, startMs: 15000, endMs: 45000, index: 2, total: 3, canReturn: true,
    failures: [{ index: 1, reason: '位置待确认' }], ended: true }
  await act(async () => changed({ ...snapshot(), clip, paused: true, phase: 'paused', position: 45 }))
  const body = renderedText(renderer!.root)
  assert.match(body, /片段连播.*3.*3.*00:15.*00:45/)
  assert.match(body, /第 2 段.*位置待确认/)
  assert.ok(button('下一段').props.disabled)
  assert.doesNotMatch(body, /继续播放影片/)
  for (const label of ['上一段', '重新播放', '返回原位置', '退出片段模式']) await noteClick(label)
  assert.deepEqual(controls.map(call => call.command), [
    { kind: 'clip', action: 'previous' }, { kind: 'restart' },
    { kind: 'clip', action: 'return' }, { kind: 'clip', action: 'exit' }
  ])
})

test('playback notes indicate the temporary range and clamp slider drafts, commits and keyboard skips to it', async () => {
  await mount()
  const clip = { mode: 'once' as const, startMs: 15000, endMs: 45125, canReturn: false, ended: false }
  await act(async () => changed({ ...snapshot(), clip, position: 18 }))
  const slider = () => renderer!.root.findByProps({ 'aria-label': '播放进度' }).props
  await act(async () => slider().onChange({ target: { value: '90' } }))
  assert.equal(slider().value, 45.125)
  await act(async () => slider().onPointerUp())
  assert.deepEqual(controls.at(-1)?.command, { kind: 'seek', seconds: 45.125 })
  await act(async () => changed({ ...snapshot(), clip, position: 45.125 }))
  await act(async () => slider().onKeyDown(seekKey('ArrowLeft', { shiftKey: true })))
  await act(async () => slider().onKeyDown(seekKey('ArrowLeft')))
  assert.deepEqual(controls.at(-1)?.command, { kind: 'seek', seconds: 15 })
  assert.match(renderer!.root.findByProps({ 'aria-label': '当前片段区间' }).props.title, /00:15.*00:45.125/)
})

test('notes close across fullscreen, docking, resuming the same film and advancing to the next film', async () => {
  setupNotes()
  await mount()
  const closed = () => {
    assert.equal(button('书签面板').props['aria-expanded'], false)
    assert.equal(renderer!.root.findAllByType('aside').length, 0)
  }
  await noteClick('书签面板')
  await act(async () => changed({ ...snapshot(), position: 9, phase: 'paused', paused: true }))
  assert.equal(button('书签面板').props['aria-expanded'], true, 'ordinary progress and pause keep notes open')
  await act(async () => changed({ ...snapshot(), presentation: 'fullscreen' }))
  closed()
  await noteClick('书签面板')
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => changed(snapshot()))
  closed()
  await noteClick('书签面板')
  await act(async () => changed(null))
  await act(async () => changed({ ...snapshot('second'), phase: 'paused', paused: true, resumePosition: 41 }))
  assert.ok(button('继续 00:00:41'))
  closed()
  await noteClick('书签面板')
  await act(async () => changed({ ...snapshot('third'), previousFilmSessionId: 'second' }))
  closed()
  assert.deepEqual(controls, [])
})

test('notes and settings switch directly and closing either returns to the video', async () => {
  setupNotes()
  await mount()
  await noteClick('书签面板')
  const shown = () => renderer!.root.findAllByType('aside').map(panel => panel.props['aria-label'])
  assert.deepEqual(shown(), ['书签与片段'])
  await options()
  assert.deepEqual(shown(), ['播放设置'])
  assert.equal(button('书签面板').props['aria-pressed'], false)
  await noteKey('i')
  assert.doesNotMatch(renderedText(renderer!.root), /已设起点/)
  await noteClick('关闭播放设置')
  assert.deepEqual(shown(), [])
  await options()
  await noteClick('书签面板')
  assert.deepEqual(shown(), ['书签与片段'])
  assert.equal(button('播放设置').props['aria-pressed'], false)
  await noteClick('关闭书签面板')
  assert.deepEqual(shown(), [])
  assert.deepEqual(controls, [])
})

test('a delayed pause for note editing cannot replace settings after the user switches panels', async () => {
  const marker = savedMarker({ title: '远景', startMs: 1000, endMs: 6000 })
  setupNotes({ list: async () => ({ items: [marker], total: 1 }) })
  await mount()
  let paused!: () => void
  sendControl = () => new Promise(resolve => { paused = resolve })
  await noteClick('书签面板')
  await waitForPlayer(() => renderedText(renderer!.root).includes('远景'))
  await act(async () => renderer!.root.findByProps({ 'data-note-id': marker.id }).props.onClick())
  await act(async () => { void button('编辑片段').props.onClick() })
  await options()
  await act(async () => paused())
  assert.equal(button('播放设置').props['aria-expanded'], true)
  assert.equal(button('书签面板').props['aria-expanded'], false)
  await noteClick('书签面板')
  assert.ok(button('选取片段'))
})

test('the queue and notes can replace one another without restoring the previous panel', async () => {
  setupNotes()
  withFilmQueue()
  await mount()
  await noteClick('书签面板')
  await noteKey('p')
  assert.equal(button('正在播放').props['aria-expanded'], true)
  assert.equal(button('书签面板').props['aria-expanded'], false)
  await noteClick('书签面板')
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.equal(button('书签面板').props['aria-expanded'], true)
  await noteKey('Escape')
  assert.equal(button('书签面板').props['aria-expanded'], false)
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.deepEqual(controls, [])
})

test('opening the bookmark panel never requests or displays film notes', async () => {
  const queries: unknown[] = []
  setupNotes({ list: async query => {
    queries.push(query.kind)
    return { items: [], total: 0 }
  } })
  await mount()
  await noteClick('书签面板')
  await waitForPlayer(() => renderedText(renderer!.root).includes('当前盘0 条'))
  assert.ok(queries.length && !queries.includes('film'))
  assert.doesNotMatch(renderedText(renderer!.root), /写笔记|插入图片/)
})

test('reading a clip preserves playback, editing pauses, cancel returns to detail and Escape restores the list', async () => {
  const marker = savedMarker({ title: '远景', startMs: 1000, endMs: 6000 })
  setupNotes({ list: async () => ({ items: [marker], total: 1 }) })
  await mount()
  await noteClick('书签面板')
  await waitForPlayer(() => renderedText(renderer!.root).includes('远景'))
  const card = () => renderer!.root.findAllByType('button').find(node => node.props['data-note-id'] === marker.id)
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '从起点播放' }).length, 0)
  await act(async () => card()!.props.onClick())
  assert.equal(controls.length, 0)
  assert.ok(button('仅播放此段'))
  assert.ok(button('循环播放'))
  assert.ok(button('返回书签列表'))
  await noteClick('编辑片段')
  assert.deepEqual(controls.map(item => item.command), [{ kind: 'pause', paused: true }])
  assert.equal(renderer!.root.findByProps({ 'aria-label': '片段标题' }).props.value, '远景')
  assert.ok(button('拖动起点'))
  assert.ok(button('拖动终点'))
  await noteClick('取消')
  assert.equal(button('书签面板').props['aria-pressed'], true)
  assert.deepEqual(controls.at(-1)?.command, { kind: 'pause', paused: false })
  assert.ok(button('返回书签列表'))
  await noteKey('Escape')
  assert.ok(card())
  await noteKey('Escape')
  assert.equal(button('书签面板').props['aria-pressed'], false)
})

test('unnamed editions in the playback note panel use the same default-first numbering as film detail', async () => {
  setupNotes()
  getDetail = async () => {
    const video = detail([3, 4])
    Object.assign(video.resources[0], { is_primary: 0 })
    Object.assign(video.resources[1], { is_primary: 1 })
    return video
  }
  await mount()
  await noteClick('书签面板')
  await waitForPlayer(() => renderedText(renderer!.root).includes('当前盘'))
  assert.match(renderedText(renderer!.root), /版本 2/)
})

test('a failed temporary queue shows the skipped intervals and a return option without starting normal playback', async () => {
  setupNotes()
  await mount()
  await act(async () => changed({ ...snapshot(), phase: 'error', error: '当前片段无法打开', paused: true,
    clip: { mode: 'queue', startMs: 3500, endMs: 5900, ended: true, canReturn: true, index: 1, total: 2,
      failures: [{ index: 0, reason: '原资源缺失' }, { index: 1, reason: '格式错误' }] } }))
  const text = renderedText(renderer!.root)
  assert.match(text, /已跳过 2 段.*第 1 段 原资源缺失.*第 2 段 格式错误/)
  assert.doesNotMatch(text, /重试所选资源|外部播放器/)
  assert.ok(button('关闭播放器'))
  await noteClick('返回原位置')
  assert.deepEqual(controls.at(-1)?.command, { kind: 'clip', action: 'return' })
})

test('playback notes keyboard nudging a point stops at the last playable millisecond without seeking', async () => {
  setupNotes({ async list() { return { items: [savedMarker({ startMs: 119850 })], total: 1 } } })
  await mount()
  await markerMenu()
  await noteClick('编辑书签')
  const nudge = () => act(async () => button('拖动起点').props.onKeyDown({
    key: 'ArrowRight', preventDefault() {}, stopPropagation() {}
  }))
  const start = () => renderer!.root.findByProps({ 'aria-label': '位置' }).props.value
  await nudge()
  assert.equal(start(), '01:59.95')
  await nudge()
  assert.equal(start(), '01:59.999')
  assert.ok(!controls.some(item => item.command.kind === 'seek'))
})

test('playback notes wait for the save result before dismissing the selection or resuming playback', async () => {
  let done!: (value: typeof markerRef) => void
  setupNotes({ async create() { return new Promise<typeof markerRef>(resolve => { done = resolve }) } })
  await mount()
  await noteKey('i')
  await act(async () => changed({ ...snapshot(), position: 4 }))
  await noteKey('o')
  await act(async () => { void button('保存片段').props.onClick({}) })
  await noteKey('Escape')
  // The editor prepares the operation asynchronously before issuing the write.
  await waitForPlayer(() => typeof done === 'function')
  assert.ok(button('书签面板').props.disabled)
  assert.ok(button('播放设置').props.disabled)
  await noteClick('视频画面，关闭书签面板')
  assert.equal(renderer!.root.findAllByType('textarea').length, 1)
  assert.deepEqual(controls.map(call => call.command), [{ kind: 'pause', paused: true }])
  await act(async () => done(markerRef))
  assert.equal(renderer!.root.findAllByType('textarea').length, 0)
  assert.deepEqual(controls.map(call => call.command), [{ kind: 'pause', paused: true }, { kind: 'pause', paused: false }])
})

function withFilmQueue(initial: Partial<FilmQueueState> = {}) {
  const state: FilmQueueState = { catalogId: 'catalog', revision: 1, total: 3, index: 1, current: target,
    shuffle: false, repeat: 'off', ended: false, blocked: false, failures: [], ...initial }
  const calls: FilmQueueCommand[] = []
  let publish = (_state: FilmQueueState) => {}
  const rows = [1, 2, 3].map((id, index) => ({ id, videoId: id, libraryId: 1, position: index + 1,
    resourceId: id === 2 ? target.resourceId : undefined, code: 'AB-' + id, title: '影片' + id, durationSeconds: 81, versionName: '原版', unavailable: null })) as FilmQueueRow[]
  const pages: unknown[] = []
  fake.filmQueue = {
    state: async () => state,
    onChanged: listener => { publish = listener; return () => {} },
    command: async command => { calls.push(command); return { ok: true } },
    page: async query => {
      pages.push(query)
      const items = rows.filter(row => (!query.next || row.id === 3) && (!query.videoId || row.id === query.videoId) && (!query.search || row.code?.includes(query.search)))
      return { items, total: items.length, offset: 0 }
    }
  } as ElectronApi['filmQueue']
  return { calls, pages, change: (patch: Partial<FilmQueueState>) => publish({ ...state, ...patch }) }
}

test('film navigation follows the same queue in expanded, fullscreen and docked playback, including keyboard shortcuts', async () => {
  const { calls, change } = withFilmQueue()
  await mount()
  for (const presentation of ['expanded', 'fullscreen', 'docked'] as const) {
    await act(async () => changed({ ...snapshot(), presentation }))
    assert.equal(button('正在播放').props['aria-expanded'], false)
    await act(async () => button('上一部').props.onClick())
    await act(async () => button('下一部').props.onClick())
    assert.deepEqual(calls.splice(0), ['previous', 'next'].map(action => ({ catalogId: 'catalog', action })))
    for (const key of ['P', 'N']) await act(async () => {
      window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, shiftKey: true }))
    })
    assert.deepEqual(calls.splice(0).map(c => c.action), presentation === 'docked' ? [] : ['previous', 'next'])
  }
  await act(async () => change({ total: 1, index: 0 }))
  assert.equal(renderer!.root.findAllByType('button').filter(node => ['上一部', '下一部'].includes(node.props['aria-label'])).length, 0)
  button('正在播放')
})

test('P swaps settings for a searchable film panel and Escape dismisses it before changing presentation', async () => {
  const { calls } = withFilmQueue()
  await mount()
  await options()
  const key = async (key: string, composing = false) => act(async () => {
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, isComposing: composing }))
  })
  await key('p', true)
  assert.equal(button('正在播放').props['aria-expanded'], false)
  await key('p')
  assert.equal(button('播放设置').props['aria-expanded'], false)
  assert.equal(button('正在播放').props['aria-expanded'], true)
  assert.equal(calls[0].action, 'refresh')
  assert.match(renderedText(renderer!.root), /AB-2.*影片2.*01:21/)
  const search = renderer!.root.findByProps({ 'aria-label': '搜索队列影片' })
  await act(async () => search.props.onChange({ target: { value: 'AB-3' } }))
  await waitForPlayer(() => !renderedText(renderer!.root).includes('AB-2') && renderedText(renderer!.root).includes('AB-3'))
  await act(async () => button('播放 AB-3').props.onClick())
  assert.deepEqual(calls.at(-1), { action: 'pick', catalogId: 'catalog', videoId: 3 })
  await act(async () => button('定位当前影片').props.onClick())
  assert.match(renderedText(renderer!.root), /AB-2/)
  await key('Escape')
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.deepEqual(controls, [])
})

test('panel selection can move a group at once and persists across the handoff without retaining a film-specific source', async () => {
  const { calls } = withFilmQueue()
  await mount()
  await act(async () => button('正在播放').props.onClick())
  for (const id of [3, 1]) {
    const box = renderer!.root.findAllByType('input').find(node => node.props['aria-label'] === '选择 AB-' + id)
    assert.ok(box)
    await act(async () => box.props.onClick({ shiftKey: false }))
  }
  assert.match(renderedText(renderer!.root), /已选择 2 部/)
  await act(async () => button('移至队首').props.onClick())
  assert.deepEqual(calls.at(-1), { catalogId: 'catalog', action: 'move', videoIds: [3, 1], beforeId: 'start' })
  assert.doesNotMatch(renderedText(renderer!.root), /已选择/)
  await act(async () => changed({ ...snapshot('second'), previousFilmSessionId: 'first' }))
  assert.equal(button('正在播放').props['aria-expanded'], true)
  await options()
  assert.equal(button('正在播放').props['aria-expanded'], false)
  await act(async () => source().props.onChange({ target: { value: '4' } }))
  assert.deepEqual(calls.at(-1), { catalogId: 'catalog', action: 'version', entry: { ...target, resourceId: 4 } })
  assert.deepEqual(opened, [])
})

test('film panel exposes keyboard alternatives to dragging and docked dismissal keeps the page available', async () => {
  withFilmQueue()
  await mount()
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  await act(async () => button('正在播放').props.onClick())
  assert.equal(interactionLayers.hasModal(), false)
  assert.equal(button('AB-2 更多操作').props['aria-haspopup'], 'menu')
  assert.ok(renderer!.root.findAll(item => item.props.title === '拖动调序').length)
  await act(async () => { window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })) })
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.deepEqual(controls, [])
})

test('the next-film preview reads the target only once per version, updates seconds, and offers immediate play or cancellation', async () => {
  const { calls, pages, change } = withFilmQueue()
  await mount()
  await act(async () => changed({ ...snapshot(), phase: 'ended' }))
  const target = { libraryId: 1, videoId: 3 }
  for (const seconds of [5, 4]) {
    await act(async () => change({ countdown: { target: { ...target }, seconds } }))
    const body = renderedText(renderer!.root)
    assert.match(body, new RegExp(seconds + ' 秒后'))
    assert.match(body, /AB-3.*影片3.*原版.*01:21/)
  }
  assert.deepEqual(pages, [{ catalogId: 'catalog', videoId: 3 }])
  await act(async () => button('立即播放').props.onClick())
  await act(async () => changed({ ...snapshot(), phase: 'ended', presentation: 'docked' }))
  await act(async () => button('取消连播').props.onClick())
  assert.deepEqual(calls.map(c => c.action), ['playNow', 'cancelCountdown'])
  await act(async () => change({ countdown: { target: { ...target, resourceId: 33 }, seconds: 5 } }))
  assert.equal(pages.length, 2)
  await act(async () => change({ ended: true }))
  assert.match(renderedText(renderer!.root), /播放完毕/)
  await act(async () => button('重新播放').props.onClick())
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '随机播放' }).length, 0)
  assert.equal(calls.at(-1)?.action, 'restart')
  button('清空队列')
})

test('building a selection can be cancelled before any decoder exists, with no stale progress after cancellation', async () => {
  const { change, calls } = withFilmQueue()
  await mount()
  await act(async () => { changed(null); change({ build: { done: 600, total: 10000 } }) })
  assert.match(renderedText(renderer!.root), /600.*10000/)
  await act(async () => button('取消建立').props.onClick())
  assert.deepEqual(calls, [{ catalogId: 'catalog', action: 'cancelBuild' }])
  await act(async () => change({ build: undefined }))
  assert.doesNotMatch(renderedText(renderer!.root), /正在建立播放队列/)
  button('正在播放')
})

test('skipped films show causes and a five-skip pause, while a disconnected catalog has a distinct notice', async () => {
  const { change } = withFilmQueue()
  await mount()
  const failures = Array.from({ length: 5 }, (_, index) => ({ videoId: index + 10, reason: '指定版本已失效' }))
  await act(async () => change({ failures, blocked: true }))
  assert.match(renderedText(renderer!.root), /连播已暂停.*已跳过 5 部/)
  assert.match(renderedText(renderer!.root.findByType('details')), /指定版本已失效/)
  await act(async () => change({ failures: [], blocked: true, blockedReason: '资料库当前不可用，请检查连接后重试' }))
  assert.match(renderedText(renderer!.root), /连播已暂停.*资料库当前不可用/)
  assert.doesNotMatch(renderedText(renderer!.root), /已跳过/)
})

test('library changes coalesce into a single refresh even with the player docked or stopped, without an idle poll', async () => {
  const { calls } = withFilmQueue()
  await mount()
  await act(async () => changed(null))
  const { invalidateAllLibraryQueries } = await import('../query/invalidateLibraryQueries')
  const client = new QueryClient()
  invalidateAllLibraryQueries(client)
  invalidateAllLibraryQueries(client)
  await waitForPlayer(() => calls.length > 0)
  assert.deepEqual(calls.splice(0), [{ action: 'refresh', catalogId: 'catalog' }])
  window.dispatchEvent(new Event('builtin-playlist-changed'))
  await waitForPlayer(() => calls.length > 0)
  assert.deepEqual(calls.splice(0), [{ action: 'refresh', catalogId: 'catalog' }])
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
  assert.deepEqual(calls, [])
})

test('a film playback error leaves the queue reachable without automatically changing films', async () => {
  const { calls } = withFilmQueue()
  await mount()
  await act(async () => changed({ ...snapshot(), phase: 'error', error: '播放失败' }))
  assert.equal(calls.length, 0)
  await act(async () => button('正在播放').props.onClick())
  assert.match(renderedText(renderer!.root), /AB-3/)
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'N', shiftKey: true }))
  })
  assert.equal(calls.at(-1)?.action, 'next')
})

test('without a session the selected film stays visible until the last removal, with separate docked and expanded starts', async () => {
  const { calls, change } = withFilmQueue()
  await mount()
  await act(async () => changed(null))
  assert.match(renderedText(renderer!.root), /AB-2/)
  assert.ok(renderer!.root.findByProps({ 'aria-label': '播放进度' }).props.disabled)
  assert.match(button('正在播放').props.title, /2.*3/)
  await act(async () => button('播放').props.onClick())
  await act(async () => button('展开播放').props.onClick())
  assert.deepEqual(calls, ['docked', 'expanded'].map(presentation =>
    ({ catalogId: 'catalog', action: 'pick', videoId: 2, presentation })))
  await act(async () => change({ total: 0, current: null, index: -1 }))
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '内置播放器' }).length, 0)
})

test('P opens the waiting queue from the page and closes it without touching playback', async () => {
  withFilmQueue()
  await mount()
  await act(async () => changed(null))
  for (const open of [true, false]) {
    await noteKey('p')
    assert.equal(button('正在播放').props['aria-expanded'], open)
  }
  assert.deepEqual(controls, [])
})

test('a video click dismisses the queue before toggling playback, ordinary outside clicks keep their default action', async () => {
  withFilmQueue()
  await mount()
  await noteKey('p')
  const picture = renderer!.root.findAllByType('button').find(node => node.props['aria-label']?.startsWith('视频画面'))!
  await act(async () => picture.props.onClick({ detail: 0 }))
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.deepEqual(controls, [])
  await noteKey('p')
  const outside = new Event('click', { cancelable: true })
  await act(async () => { window.dispatchEvent(outside) })
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.equal(outside.defaultPrevented, false)
})

test('the queue distinguishes playing, paused, waiting and failed rows and reports matches independently', async () => {
  const { change } = withFilmQueue()
  await mount()
  await noteKey('p')
  const info = () => button('播放 AB-2').props['aria-description']
  assert.match(info(), /播放中/)
  await act(async () => changed({ ...snapshot(), paused: true, phase: 'paused' }))
  assert.match(info(), /已暂停/)
  await act(async () => changed(null))
  assert.match(info(), /待播/)
  await act(async () => change({ manualFailure: { videoId: 2, reason: '文件缺失' } }))
  assert.match(info(), /文件缺失/)
  const search = renderer!.root.findByProps({ 'aria-label': '搜索队列影片' })
  await act(async () => search.props.onChange({ target: { value: 'AB-1' } }))
  await waitForPlayer(() => renderedText(renderer!.root).includes('匹配 1 部'))
  await act(async () => button('清空搜索').props.onClick())
  button('播放 AB-3')
})

test('the dock switches to clip transport and opens only its queue even with an empty film list', async () => {
  setupNotes()
  await mount()
  const clip = { mode: 'queue' as const, index: 1, total: 3, queueId: 'one', startMs: 2000, endMs: 4500, ended: false, canReturn: false }
  fake.playback.noteQueue = async () => ({ mode: 'queue', catalogId: 'catalog', notes: [markerRef] })
  await act(async () => changed({ ...snapshot(), presentation: 'docked', clip }))
  const range = renderer!.root.findByProps({ 'aria-label': '播放进度' })
  assert.deepEqual([range.props.min, range.props.max], [2, 4.5])
  await noteClick('下一段')
  assert.deepEqual(controls.at(-1)?.command, { kind: 'clip', action: 'next' })
  assert.match(button('播放队列').props.title, /2.*3/)
  await noteKey('p')
  button('关闭队列')
  await noteKey('Escape')
  assert.equal(button('播放队列').props['aria-expanded'], false)
  await act(async () => changed({ ...snapshot(), presentation: 'docked', phase: 'paused', paused: true, clip: { ...clip, ended: true } }))
  await noteClick('重新播放')
  assert.deepEqual(controls.at(-1)?.command, { kind: 'restart' })
  await act(async () => changed({ ...snapshot(), clip: { ...clip, mode: 'once' } }))
  assert.equal(renderer!.root.findAllByProps({ 'aria-label': '播放队列' }).length, 0)
})

test('clip search filters the displayed round, keeping the full index and using identity for removal', async () => {
  const rows = ['开场', '对白', '尾声'].map((title, i) => ({
    ...markerRef, id: String(i) + markerRef.id.slice(1), title, libraryId: 1, videoId: 2, resourceId: 3,
    videoTitle: '影片', startMs: 2000, endMs: 5000
  }))
  setupNotes({ queue: async () => [rows[2]] })
  fake.playback.noteQueue = async () => ({ mode: 'queue', catalogId: 'catalog', notes: rows })
  await mount()
  const clip = { mode: 'queue' as const, index: 1, total: 3, queueId: 'round', startMs: 2000, endMs: 5000, ended: false, canReturn: false }
  await act(async () => changed({ ...snapshot(), clip }))
  await noteKey('p')
  const search = renderer!.root.findByProps({ 'aria-label': '搜索队列片段' })
  await act(async () => search.props.onChange({ target: { value: '备注内容' } }))
  await waitForPlayer(() => renderedText(renderer!.root).includes('匹配 1 段'))
  assert.doesNotMatch(renderedText(renderer!.root), /开场/)
  await noteClick('第 3 段 尾声')
  assert.deepEqual(controls.at(-1)?.command, { kind: 'clip', action: 'pick', queueId: 'round', noteId: rows[2].id })
  await noteClick('移出第 3 段')
  assert.deepEqual(controls.at(-1)?.command, { kind: 'clip', action: 'remove', queueId: 'round', noteId: rows[2].id })
})

test('a disconnected waiting queue keeps its bar, disables start and ignores stale cover reads until reconnect', async () => {
  const { change, pages } = withFilmQueue({ offline: true })
  await mount()
  await act(async () => changed(null))
  assert.ok(button('播放').props.disabled)
  assert.match(renderedText(renderer!.root), /连接异常/)
  assert.equal(pages.length, 0)
  await act(async () => change({ offline: false, revision: 2 }))
  assert.equal(button('播放').props.disabled, false)
  assert.match(renderedText(renderer!.root), /AB-2/)
  assert.equal(controls.length, 0)
})

test('viewing a waiting row from search keeps the underlying search and dismisses the queue', async () => {
  withFilmQueue()
  await mount(undefined, '/search?q=AB')
  await act(async () => changed(null))
  await act(async () => button('正在播放').props.onClick())
  const { RowActionMenu } = await import('../components/RowActionMenu')
  const menu = renderer!.root.findAllByType(RowActionMenu).find(node => node.props.identity === 'AB-3')!
  await act(async () => menu.props.items.find((item: { label: string }) => item.label === '查看详情').run())
  assert.match(currentLocation, /^\/search\/video\/3\?q=AB/)
  assert.equal(button('正在播放').props['aria-expanded'], false)
  assert.deepEqual(controls, [])
})

test('hover reveals the next film without starting it or fetching a page of covers', async () => {
  const { pages, calls } = withFilmQueue()
  await mount()
  await act(async () => changed(null))
  assert.equal(pages.length, 1)
  await act(async () => button('下一部').props.onMouseEnter())
  assert.match(button('下一部').props.title, /AB-3.*影片3/)
  assert.deepEqual(pages.at(-1), { catalogId: 'catalog', next: true })
  assert.deepEqual(calls, [])
})

test('starting playback from the waiting panel keeps the search until dismissal', async () => {
  withFilmQueue()
  await mount()
  await act(async () => changed(null))
  await act(async () => button('正在播放').props.onClick())
  const search = () => renderer!.root.findByProps({ 'aria-label': '搜索队列影片' })
  await act(async () => search().props.onChange({ target: { value: 'AB' } }))
  await waitForPlayer(() => renderedText(renderer!.root).includes('匹配 3 部'))
  await act(async () => button('播放 AB-2').props.onClick())
  await act(async () => changed({ ...snapshot(), presentation: 'docked' }))
  assert.equal(search().props.value, 'AB')
  await act(async () => changed(null))
  assert.equal(search().props.value, 'AB')
})

test('a failed manual pick names the other film and retries that film without moving the waiting selection', async () => {
  const { calls } = withFilmQueue({ manualFailure: { videoId: 3, reason: '文件缺失' } })
  await mount()
  await act(async () => changed(null))
  assert.match(renderedText(renderer!.root), /AB-2.*AB-3.*文件缺失/)
  await act(async () => button('重试').props.onClick())
  assert.deepEqual(calls, [{ catalogId: 'catalog', action: 'pick', videoId: 3 }])
})
