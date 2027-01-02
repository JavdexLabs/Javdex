import type { VideoNote } from '@shared/videoNotes'
import assert from 'node:assert/strict'
import { FilmQueueStore } from './filmQueueStore'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PlaybackControl, PlaybackSnapshot, PlaybackTarget } from '@shared/desktop/playback'
import { createPlaybackSession } from './playbackSession'
import type { NativePlayback, NativePlaybackState } from './nativePlayback'
import type { PlaybackSource } from './playbackSource'
import { playbackControlSchema, playbackViewportSchema } from './playbackSchemas'

const target: PlaybackTarget = { libraryId: 1, videoId: 2, resourceId: 3 }
function fixture(volume?: { read(): Promise<number>; remember(value: number): void }, progress?: Parameters<typeof createPlaybackSession>[0]['progress'], prepareNative?: () => Promise<void>,
  discs?: Parameters<typeof createPlaybackSession>[0]['discs'],
  qualityDetected?: Parameters<typeof createPlaybackSession>[0]['qualityDetected']) {
  const events: Array<PlaybackSnapshot | null> = []
  const loads: string[] = []
  const loadOptions: Array<Parameters<NativePlayback['load']>[1]> = []
  const commands: PlaybackControl[] = []
  const viewports: Array<{ visible: boolean; width: number }> = []
  const presentations: string[] = []
  const awake: boolean[] = []
  const navigations: string[] = []
  const released: PlaybackSource[] = []
  const endings: Array<string | undefined> = []
  let starts = 0
  let resolves = 0
  let destroys = 0
  let focuses = 0
  let time = 1000000
  let allowPreload = true
  let raw: NativePlaybackState = { alive: true, loadedFiles: 1, pause: false, seekable: true, duration: 120, 'time-pos': 0, presentedFrames: 0 }
  const native: NativePlayback = {
    create() {}, load: (locator, options) => { loads.push(locator); loadOptions.push(options); raw.pause = options?.paused ?? false }, command: value => { commands.push(value) },
    read: () => raw, viewport: (rect, visible, _state) => { viewports.push({ visible, width: rect.width }) },
    render() {}, addSubtitle() {}, destroy: () => { destroys++ }
  }
  let resolve = async (input: PlaybackTarget): Promise<PlaybackSource> => ({ target: input, title: 'Synthetic', mode: 'remote',
    locator: 'https://server.invalid/play?token=private', identityKey: 'catalog', revision: 'revision', resumeKey: 'resume-key' })
  let validate = async (_source: PlaybackSource): Promise<void> => {}
  let readNote: (catalogId: string, id: string) => Promise<VideoNote | null> = async () => null
  const session = createPlaybackSession({ native, prepareNative, discs, qualityDetected,
    canPreloadClip: () => allowPreload,
    readNoteSource: async (_catalog, input) =>
      input.key === 'a'.repeat(32) ? { target: { ...target, resourceId: input.resourceId }, revision: 'revision' } : null,
    readNote: (catalog, id) => readNote(catalog, id),
    resolve: input => { resolves++; return resolve(input) }, validate: source => validate(source),
    release: source => { released.push(source) }, ending: next => { endings.push(next) },
    changed: state => events.push(state), presentation: value => { presentations.push(value) }, started: async () => { starts++ }, awake: value => { awake.push(value) },
    windowSize: () => ({ width: 1000, height: 700 }),
    focusControls: () => { focuses++ },
    readVolume: volume?.read, volumeChanged: volume?.remember, progress, now: () => time
  })
  return { session, native, released, notes: (read: typeof readNote) => { readNote = read }, endings: () => endings.length, subtitleHandoffs: endings, loads, loadOptions, commands, events, viewports, presentations, awake, navigations, advance: (ms: number) => { time += ms }, starts: () => starts, resolves: () => resolves, destroys: () => destroys, focuses: () => focuses,
    raw: (patch: Partial<NativePlaybackState>) => { raw = { ...raw, ...patch } },
    pressure: (busy: boolean) => { allowPreload = !busy },
    resolve: (next: typeof resolve) => { resolve = next }, validate: (next: typeof validate) => { validate = next } }
}
test('VR follows the resource label, allows manual choice and forgets the view on replacement', async () => {
  const f = fixture()
  let resourceId = 3
  const view = { mode: 'vr360', layout: 'tb', yaw: 81, pitch: 12 } as const
  for (const projection of ['vr180', 'vr360', 'vr', 'flat', null, undefined] as const) {
    f.resolve(async input => ({ target: input, title: 'Synthetic', mode: 'local', locator: 'test.mp4',
      identityKey: 'catalog', revision: 'revision', resumeKey: 'local', projection }))
    f.commands.length = 0
    await f.session.open({ ...target, resourceId: resourceId++ })
    const state = f.session.snapshot()!
    const automatic = projection === 'vr180' || projection === 'vr360'
    const expected = { mode: automatic ? projection : 'flat', layout: projection === 'vr180' ? 'sbs' : 'mono', yaw: 0, pitch: 0 }
    assert.deepEqual(state.vrView, expected)
    assert.deepEqual(f.commands.filter(c => c.kind === 'vr-view'), automatic ? [{ kind: 'vr-view', view: expected }] : [])
    f.session.control(state.sessionId, { kind: 'vr-view', view })
    assert.deepEqual(f.session.snapshot()?.vrView, view)
    assert.deepEqual(f.commands.at(-1), { kind: 'vr-view', view })
    const count = f.commands.length
    f.session.control(state.sessionId, { kind: 'presentation', value: 'docked' })
    f.session.control(state.sessionId, { kind: 'vr-view', view: { ...view, yaw: 0 } })
    assert.equal(f.commands.length, count)
  }
})

test('VR control accepts bounded angles and only supported projection and eye layout values', () => {
  const view = { mode: 'vr180', layout: 'sbs', yaw: -180, pitch: 90 }
  assert.ok(playbackControlSchema.safeParse({ kind: 'vr-view', view }).success)
  for (const patch of [{ mode: 'vr' }, { layout: 'anything' }, { yaw: 181 }, { pitch: -91 }, { pitch: NaN }, { fov: 60 }]) {
    assert.equal(playbackControlSchema.safeParse({ kind: 'vr-view', view: { ...view, ...patch } }).success, false)
  }
})

test('cancelling graphics readiness cannot resolve a media grant or create a late session', async () => {
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const f = fixture(undefined, undefined, () => pending)
  const opening = f.session.open(target)
  assert.equal(f.resolves(), 0)
  f.session.stop(); ready()
  assert.equal(await opening, false)
  assert.equal(f.resolves(), 0); assert.equal(f.loads.length, 0); assert.equal(f.session.snapshot(), null)
  assert.equal(f.focuses(), 0); assert.deepEqual(f.presentations, []); assert.deepEqual(f.events, [])
})

test('the latest open wins while graphics readiness is pending', async () => {
  let ready!: () => void
  const pending = new Promise<void>(resolve => { ready = resolve })
  const f = fixture(undefined, undefined, () => pending), newer = { ...target, videoId: 4, resourceId: 5 }
  const first = f.session.open(target), second = f.session.open(newer)
  ready()
  assert.equal(await first, false); assert.equal(await second, true)
  assert.equal(f.resolves(), 1); assert.equal(f.loads.length, 1)
  assert.deepEqual(f.session.snapshot()!.target, newer)
})

for (const mode of ['strm', 'direct'] as const) test(`${mode} loads the complete URL in the native owner without exposing it in playback state`, async () => {
  const f = fixture()
  const locator = 'https://video.invalid/play?token=private'
  f.resolve(async input => ({ target: input, title: 'Stream', mode, locator,
    identityKey: 'catalog', revision: 'revision', resumeKey: 'resume-key' }))
  assert.equal(await f.session.open(target), true)
  assert.deepEqual(f.loads, [locator])
  assert.equal(f.session.snapshot()?.source, mode)
  f.raw({ error: `Cannot read ${locator}`, errorKind: 'format' })
  f.session.tick()
  assert.match(f.session.snapshot()!.error!, mode === 'strm' ? /无法读取 STRM 视频流/ : /无法读取视频直链/)
  assert.doesNotMatch(JSON.stringify(f.events), /video\.invalid|token=private/)
})

test('remote playback defaults to network previews and applies changes to the current and next video', async () => {
  const { session } = fixture()
  await session.open(target)
  assert.equal(session.snapshot()?.networkSeekPreview, true)
  session.setNetworkSeekPreview(false)
  assert.equal(session.snapshot()?.networkSeekPreview, false)
  await session.open({ ...target, videoId: 4, resourceId: 5 })
  assert.equal(session.snapshot()?.networkSeekPreview, false)
  session.setNetworkSeekPreview(true)
  assert.equal(session.snapshot()?.networkSeekPreview, true)
})

test('track projection retains bounded container channel hints and never external filenames', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ 'track-list': JSON.stringify([
    { id: 1, type: 'audio', title: 'Main', lang: 'eng', codec: 'aac', 'demux-channel-count': 2, selected: true },
    { id: 2, type: 'audio', title: 'Dub', lang: 'jpn', codec: 'ac3', 'demux-channel-count': 6 },
    ...[0, -1, 2.5, 1000000, '6', null].map((count, index) => ({ id: index + 3, type: 'audio', 'demux-channel-count': count })),
    { id: 1, type: 'sub', codec: 'ass', 'demux-channel-count': 2, 'external-filename': '/private/subtitle.ass' }
  ]) })
  f.session.tick()
  const state = f.session.snapshot()!
  assert.deepEqual(state.tracks.map(track => track.channelCountHint),
    [2, 6, null, null, null, null, null, null, null])
  assert.equal(JSON.stringify(state).includes('/private/subtitle.ass'), false)
})

test('automatic CPU decoder replacement refreshes its opening deadline once, not on every observation', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ playbackMode: 'gpu' }); f.session.tick(); f.advance(31000)
  f.raw({ playbackMode: 'cpu', playbackFallback: true, loadedFiles: 0 }); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'opening')
  f.advance(29000); f.session.tick(); assert.equal(f.session.snapshot()!.phase, 'opening')
  f.advance(1001); f.session.tick(); assert.equal(f.session.snapshot()!.phase, 'error')
})

test('ordinary or forced CPU loading still has the original bounded opening deadline', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ playbackMode: 'cpu', playbackFallback: false, loadedFiles: 0 })
  f.advance(31000); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'error')
})

for (const codec of ['hdmv_pgs_subtitle', 'ass', 'subrip']) test(`paused ${codec} refresh waits for selection feedback and keeps the intended position rather than the reinit clock`, async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  f.raw({ pause: true, 'time-pos': 12, 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec, selected: false }]) })
  f.session.tick()
  const before = f.commands.length
  f.session.control(id, { kind: 'track', type: 'sub', id: 1 })
  assert.deepEqual(f.commands.slice(before), [{ kind: 'track', type: 'sub', id: 1 }], 'do not race a seek against decoder selection')
  assert.equal(f.session.snapshot()!.paused, true)
  assert.equal(f.session.snapshot()!.seeking, true)
  f.session.tick()
  assert.deepEqual(f.commands.slice(before), [{ kind: 'track', type: 'sub', id: 1 }], 'old track feedback must not dispatch a refresh')
  f.raw({ 'time-pos': 10.417, 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec, selected: true }]) })
  f.session.tick()
  assert.deepEqual(f.commands.slice(before), [{ kind: 'track', type: 'sub', id: 1 }, { kind: 'seek', seconds: 12 }])
  f.raw({ 'time-pos': 12 }); f.session.tick()
  assert.equal(f.session.snapshot()!.seeking, false)
  assert.equal(f.loads.length, 1)
  assert.equal(f.session.snapshot()!.sessionId, id)
  f.raw({ 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec, selected: false }]) }); f.session.tick()
  const pending = f.commands.length
  f.session.control(id, { kind: 'track', type: 'sub', id: 1 })
  f.session.control(id, { kind: 'seek', seconds: 19 })
  f.raw({ 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec, selected: true }]) }); f.session.tick()
  assert.deepEqual(f.commands.slice(pending), [{ kind: 'track', type: 'sub', id: 1 }, { kind: 'seek', seconds: 19 }, { kind: 'seek', seconds: 19 }],
    'subtitle refresh must not jump back to an old projected clock during an in-flight seek')
})

test('deferred PGS refresh is canceled by a newer track request, play, stop or source replacement', async () => {
  for (const action of ['off', 'text', 'play', 'stop', 'replace'] as const) {
    const f = fixture()
    await f.session.open(target)
    const id = f.session.snapshot()!.sessionId
    f.raw({ pause: true, 'time-pos': 4, 'track-list': JSON.stringify([
      { id: 1, type: 'sub', codec: 'hdmv_pgs_subtitle', selected: false }, { id: 2, type: 'sub', codec: 'ass', selected: false }
    ]) }); f.session.tick()
    f.session.control(id, { kind: 'track', type: 'sub', id: 1 })
    if (action === 'off' || action === 'text') f.session.control(id, { kind: 'track', type: 'sub', id: action === 'off' ? null : 2 })
    else if (action === 'play') { f.session.control(id, { kind: 'pause', paused: false }); f.raw({ pause: false }) }
    else if (action === 'stop') f.session.stop()
    else await f.session.open({ ...target, resourceId: 4 })
    const count = f.commands.length
    f.raw({ 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec: 'hdmv_pgs_subtitle', selected: true }]) }); f.session.tick()
    assert.equal(f.commands.length, count, action)
    assert.equal(f.commands.some(command => command.kind === 'seek'), false, action)
  }
})

test('missing PGS selection feedback has a bounded failure rather than saving a reinit clock or retrying forever', async () => {
  const f = progressFixture()
  await f.session.open(target); f.start(40)
  f.raw({ pause: true, 'time-pos': 42, 'track-list': JSON.stringify([{ id: 1, type: 'sub', codec: 'hdmv_pgs_subtitle', selected: false }]) })
  f.session.tick()
  const count = f.saves.length
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'track', type: 'sub', id: 1 })
  f.raw({ 'time-pos': 10.417 }); f.advance(19999); f.session.tick()
  assert.equal(f.session.snapshot()!.seeking, true)
  assert.equal(f.saves.length, count, 'selection reinit is not progress')
  f.advance(1); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'error')
  assert.equal(f.session.snapshot()!.seeking, false)
  assert.match(f.session.snapshot()!.error!, /20 秒/)
  const commands = f.commands.length
  f.advance(20000); f.session.tick()
  assert.equal(f.commands.length, commands)
})

test('subtitle refresh does not seek for playing, disabled/already-selected, unseekable, unknown-time or resume-choice sessions', async () => {
  for (const scenario of ['playing', 'off', 'selected', 'unseekable', 'unknown', 'audio', 'ended', 'resume'] as const) {
    const progress = scenario === 'resume' ? { prepare: async () => ({ enabled: true, point: { position: 60, duration: 120 } }),
      save: () => {}, clear: () => {} } : undefined
    const f = fixture(undefined, progress)
    await f.session.open(target)
    const id = f.session.snapshot()!.sessionId
    const type = scenario === 'audio' ? 'audio' : 'sub'
    f.raw({ pause: scenario !== 'playing', 'time-pos': scenario === 'unknown' ? undefined : 12,
      seekable: scenario !== 'unseekable', 'eof-reached': scenario === 'ended',
      'track-list': JSON.stringify([{ id: 1, type, codec: 'hdmv_pgs_subtitle', selected: scenario === 'selected' }]) })
    f.session.tick()
    const before = f.commands.length
    const command: PlaybackControl = { kind: 'track', type, id: scenario === 'off' ? null : 1 }
    f.session.control(id, command)
    assert.deepEqual(f.commands.slice(before), [command], scenario)
  }
})
test('stop and failure restore HTML focus when releasing native playback', async () => {
  const f = fixture()
  await f.session.open(target)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'presentation', value: 'fullscreen' })
  f.session.stop()
  assert.equal(f.focuses(), 1)
  assert.equal(f.session.snapshot(), null)
  assert.deepEqual(f.presentations.slice(-2), ['fullscreen', 'expanded'])
  const g = fixture()
  await g.session.open(target)
  g.session.control(g.session.snapshot()!.sessionId, { kind: 'presentation', value: 'fullscreen' })
  g.raw({ error: 'untrusted native error', errorKind: 'format' }); g.session.tick()
  assert.equal(g.focuses(), 1)
  assert.equal(g.session.snapshot()!.phase, 'error')
  assert.equal(g.session.snapshot()!.presentation, 'expanded')
})
test('saved volume applies before playback; controls remember only explicit volume changes', async () => {
  const remembered: number[] = []
  const f = fixture({ read: async () => 23, remember: value => remembered.push(value) })
  await f.session.open(target)
  assert.deepEqual(f.commands[0], { kind: 'volume', value: 23 })
  assert.equal(f.session.snapshot()!.volume, 23)
  f.raw({ volume: 23 }); f.session.tick()
  assert.deepEqual(remembered, [])
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'volume', value: 0 })
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'volume', value: 67 })
  assert.deepEqual(remembered, [0, 67])
  await f.session.open(target)
  assert.equal(f.commands.filter(command => command.kind === 'volume').length, 3, 'same source does not reapply saved volume')
})

test('a resume point loads paused and transport controls cannot bypass the explicit decision', async () => {
  const f = progressFixture({ position: 60, duration: 120 })
  await f.session.open(target)
  assert.deepEqual(f.loadOptions, [{ paused: true }])
  f.raw({ 'time-pos': 0, presentedFrames: 1 }); f.session.tick()
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'pause', paused: false })
  f.session.control(id, { kind: 'seek', seconds: 30 })
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  assert.equal(f.commands.length, 1, 'only initial volume was sent')
  assert.equal(f.session.snapshot()!.presentation, 'docked', 'waiting for a decision can collapse without starting playback')
  assert.equal(f.session.snapshot()!.resumePosition, 60)
  f.session.control(id, { kind: 'presentation', value: 'fullscreen' })
  assert.equal(f.session.snapshot()!.presentation, 'docked', 'fullscreen still cannot hide the resume decision')
  assert.equal(f.starts(), 0)
  assert.equal(f.saves.length, 0)
  f.session.control(id, { kind: 'resume', choice: 'continue' })
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 60 }, { kind: 'pause', paused: false }])
  f.start(60)
  assert.equal(f.starts(), 1)
  assert.equal(f.session.snapshot()!.resumePosition, null)
  f.advance(10000); f.session.tick()
  assert.equal(f.saves[0].point?.position, 60.2)
})

test('stopping a waiting resume preserves the old point', async () => {
  const f = progressFixture({ position: 60, duration: 120 })
  await f.session.open(target)
  f.raw({ 'eof-reached': false, 'time-pos': 0 }); f.session.tick(); f.session.stop()
  assert.equal(f.preparations(), 1)
  assert.equal(f.saves.length, 0)
  assert.equal(playbackControlSchema.safeParse({ kind: 'private-session' }).success, false)
})

test('progress saves only after actual start, every ten seconds and on pause/stop; pending seeks cannot save stale positions', async () => {
  const f = progressFixture()
  await f.session.open(target)
  f.raw({ pause: true, 'time-pos': 60, presentedFrames: 2 }); f.session.tick()
  f.advance(15000); f.session.tick()
  assert.equal(f.saves.length, 0)
  f.start(40)
  assert.equal(f.saves.length, 1)
  f.raw({ 'time-pos': 41, presentedFrames: 7 }); f.advance(9000); f.session.tick()
  assert.equal(f.saves.length, 1)
  f.advance(1000); f.session.tick()
  assert.equal(f.saves.length, 2)
  f.raw({ 'time-pos': 42, presentedFrames: 8 }); f.session.tick()
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'pause', paused: true })
  assert.equal(f.saves.at(-1)?.point?.position, 42)
  const count = f.saves.length
  f.session.control(id, { kind: 'seek', seconds: 80 })
  f.raw({ pause: true, seeking: false, 'time-pos': 42 }); f.advance(10000); f.session.tick()
  assert.equal(f.session.snapshot()!.seeking, true, 'old native observations do not complete the seek')
  assert.equal(f.saves.length, count)
  f.raw({ 'time-pos': 80 }); f.session.tick(); f.session.stop()
  assert.equal(f.saves.at(-1)?.point?.position, 80)
})

test('from-start decision, switching sources, EOF and disabling recording in settings retain the correct resource identity', async () => {
  const f = progressFixture({ position: 60, duration: 120 })
  await f.session.open(target); f.session.tick()
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'resume', choice: 'start' })
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 0 }, { kind: 'pause', paused: false }])
  f.raw({ 'time-pos': 0, pause: false }); f.session.tick()
  f.start(40)
  await f.session.open({ ...target, resourceId: 4 })
  assert.equal(f.saves.at(-1)?.resourceId, 3)
  f.raw({ 'time-pos': 0 }); f.session.tick()
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'resume', choice: 'continue' })
  f.start(60)
  f.raw({ 'eof-reached': true, 'time-pos': 120 }); f.session.tick()
  assert.deepEqual(f.saves.at(-1), { resourceId: 4, point: null })
  f.raw({ 'eof-reached': false })
  f.session.stop()
  await f.session.open(target)
  f.session.stopRecording()
  f.start(60); f.advance(20000); f.session.tick(); f.session.stop()
  assert.equal(f.saves.at(-1)?.resourceId, 4, 'global disable does not backfill or overwrite the previous point')
})

test('explicit progress clearing requires the current session and does not immediately recreate a point', async () => {
  const f = progressFixture()
  await f.session.open(target); f.start()
  const id = f.session.snapshot()!.sessionId
  assert.throws(() => f.session.clearProgress('old-session'), /会话/)
  f.session.clearProgress(id)
  assert.deepEqual(f.clears, [3])
  assert.equal(f.session.snapshot()!.recordingProgress, false)
  f.advance(20000); f.session.tick(); f.session.stop()
  assert.equal(f.saves.length, 0)
})

test('presentation changes and reopening the same resource preserve the single session without load or grant', async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  for (const value of ['docked', 'expanded', 'fullscreen', 'docked'] as const) {
    f.session.control(id, { kind: 'presentation', value })
    assert.equal(f.session.snapshot()!.sessionId, id)
  }
  await f.session.open(target)
  assert.equal(f.session.snapshot()!.sessionId, id)
  assert.equal(f.session.snapshot()!.presentation, 'expanded')
  assert.equal(f.resolves(), 1)
  assert.equal(f.loads.length, 1)
  assert.equal(f.destroys(), 1)
  const geometryChanges = f.viewports.length
  await f.session.open(target)
  assert.equal(f.viewports.length, geometryChanges, 'reopening an expanded session must not hide its unchanged viewport')
  assert.ok(!JSON.stringify(f.events).includes('token=private'))
})
test('a late open cannot replace a newer source or resurrect a stopped player', async () => {
  const f = fixture()
  let finish!: (source: PlaybackSource) => void
  f.resolve(() => new Promise(resolve => { finish = resolve }))
  const opening = f.session.open(target)
  f.session.stop()
  finish({ target, title: 'old', mode: 'local', locator: '/private/old.mp4', identityKey: 'old', revision: 'old', resumeKey: 'old-key' })
  await opening
  assert.equal(f.session.snapshot(), null)
  assert.equal(f.loads.length, 0)
  assert.equal(f.released.length, 1, 'the canceled open releases its unadopted source')
  assert.equal(f.endings(), 0, 'a stale open must not stop subtitles belonging to another session')
})

test('switch, stop and failure release their owned source once; pause and dock retain it', async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'pause', paused: true })
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  await f.session.open(target)
  assert.equal(f.released.length, 0)
  assert.equal(f.resolves(), 1)
  await f.session.open({ ...target, resourceId: 4 })
  assert.deepEqual(f.released.map(source => source.target.resourceId), [3])
  assert.equal(f.endings(), 1)
  f.session.fail('read failed')
  f.session.stop()
  assert.deepEqual(f.released.map(source => source.target.resourceId), [3, 4])
  assert.equal(f.endings(), 2)
})

test('an open canceled during progress preparation releases only its own grant', async () => {
  let finish!: () => void
  let entered!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const f = fixture(undefined, { prepare: async () => {
    entered(); await new Promise<void>(resolve => { finish = resolve }); return { enabled: false, point: null }
  }, save() {}, clear() {} })
  const opening = f.session.open(target)
  await waiting
  f.session.stop()
  finish()
  assert.equal(await opening, false)
  assert.equal(f.released.length, 1)
  assert.equal(f.session.snapshot(), null)
})
test('stale source controls and presentation geometry cannot cover the current UI', async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  const baseline = f.viewports.length
  f.session.viewport({ sessionId: id, presentation: 'expanded', presentationRevision: 0, sequence: 20, rect: { x: 0, y: 0, width: 1000, height: 700 }, visible: true })
  assert.equal(f.viewports.length, baseline)
  f.session.viewport({ sessionId: id, presentation: 'docked', presentationRevision: 1, sequence: 21, rect: { x: 0, y: 580, width: 180, height: 100 }, visible: true })
  assert.deepEqual(f.viewports.at(-1), { visible: true, width: 180 })
  f.session.viewport({ sessionId: id, presentation: 'docked', presentationRevision: 1, sequence: 20, rect: { x: 0, y: 0, width: 1000, height: 700 }, visible: true })
  assert.deepEqual(f.viewports.at(-1), { visible: true, width: 180 })
  f.session.viewport({ sessionId: id, presentation: 'docked', presentationRevision: 1, sequence: 22, rect: { x: 900, y: 0, width: 1000, height: 700 }, visible: true })
  assert.equal(f.viewports.at(-1)!.visible, false)
  f.session.control(id, { kind: 'presentation', value: 'expanded' })
  const changed = f.viewports.length
  f.session.viewport({ sessionId: id, presentation: 'expanded', presentationRevision: 0, sequence: 99,
    rect: { x: 0, y: 0, width: 1000, height: 700 }, visible: true })
  assert.equal(f.viewports.length, changed, 'old geometry from the previous expanded presentation is rejected')
  f.session.stop()
  assert.throws(() => f.session.control(id, { kind: 'pause', paused: false }), /会话/)
})
test('actual-start requires advancing rendered video and clock; paused/seek-only frames do not qualify', async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  f.raw({ pause: true, presentedFrames: 1, 'time-pos': 0 }); f.session.tick()
  f.raw({ pause: true, presentedFrames: 2, 'time-pos': 20 }); f.session.tick()
  assert.equal(f.starts(), 0)
  f.raw({ pause: false, presentedFrames: 3, 'time-pos': 20 }); f.session.tick()
  f.raw({ pause: false, presentedFrames: 4, 'time-pos': 20.2 }); f.session.tick()
  assert.equal(f.starts(), 1)
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  f.raw({ presentedFrames: 5, 'time-pos': 20.4 }); f.session.tick()
  assert.equal(f.starts(), 1)
})
test('boundary schemas reject arbitrary commands, host paths, unknown keys and invalid geometry', () => {
  assert.deepEqual(playbackControlSchema.parse({ kind: 'speed', value: 3 }), { kind: 'speed', value: 3 })
  for (const command of [{ kind: 'loadfile', url: '/private/a' }, { kind: 'volume', value: 101 }, { kind: 'speed', value: 99 }, { kind: 'pause', paused: true, locator: 'http://x' }]) {
    assert.equal(playbackControlSchema.safeParse(command).success, false)
  }
  assert.equal(playbackViewportSchema.safeParse({ sessionId: 'wrong', sequence: 0, presentation: 'expanded', visible: true,
    rect: { x: 0, y: 0, width: Infinity, height: 700 } }).success, false)
})

test('subtitle state reflects native observations and seek preserves pause intent', async () => {
  const f = fixture()
  await f.session.open(target)
  const id = f.session.snapshot()!.sessionId
  assert.equal(f.session.snapshot()!.subtitleDelay, null)
  f.raw({ pause: true, 'sub-delay': 1.5, 'sub-font-size': 70,
    'track-list': JSON.stringify([{ id: 2, type: 'sub', codec: 'subrip', selected: true, 'external-filename': '/private/sub.srt' }]) })
  f.session.tick()
  assert.equal(f.session.snapshot()!.subtitleDelay, 1.5)
  assert.equal(f.session.snapshot()!.subtitleSize, 70)
  assert.equal(f.session.snapshot()!.tracks[0].codec, 'subrip')
  assert.ok(!JSON.stringify(f.session.snapshot()).includes('/private'))
  f.session.control(id, { kind: 'seek', seconds: 60 })
  assert.deepEqual(f.commands, [{ kind: 'volume', value: 50 }, { kind: 'seek', seconds: 60 }])
  assert.equal(f.session.snapshot()!.paused, true)
  for (const command of [{ kind: 'subtitle-delay', seconds: 61 }, { kind: 'subtitle-size', value: 101 }]) {
    assert.equal(playbackControlSchema.safeParse(command).success, false)
  }
})

test('opening and seek timeouts release the core, retain actionable errors and exit fullscreen', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ loadedFiles: 0 })
  f.advance(29999); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'opening')
  f.advance(1); f.session.tick()
  const failed = f.session.snapshot()!
  assert.equal(failed.phase, 'error')
  assert.match(failed.error!, /30 秒/)
  assert.equal(f.awake.at(-1), false)
  const loads = f.loads.length
  f.advance(60000); f.session.tick()
  assert.equal(f.loads.length, loads, 'a timeout must not retry automatically')
  f.raw({ loadedFiles: 1, 'time-pos': 0 })
  await f.session.open(failed.target)
  const retried = f.session.snapshot()!
  assert.notEqual(retried.sessionId, failed.sessionId)
  assert.equal(f.resolves(), 2, 'explicit retry rechecks the same target')
  assert.deepEqual(retried.target, failed.target)
  f.session.tick()
  f.session.control(retried.sessionId, { kind: 'presentation', value: 'fullscreen' })
  f.session.control(retried.sessionId, { kind: 'seek', seconds: 80 })
  f.advance(20000); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'error')
  assert.equal(f.session.snapshot()!.presentation, 'expanded')
  assert.equal(f.session.snapshot()!.seeking, false)
  assert.match(f.session.snapshot()!.error!, /20 秒/)
  assert.equal(f.presentations.at(-1), 'expanded')
})

test('cold host initialization does not consume the media-opening deadline', async () => {
  const f = fixture()
  f.raw({ loadedFiles: 0, initializing: true })
  await f.session.open(target)
  f.session.tick(); f.advance(35000); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'opening')
  f.raw({ initializing: false }); f.session.tick()
  f.advance(29999); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'opening')
  f.advance(1); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'error', 'a stalled file load remains bounded after initialization')
})

test('synchronous native loading before the first observation is excluded from media opening', async () => {
  const f = fixture()
  f.native.create = () => f.advance(35000)
  f.raw({ loadedFiles: 0 })
  await f.session.open(target)
  f.session.tick(); assert.equal(f.session.snapshot()!.phase, 'opening')
  f.advance(30000); f.session.tick()
  assert.equal(f.session.snapshot()!.phase, 'error')
})

test('an old source validation does not stop a new session or block its validation', async () => {
  const f = fixture()
  let rejectOld!: (error: Error) => void
  f.validate(() => new Promise((_, reject) => { rejectOld = reject }))
  await f.session.open(target)
  f.advance(5000); f.session.tick()
  let validations = 0
  f.validate(async () => { validations++ })
  await f.session.open({ ...target, resourceId: 4 })
  f.advance(5000); f.session.tick()
  assert.equal(validations, 1)
  rejectOld(new Error('/private/old-source'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()!.target.resourceId, 4)
  assert.notEqual(f.session.snapshot()!.phase, 'error')
})

function progressFixture(point: { position: number; duration: number | null } | null = null) {
  const saves: Array<{ resourceId: number; point: typeof point }> = []
  const clears: number[] = []
  let preparations = 0
  const f = fixture(undefined, {
    prepare: async () => { preparations++; return { enabled: true, point } },
    save: (source, value) => saves.push({ resourceId: source.target.resourceId, point: value }),
    clear: source => { clears.push(source.target.resourceId) }
  })
  const start = (position = 40): void => {
    f.raw({ pause: false, seeking: false, 'time-pos': position, presentedFrames: 5 }); f.session.tick()
    f.raw({ pause: false, 'time-pos': position + 0.2, presentedFrames: 6 }); f.session.tick()
  }
  return { ...f, saves, clears, start, preparations: () => preparations }
}

const twoDiscs = [
  { id: 3, partNumber: 1, durationSeconds: 120, playable: true },
  { id: 4, partNumber: 2, durationSeconds: 180, playable: true }
]
function qualityFixture(missing = true) {
  const writes: Array<{ id: number; width: number; height: number }> = []
  const f = fixture(undefined, undefined, undefined, async () => twoDiscs, async (source, size) => {
    writes.push({ id: source.target.resourceId, ...size })
    if (source.target.resourceId === 3) throw new Error('maintenance busy')
  })
  f.resolve(async input => ({
    target: input, title: 'Disc', mode: 'strm', locator: 'test-' + input.resourceId, identityKey: 'catalog',
    revision: 'revision', resumeKey: 'key-' + input.resourceId, disc: { version: 'v', number: input.resourceId - 2 },
    qualityVersion: missing ? { generation: 1, revision: 2 } : undefined
  }))
  let frame = 0
  const tick = (raw: Partial<NativePlaybackState> = {}, track = {}) => {
    frame++
    f.raw({ 'time-pos': frame / 5, presentedFrames: frame, width: 1920, height: 800,
      'track-list': JSON.stringify([{ type: 'video', selected: true, id: 1, ...track }]),
      pause: false, seeking: false, initializing: false, ...raw })
    f.session.tick()
  }
  return { ...f, writes, tick }
}

test('quality waits for stable moving video, ignores stills and late track changes, and writes once per disc', async () => {
  const f = qualityFixture()
  await f.session.open(target)
  for (const patch of [{ pause: true }, { seeking: true }, { initializing: true }, { width: 0 }, { height: 65536 },
    { width: 12.5 }, { 'track-list': '[]' }]) {
    f.tick(patch)
    f.tick(patch)
  }
  for (const track of [{ type: 'audio' }, { selected: false }, { image: true }, { albumart: true }]) {
    f.tick({}, track)
    f.tick({}, track)
  }
  f.tick({ width: 1280 }, { id: 2 })
  f.tick({}, { id: 2 })
  f.tick()
  await Promise.resolve()
  assert.deepEqual(f.writes, [])
  assert.equal(f.starts(), 1)
  f.tick()
  f.tick({ width: 3840 })
  f.tick({ width: 3840 })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.writes, [{ id: 3, width: 1920, height: 800 }])
  assert.equal(f.session.snapshot()?.phase, 'playing')
  assert.equal(f.loads.length, 1)
  assert.doesNotMatch(JSON.stringify(f.events), /qualityVersion/)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'disc', resourceId: 4 })
  await new Promise(resolve => setImmediate(resolve))
  f.tick({ width: 1080, height: 1920 })
  f.tick({ width: 1080, height: 1920 })
  await Promise.resolve()
  assert.deepEqual(f.writes[1], { id: 4, width: 1080, height: 1920 })
  assert.equal(f.starts(), 2)
})

test('quality skips labeled resources, stalled frames, jumps, cancelled or failed sessions', async () => {
  for (const action of ['labeled', 'stop', 'error', 'switch'] as const) {
    const f = qualityFixture(action !== 'labeled')
    await f.session.open(target)
    f.tick()
    f.tick({ presentedFrames: 1 })
    f.tick({ 'time-pos': 50 })
    f.tick()
    await Promise.resolve()
    assert.deepEqual(f.writes, [])
    f.tick()
    if (action === 'stop') f.session.stop()
    if (action === 'error') f.session.fail('load failed')
    if (action === 'switch') await f.session.open({ ...target, resourceId: 4 })
    await Promise.resolve()
    assert.deepEqual(f.writes, [])
  }
})

async function discFixture(discs: Parameters<typeof createPlaybackSession>[0]['discs'] = async () => twoDiscs,
  projection?: (resourceId: number) => PlaybackSource['projection']) {
  const f = fixture(undefined, {
    prepare: async source => ({ enabled: true, point: source.target.resourceId === 4 ? { position: 45, duration: 180 } : null }),
    save() {}, clear() {}
  }, undefined, discs)
  f.resolve(async input => ({
    target: input, title: 'Disc', mode: 'remote', locator: 'test-' + input.resourceId, identityKey: 'catalog',
    projection: projection?.(input.resourceId),
    revision: 'revision', resumeKey: 'key-' + input.resourceId, disc: { version: 'v', number: input.resourceId - 2 }
  }))
  await f.session.open(target)
  f.session.tick()
  const id = f.session.snapshot()!.sessionId
  const end = (): void => {
    f.raw({ 'eof-reached': true, pause: true, 'time-pos': 120 })
    f.session.tick()
    f.session.tick()
  }
  return { ...f, end, id }
}

test('manual selection, autoplay and boundary seeks carry the chosen projection, eye and direction', async () => {
  for (const action of ['manual', 'auto', 'seek', 'source']) {
    const f = await discFixture(undefined, id => id === 3 ? 'vr' : 'vr360')
    const view = { mode: 'vr180', layout: 'tb', yaw: 17, pitch: -8 } as const
    f.session.control(f.id, { kind: 'vr-view', view })
    f.commands.length = 0
    if (action === 'manual') f.session.control(f.id, { kind: 'disc', resourceId: 4 })
    if (action === 'auto') f.end()
    if (action === 'seek') {
      f.raw({ 'time-pos': 118 }); f.session.tick()
      f.session.control(f.id, { kind: 'seek', relative: true, seconds: 5 })
    }
    if (action === 'source') await f.session.open({ ...target, resourceId: 4 })
    await new Promise(resolve => setImmediate(resolve))
    const next = f.session.snapshot()!
    assert.equal(next.target.resourceId, 4, action)
    assert.deepEqual(f.subtitleHandoffs, [next.sessionId], action)
    assert.equal(next.previousDiscSessionId, f.id, action)
    assert.deepEqual(next.vrView, view, action)
    assert.deepEqual(f.commands.filter(c => c.kind === 'vr-view'), [{ kind: 'vr-view', view }], action)
    await f.session.open(target)
    assert.deepEqual(f.session.snapshot()?.vrView, view, 'return to first disc')
  }
})

test('switching playback sources continues AI subtitles without requiring a manual VR adjustment', async () => {
  const f = await discFixture(undefined, () => 'vr180')
  f.session.control(f.id, { kind: 'autoAdvance', enabled: false })
  f.session.control(f.id, { kind: 'presentation', value: 'fullscreen' })
  f.raw({ speed: 1.5, mute: true, volume: 23 })
  f.session.tick()
  await f.session.open({ ...target, resourceId: 4 })
  const next = f.session.snapshot()!
  assert.equal(next.presentation, 'fullscreen')
  assert.equal(next.autoAdvance, false)
  assert.equal(next.muted, true)
  assert.equal(next.speed, 1.5)
  assert.equal(next.volume, 23)
  assert.deepEqual(f.subtitleHandoffs, [next.sessionId])
  assert.equal(next.previousDiscSessionId, f.id)
  assert.equal(next.resumePosition, 45)
  f.session.stop()
  await f.session.open(target)
  assert.equal(f.session.snapshot()?.previousDiscSessionId, undefined)
  assert.deepEqual(f.subtitleHandoffs, [next.sessionId, undefined])
})

test('untouched discs respect individual labels and explicit original view survives an automatic VR label', async () => {
  const f = await discFixture(undefined, id => id === 3 ? 'vr180' : 'vr360')
  f.end()
  await new Promise(resolve => setImmediate(resolve))
  const second = f.session.snapshot()!
  assert.equal(second.vrView?.mode, 'vr360')
  const flat = { mode: 'flat', layout: 'mono', yaw: 0, pitch: 0 } as const
  f.session.control(second.sessionId, { kind: 'vr-view', view: flat })
  f.commands.length = 0
  await f.session.open(target)
  assert.deepEqual(f.session.snapshot()?.vrView, flat)
  assert.equal(f.commands.some(c => c.kind === 'vr-view'), false)
  f.session.stop()
  await f.session.open(target)
  assert.equal(f.session.snapshot()?.vrView?.mode, 'vr180')
})

test('a chosen disc view cannot leak to another catalog, library, film or version', async () => {
  for (const scope of ['catalog', 'library', 'film', 'version', 'ungrouped']) {
    const f = await discFixture()
    f.session.control(f.id, { kind: 'vr-view', view: { mode: 'vr180', layout: 'sbs', yaw: 8, pitch: 0 } })
    f.resolve(async input => ({ target: input, title: 'Other', mode: 'remote', locator: 'other',
      identityKey: scope === 'catalog' ? 'other' : 'catalog', revision: 'revision', resumeKey: 'other', projection: 'vr360',
      disc: scope === 'ungrouped' ? undefined : { version: scope === 'version' ? 'other' : 'v', number: 2 } }))
    await f.session.open({ resourceId: 4, libraryId: scope === 'library' ? 9 : target.libraryId,
      videoId: scope === 'film' ? 9 : target.videoId })
    assert.deepEqual(f.subtitleHandoffs, [undefined], scope)
    assert.equal(f.session.snapshot()?.previousDiscSessionId, undefined, scope)
    assert.deepEqual(f.session.snapshot()?.vrView, { mode: 'vr360', layout: 'mono', yaw: 0, pitch: 0 }, scope)
  }
})

test('relative seeks carry over the boundary in either direction without a resume prompt or a change of pause intent', async () => {
  for (const pause of [true, false]) {
    const f = await discFixture()
    f.raw({ 'time-pos': 118, pause })
    f.session.tick()
    f.session.control(f.id, { kind: 'seek', relative: true, seconds: 5 })
    await new Promise(resolve => setImmediate(resolve))
    const second = f.session.snapshot()!
    assert.equal(second.target.resourceId, 4)
    assert.equal(second.resumePosition, null)
    assert.equal(f.loadOptions.at(-1)?.paused, true)
    const start = f.commands.length
    f.raw({ loadedFiles: 0, seekable: false, 'time-pos': 0 })
    f.session.tick()
    assert.equal(f.commands.length, start)
    f.raw({ loadedFiles: 1, seekable: true, duration: 180 })
    f.session.tick()
    const resume = pause ? [] : [{ kind: 'pause', paused: false }]
    assert.deepEqual(f.commands.slice(start), [{ kind: 'seek', seconds: 3 }, ...resume])
    f.raw({ 'time-pos': 3, pause })
    f.session.tick()
    assert.equal(f.session.snapshot()?.seeking, false)
    f.session.control(second.sessionId, { kind: 'seek', relative: true, seconds: -5 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.session.snapshot()?.target.resourceId, 3)
    const back = f.commands.length
    // The actual duration takes precedence over the catalog's rounded value.
    f.raw({ 'time-pos': 0, duration: 123.5 })
    f.session.tick()
    f.session.tick()
    assert.deepEqual(f.commands.slice(back), [{ kind: 'seek', seconds: 121.5 }, ...resume])
  }
})

test('a pending seek counts toward the next jump, but disabled autoplay and absolute seeks stay on the current disc', async () => {
  const f = await discFixture()
  const jump = (seconds: number): void => f.session.control(f.id, { kind: 'seek', relative: true, seconds })
  jump(-5)
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 0 })
  f.session.control(f.id, { kind: 'autoAdvance', enabled: false })
  f.session.control(f.id, { kind: 'seek', seconds: 118 })
  jump(5)
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 120 })
  f.session.control(f.id, { kind: 'autoAdvance', enabled: true })
  f.session.control(f.id, { kind: 'seek', seconds: 120 })
  assert.equal(f.session.snapshot()?.switchingDisc, undefined)
  f.session.control(f.id, { kind: 'seek', seconds: 90 })
  jump(30)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.target.resourceId, 4)
  assert.equal(f.session.snapshot()?.resumePosition, null)
  f.raw({ 'time-pos': 0, duration: 180 })
  f.session.tick()
  assert.deepEqual(f.commands.at(-1), { kind: 'pause', paused: false })
})

test('repeated fast-forward shares the in-flight lookup and an opposite seek can still cancel it', async () => {
  for (const cancel of [true, false]) {
    let calls = 0
    const f = await discFixture(async () => { calls++; return twoDiscs })
    f.raw({ 'time-pos': 118 })
    f.session.tick()
    const step = (seconds: number): void => f.session.control(f.id, { kind: 'seek', seconds, relative: true })
    step(5); step(5); step(5)
    if (cancel) step(-5)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.equal(f.session.snapshot()?.target.resourceId, cancel ? 3 : 4)
    if (cancel) assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 113 })
  }
})

test('cross-disc seeks never skip missing, unavailable or duplicate parts, or reopen after stop', async () => {
  for (const discs of [[twoDiscs[0], { ...twoDiscs[1], partNumber: 3 }],
    [twoDiscs[0], { ...twoDiscs[1], playable: false }], [...twoDiscs, { ...twoDiscs[1], id: 5 }]]) {
    const f = await discFixture(async () => discs)
    f.raw({ 'time-pos': 116 })
    f.session.tick()
    f.session.control(f.id, { kind: 'seek', relative: true, seconds: 5 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.resolves(), 1)
    assert.match(f.session.snapshot()?.discNotice ?? '', /CD2/)
  }
  const f = await discFixture()
  f.raw({ 'time-pos': 118 })
  f.session.tick()
  f.session.control(f.id, { kind: 'seek', relative: true, seconds: 5 })
  f.session.stop()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot(), null)
  assert.equal(f.resolves(), 1)
})

test('natural EOF advances once from zero, preserves viewing controls, and ends at the last disc', async () => {
  const f = await discFixture()
  f.session.control(f.id, { kind: 'presentation', value: 'fullscreen' })
  f.raw({ speed: 1.5, mute: true, volume: 23 })
  f.end()
  await new Promise(resolve => setImmediate(resolve))
  const next = f.session.snapshot()!
  assert.equal(next.previousDiscSessionId, f.id)
  assert.equal(next.target.resourceId, 4)
  assert.equal(next.presentation, 'fullscreen')
  assert.equal(next.resumePosition, null)
  assert.equal(next.paused, false)
  assert.deepEqual(f.commands.slice(-4), [
    { kind: 'volume', value: 23 }, { kind: 'mute', muted: true }, { kind: 'speed', value: 1.5 }, { kind: 'pause', paused: false }
  ])
  f.raw({ 'eof-reached': false, pause: false })
  f.session.tick()
  f.end()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.phase, 'ended')
  assert.equal(f.session.snapshot()?.discNotice, null)
  assert.deepEqual(f.loads, ['test-3', 'test-4'])
})

test('manual switching respects the target resume point and does not re-enable autoplay', async () => {
  const f = await discFixture()
  f.session.control(f.id, { kind: 'autoAdvance', enabled: false })
  f.end()
  assert.equal(f.session.snapshot()?.switchingDisc, undefined)
  f.session.control(f.id, { kind: 'disc', resourceId: 4 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.resumePosition, 45)
  assert.equal(f.session.snapshot()?.autoAdvance, false)
  assert.equal(f.loadOptions.at(-1)?.paused, true)
  assert.throws(() => f.session.control(f.id, { kind: 'disc', resourceId: 3 }))
  assert.equal(playbackControlSchema.safeParse({ kind: 'disc', resourceId: 4, locator: 'untrusted' }).success, false)
})

test('gaps, unavailable discs and foreign resource IDs leave the current decoder intact', async () => {
  for (const next of [{ ...twoDiscs[1], partNumber: 3 }, { ...twoDiscs[1], playable: false }]) {
    const f = await discFixture(async () => [twoDiscs[0], next])
    const destroys = f.destroys()
    f.end()
    await new Promise(resolve => setImmediate(resolve))
    assert.match(f.session.snapshot()?.discNotice ?? '', /CD2/)
    f.session.control(f.id, { kind: 'disc', resourceId: 99 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.resolves(), 1)
    assert.equal(f.destroys(), destroys)
  }
})

test('stopping, replaying or disabling autoplay cancels an in-flight advance', async () => {
  for (const command of [{ kind: 'stop' }, { kind: 'restart' }, { kind: 'autoAdvance', enabled: false }] as const) {
    let finish!: (value: typeof twoDiscs) => void
    const f = await discFixture(() => new Promise(resolve => { finish = resolve }))
    f.end()
    f.session.control(f.id, command)
    finish(twoDiscs)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.resolves(), 1)
    assert.equal(f.session.snapshot()?.sessionId, command.kind === 'stop' ? undefined : f.id)
  }
})

test('invalidating the target version during resolution releases the new grant without switching', async () => {
  const f = await discFixture()
  f.resolve(async input => ({
    target: input, title: 'Changed', mode: 'remote', locator: 'other', identityKey: 'catalog',
    revision: 'revision', resumeKey: 'key', disc: { version: 'other', number: 2 }
  }))
  f.end()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.sessionId, f.id)
  assert.ok(f.session.snapshot()?.discNotice)
  assert.deepEqual(f.released.map(source => source.target.resourceId), [4])
})

test('seek, native errors and stale end flags on open cannot start another disc', async () => {
  const f = await discFixture()
  f.session.control(f.id, { kind: 'seek', seconds: 120 })
  f.end()
  assert.equal(f.session.snapshot()?.switchingDisc, undefined)
  await f.session.open({ ...target, resourceId: 4 })
  f.session.tick()
  assert.equal(f.session.snapshot()?.switchingDisc, undefined)
  const failed = await discFixture()
  failed.raw({ error: 'network error' })
  failed.end()
  assert.equal(failed.session.snapshot()?.phase, 'error')
  assert.equal(failed.resolves(), 1)
})

const noteRef = { id: 'a330c369-6a57-4888-ab96-a642b74ea6c3', generation: 1, revision: 1 }
const playingNote = (overrides: Partial<VideoNote> = {}): VideoNote => ({
  ...noteRef, ...target, resourceId: 4, versionKey: 'original', versionLabel: '原版', partNumber: 2,
  status: 'available', videoTitle: '原片', code: 'TEST-001', startMs: 1120125, endMs: null,
  title: '夜景', body: '', tags: [],
  createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z', ...overrides
})
const jump = { catalogId: 'catalog', mode: 'jump' as const, notes: [noteRef] }

test('a note opens the original CD2 at 18:40.125 instead of a different default or the saved resume point', async () => {
  const f = progressFixture({ position: 4800, duration: 5400 })
  f.notes(async (catalog, id) => catalog === 'catalog' && id === noteRef.id ? playingNote() : null)
  assert.equal(await f.session.playNotes(jump), true)
  assert.deepEqual(f.session.snapshot()?.target, { ...target, resourceId: 4 })
  assert.equal(f.session.snapshot()?.resumePosition, null)
  assert.equal(f.loadOptions[0]?.paused, true)
  f.raw({ duration: 5400 })
  f.session.tick()
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 1120.125 }, { kind: 'pause', paused: false }])
  f.start(1120.125)
  f.session.stop()
  assert.equal(f.starts(), 1)
  assert.equal(f.saves[0].resourceId, 4)
  assert.equal(f.saves[0].point?.position, 1120.325)
})

test('unavailable, changed and detached markers never fall back to the open film or replace it', async () => {
  const f = fixture()
  await f.session.open(target)
  const before = f.session.snapshot()
  for (const [marker, reason] of [
    [playingNote({ status: 'review' }), /位置待确认/],
    [playingNote({ status: 'missing' }), /缺失/],
    [playingNote({ videoId: null, resourceId: null, status: 'detached' }), /失去关联/],
    [playingNote({ revision: 2 }), /笔记已变化/],
    [null, /已删除/]
  ] as const) {
    f.notes(async () => marker)
    await assert.rejects(f.session.playNotes(jump), reason)
    assert.deepEqual(f.session.snapshot(), before)
    assert.equal(f.resolves(), 1)
  }
})

test('a marker on the current paused disc seeks in place, skips resume and keeps fullscreen', async () => {
  const f = progressFixture({ position: 60, duration: 120 })
  await f.session.open(target)
  f.session.tick()
  f.notes(async () => playingNote({ resourceId: 3, startMs: 0 }))
  assert.equal(await f.session.playNotes(jump), true)
  assert.equal(f.session.snapshot()?.resumePosition, null)
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'presentation', value: 'fullscreen' })
  f.notes(async () => playingNote({ resourceId: 3, startMs: 15000 }))
  await f.session.playNotes(jump)
  assert.equal(f.session.snapshot()?.presentation, 'fullscreen')
  assert.equal(f.session.snapshot()?.sessionId, id)
  assert.equal(f.loads.length, 1)
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 15 }, { kind: 'pause', paused: false }])
})

test('a player marker validates revisions and the current disc before jumping', async () => {
  for (const paused of [true, false]) {
    const f = fixture()
    await f.session.open(target)
    confirmVideo(f)
    f.raw({ pause: paused })
    f.session.tick()
    const id = f.session.snapshot()!.sessionId
    const command = { ...jump, markerSessionId: id }
    const before = f.commands.length
    f.notes(async () => playingNote({ ...target, startMs: 5200, revision: 2 }))
    await assert.rejects(f.session.playNotes(command), /笔记已变化/)
    f.notes(async () => playingNote({ startMs: 5200 }))
    await assert.rejects(f.session.playNotes(command), /身份已变化/)
    f.notes(async () => playingNote({ ...target, startMs: 5200 }))
    assert.equal(await f.session.playNotes(command), true)
    assert.deepEqual(f.commands.slice(before), [{ kind: 'seek', seconds: 5.2 }, { kind: 'pause', paused: false }])
    assert.equal(f.session.snapshot()?.sessionId, id)
    assert.equal(f.loads.length, 1)
  }
})

test('a saved marker past the actual duration or on an unseekable stream never plays the wrong scene', async () => {
  for (const input of [{ seekable: true, duration: 5 }, { seekable: false, duration: 120 }]) {
    const f = fixture()
    f.notes(async () => playingNote({ startMs: 10000 }))
    await f.session.playNotes(jump)
    f.raw(input)
    f.session.tick()
    assert.equal(f.session.snapshot()?.phase, 'error')
    assert.match(f.session.snapshot()!.error!, /笔记位置/)
    assert.ok(!f.commands.some(control => control.kind === 'seek' || control.kind === 'pause' && !control.paused))
    assert.equal(f.starts(), 0)
  }
})

test('temporary playback stops at the end of a range and does not touch resume, recents or watch later', async () => {
  const f = progressFixture({ position: 4800, duration: 5400 })
  f.notes(async () => playingNote({ startMs: 900000, endMs: 990000 }))
  assert.ok(await f.session.playNotes({ ...jump, mode: 'once' }))
  f.raw({ duration: 5400 })
  f.session.tick()
  f.start(900)
  f.advance(12000)
  f.raw({ 'time-pos': 990.05, presentedFrames: 100 })
  f.session.tick()
  const state = f.session.snapshot()!
  assert.equal(state.clip?.ended, true)
  assert.equal(state.clip?.mode, 'once')
  assert.equal(state.phase, 'paused')
  assert.equal(state.position, 990)
  assert.equal(state.recordingProgress, false)
  assert.ok(f.commands.some(c => c.kind === 'pause' && c.paused))
  f.session.stop()
  assert.equal(f.starts(), 0)
  assert.deepEqual(f.saves, [])
  assert.deepEqual(f.clears, [])
})

test('range modes require a valid end and keep absolute or relative seeking on this disc inside the clip', async () => {
  const f = fixture(undefined, undefined, undefined, async () => twoDiscs)
  f.resolve(async input => ({ target: input, locator: 'fixture', title: 'Disc', mode: 'local', identityKey: 'catalog',
    disc: { version: 'original', number: 2 }, revision: 'editing', resumeKey: 'disc2' }))
  f.notes(async () => playingNote({ startMs: 8000 }))
  await assert.rejects(f.session.playNotes({ ...jump, mode: 'once' }), /起点和终点的片段/)
  f.notes(async () => playingNote({ startMs: 8000, endMs: 18000 }))
  await f.session.playNotes({ ...jump, mode: 'once' })
  f.session.tick()
  const id = f.session.snapshot()!.sessionId
  for (const [seconds, relative, expected] of [[3, false, 8], [160, true, 18], [-60, true, 8], [12.6, false, 12.6]] as const) {
    f.session.control(id, { kind: 'seek', seconds, relative })
    assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: expected })
    assert.ok(!f.session.snapshot()?.switchingDisc)
  }
  assert.equal(f.resolves(), 1)
})

test('loop playback restarts only this interval, including EOF, and never records a start', async () => {
  const f = progressFixture()
  f.notes(async () => playingNote({ startMs: 115500, endMs: 120000 }))
  await f.session.playNotes({ ...jump, mode: 'loop' })
  f.session.tick()
  f.start(115.5)
  for (let loop = 0; loop < 2; loop++) {
    f.raw({ 'time-pos': 120, 'eof-reached': true, pause: true })
    f.session.tick()
    assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 115.5 }, { kind: 'pause', paused: false }])
    assert.equal(f.session.snapshot()?.clip?.ended, false)
    f.raw({ 'eof-reached': false })
    f.start(115.5)
  }
  f.session.stop()
  assert.equal(f.starts(), 0)
  assert.equal(f.loads.length, 1)
  assert.deepEqual(f.saves, [])
})

test('exiting a clip lifts the seek bounds without pausing, resuming or repositioning playback', async () => {
  for (const paused of [false, true]) {
    const f = progressFixture()
    f.notes(async () => playingNote({ startMs: 8000, endMs: 18000 }))
    await f.session.playNotes({ ...jump, mode: 'once' })
    f.session.tick()
    f.start(8)
    f.raw({ pause: paused, 'time-pos': 12.5 })
    f.session.tick()
    const id = f.session.snapshot()!.sessionId
    const commands = f.commands.length
    f.session.control(id, { kind: 'clip', action: 'exit' })
    assert.equal(f.commands.length, commands)
    const state = f.session.snapshot()!
    assert.equal(state.clip, undefined)
    assert.equal(state.position, 12.5)
    assert.equal(state.paused, paused)
    assert.equal(state.phase, paused ? 'paused' : 'playing')
    f.session.control(id, { kind: 'seek', seconds: 30 })
    assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 30 })
  }
})

test('exiting a completed clip stays paused at the end until the user resumes normal playback', async () => {
  const f = progressFixture({ position: 60, duration: 120 })
  f.notes(async () => playingNote({ startMs: 8000, endMs: 18000 }))
  await f.session.playNotes({ ...jump, mode: 'once' })
  const id = f.session.snapshot()!.sessionId
  f.session.tick()
  for (let pass = 0; pass < 2; pass++) {
    f.start(8)
    f.raw({ 'time-pos': 18 })
    f.session.tick()
    assert.equal(f.starts(), 0)
    assert.equal(f.session.snapshot()!.clip?.ended, true)
    if (!pass) {
      f.session.control(id, { kind: 'restart' })
      assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 8 }, { kind: 'pause', paused: false }])
      assert.equal(f.session.snapshot()!.clip?.ended, false)
    }
  }
  const command = { kind: 'clip', action: 'exit' } as const
  assert.deepEqual(playbackControlSchema.parse(command), command)
  const commands = f.commands.length
  f.session.control(id, command)
  assert.equal(f.commands.length, commands)
  assert.equal(f.session.snapshot()?.clip, undefined)
  assert.equal(f.session.snapshot()?.position, 18)
  assert.equal(f.session.snapshot()?.paused, true)
  assert.equal(f.session.snapshot()?.phase, 'paused')
  assert.equal(f.session.snapshot()?.recordingProgress, true)
  assert.equal(f.session.snapshot()?.resumePosition, null)
  f.session.control(id, { kind: 'pause', paused: false })
  assert.deepEqual(f.commands.at(-1), { kind: 'pause', paused: false })
  f.start(19)
  f.session.stop()
  assert.equal(f.starts(), 1)
  assert.deepEqual(f.saves, [{ resourceId: 4, point: { position: 19.2, duration: 120 } }])
})

test('normal jump exits a current clip and continues beyond the end while a disabled recording setting stays disabled', async () => {
  for (const disable of [false, true]) {
    const f = progressFixture()
    f.notes(async () => playingNote({ startMs: 30000, endMs: 60000 }))
    await f.session.playNotes({ ...jump, mode: 'loop' })
    f.session.tick()
    f.start(30)
    if (disable) f.session.stopRecording()
    await f.session.playNotes(jump)
    f.start(30)
    f.raw({ 'time-pos': 61, presentedFrames: 99 })
    f.session.tick()
    assert.equal(f.session.snapshot()?.clip, undefined)
    assert.equal(f.session.snapshot()?.phase, 'playing')
    assert.equal(f.session.snapshot()?.recordingProgress, !disable)
    f.session.stop()
    assert.equal(f.starts(), 1)
    assert.equal(f.saves.length, disable ? 0 : 1)
  }
})

test('returning from another film restores the original disc, exact position and pause intent without reopening on stop', async () => {
  for (const paused of [true, false]) {
    const f = progressFixture()
    await f.session.open(target)
    f.raw({ 'time-pos': 70.625, pause: paused })
    f.session.tick()
    f.notes(async () => playingNote({ videoId: 17, startMs: 3000, endMs: 5000 }))
    await f.session.playNotes({ ...jump, mode: 'once' })
    f.session.tick()
    f.start(3)
    const state = f.session.snapshot()!
    assert.equal(state.clip?.canReturn, true)
    assert.equal(state.target.videoId, 17)
    f.session.control(state.sessionId, { kind: 'clip', action: 'return' })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(f.session.snapshot()?.target, target)
    assert.equal(f.session.snapshot()?.clip, undefined)
    f.session.tick()
    assert.deepEqual(f.commands.slice(-1), [paused ? { kind: 'seek', seconds: 70.625 } : { kind: 'pause', paused: false }])
    assert.ok(f.commands.some(command => command.kind === 'seek' && command.seconds === 70.625))
    f.raw({ 'time-pos': 70.625, pause: paused })
    f.session.tick()
    assert.equal(f.session.snapshot()?.paused, paused)
    assert.deepEqual(f.saves, [])
    await f.session.playNotes({ ...jump, mode: 'once' })
    f.session.stop()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.loads.length, 4)
    assert.equal(f.session.snapshot(), null)
  }
})

const queueRefs = ['a', 'b', 'c'].map(prefix => ({ ...noteRef, id: prefix + noteRef.id.slice(1) }))
const queueNote = (index: number, overrides = {}) => playingNote({
  ...queueRefs[index], videoId: 11 + index, resourceId: 21 + index, startMs: 2000, endMs: 10000, ...overrides
})

async function preloadFixture(mode: 'sequential' | 'all' | 'one' = 'sequential') {
  const f = fixture()
  const rows = [queueNote(0), queueNote(1, { startMs: 7140 })]
  const actions: string[] = []
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  f.native.preloadClip = (_locator, startMs) => {
    actions.push('prepare ' + startMs)
    return {
      activate() {
        actions.push('activate')
        const state = { alive: true, loadedFiles: 1, seekable: true, pause: true, duration: 120,
          'time-pos': startMs / 1000, sharedTextureSurface: 'next' }
        f.raw(state)
        return state
      },
      dispose() { actions.push('dispose') }
    }
  }
  await f.session.playNotes({ ...jump, mode: 'queue', queueMode: mode, notes: queueRefs.slice(0, 2) })
  const advance = async (position: number) => {
    f.raw({ 'time-pos': position, pause: false })
    f.session.tick()
    await settleSwitch()
  }
  await advance(2)
  return { ...f, actions, rows, advance }
}

test('only the next cross-file clip is prepared near the end and starts without a reload or another polling interval', async () => {
  const f = await preloadFixture()
  const checked: number[] = []
  f.validate(async media => { checked.push(media.target.resourceId) })
  assert.deepEqual(f.actions, [])
  await f.advance(8)
  await f.advance(9)
  assert.deepEqual(f.actions, ['prepare 7140'])
  assert.equal(f.session.snapshot()?.target.resourceId, 21)
  assert.equal(f.released.length, 0)
  await f.advance(10)
  assert.deepEqual(checked, [22])
  assert.deepEqual(f.actions, ['prepare 7140', 'activate'])
  assert.equal(f.loads.length, 1)
  assert.equal(f.session.snapshot()?.sharedTextureSurface, 'next')
  assert.deepEqual(f.commands.at(-1), { kind: 'pause', paused: false })
  assert.equal(f.session.snapshot()?.clip?.index, 1)
  assert.equal(f.session.snapshot()?.recordingProgress, false)
  assert.equal(f.starts(), 0)
  f.session.stop()
  assert.deepEqual(f.released.map(s => s.target.resourceId), [21, 22])
})

test('the standby is scoped to the next distinct file in playback order, including wrap-around', async () => {
  const single = await preloadFixture('one')
  await single.advance(9)
  assert.equal(single.resolves(), 1)
  const same = await preloadFixture()
  same.rows[1] = queueNote(1, { videoId: 11, resourceId: 21 })
  await same.advance(9)
  assert.equal(same.resolves(), 1)
  const looping = await preloadFixture('all')
  await looping.advance(9)
  await looping.advance(10)
  await looping.advance(9)
  assert.deepEqual(looping.actions, ['prepare 7140', 'activate', 'prepare 2000'])
  looping.session.stop()
})

test('pausing, seeking away, leaving review and stopping release the standby immediately', async () => {
  for (const command of [{ kind: 'pause', paused: true }, { kind: 'seek', seconds: 3 },
    { kind: 'clip', action: 'exit' }, { kind: 'stop' }] as const) {
    const f = await preloadFixture()
    await f.advance(8)
    f.session.control(f.session.snapshot()!.sessionId, command)
    assert.deepEqual(f.actions, ['prepare 7140', 'dispose'])
    assert.equal(f.released[0]?.target.resourceId, 22)
    f.session.stop()
    assert.equal(f.released.length, 2)
  }
})

test('preload follows wall time at higher speed, yields to playback pressure and keeps the normal open available', async () => {
  const f = await preloadFixture()
  f.raw({ speed: 2 })
  await f.advance(5)
  f.pressure(true)
  await f.advance(6)
  await f.advance(9)
  assert.deepEqual(f.actions, ['prepare 7140', 'dispose'])
  await f.advance(10)
  assert.equal(f.loads.length, 2)
  assert.equal(f.session.snapshot()?.speed, 2)
  assert.deepEqual(f.loadOptions[1], { paused: true, startMs: 7140 })
})

test('a late standby grant is released after stop without opening another decoder', async () => {
  const f = await preloadFixture()
  let finish!: (source: PlaybackSource) => void
  f.resolve(() => new Promise(done => { finish = done }))
  await f.advance(9)
  f.session.stop()
  finish({ target: { ...target, videoId: 12, resourceId: 22 }, mode: 'remote', identityKey: 'catalog',
    revision: '1', title: 'standby', resumeKey: '2', locator: 'https://invalid/standby' })
  await settleSwitch()
  assert.deepEqual(f.actions, [])
  assert.deepEqual(f.released.map(s => s.target.resourceId), [21, 22])
})

test('handoff re-reads the note and drops a removed entry without showing or recording it', async () => {
  const f = await preloadFixture()
  await f.advance(9)
  f.rows[1] = queueNote(1, { status: 'missing' })
  await f.advance(10)
  assert.deepEqual(f.actions, ['prepare 7140', 'dispose'])
  assert.equal(f.session.snapshot()?.clip?.index, 0)
  assert.equal(f.session.snapshot()?.clip?.failures?.[0].index, 1)
  assert.deepEqual(f.released.map(s => s.target.resourceId), [22])
})

test('a changed physical file or failed standby gets a normal foreground open, with no speculative queue failure', async () => {
  for (const reason of ['file', 'decoder', 'activate']) {
    const f = await preloadFixture()
    if (reason === 'file') f.validate(async () => { throw new Error('replaced') })
    if (reason === 'decoder') f.native.preloadClip = () => { throw new Error('busy') }
    if (reason === 'activate') f.native.preloadClip = () => ({
      activate() { throw new Error('lost') }, dispose() { f.actions.push('dispose') }
    })
    await f.advance(8)
    await f.advance(9)
    assert.equal(f.resolves(), 2)
    await f.advance(10)
    assert.equal(f.session.snapshot()?.clip?.index, 1)
    assert.deepEqual(f.session.snapshot()?.clip?.failures, [])
    assert.deepEqual(f.loadOptions[1], { paused: true, startMs: 7140 })
    assert.equal(f.resolves(), reason === 'activate' ? 2 : 3)
    assert.equal(f.actions.includes('dispose'), reason !== 'decoder')
    f.session.stop()
    assert.equal(f.released.length, f.resolves())
  }
})

test('cross-video clips load at their own start before the first tick and only seek again to correct a mismatch', async () => {
  const f = fixture()
  const rows = [queueNote(0, { startMs: 4260 }), queueNote(1, { startMs: 7140 })]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 2) })
  assert.deepEqual(f.loadOptions, [{ paused: true, startMs: 4260 }])
  f.raw({ 'time-pos': 4.260000000000001 })
  f.session.tick()
  assert.equal(f.commands.some(command => command.kind === 'seek'), false)
  assert.deepEqual(f.commands.at(-1), { kind: 'pause', paused: false })
  f.raw({ 'time-pos': 10, pause: false })
  f.session.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.loadOptions[1], { paused: true, startMs: 7140 })
  f.raw({ 'time-pos': 6 })
  f.session.tick()
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 7.14 }, { kind: 'pause', paused: false }])
})

test('a temporary queue freezes selection order and skips a missing middle film, summarizing it at the end', async () => {
  const f = progressFixture()
  const selected = [...queueRefs]
  const rows = [queueNote(0), queueNote(1, { status: 'missing' }), queueNote(2)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: selected })
  selected.reverse()
  for (const videoId of [11, 13]) {
    assert.equal(f.session.snapshot()?.target.videoId, videoId)
    f.raw({ 'time-pos': 0 })
    f.session.tick()
    f.start(2)
    f.raw({ 'time-pos': 10 })
    f.session.tick()
    await new Promise(resolve => setImmediate(resolve))
  }
  const clip = f.session.snapshot()?.clip
  assert.equal(clip?.index, 2)
  assert.equal(clip?.total, 3)
  assert.equal(clip?.ended, true)
  assert.equal(clip?.failures?.length, 1)
  assert.equal(clip?.failures?.[0].index, 1)
  assert.match(clip!.failures![0].reason, /缺失/)
  assert.equal(f.starts(), 0)
  assert.equal(f.loads.length, 2)
  assert.deepEqual(f.saves, [])
})

test('queue previous and next skip invalid sources on demand, stay docked and preserve the paused return disc', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ 'time-pos': 92, pause: true })
  f.session.tick()
  const rows = [queueNote(0), queueNote(1, { status: 'review' }), queueNote(2)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs })
  f.session.tick()
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'presentation', value: 'docked' })
  for (const [action, resourceId] of [['next', 23], ['previous', 21], ['return', 3]] as const) {
    const command = { kind: 'clip', action } as const
    assert.deepEqual(playbackControlSchema.parse(command), command)
    f.session.control(f.session.snapshot()!.sessionId, command)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.session.snapshot()?.target.resourceId, resourceId)
    if (action !== 'return') {
      assert.equal(f.session.snapshot()?.presentation, 'docked')
      assert.match(f.session.snapshot()!.clip!.failures![0].reason, /位置待确认/)
    }
    f.session.tick()
  }
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 92 })
  assert.equal(f.session.snapshot()?.paused, true)
})

test('a queue skips failed decoder starts and out-of-bounds ends without leaking the media locator', async () => {
  const f = fixture()
  const rows = [queueNote(0), queueNote(1, { endMs: 121000 }), queueNote(2)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  const ok = await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs })
  assert.ok(ok)
  f.raw({ error: 'failed to open private-url', errorKind: 'format' })
  f.session.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.target.resourceId, 22)
  f.raw({ error: undefined, errorKind: undefined, duration: 120 })
  f.session.tick()
  await new Promise(resolve => setImmediate(resolve))
  const state = f.session.snapshot()!
  assert.equal(state.target.resourceId, 23)
  assert.equal(state.clip?.failures?.length, 2)
  assert.match(state.clip!.failures![1].reason, /笔记位置/)
  assert.doesNotMatch(JSON.stringify(state), /private-url/)
  assert.equal(f.starts(), 0)
})

function pendingNote() {
  let resolve!: (note: VideoNote) => void
  const promise = new Promise<VideoNote>(done => { resolve = done })
  return { promise, resolve }
}

test('manual stop while opening the next clip cancels outstanding reads and never reopens the origin', async () => {
  const f = fixture()
  await f.session.open(target)
  f.session.tick()
  const next = pendingNote()
  f.notes(async (_catalog, id) => id === queueRefs[0].id ? queueNote(0) : next.promise)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs })
  f.session.tick()
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'next' })
  f.session.stop()
  next.resolve(queueNote(1))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot(), null)
  assert.equal(f.loads.length, 2)
})

test('exiting temporary playback while a queue lookup is pending keeps the current disc and its paused state', async () => {
  const f = progressFixture()
  const next = pendingNote()
  f.notes(async (_catalog, id) => id === queueRefs[0].id ? queueNote(0) : next.promise)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs })
  f.session.tick()
  f.raw({ pause: true, 'time-pos': 4 })
  f.session.tick()
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'clip', action: 'next' })
  f.session.control(id, { kind: 'clip', action: 'exit' })
  next.resolve(queueNote(1))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.loads.length, 1)
  assert.equal(f.session.snapshot()?.clip, undefined)
  assert.equal(f.session.snapshot()?.recordingProgress, true)
  assert.equal(f.session.snapshot()?.paused, true)
  assert.equal(f.starts(), 0)
})

test('when no selected interval can play the queue explains skipped items and leaves the original session alone', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ pause: true, 'time-pos': 40 })
  f.session.tick()
  const previous = f.session.snapshot()
  f.notes(async (_catalog, id) => id === queueRefs[0].id ? queueNote(0, { status: 'missing' })
    : id === queueRefs[1].id ? queueNote(1, { status: 'review' }) : null)
  await assert.rejects(f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs }),
    /跳过 3 段.*第 1 段.*缺失.*第 2 段.*待确认.*第 3 段.*删除/)
  assert.deepEqual(f.session.snapshot(), previous)
  assert.equal(f.loads.length, 1)
})

test('return is still available when decoding the last selected clip fails', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ pause: true, 'time-pos': 40 })
  f.session.tick()
  f.notes(async () => queueNote(0))
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 1) })
  f.raw({ error: 'failed', errorKind: 'format' })
  f.session.tick()
  const failed = f.session.snapshot()!
  assert.equal(failed.phase, 'error')
  assert.equal(failed.clip?.failures?.length, 1)
  f.session.control(failed.sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  f.raw({ error: undefined, errorKind: undefined })
  f.session.tick()
  assert.deepEqual(f.session.snapshot()?.target, target)
  assert.equal(f.session.snapshot()?.clip, undefined)
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 40 })
})

test('a docked queue stays docked for another interval in the very same file', async () => {
  const f = fixture()
  f.notes(async (_catalog, id) => id === queueRefs[0].id ? queueNote(0)
    : queueNote(1, { videoId: 11, resourceId: 21, startMs: 12000, endMs: 16000 }))
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 2) })
  f.session.tick()
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  f.session.control(id, { kind: 'clip', action: 'next' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.clip?.index, 1)
  assert.equal(f.session.snapshot()?.presentation, 'docked')
  assert.equal(f.loads.length, 1)
})

test('choosing a note on a sibling disc expands a docked player and bypasses that disc’s old resume choice', async () => {
  const f = await discFixture()
  f.session.control(f.id, { kind: 'presentation', value: 'docked' })
  f.notes(async () => playingNote({ startMs: 2200 }))
  assert.equal(await f.session.playNotes(jump), true)
  assert.equal(f.session.snapshot()?.presentation, 'expanded')
  assert.equal(f.session.snapshot()?.resumePosition, null)
  assert.equal(f.session.snapshot()?.target.resourceId, 4)
})

test('a stale frame from the end of a subsecond loop cannot issue repeated seeks before the first seek lands', async () => {
  const f = fixture()
  f.notes(async () => playingNote({ startMs: 10000, endMs: 10500 }))
  await f.session.playNotes({ ...jump, mode: 'loop' })
  f.session.tick()
  f.raw({ pause: false, 'time-pos': 10.1 })
  f.session.tick()
  f.raw({ 'time-pos': 10.52 })
  f.session.tick()
  const loops = f.commands.filter(command => command.kind === 'seek').length
  assert.equal(loops, 2)
  f.session.tick()
  assert.equal(f.commands.filter(command => command.kind === 'seek').length, 2)
  f.raw({ 'time-pos': 10.02 })
  f.session.tick()
  assert.equal(f.session.snapshot()?.seeking, false)
})

test('return from a queue never seeks an old playback position on a replacement file with the same resource ID', async () => {
  const f = progressFixture()
  await f.session.open(target)
  f.start(80)
  const rows = [queueNote(0), queueNote(1, target)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  f.resolve(async input => ({ target: input, locator: 'replacement', title: 'Rebound', mode: 'local',
    identityKey: 'catalog', revision: 'new-file', resumeKey: 'replacement-file' }))
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 2) })
  f.session.tick()
  f.start(2)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'next' })
  await new Promise(resolve => setImmediate(resolve))
  f.session.tick()
  f.start(2)
  assert.deepEqual(f.session.snapshot()?.target, target)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(f.session.snapshot()?.discNotice ?? '', /无法返回原位置/)
  assert.equal(f.commands.some(command => command.kind === 'seek' && command.seconds > 80), false)
})

test('returning to a film already loaded by the queue does not register a second viewing start', async () => {
  const f = progressFixture()
  await f.session.open(target)
  f.start(80)
  assert.equal(f.starts(), 1)
  const rows = [queueNote(0), queueNote(1, target)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 2) })
  f.session.tick()
  f.start(2)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'next' })
  await new Promise(resolve => setImmediate(resolve))
  f.session.tick()
  f.start(2)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  f.start(80.2)
  assert.equal(f.session.snapshot()?.clip, undefined)
  assert.equal(f.starts(), 1)
})

test('a synchronous decoder failure on the first queued item still lets the user return to the paused original', async () => {
  const f = fixture()
  await f.session.open(target)
  f.raw({ pause: true, 'time-pos': 37.5 })
  f.session.tick()
  f.notes(async () => queueNote(0))
  const load = f.native.load
  f.native.load = () => { throw new Error('decoder failed for private-url') }
  await assert.rejects(f.session.playNotes({ ...jump, mode: 'queue', notes: queueRefs.slice(0, 1) }))
  const failed = f.session.snapshot()!
  assert.equal(failed.phase, 'error')
  assert.equal(failed.clip?.canReturn, true)
  f.native.load = load
  f.session.control(failed.sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  f.session.tick()
  assert.deepEqual(f.session.snapshot()?.target, target)
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 37.5 })
  assert.equal(failed.clip?.failures?.length, 1)
  assert.doesNotMatch(JSON.stringify(failed), /private-url/)
})

test('a failed single interval load preserves the original playback position for the return action', async () => {
  for (const mode of ['once', 'loop'] as const) {
    const f = fixture()
    await f.session.open(target)
    f.raw({ pause: false, 'time-pos': 12.125 })
    f.session.tick()
    f.notes(async () => queueNote(0))
    const load = f.native.load
    f.native.load = () => { throw new Error('load failed') }
    await assert.rejects(f.session.playNotes({ ...jump, mode, notes: queueRefs.slice(0, 1) }))
    const failed = f.session.snapshot()!
    assert.equal(failed.phase, 'error')
    assert.ok(failed.clip?.canReturn)
    f.native.load = load
    f.session.control(failed.sessionId, { kind: 'clip', action: 'return' })
    await new Promise(resolve => setImmediate(resolve))
    f.session.tick()
    assert.deepEqual(f.session.snapshot()?.target, target)
    assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 12.125 }, { kind: 'pause', paused: false }])
  }
})

test('a saved queue accepts new labels and titles but skips a changed interval or source', async () => {
  const f = progressFixture()
  const frozen = [queueNote(0), queueNote(1), queueNote(2)]
  const edited = [queueNote(0, { startMs: 2500, revision: 2 }), queueNote(1, { resourceId: 55, revision: 2 }),
    queueNote(2, { title: '改过标题', tags: ['夜景'], revision: 3 })]
  f.notes(async (_catalog, id) => edited.find(note => note.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', playlistId: noteRef.id, notes: frozen })
  const state = f.session.snapshot()!
  assert.equal(state.target.videoId, 13)
  assert.deepEqual(state.clip?.failures?.map(row => row.index), [0, 1])
  assert.match(state.clip!.failures![0].reason, /时间/)
  assert.match(state.clip!.failures![1].reason, /来源/)
  assert.deepEqual(f.saves, [])
})

test('a clip playlist resumes by note identity at its new start and permits a direct jump in the fixed queue', async () => {
  const f = progressFixture({ position: 75, duration: 120 })
  const rows = [queueNote(2), queueNote(0, { startMs: 3000 }), queueNote(1)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, playlistId: noteRef.id, startId: rows[1].id })
  const current = f.session.snapshot()!
  const clip = current.clip!
  assert.deepEqual([clip.index, clip.noteId, clip.playlistId, clip.startMs, clip.remainingMs],
    [1, rows[1].id, noteRef.id, 3000, 8000])
  assert.equal(current.resumePosition, null)
  const pick = playbackControlSchema.parse({ kind: 'clip', action: 'pick', queueId: clip.queueId, noteId: rows[0].id })
  f.session.control(current.sessionId, pick)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()!.target.videoId, 13)
  assert.deepEqual(f.saves, [])
  assert.equal(f.starts(), 0)
})

test('a saved queue reports that a remembered item was removed instead of opening a different clip', async () => {
  const f = progressFixture()
  f.notes(async () => queueNote(0))
  await assert.rejects(f.session.playNotes({
    ...jump, mode: 'queue', notes: [queueNote(0)], playlistId: noteRef.id, startId: queueRefs[2].id
  }), /上次播放的片段/)
  assert.equal(f.loads.length, 0)
})

test('a saved queue loops back from the end but stops scanning once every entry is unavailable', async () => {
  const f = progressFixture()
  const rows = [queueNote(0), queueNote(1), queueNote(2)]
  let deleted = false
  const lookups: string[] = []
  f.notes(async (_catalog, id) => {
    lookups.push(id)
    return deleted ? null : rows.find(row => row.id === id) ?? null
  })
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, playlistId: noteRef.id, startId: rows[2].id, queueMode: 'all' })
  for (const item of [2, 0]) {
    assert.equal(f.session.snapshot()!.clip?.noteId, rows[item].id)
    f.raw({ 'time-pos': 0 })
    f.session.tick()
    f.start(2)
    if (item === 0) deleted = true
    f.raw({ 'time-pos': 10 })
    f.session.tick()
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(f.session.snapshot()!.clip?.ended, true)
  assert.equal(f.session.snapshot()!.clip?.failures?.length, 3)
  assert.equal(lookups.length, 5)
  assert.deepEqual(f.saves, [])
})

test('single-clip repeat keeps the playing bounds even when the source note is edited, with next still available', async () => {
  const f = progressFixture()
  const rows = [queueNote(0), queueNote(1)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, playlistId: noteRef.id, queueMode: 'one' })
  f.raw({ 'time-pos': 0 })
  f.session.tick()
  f.start(2)
  rows[0] = queueNote(0, { startMs: 5000, endMs: 15500, revision: 2 })
  f.raw({ 'time-pos': 10 })
  f.session.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.target.resourceId, 21)
  assert.deepEqual(f.commands.slice(-2), [{ kind: 'seek', seconds: 2 }, { kind: 'pause', paused: false }])
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'next' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.target.resourceId, 22)
  assert.deepEqual(f.saves, [])
})

test('shuffle plays all 10,000 queue entries exactly once, starting with the requested clip, and exposes a read-only order', async () => {
  const f = progressFixture()
  const rows = Array.from({ length: 10_000 }, (_, i) => queueNote(0, {
    id: i.toString(16).padStart(8, '0') + noteRef.id.slice(8), generation: i + 1
  }))
  const byId = new Map(rows.map(note => [note.id, note]))
  f.notes(async (_catalog, id) => byId.get(id) ?? null)
  const startId = rows[458].id
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, playlistId: noteRef.id, queueMode: 'shuffle', startId })
  const sessionId = f.session.snapshot()!.sessionId
  const snapshot = f.session.noteQueue(sessionId)!
  assert.equal(snapshot.notes.length, 10000)
  assert.equal(snapshot.notes[0].id, startId)
  assert.deepEqual(new Set(snapshot.notes.map(row => row.id)), new Set(byId.keys()))
  assert.notDeepEqual(snapshot.notes.slice(1, 11).map(row => row.id), rows.slice(1, 11).map(row => row.id))
  const expected = snapshot.notes.map(row => row.id)
  snapshot.notes.reverse()
  for (let index = 1; index < expected.length; index++) {
    f.session.control(sessionId, { kind: 'clip', action: 'next' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.session.snapshot()?.clip?.noteId, expected[index])
  }
  assert.deepEqual(f.saves, [])
})

test('auditions an unsaved selection on the active player without creating a note or starting a recording', async () => {
  const f = progressFixture()
  await f.session.open(target)
  f.start(34)
  const sessionId = f.session.snapshot()!.sessionId
  const before = f.session.snapshot()!.position
  const command = { ...jump, mode: 'once' as const, notes: [], selection: { sessionId, startMs: 3010, endMs: 8020 } }
  await assert.rejects(f.session.playNotes({ ...command, selection: { ...command.selection, sessionId: 'past' } }))
  assert.ok(await f.session.playNotes(command))
  assert.equal(f.session.snapshot()!.clip?.canReturn, true)
  assert.equal(f.session.snapshot()!.recordingProgress, false)
  f.start(3.01)
  f.raw({ 'time-pos': 8.02 })
  f.session.tick()
  assert.ok(f.session.snapshot()!.clip?.ended)
  f.session.control(sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.commands.at(-2), { kind: 'seek', seconds: before })
  assert.equal(f.loads.length, 1)
})

test('a fixed interval replays without a note, rejecting a foreign or superseded source before replacing playback', async () => {
  const f = progressFixture()
  const reference = { videoId: 2, resourceId: 8, startMs: 5123, endMs: 12945, key: 'a'.repeat(32) }
  const command = { ...jump, notes: [], mode: 'once' as const, reference }
  await assert.rejects(f.session.playNotes({ ...command, reference: { ...reference, key: 'b'.repeat(32) } }), /原始资源/)
  assert.equal(f.loads.length, 0)
  assert.ok(await f.session.playNotes(command))
  f.start(5.123)
  assert.equal(f.session.snapshot()?.target.resourceId, 8)
  assert.deepEqual(f.loadOptions, [{ paused: true, startMs: 5123 }])
  assert.equal(f.commands.some(c => c.kind === 'seek'), false)
  f.raw({ 'time-pos': 13 })
  f.session.tick()
  assert.equal(f.session.snapshot()?.position, 12.945)
  assert.equal(f.session.snapshot()?.paused, true)
  assert.equal(f.starts(), 0)
  assert.deepEqual(f.saves, [])
  f.resolve(async t => ({ target: t, title: 'changed', locator: 'new', mode: 'local', revision: 'replaced', resumeKey: 'new', identityKey: 'catalog' }))
  await assert.rejects(f.session.playNotes({ ...command, reference: { ...reference, resourceId: 9 } }), /原始资源/)
  assert.equal(f.session.snapshot()?.target.resourceId, 8)
})

test('a time point can scrub to either end of the disc and pauses at EOF without advancing or writing history', async () => {
  const f = progressFixture()
  const reference = { videoId: 2, resourceId: 3, startMs: 8000, key: 'a'.repeat(32) }
  await f.session.playNotes({ ...jump, mode: 'once', notes: [], reference })
  f.start(8)
  const state = f.session.snapshot()!
  assert.equal(state.clip?.point, true)
  assert.equal(state.clip?.endMs, 120000)
  f.session.control(state.sessionId, { kind: 'seek', seconds: 2 })
  assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 2 })
  f.start(2)
  f.raw({ 'eof-reached': true, 'time-pos': 119.98 }); f.session.tick()
  assert.equal(f.session.snapshot()?.phase, 'paused')
  assert.equal(f.session.snapshot()?.clip?.ended, true)
  assert.equal(f.starts(), 0)
  assert.deepEqual(f.saves, [])
  assert.equal(f.loads.length, 1)
})

test('successive references return once to the original paused disc, speed, audio and subtitles', async () => {
  const f = progressFixture()
  await f.session.open(target)
  const tracks = (selected: boolean) => JSON.stringify([
    { type: 'audio', id: 1, selected: !selected }, { type: 'audio', id: 2, selected, lang: 'ja' },
    { type: 'sub', id: 4, selected, codec: 'subrip' }
  ])
  f.raw({ 'time-pos': 32.1, pause: true, speed: 1.75, 'track-list': tracks(true) })
  f.session.tick()
  for (const resourceId of [6, 8]) {
    const reference = { videoId: 2, resourceId, startMs: 5000, key: 'a'.repeat(32) }
    await f.session.playNotes({ ...jump, mode: 'once', notes: [], reference })
    f.raw({ speed: 1, 'track-list': '[]' }); f.start(5)
  }
  f.commands.length = 0
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'return' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.session.snapshot()?.target, target)
  assert.equal(f.session.snapshot()?.speed, 1.75)
  assert.equal(f.session.snapshot()?.clip, undefined)
  f.raw({ pause: true, 'track-list': tracks(false) }); f.session.tick()
  assert.ok(f.commands.some(c => c.kind === 'seek' && c.seconds === 32.1))
  assert.deepEqual(f.commands.filter(c => c.kind === 'track'), [
    { kind: 'track', type: 'audio', id: 2 }, { kind: 'track', type: 'sub', id: 4 }
  ])
  assert.equal(f.session.snapshot()?.paused, true)
})

test('a reference must explicitly exit a queue and cannot return to that queue or its earlier origin', async () => {
  const f = progressFixture()
  await f.session.open(target)
  f.start(22)
  f.notes(async () => queueNote(0))
  await f.session.playNotes({ ...jump, mode: 'queue', notes: [queueRefs[0]] })
  f.start(2)
  const reference = { videoId: 2, resourceId: 7, startMs: 4900, key: 'a'.repeat(32) }
  const command = { ...jump, mode: 'once' as const, notes: [], reference }
  await assert.rejects(f.session.playNotes(command), /退出当前连播/)
  assert.equal(f.session.snapshot()!.clip?.mode, 'queue')
  assert.ok(await f.session.playNotes({ ...command, exitQueue: true }))
  assert.equal(f.session.snapshot()!.clip?.canReturn, false)
  assert.equal(f.session.noteQueue(f.session.snapshot()!.sessionId), null)
})

function confirmVideo(f: ReturnType<typeof fixture>, position = 1) {
  f.raw({ 'time-pos': position, pause: false, presentedFrames: 1, 'eof-reached': false })
  f.session.tick()
  f.raw({ 'time-pos': position + 0.1, presentedFrames: 2 })
  f.session.tick()
}

const nextFilm = { libraryId: 1, videoId: 4, resourceId: 5 }

test('the last successful film queue survives an opening, a failed decode and an early stop', async () => {
  const f = fixture()
  await f.session.open(target)
  assert.equal(f.session.films.queue.entries.length, 0)
  confirmVideo(f)
  assert.deepEqual(f.session.films.queue.entries, [{ videoId: 2, libraryId: 1 }])
  await f.session.open(nextFilm)
  assert.equal(f.session.films.queue.current?.videoId, 2)
  f.session.fail('不能解码')
  assert.equal(f.session.films.queue.current?.videoId, 2)
  await f.session.open(nextFilm)
  f.session.stop()
  assert.equal(f.session.films.queue.current?.videoId, 2)
  await f.session.open(nextFilm, { explicitVersion: true })
  confirmVideo(f)
  assert.deepEqual(f.session.films.queue.entries, [nextFilm])
  assert.equal(f.starts(), 2)
})

test('a second click on the playing resource can change scope without reloading, resetting progress or recording it twice', async () => {
  const f = fixture()
  await f.session.open(target)
  confirmVideo(f, 49)
  await f.session.open(target, { list: { entries: [nextFilm, target] } })
  assert.deepEqual(f.session.films.queue.saveIds(), [4, 2])
  assert.equal(f.session.films.queue.index, 1)
  await f.session.open(target)
  assert.deepEqual(f.session.films.queue.saveIds(), [2])
  assert.equal(f.session.snapshot()?.position, 49.1)
  assert.equal(f.loads.length, 1)
  assert.equal(f.starts(), 1)
})

function naturalEnd(f: ReturnType<typeof fixture>) {
  f.raw({ 'eof-reached': true, 'time-pos': 120 })
  f.session.tick()
}
const settleSwitch = () => new Promise<void>(resolve => setImmediate(resolve))

test('a natural end opens the next film once, preserves the display and waits for actual playback to advance', async () => {
  const f = fixture()
  f.session.films.configure({ countdown: false })
  await f.session.open(target, { list: { entries: [target, nextFilm] } })
  confirmVideo(f)
  const id = f.session.snapshot()!.sessionId
  f.session.control(id, { kind: 'volume', value: 28 })
  f.session.control(id, { kind: 'mute', muted: true })
  f.session.control(id, { kind: 'speed', value: 1.25 })
  f.session.control(id, { kind: 'presentation', value: 'docked' })
  f.raw({ volume: 28, mute: true, speed: 1.25 })
  naturalEnd(f)
  naturalEnd(f)
  await settleSwitch()
  assert.equal(f.loads.length, 2)
  assert.equal(f.session.films.queue.current?.videoId, 2)
  const state = f.session.snapshot()!
  assert.deepEqual(state.target, nextFilm)
  assert.deepEqual([state.volume, state.muted, state.speed, state.presentation], [28, true, 1.25, 'docked'])
  assert.equal(state.previousFilmSessionId, id)
  assert.equal(state.previousDiscSessionId, undefined)
  confirmVideo(f)
  assert.equal(f.session.films.queue.current?.videoId, 4)
  naturalEnd(f)
  await settleSwitch()
  assert.equal(f.session.films.queue.ended, true)
  assert.equal(f.loads.length, 2)
  assert.equal(f.starts(), 2)
})

test('the five-second countdown follows the next target, resets only on a change and can be cancelled on the last frame', async () => {
  const f = fixture()
  const films = f.session.films
  const third = { videoId: 6, libraryId: 1, resourceId: 7 }
  await f.session.open(target, { list: { entries: [target, nextFilm, third] } })
  confirmVideo(f)
  naturalEnd(f)
  await settleSwitch()
  assert.deepEqual(films.countdown, { target: nextFilm, seconds: 5 })
  f.advance(3900)
  f.session.tick()
  films.playNext([nextFilm])
  assert.equal(films.countdown?.seconds, 2)
  films.move([third.videoId], nextFilm.videoId)
  assert.deepEqual(films.countdown, { target: third, seconds: 5 })
  f.advance(2100)
  f.session.tick()
  assert.equal(f.loads.length, 1)
  films.cancelCountdown()
  f.advance(5000)
  f.session.tick()
  await settleSwitch()
  assert.equal(f.loads.length, 1)
  assert.equal(films.countdown, undefined)
  assert.equal(f.session.snapshot()?.phase, 'ended')
  assert.deepEqual(films.queue.saveIds(), [2, 6, 4])
})

test('immediate play and timer expiry each switch once, while stopping cancels a pending switch', async () => {
  for (const action of ['now', 'timeout', 'stop'] as const) {
    const f = fixture()
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    naturalEnd(f)
    await settleSwitch()
    if (action === 'now') await f.session.films.playNow()
    if (action === 'stop') f.session.stop()
    f.advance(4999)
    f.session.tick()
    assert.equal(f.loads.length, action === 'now' ? 2 : 1)
    f.advance(1)
    f.session.tick()
    await settleSwitch()
    assert.equal(f.loads.length, action === 'stop' ? 1 : 2)
    assert.equal(f.session.films.countdown, undefined)
  }
})

test('a film boundary is reached only after the last disc, including when automatic disc changes are disabled', async () => {
  for (const autoAdvance of [true, false]) {
    const f = qualityFixture()
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    f.session.control(f.session.snapshot()!.sessionId, { kind: 'autoAdvance', enabled: autoAdvance })
    naturalEnd(f)
    await settleSwitch()
    assert.equal(f.session.films.countdown?.seconds, undefined)
    if (!autoAdvance) {
      assert.equal(f.loads.length, 1)
      f.session.control(f.session.snapshot()!.sessionId, { kind: 'disc', resourceId: 4 })
      await settleSwitch()
    }
    assert.equal(f.session.snapshot()?.target.resourceId, 4)
    confirmVideo(f)
    naturalEnd(f)
    await settleSwitch()
    assert.equal(f.session.films.countdown?.target.videoId, 4)
    assert.equal(f.session.films.queue.current?.resourceId, 3)
  }
})

test('single repeat returns to the first disc and restarts a single file without an announcement', async () => {
  for (const multi of [true, false]) {
    const f = multi ? qualityFixture() : fixture()
    f.session.films.queue.setRepeat('one')
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    naturalEnd(f)
    await settleSwitch()
    if (multi) {
      assert.equal(f.session.snapshot()?.target.resourceId, 4)
      confirmVideo(f)
      naturalEnd(f)
      await settleSwitch()
    }
    assert.equal(f.session.films.countdown, undefined)
    assert.equal(f.session.snapshot()?.target.resourceId, 3)
    assert.equal(f.session.snapshot()?.phase, 'opening')
    assert.equal(f.loads.length, multi ? 3 : 2)
  }
})

test('automatic film changes default to the start, can resume or ask, and never resume when progress is disabled', async () => {
  for (const mode of ['start', 'resume', 'ask', 'disabled'] as const) {
    const f = fixture(undefined, {
      prepare: async source => ({ enabled: mode !== 'disabled', point: source.target.videoId === 4 ? { position: 52, duration: 120 } : null }),
      save() {}, clear() {}
    })
    f.session.films.configure({ countdown: false, automaticStart: mode === 'disabled' ? 'resume' : mode })
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    naturalEnd(f)
    await settleSwitch()
    f.raw({ 'time-pos': 0, 'eof-reached': false })
    f.session.tick()
    assert.equal(f.session.snapshot()?.resumePosition, mode === 'ask' ? 52 : null, mode)
    assert.equal(f.commands.some(command => command.kind === 'seek' && command.seconds === 52), mode === 'resume', mode)
    if (mode === 'ask') {
      f.session.stop()
      assert.equal(f.session.films.queue.current?.videoId, 2)
    }
  }
})

test('manual stepping ignores single repeat, asks for resume and picking the playing film keeps its position', async () => {
  const f = fixture(undefined, {
    prepare: async source => ({ enabled: true, point: source.target.videoId === 4 ? { position: 31, duration: 120 } : null }),
    save() {}, clear() {}
  })
  const films = f.session.films
  await f.session.open(target, { list: { entries: [target, nextFilm] } })
  confirmVideo(f)
  films.queue.setRepeat('one')
  await films.pick(2)
  assert.equal(f.loads.length, 1)
  await films.step(1)
  assert.equal(f.session.snapshot()?.resumePosition, 31)
  f.session.tick()
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'resume', choice: 'start' })
  confirmVideo(f, 0)
  assert.equal(films.queue.current?.videoId, 4)
  assert.equal(films.queue.repeat, 'one')
  await films.step(-1)
  assert.equal(f.session.snapshot()?.target.videoId, 2)
  assert.equal(films.countdown, undefined)
})

test('removing a paused current film loads its successor paused and clearing or removing the last one stops the decoder', async () => {
  for (const clear of [true, false]) {
    const f = fixture()
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    f.raw({ pause: true })
    f.session.tick()
    await f.session.films.remove([2])
    assert.equal(f.session.snapshot()?.target.videoId, 4)
    assert.equal(f.loadOptions.at(-1)?.paused, true)
    assert.equal(f.session.films.queue.current?.videoId, 4)
    assert.equal(f.starts(), 1)
    if (clear) f.session.films.clear()
    else await f.session.films.remove([4])
    assert.equal(f.session.snapshot(), null)
    assert.equal(f.session.films.queue.entries.length, 0)
  }
})

test('automatic playback skips unavailable films, reports safe reasons and stops after five or exhaustion even on repeat', async () => {
  for (const count of [2, 6]) {
    const f = fixture()
    const films = f.session.films
    films.configure({ countdown: false })
    films.queue.setRepeat('all')
    const missing = Array.from({ length: count }, (_, i) => ({ libraryId: null, videoId: 10 + i }))
    await f.session.open(target, { list: { entries: [target, ...missing] } })
    confirmVideo(f)
    naturalEnd(f)
    await settleSwitch()
    assert.equal(films.failures.length, count === 2 ? 2 : 5)
    assert.equal(films.blocked, count > 5)
    assert.equal(films.queue.ended, count === 2)
    assert.equal(f.loads.length, 1)
    assert.equal(films.queue.current?.videoId, 2)
    assert.equal(films.queue.entries.length, count + 1)
  }
})

test('startup errors skip to a playable film without recording the failures, but a mid-film interruption never advances', async () => {
  const f = fixture()
  const films = f.session.films
  films.configure({ countdown: false })
  const third = { libraryId: 1, videoId: 6, resourceId: 7 }
  const last = { libraryId: 1, videoId: 8, resourceId: 9 }
  await f.session.open(target, { list: { entries: [target, nextFilm, third, last] } })
  confirmVideo(f)
  naturalEnd(f)
  await settleSwitch()
  f.session.fail('解码失败')
  await settleSwitch()
  assert.equal(f.session.snapshot()?.target.videoId, 6)
  assert.deepEqual(films.failures.map(item => item.videoId), [4])
  assert.equal(f.starts(), 1)
  confirmVideo(f)
  f.session.fail('断流')
  await settleSwitch()
  assert.equal(f.session.snapshot()?.phase, 'error')
  assert.equal(films.queue.current?.videoId, 6)
  assert.equal(f.loads.length, 3)
  assert.equal(f.starts(), 2)
})

test('timeline jumps and temporary reviews preserve the film list, normal playback after exiting a review replaces it', async () => {
  for (const review of [true, false]) {
    const f = fixture()
    const films = f.session.films
    await f.session.open(target, { list: { entries: [target, nextFilm] } })
    confirmVideo(f)
    f.notes(async () => playingNote({ ...target, startMs: 1000, endMs: 5000 }))
    await f.session.playNotes({ ...jump, markerSessionId: f.session.snapshot()!.sessionId })
    assert.deepEqual(films.queue.saveIds(), [2, 4])
    f.notes(async () => playingNote({ ...nextFilm, startMs: 1000, endMs: 5000 }))
    await f.session.playNotes({ ...jump, mode: review ? 'once' : 'jump' })
    f.session.tick()
    if (review) {
      confirmVideo(f)
      assert.deepEqual(films.queue.saveIds(), [2, 4])
      f.session.control(f.session.snapshot()!.sessionId, { kind: 'clip', action: 'exit' })
    }
    confirmVideo(f)
    assert.deepEqual(films.queue.entries, [nextFilm])
    assert.equal(f.starts(), 2)
  }
})

test('the playback entry restores without autoplay, retains queues offline and drops just the revoked device catalog', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-queue-session-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'queues.json')
  const remote = { mode: 'remote' as const, serverId: 'one', catalogId: '1' }
  const local = { mode: 'local' as const, catalogId: '1' }
  const first = fixture()
  const storage = new FilmQueueStore(file)
  first.session.films.connect(storage, remote, 'available')
  await first.session.open(target)
  confirmVideo(first)
  first.session.films.playNext([nextFilm])
  first.session.stop()
  first.session.films.connect(storage, local, 'available')
  first.session.films.playNext([target])
  const second = fixture()
  const reopened = new FilmQueueStore(file)
  second.session.films.connect(reopened, remote, 'available')
  assert.equal(second.loads.length, 0)
  assert.deepEqual(second.session.films.queue.saveIds(), [2, 4])
  second.session.films.connect(reopened, remote, 'disconnected')
  second.session.films.connect(reopened, remote, 'available')
  assert.equal(second.session.films.queue.current?.videoId, 2)
  second.session.films.connect(reopened, remote, 'authInvalid')
  assert.equal(second.session.films.queue.entries.length, 0)
  assert.equal(new FilmQueueStore(file).get(remote).entries.length, 0)
  assert.deepEqual(new FilmQueueStore(file).get(local).saveIds(), [2])
})

test('a remote outage during automatic handoff pauses the queue without treating further films as unavailable', async () => {
  const f = fixture()
  const films = f.session.films
  films.configure({ countdown: false })
  await f.session.open(target, { list: { entries: [target, nextFilm, { ...nextFilm, videoId: 6 }] } })
  confirmVideo(f)
  f.resolve(async () => { throw Object.assign(new Error('offline'), { code: 'PLAYBACK_BRIDGE_CLOSED' }) })
  naturalEnd(f)
  await settleSwitch()
  assert.equal(f.resolves(), 2)
  assert.equal(films.state().blocked, true)
  assert.deepEqual(films.failures, [])
  assert.equal(films.queue.ended, false)
  assert.equal(films.queue.current?.videoId, 2)
})

test('a late rejection after Stop cannot skip to another film or resurrect playback', async () => {
  const f = fixture()
  f.session.films.configure({ countdown: false })
  const last = { videoId: 6, libraryId: 1, resourceId: 7 }
  await f.session.open(target, { list: { entries: [target, nextFilm, last] } })
  confirmVideo(f)
  let reject!: (reason: Error) => void
  f.resolve(() => new Promise((_, failed) => { reject = failed }))
  naturalEnd(f)
  await settleSwitch()
  f.session.stop()
  reject(new Error('late'))
  await settleSwitch()
  assert.equal(f.resolves(), 2)
  assert.equal(f.session.snapshot(), null)
  assert.deepEqual(f.session.films.failures, [])
})

test('arranging the existing queue cancels a delayed replacement before its resource loads', async () => {
  const f = fixture()
  const films = f.session.films
  await f.session.open(target, { list: { entries: [target, nextFilm] } })
  confirmVideo(f)
  let release!: (source: PlaybackSource) => void
  f.resolve(() => new Promise(done => { release = done }))
  const other = { libraryId: 1, videoId: 6, resourceId: 7 }
  const replacing = f.session.open(other)
  await settleSwitch()
  films.playNext([{ videoId: 8, libraryId: 1, resourceId: 9 }])
  release({ target: other, title: '', mode: 'local', locator: 'test.mp4', identityKey: 'catalog', revision: '1', resumeKey: '8' })
  assert.equal(await replacing, false)
  assert.equal(f.session.snapshot()?.target.videoId, 2)
  assert.equal(f.loads.length, 1)
  assert.equal(f.released.length, 1)
  assert.deepEqual(films.queue.saveIds(), [2, 8, 4])
})

test('ordinary playback of the resource under temporary review exits its bounds without losing position', async () => {
  const f = fixture()
  const films = f.session.films
  await f.session.open(target, { list: { entries: [target, nextFilm] } })
  confirmVideo(f)
  f.notes(async () => playingNote({ ...nextFilm, startMs: 1000, endMs: 5000 }))
  await f.session.playNotes({ ...jump, mode: 'once' })
  confirmVideo(f)
  const preview = f.session.snapshot()!
  assert.ok(preview.clip)
  await f.session.open(nextFilm)
  assert.equal(f.session.snapshot()?.sessionId, preview.sessionId)
  assert.equal(f.session.snapshot()?.position, preview.position)
  assert.equal(f.session.snapshot()?.clip, undefined)
  assert.deepEqual(films.queue.saveIds(), [2, 4])
  confirmVideo(f)
  assert.deepEqual(films.queue.saveIds(), [4])
  assert.equal(f.starts(), 2)
})

test('removing the active film stops its decoder even when the successor cannot open', async () => {
  const f = fixture()
  const missing = { libraryId: null, videoId: 4 }
  await f.session.open(target, { list: { entries: [target, missing] } })
  confirmVideo(f)
  await assert.rejects(f.session.films.remove([target.videoId]), /所选影片资源不存在/)
  assert.equal(f.session.snapshot(), null)
  assert.deepEqual(f.session.films.queue.entries, [missing])
  assert.equal(f.starts(), 1)
})


test('replaying the current film from the transport clears the finished status without resetting queue order', async () => {
  const f = fixture()
  await f.session.open(nextFilm, { list: { entries: [target, nextFilm] } })
  confirmVideo(f)
  naturalEnd(f)
  await settleSwitch()
  assert.equal(f.session.films.state().ended, true)
  f.session.control(f.session.snapshot()!.sessionId, { kind: 'restart' })
  confirmVideo(f, 0)
  assert.equal(f.session.snapshot()?.phase, 'playing')
  assert.equal(f.session.films.state().ended, false)
  assert.equal(f.session.films.state().index, 1)
  assert.deepEqual(f.session.films.queue.saveIds(), [2, 4])
})

test('switching a live queue mode keeps its position and restores original order independently of shuffle', async () => {
  const f = progressFixture()
  const rows = [queueNote(0), queueNote(1), queueNote(2)]
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, startId: rows[1].id })
  const before = f.session.snapshot()!
  const mode = (value: string) => f.session.control(before.sessionId,
    playbackControlSchema.parse({ kind: 'clip', action: 'mode', mode: value }))
  mode('shuffle')
  const current = f.session.snapshot()!
  assert.equal(current.clip?.queueMode, 'shuffle')
  assert.equal(current.position, before.position)
  assert.equal(current.clip?.noteId, rows[1].id)
  const queue = f.session.noteQueue(current.sessionId)!
  assert.deepEqual(queue.originalIds, rows.map(row => row.id))
  assert.equal(queue.notes[current.clip!.index!].id, rows[1].id)
  mode('sequential')
  assert.equal(f.session.snapshot()?.clip?.index, 1)
  f.session.control(current.sessionId, { kind: 'clip', action: 'next' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.session.snapshot()?.clip?.noteId, rows[2].id)
  assert.deepEqual(f.saves, [])
})

test('a waiting film starts in the dock or expands on cover activation, retaining resume choice and selection on stop', async () => {
  const f = fixture(undefined, {
    prepare: async () => ({ enabled: true, point: { position: 43, duration: 120 } }), save() {}, clear() {}
  })
  const films = f.session.films
  films.playNext([target, nextFilm])
  for (const view of ['docked', 'expanded'] as const) {
    await films.pick(target.videoId, view)
    assert.equal(f.session.snapshot()?.presentation, view)
    assert.equal(f.session.snapshot()?.resumePosition, 43)
    f.session.stop()
    assert.equal(f.session.snapshot(), null)
    assert.equal(films.state().current?.videoId, target.videoId)
  }
})

test('picking the paused film resumes it in place', async () => {
  const f = fixture()
  await f.session.open(target)
  confirmVideo(f)
  f.raw({ pause: true })
  f.session.tick()
  await f.session.films.pick(target.videoId)
  assert.deepEqual(f.commands.at(-1), { kind: 'pause', paused: false })
  assert.equal(f.loads.length, 1)
})

test('the last frame stays expanded until docked, then only the completed queue remains', async () => {
  for (const dockFirst of [false, true]) {
    const f = fixture()
    await f.session.open(target)
    confirmVideo(f)
    const dock = () => f.session.control(f.session.snapshot()!.sessionId, { kind: 'presentation', value: 'docked' })
    if (dockFirst) dock()
    naturalEnd(f)
    await settleSwitch()
    if (!dockFirst) {
      assert.equal(f.session.snapshot()?.phase, 'ended')
      dock()
    }
    assert.equal(f.session.snapshot(), null)
    assert.equal(f.session.films.state().ended, true)
    assert.equal(f.session.films.state().current?.videoId, target.videoId)
  }
})

test('editing a clip queue preserves the playing interval and changes only its remaining arrangement', async () => {
  const f = progressFixture()
  const rows = [queueNote(0), queueNote(1), queueNote(2), queueNote(2, { id: 'd' + noteRef.id.slice(1), title: '雪山' })]
  const [a, b, c, d] = rows
  f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
  await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, startId: b.id })
  f.session.tick()
  f.start(4)
  const { sessionId, position, clip } = f.session.snapshot()!
  const queueId = clip!.queueId!
  f.session.control(sessionId, { kind: 'clip', action: 'move', queueId, noteId: d.id, beforeId: c.id })
  assert.deepEqual(f.session.noteQueue(sessionId)?.originalIds, [a.id, b.id, d.id, c.id])
  assert.equal(f.session.snapshot()?.clip?.nextTitle, '雪山')
  const remove = (id: string) => f.session.control(sessionId, { kind: 'clip', action: 'remove', queueId: id, noteId: a.id })
  remove(queueId)
  assert.equal(f.session.snapshot()?.clip?.total, 4, 'an obsolete panel cannot remove a clip')
  remove(f.session.snapshot()!.clip!.queueId!)
  assert.deepEqual(f.session.noteQueue(sessionId)?.notes.map(n => n.id), [b.id, d.id, c.id])
  assert.equal(f.session.snapshot()?.position, position)
  assert.equal(f.session.snapshot()?.clip?.index, 0)
  assert.equal(f.session.snapshot()?.clip?.remainingMs, 16000)
  assert.deepEqual(rows.map(n => n.id), [a.id, b.id, c.id, d.id])
  f.session.control(sessionId, { kind: 'clip', action: 'next' })
  await settleSwitch()
  assert.equal(f.session.snapshot()?.clip?.noteId, d.id)
  assert.deepEqual(f.saves, [])
})

test('removing the current clip preserves pause, falls back to a paused previous start and stops on empty', async () => {
  for (const paused of [false, true]) {
    const f = progressFixture()
    const rows = [queueNote(0), queueNote(1), queueNote(2)]
    f.notes(async (_catalog, id) => rows.find(row => row.id === id) ?? null)
    f.session.films.playNext([target])
    await f.session.playNotes({ ...jump, mode: 'queue', notes: rows, startId: rows[1].id, queueMode: 'all' })
    f.session.tick()
    f.raw({ 'time-pos': 4, pause: paused })
    f.session.tick()
    const remove = async () => {
      const { sessionId, clip } = f.session.snapshot()!
      f.session.control(sessionId, playbackControlSchema.parse({
        kind: 'clip', action: 'remove', queueId: clip!.queueId, noteId: clip!.noteId
      }))
      await settleSwitch()
    }
    await remove()
    assert.equal(f.session.snapshot()?.clip?.noteId, rows[2].id)
    f.session.tick()
    assert.deepEqual(f.commands.at(-1), paused ? { kind: 'seek', seconds: 2 } : { kind: 'pause', paused: false })
    await remove()
    assert.equal(f.session.snapshot()?.clip?.noteId, rows[0].id)
    f.session.tick()
    assert.deepEqual(f.commands.at(-1), { kind: 'seek', seconds: 2 })
    await remove()
    assert.equal(f.session.snapshot(), null)
    assert.equal(f.session.films.state().current?.videoId, target.videoId)
    assert.deepEqual(f.saves, [])
  }
})

test('editing an already preloaded next clip releases its decoder and prevents a stale activation on replay', async () => {
  const f = await preloadFixture()
  await f.advance(8)
  const { sessionId, clip } = f.session.snapshot()!
  f.session.control(sessionId, { kind: 'clip', action: 'remove', queueId: clip!.queueId!, noteId: queueRefs[1].id })
  assert.deepEqual(f.actions, ['prepare 7140', 'dispose'])
  await f.advance(10)
  assert.ok(f.session.snapshot()?.clip?.ended)
  f.session.control(sessionId, { kind: 'restart' })
  await settleSwitch()
  assert.equal(f.session.snapshot()?.clip?.total, 1)
  assert.equal(f.session.snapshot()?.target.resourceId, 21)
  assert.equal(f.loads.length, 1)
})
