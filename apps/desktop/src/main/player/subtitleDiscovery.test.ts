import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { NativePlayback } from './nativePlayback'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import type { PlaybackSource } from './playbackSource'
import { createSubtitleDiscovery } from './subtitleDiscovery'

async function fixture(mode: 'local' | 'strm' = 'local', sidecarRemoved?: (file: string) => Promise<boolean>) {
  // Match PlaybackSourceResolver: sources use real paths, including Windows
  // short temp names and macOS /var aliases.
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-discovery-')))
  const file = path.join(root, 'ABC.zh.srt')
  await fs.writeFile(file, 'subtitle')
  let playback: PlaybackSnapshot | null = { sessionId: 'one', source: mode, phase: 'playing', tracks: [] } as unknown as PlaybackSnapshot
  const source = { mode, locator: mode === 'local' ? path.join(root, 'ABC.mp4') : 'https://fixture.invalid/signed',
    mediaName: 'ABC.strm', resumeKey: 'revision-1' } as PlaybackSource
  const added: Array<{ file: string; selected: boolean }> = []
  const selections: Array<number | null> = []
  const removed: string[] = []
  const tracks: Array<{ id: number; type: string; 'external-filename': string; selected?: boolean }> = []
  let wait = async (): Promise<void> => {}
  const deps = { filename: path.join(root, 'choices.json'), native: { read: () => ({ 'track-list': JSON.stringify(tracks) }), removeSubtitleFile: async (filename: string) => {
      removed.push(filename)
      const index = tracks.findIndex(track => track['external-filename'] === filename)
      if (index >= 0) tracks.splice(index, 1)
    } } as NativePlayback,
    playback: () => playback, source: () => source, validate: async () => { await wait() }, sidecarRemoved,
    localStrm: { enabled: () => true, anchor: async () => path.join(root, 'ABC.strm') },
    add: (_id: string, file: string, selected: boolean) => { added.push({ file, selected }); tracks.push({ id: tracks.length + 1, type: 'sub', 'external-filename': file }) },
    select: (_id: string, id: number | null) => { selections.push(id) } }
  let discovery = createSubtitleDiscovery(deps)
  return { root, file, source, added, selections, removed, get discovery() { return discovery },
    stop: () => { playback = null },
    start: () => { playback = { sessionId: 'new', source: 'local', phase: 'playing', tracks: [] } as unknown as PlaybackSnapshot },
    tick: () => discovery.tick(playback), replace: () => { playback = { ...playback!, sessionId: 'two' } },
    selectTrack(file: string) {
      for (const track of tracks) track.selected = track['external-filename'] === file
      playback = { ...playback!, tracks: tracks.map(track => ({ ...track })) } as unknown as PlaybackSnapshot
    },
    wait: (fn: typeof wait) => { wait = fn },
    restart: async () => { await discovery.close(); tracks.length = 0; added.length = 0; selections.length = 0; discovery = createSubtitleDiscovery(deps) },
    cleanup: async () => { await discovery.close(); await fs.rm(root, { recursive: true, force: true }) } }
}

test('remote and STRM playback auto-load generated sidecars and refresh changed revisions', async t => {
  for (const mode of ['strm', 'remote'] as const) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-saved-sidecars-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    let revision = 'one', selected: number | null = null
    const added: string[] = [], removed: string[] = [], replaced: string[] = []
    const selectOnLoad: boolean[] = []
    const playback = { sessionId: 'session', source: mode, phase: 'playing', tracks: [] } as unknown as PlaybackSnapshot
    const source = { mode, mediaName: 'movie.strm', locator: 'https://fixture.invalid/stream', resumeKey: 'resource' } as PlaybackSource
    const discovery = createSubtitleDiscovery({ filename: path.join(root, 'choices.json'), playback: () => playback, source: () => source,
      native: { read: () => ({ 'track-list': JSON.stringify(added.map((file, index) => ({
        id: index + 1, type: 'sub', 'external-filename': file, selected: selected === index + 1
      })).filter(track => !removed.includes(track['external-filename']))) }),
      removeSubtitleFile: async file => { removed.push(file) } } as NativePlayback,
      validate: async () => {}, select: (_session, track) => { selected = track },
      add: (_session, file, select) => { added.push(file); selectOnLoad.push(select) },
      sidecarRemoved: async file => { replaced.push(file); return mode === 'strm' },
      readSidecars: async () => [{ name: 'movie.zh-ja.ai.ass', content: 'subtitle ' + revision, revision, output: 'bilingual' }]
    })
    try {
      discovery.tick(playback)
      await discovery.refresh()
      discovery.tick(playback)
      assert.equal(selected, 1)
      assert.equal(await fs.readFile(added[0], 'utf8'), 'subtitle one')
      revision = 'two'
      await discovery.refreshSaved(playback.sessionId)
      assert.deepEqual(removed, [added[0]])
      assert.deepEqual(replaced, [added[0]])
      assert.deepEqual(selectOnLoad, [false, mode === 'remote'], 'preserve a manual choice when AI did not own the replaced track')
      assert.equal(await fs.readFile(added[1], 'utf8'), 'subtitle two')
    } finally { await discovery.close() }
    await assert.rejects(fs.access(added[1]))
  }
})

test('local STRM retains linked files and deletes confirmed sidecars without touching the stream pointer', async () => {
  const f = await fixture('strm')
  const pointer = path.join(f.root, 'ABC.strm')
  const linked = path.join(f.root, 'translation.ass')
  await fs.writeFile(pointer, f.source.locator)
  await fs.writeFile(linked, '[Script Info]')
  try {
    assert.deepEqual((await f.discovery.files(f.source)).files.map(file => file.path), [f.file])
    await f.discovery.associateFiles(f.source, [linked])
    await f.discovery.refresh()
    assert.deepEqual(f.added.map(track => track.file).sort(), [linked, f.file].sort())
    const selected = (await f.discovery.files(f.source)).files.find(file => file.path === f.file)!
    await f.discovery.deleteFile(f.source, selected.deleteRevision!, async (_file, remove) => {
      await remove()
      await f.discovery.fileRemoved(f.file)
    })
    assert.deepEqual((await f.discovery.files(f.source)).files.map(file => file.path), [linked])
    assert.deepEqual(f.removed, [f.file])
    await assert.rejects(fs.access(f.file))
    assert.equal(await fs.readFile(pointer, 'utf8'), f.source.locator)
  } finally { await f.cleanup() }
})

test('local STRM selects the same-directory AI ASS ahead of a linked SRT or a matching external file', async () => {
  const f = await fixture('strm')
  try {
    const directory = path.join(f.root, 'external')
    await fs.mkdir(directory)
    const linked = path.join(directory, 'ABC.zh-ja.ai.ass')
    const ass = path.join(f.root, 'ABC.zh-ja.ai.ass')
    const srt = path.join(f.root, 'ABC.zh-ja.ai.srt')
    await Promise.all([linked, ass, srt].map(file => fs.writeFile(file, 'subtitle')))
    await f.discovery.associateFiles(f.source, [linked, srt])
    await f.discovery.refresh()
    assert.deepEqual(f.discovery.savedAiSubtitle('one'), { file: ass, output: 'bilingual' })
  } finally { await f.cleanup() }
})

test('a qualified subtitle belongs to the longer media stem in the same directory', async () => {
  const f = await fixture()
  try {
    const secondMedia = path.join(f.root, 'ABC.ja.mp4')
    const subtitle = path.join(f.root, 'ABC.ja.srt')
    await Promise.all([f.source.locator, secondMedia, subtitle].map(file => fs.writeFile(file, 'fixture')))
    const files = await f.discovery.files(f.source)
    assert.deepEqual(files.files.map(file => file.path), [f.file])
    const secondFiles = await f.discovery.files({ ...f.source, locator: secondMedia })
    assert.deepEqual(secondFiles.files.map(file => file.path), [subtitle])
  } finally { await f.cleanup() }
})

test('reloading a local sidecar reselects it only when AI did not own the old track', async () => {
  for (const aiOwned of [false, true]) {
    const notified: string[] = []
    const f = await fixture('local', async file => { notified.push(file); return aiOwned })
    try {
      await f.discovery.refresh()
      f.selectTrack(f.file)
      await f.discovery.refreshSaved('one', f.file)
      assert.deepEqual(notified, [f.file])
      assert.deepEqual(f.added.map(track => track.selected), [false, !aiOwned])
    } finally { await f.cleanup() }
  }
})

test('automatic discovery adds unselected tracks and restores explicitly disabled subtitles after restart', async () => {
  const f = await fixture()
  try {
    f.tick(); await f.discovery.refresh(); f.tick()
    assert.deepEqual(f.added, [{ file: f.file, selected: false }])
    assert.deepEqual(f.selections, [1])
    f.discovery.selected(null)
    await f.restart(); f.tick(); await f.discovery.refresh(); f.tick()
    assert.deepEqual(f.selections, [null])
  } finally { await f.cleanup() }
})

test('manual selection while discovery waits cannot be overwritten; refresh does not duplicate tracks', async () => {
  const f = await fixture()
  let release!: () => void
  const waiting = new Promise<void>(done => { release = done })
  f.wait(() => waiting)
  try {
    f.tick()
    f.discovery.selected(null)
    release(); await f.discovery.refresh(); f.tick()
    assert.equal(f.selections.length, 0)
    await f.discovery.refresh(); f.tick()
    assert.equal(f.selections.length, 0)
    assert.equal(f.added.length, 1)
  } finally { release(); await f.cleanup() }
})

test('late discovery never adds old subtitles to a replacement playback', async () => {
  const f = await fixture()
  let release!: () => void
  const waiting = new Promise<void>(done => { release = done })
  f.wait(() => waiting)
  try {
    f.tick()
    const old = f.discovery.refresh()
    f.replace(); release(); await old
    assert.equal(f.added.length, 0)
    assert.equal(f.selections.length, 0)
  } finally { release(); await f.cleanup() }
})

test('a refresh requested by a new playback waits for the old scan and discovers its saved AI file', async () => {
  const f = await fixture()
  let release!: () => void
  const waiting = new Promise<void>(done => { release = done })
  f.wait(() => waiting)
  try {
    const file = path.join(f.root, 'ABC.zh-ja.ai.srt')
    await fs.writeFile(file, 'saved AI subtitle')
    const old = f.discovery.refresh()
    f.replace()
    const current = f.discovery.refresh()
    release()
    await Promise.all([old, current])
    assert.equal(f.added.filter(item => item.file === file).length, 1)
    assert.deepEqual(f.discovery.savedAiSubtitle('two'), { file, output: 'bilingual' })
  } finally { release(); await f.cleanup() }
})

test('turning AI display off keeps a saved AI track that was already selected', async () => {
  const f = await fixture()
  try {
    const file = path.join(f.root, 'ABC.zh-ja.ai.srt')
    await fs.writeFile(file, 'saved AI subtitle')
    await f.discovery.refresh()
    f.selectTrack(file)
    const selection = await f.discovery.selectSavedAiSubtitle('one', f.discovery.savedAiSubtitle('one')!, new AbortController().signal)
    assert.equal(selection.previous, selection.track)
    f.discovery.restoreSavedAiSubtitle('one', selection)
    assert.deepEqual(f.selections, [])
  } finally { await f.cleanup() }
})

test('resource associations work without playback, survive restart and preserve explicit subtitle off', async () => {
  const f = await fixture()
  const linked = path.join(f.root, 'handpicked.ass')
  try {
    await fs.writeFile(linked, '[Script Info]')
    f.tick(); await f.discovery.refresh(); f.tick(); f.discovery.selected(null)
    f.stop()
    await f.discovery.associateFiles(f.source, [linked, linked])
    assert.equal(f.added.length, 1, 'management alone does not operate the player')
    await f.restart()
    const listed = await f.discovery.files(f.source)
    assert.equal(listed.error, null)
    assert.deepEqual(listed.files.map(file => [file.name, file.source, file.available]), [
      ['handpicked.ass', 'linked', true], ['ABC.zh.srt', 'directory', true]
    ])
    f.start(); f.tick(); await f.discovery.refresh(); f.tick()
    assert.deepEqual(new Set(f.added.map(item => item.file)), new Set([linked, f.file]))
    assert.deepEqual(f.selections, [null], 'adding an association cannot replace the saved off preference')
    await fs.rm(linked)
    const missing = (await f.discovery.files(f.source)).files.find(file => file.path === linked)
    assert.equal(missing?.available, false)
    assert.match(missing?.error ?? '', /文件不存在/)
  } finally { await f.cleanup() }
})

test('invalid or unauthorized associations never update the resource record', async () => {
  const f = await fixture()
  const linked = path.join(f.root, 'another.srt'), invalid = path.join(f.root, 'not-a-subtitle.txt')
  try {
    await fs.writeFile(linked, 'subtitle'); await fs.writeFile(invalid, 'text')
    await assert.rejects(f.discovery.associateFiles(f.source, [linked, invalid]), /SRT \/ ASS/)
    assert.equal((await f.discovery.files(f.source)).files.length, 1)
    f.wait(async () => { throw new Error('resource changed') })
    await assert.rejects(f.discovery.associateFiles(f.source, [linked]), /resource changed/)
    f.wait(async () => {})
    assert.equal((await f.discovery.files(f.source)).files.length, 1)
    await assert.rejects(f.discovery.associateFiles({ ...f.source, mode: 'remote' }, [linked]), /本机资源/)
  } finally { await f.cleanup() }
})

test('corrupt association storage remains readable as a warning but cannot report an added file as saved', async () => {
  const f = await fixture()
  const linked = path.join(f.root, 'manual.srt')
  try {
    await f.discovery.close()
    await fs.writeFile(path.join(f.root, 'choices.json'), 'corrupt')
    await fs.writeFile(linked, 'subtitle')
    await f.restart()
    assert.match((await f.discovery.files(f.source)).error ?? '', /原文件已保留/)
    await assert.rejects(f.discovery.associateFiles(f.source, [linked]), /无法读取/)
    assert.equal(await fs.readFile(path.join(f.root, 'choices.json'), 'utf8'), 'corrupt')
  } finally { await f.cleanup() }
})

test('confirmed deletion unlinks the listed file, unloads its track and clears shared associations', async () => {
  const f = await fixture()
  const unrelated = path.join(f.root, 'Other.zh.srt')
  const other = { ...f.source, locator: path.join(f.root, 'Other.mp4'), resumeKey: 'other' }
  try {
    await fs.writeFile(unrelated, 'other')
    await f.discovery.associateFiles(f.source, [f.file])
    await f.discovery.associateFiles(other, [f.file])
    await f.discovery.refresh()
    f.selectTrack(f.file); f.discovery.selected(1)
    const listed = await f.discovery.files(f.source)
    const revision = listed.files.find(file => file.path === f.file)?.deleteRevision
    assert.ok(revision)
    const remove = async (filename: string, unlink: () => Promise<void>) => { await unlink(); await f.discovery.fileRemoved(filename) }
    await assert.rejects(f.discovery.deleteFile(other, revision, remove), /已变化/)
    await f.discovery.deleteFile(f.source, revision, remove)
    await assert.rejects(fs.stat(f.file), { code: 'ENOENT' })
    assert.deepEqual(f.removed, [f.file])
    assert.deepEqual((await f.discovery.files(f.source)).files, [])
    assert.deepEqual((await f.discovery.files(other)).files.map(file => file.path), [unrelated])
    await f.restart()
    assert.deepEqual((await f.discovery.files(f.source)).files, [])
    assert.equal(await fs.readFile(unrelated, 'utf8'), 'other')
  } finally { await f.cleanup() }
})

test('a replacement after confirmation cannot be deleted while waiting for output access', async () => {
  const f = await fixture()
  try {
    const revision = (await f.discovery.files(f.source)).files[0].deleteRevision!
    await assert.rejects(f.discovery.deleteFile(f.source, revision, async (_file, remove) => {
      await fs.unlink(f.file)
      await fs.writeFile(f.file, 'replacement subtitle')
      await remove()
    }), /文件已变化/)
    assert.equal(await fs.readFile(f.file, 'utf8'), 'replacement subtitle')
    assert.deepEqual(f.removed, [])
  } finally { await f.cleanup() }
})
