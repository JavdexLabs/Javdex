// Measure the built application against synthetic data only. See VIDEO_NOTES_ENHANCEMENTS_PLAN.md.
import { startNoteServer, launchNoteDesktop } from './video-notes-acceptance-support.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  closeAcceptance, createAcceptanceDirectory, nativeEvidence, output, seedAcceptanceCatalog, waitForState
} from './playback-acceptance-support.mjs'

if (process.argv.includes('--bulk-import')) {
  execFileSync(process.execPath, ['scripts/run-electron-tests.mjs',
    'apps/desktop/src/main/backends/remote/multiDevice.integration.test.ts'], {
    env: { ...process.env, JAVDEX_NOTE_BULK: '1' }, stdio: 'inherit'
  })
  process.exit(0)
}

if (process.argv.includes('--bulk-backup')) {
  const { default: electron } = await import('electron')
  execFileSync(electron, ['--require', './scripts/register-test-paths.cjs', '--import', './scripts/register-electron-tests.mjs',
    '--test', '--test-name-pattern=10,000 screenshots',
    'packages/library/src/catalog/catalogBackup.test.ts'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', JAVDEX_NOTE_BULK: '1',
      JAVDEX_NOTE_REMOTE: process.argv.includes('--remote') ? '1' : '0' }, stdio: 'inherit'
  })
  process.exit(0)
}

const directory = createAcceptanceDirectory('notes-performance-')
const cpu = process.argv.includes('--javdex-cpu')
const remote = process.argv.includes('--remote')
const host = remote ? createAcceptanceDirectory('server-notes-perf-') : directory
const media = path.join(host, 'media')
const mode = (remote ? 'remote-' : '') + (cpu ? 'cpu' : 'auto')
const result = {
  platform: process.platform, arch: process.arch, release: os.release(), cpu: os.cpus()[0].model,
  version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
  // A copied desktop build can run on a test host without the original .git directory.
  base: process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  main: createHash('sha256').update(fs.readFileSync('out/main/index.js')).digest('hex'),
  rows: 100000, markers: 1000, playback: {}, queries: {}
}

function seed() {
  fs.mkdirSync(media)
  const files = Array.from({ length: 101 }, (_, i) => path.join(media, 'test-' + i + '.mp4'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', files[0]])
  for (const file of files.slice(1)) fs.linkSync(files[0], file)
  const [empty, ...videos] = seedAcceptanceCatalog(host, files)
  const ranges = []
  const db = new DatabaseSync(path.join(host, 'data', 'library.db'))
  try {
    db.exec('BEGIN; UPDATE video_resources SET duration_seconds=30')
    const insert = db.prepare(`INSERT INTO video_notes
      (id,video_id,resource_id,start_ms,end_ms,title,body,favorite,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    const tag = db.prepare('INSERT INTO tags(name) VALUES (?)')
    const tags = ['转场', '对白', '构图', '色彩'].map(name => tag.run(name).lastInsertRowid)
    const link = db.prepare('INSERT INTO video_note_tag(note_id,tag_id) VALUES (?,?)')
    let links = 0
    for (const [index, video] of videos.entries()) {
      for (let i = 0; i < result.markers; i++) {
        const id = randomUUID()
        const created = new Date(Date.UTC(2026, 0, 1, index, i)).toISOString()
        const start = i * 29
        const film = index > 0 && i % 10 === 0
        const range = !film && i % 3 !== 0
        insert.run(id, video.videoId, film ? null : video.resourceId, film ? null : start,
          range ? start + 900 : null, film || range ? '场景 ' + i : '', i === 911 ? '寒夜站台' : '夜景片段，记录这次拍摄中的机位和色调。',
          Number((film || range) && i % 8 === 0), created, created)
        if (!range) continue
        ranges.push(id)
        // Keep 100,000 tag links evenly spread over the same four labels.
        for (let n = 0; n < 2 && links < result.rows; n++) link.run(id, tags[links++ % tags.length])
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
  return { empty, dense: videos[0], ranges }
}

let app
let server
try {
  const { empty, dense, ranges } = seed()
  if (remote) server = await startNoteServer(host, media)
  const errors = []
  const client = await launchNoteDesktop({
    profile: directory, log: 'notes-perf-' + mode + '.log', cpu, errors, server, oneTimeToken: server?.oneTimeToken
  })
  app = client.app
  const page = client.page
  await page.waitForFunction(() => window.api?.notes && document.querySelector('nav'))
  const { session } = await page.evaluate(() => window.api.desktop.getSession())
  assert.equal(session.mode, remote ? 'remote' : 'local')
  result.catalogMode = session.mode
  result.schema = session.schemaVersion
  const ms = value => Math.round(value * 10) / 10
  const measure = async operation => {
    const start = performance.now()
    await operation()
    return ms(performance.now() - start)
  }
  for (const [name, query, total] of [
    ['first', {}, 100000], ['second', { offset: 50 }, 100000], ['last', { offset: 99950 }, 100000],
    ['titleOrText', { search: '寒夜站台' }, 100], ['globalTag', { search: '色彩', global: true }, 25000],
    ['inLibrary', { libraryIds: [1] }, 100000], ['byTag', { tags: ['色彩'] }, 25000],
    ['byFilm', { sort: 'video' }, 100000], ['byDuration', { sort: 'duration' }, 100000],
    ['track', { resourceId: dense.resourceId, videoId: dense.videoId, sort: 'position', limit: 200 }, 1000]
  ]) {
    const samples = []
    for (let i = 0; i < 5; i++) {
      samples.push(await measure(async () => {
        const count = await page.evaluate(async params => {
          const { total, items } = await window.api.notes.list(params)
          return [total, items.length]
        }, { limit: 50, ...query })
        assert.deepEqual(count, [total, query.limit ?? 50], name)
      }))
    }
    result.queries[name] = { samples, medianMs: samples.toSorted((a, b) => a - b)[2] }
    console.log(name, samples)
  }
  const memory = async () => ms(await app.evaluate(({ app }) => app.getAppMetrics()
    .reduce((total, item) => total + item.memory.workingSetSize, 0) / 1024))
  const button = name => page.getByRole('button', { name, exact: true })
  const frames = async (count, scroll = false) => page.evaluate(async ({ count, scroll }) => {
    const samples = []
    let list = scroll && document.querySelector('article')
    while (list && list.scrollHeight <= list.clientHeight) list = list.parentElement
    if (scroll && !list) throw new Error('Expected scrollable note list')
    let last
    for (let i = 0; i <= count; i++) {
      const time = await new Promise(resolve => requestAnimationFrame(resolve))
      if (last) samples.push(time - last)
      last = time
      if (list) list.scrollTop = (list.scrollHeight - list.clientHeight) * i / count
    }
    samples.sort((a, b) => a - b)
    const rounded = n => Number(n.toFixed(2))
    return { frames: count, p95Ms: rounded(samples[Math.floor(count * 0.95)]), maxMs: rounded(samples.at(-1)),
      over50Ms: samples.filter(value => value > 50).length }
  }, { count, scroll })
  result.startMiB = await memory()
  result.firstVisibleMs = await measure(async () => {
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('article').length >= 50)
  })
  const surface = page.locator('div[data-size]').filter({ has: page.locator('article') })
  result.nextVisibleMs = await measure(async () => {
    await button('紧凑列表').click()
    await page.waitForFunction(() => {
      const list = document.querySelector('article')?.closest('div[data-size]')
      return list && list.scrollHeight > 20000
    })
    const top = await surface.locator('article').first().textContent()
    await surface.evaluate(element => { element.scrollTop = 20000 })
    await page.waitForFunction(previous => document.querySelectorAll('article').length >= 50 &&
      document.querySelector('article').textContent !== previous, top)
  })
  result.scroll = await frames(60, true)
  result.searchVisibleMs = await measure(async () => {
    await page.getByLabel('搜索笔记', { exact: true }).fill('寒夜站台')
    await page.waitForFunction(() => document.querySelector('article')?.textContent.includes('寒夜站台'))
  })
  const marker = await page.evaluate(async id => {
    const { id: key, revision, generation } = (await window.api.notes.list({ resourceId: id, limit: 1 })).items[0]
    return { id: key, revision, generation }
  }, dense.resourceId)
  const readFrame = async () => {
    const thumbnail = await page.evaluate(async ({ catalogId, ref }) =>
      (await window.api.playback.notePreview({ action: 'read', catalogId, requestId: crypto.randomUUID(), ref }))?.length,
    { catalogId: session.catalogId, ref: marker })
    assert.ok(thumbnail > 300, 'thumbnail decoded')
  }
  await page.evaluate(() => window.api.playback.notePreview({ action: 'clear' }))
  result.coldFrameMs = await measure(readFrame)
  result.cachedFrameMs = await measure(readFrame)
  result.centerMiB = await memory()
  console.log('center', result.firstVisibleMs, result.nextVisibleMs, result.scroll, result.searchVisibleMs,
    'thumbnails', result.coldFrameMs, result.cachedFrameMs)
  const hoverTarget = button('从起点播放').first()
  await page.mouse.move(0, 0)
  await hoverTarget.evaluate(element => {
    element.addEventListener('pointerenter', () => element.dataset.entered = String(performance.now()), { once: true })
  })
  await hoverTarget.hover()
  result.hoverToVisibleMs = ms(await hoverTarget.evaluate(async element => {
    const entered = Number(element.dataset.entered)
    if (!entered) throw new Error('The pointer did not reach the interval label')
    while (performance.now() - entered < 8000) {
      const frame = document.querySelector('img[alt="静音动态预览"]')
      if (frame?.naturalWidth && frame.getBoundingClientRect().width) return performance.now() - entered
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    throw new Error('No visible preview after hovering over a note')
  }))
  console.log('pointer entry to first visible frame', result.hoverToVisibleMs)
  await page.mouse.move(0, 0)
  await page.getByRole('img', { name: '静音动态预览' }).waitFor({ state: 'hidden' })
  const prefs = value => page.evaluate(noteMotion => window.api.thisComputer.update({ noteMotion }), value)
  const previewTarget = await page.evaluate(async id => {
    const note = (await window.api.notes.list({ resourceId: id, kind: 'range', sort: 'position', limit: 1 })).items[0]
    return { id: note.id, revision: note.revision, generation: note.generation }
  }, dense.resourceId)
  // Record decoder startup independently from the intentional hover delay.
  async function sampleMotion() {
    const id = randomUUID()
    const request = (action) => page.evaluate(input => window.api.playback.noteMotion(input), action === 'start'
      ? { action, requestId: id, catalogId: session.catalogId, ref: previewTarget } : { action, requestId: id })
    let count = 0, firstMs, cachedMs, last, looped = false
    try {
      for (let i = 0; i < 32; i++) {
        const start = performance.now()
        const frame = await request(i ? 'next' : 'start')
        if (!frame) break // The player is allowed to cancel preview when under pressure.
        assert.ok(frame.positionMs >= frame.startMs && frame.positionMs < frame.endMs)
        if (!i) firstMs = ms(performance.now() - start)
        if (looped && cachedMs === undefined) cachedMs = ms(performance.now() - start)
        if (last > frame.positionMs) looped = true
        last = frame.positionMs
        count++
        await page.waitForTimeout(80)
      }
    } finally { await request('stop') }
    return { count, firstMs, cachedMs }
  }
  result.motion = await sampleMotion()
  console.log('moving preview, excluding dwell', result.motion)
  assert.ok(result.motion.count > 1 && result.motion.cachedMs != null)
  await prefs(false)
  assert.equal((await sampleMotion()).count, 0)
  const track = page.getByRole('group', { name: '笔记标记轨' })
  for (const [kind, target] of [['empty', empty], ['dense', dense]]) {
    const openMs = await measure(async () => {
      const status = await page.evaluate(value => window.api.playback.open(value), target)
      assert.ok(status.ok, status.error)
      await waitForState(page, s => s?.target.resourceId === target.resourceId && s.phase === 'playing' && s.position > 0, kind)
      if (kind === 'dense') await track.waitFor()
    })
    const markers = await track.locator('button').count()
    assert.equal(markers, kind === 'dense' ? 1000 : 0)
    const warm = await waitForState(page, s => s?.phase === 'playing' && s.position >= 2, '2 s warmup')
    const start = await nativeEvidence(app)
    const cadence = await frames(180)
    const current = await waitForState(page, s => s?.phase === 'playing', 'playback with motion disabled')
    const end = await nativeEvidence(app)
    assert.ok(end.renderedFrames > start.renderedFrames)
    result.playback[kind] = { openMs, markers, cadence, mode: current.info.playbackMode, decoder: current.info.hardwareDecoder,
      droppedFrames: current.info.droppedFrames - warm.info.droppedFrames,
      elapsedSeconds: ms(current.position - warm.position), position: current.position,
      rendered: end.renderedFrames - start.renderedFrames, workingMiB: await memory() }
    console.log(kind, result.playback[kind])
    await prefs(true)
    const [active, preview] = await Promise.all([frames(180), sampleMotion()])
    const running = await waitForState(page, s => s?.phase === 'playing', 'playback with motion enabled')
    const activeEnd = await nativeEvidence(app)
    result.playback[kind].withPreview = { cadence: active, preview, elapsedSeconds: ms(running.position - current.position),
      rendered: activeEnd.renderedFrames - end.renderedFrames,
      droppedFrames: running.info.droppedFrames - current.info.droppedFrames, workingMiB: await memory() }
    console.log(kind, 'preview on', result.playback[kind].withPreview)
    await prefs(false)
    if (kind === 'dense') {
      // A playback control read must be able to complete during an expensive, unrelated search.
      const concurrent = await page.evaluate(async () => {
        const start = performance.now()
        const search = window.api.notes.list({ global: true, search: '没有命中的标签或内容' }).then(data => ({
          count: data.total, time: performance.now() - start
        }))
        const state = await window.api.playback.snapshot()
        const controlMs = performance.now() - start
        return { search: await search, controlMs, phase: state?.phase }
      })
      result.concurrent = concurrent
      console.log('concurrent', concurrent)
      assert.equal(concurrent.search.count, 0)
      assert.equal(concurrent.phase, 'playing')
      assert.ok(concurrent.controlMs < concurrent.search.time / 2,
        'a full-library search must not block playback IPC for most of its duration')
      const counts = await page.evaluate(async () => {
        const start = performance.now()
        const tags = window.api.notes.tags({ limit: 40 }).then(page => ({
          count: page.items.reduce((total, tag) => total + tag.noteCount, 0), time: performance.now() - start
        }))
        const state = await window.api.playback.snapshot()
        const controlMs = performance.now() - start
        return { tags: await tags, controlMs, phase: state?.phase }
      })
      result.tagCounts = counts
      console.log('tag counts', counts)
      assert.equal(counts.tags.count, 100000)
      assert.equal(counts.phase, 'playing')
      assert.ok(counts.controlMs < Math.max(10, counts.tags.time / 2),
        'loading tag counts in the filter must leave playback controls responsive')
    }
  }
  await page.evaluate(async () => {
    const { sessionId } = await window.api.playback.snapshot()
    await window.api.playback.control(sessionId, { kind: 'pause', paused: true })
    await window.api.playback.control(sessionId, { kind: 'seek', seconds: 6.5 })
  })
  await waitForState(page, s => s?.paused && !s.seeking && Math.abs(s.position - 6.5) < 0.1, 'marker near page end')
  await button('笔记面板').click()
  await page.getByRole('complementary', { name: '播放笔记' }).getByRole('article').first().waitFor()
  const visibleHit = await page.getByRole('complementary', { name: '播放笔记' }).evaluate(panel => {
    const { top, bottom } = panel.getBoundingClientRect()
    return Array.from(panel.querySelectorAll('article[aria-current="time"]')).some(article => {
      const bounds = article.getBoundingClientRect()
      return bounds.top >= top && bounds.bottom <= bottom
    })
  })
  assert.ok(visibleHit, 'opening a dense side panel reveals a current note without manual scrolling')
  await page.evaluate(async () => {
    const { sessionId } = await window.api.playback.snapshot()
    await window.api.playback.control(sessionId, { kind: 'pause', paused: false })
  })
  result.panel = await frames(120)
  await prefs(true)
  const [cadence, preview] = await Promise.all([frames(120), sampleMotion()])
  result.panelWithPreview = { cadence, preview, workingMiB: await memory() }
  console.log('dense notes panel', result.panel, result.panelWithPreview)
  assert.ok(cadence.p95Ms < 50, 'the open notes panel stays responsive with previews')
  assert.ok(result.panel.p95Ms < 50, 'the open notes panel should not repeatedly stall frame delivery')
  await button('关闭笔记面板').click()
  const timebar = await page.getByRole('slider', { name: '播放进度' }).boundingBox()
  const y = timebar.y + timebar.height / 2
  await page.mouse.move(timebar.x + timebar.width / 5, y)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  result.dragMs = await measure(async () => {
    await page.mouse.move(timebar.x + timebar.width * 0.7, y, { steps: 30 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await page.getByLabel('笔记标题', { exact: true }).waitFor()
  })
  await button('丢弃草稿').click({ timeout: 1000 }).catch(() => {})
  await button('取消').click()
  const bounds = await track.boundingBox()
  result.chooseMs = await measure(async () => {
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 2)
    await page.getByLabel('查找重叠笔记').waitFor({ timeout: 4000 })
  })
  await page.screenshot({ path: path.join(output, 'notes-dense-' + mode + '.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  const { sessionId } = await page.evaluate(() => window.api.playback.snapshot())
  await page.evaluate(id => window.api.playback.control(id, { kind: 'stop' }), sessionId)
  console.log('drag and pick', result.dragMs, result.chooseMs)
  const queue = { count: 10000, beforeMiB: await memory() }
  queue.resultMs = await measure(async () => {
    const ids = await page.evaluate(async () =>
      (await window.api.notes.queue({ sort: 'created', direction: 'desc' })).map(row => row.id))
    assert.equal(ids.length, ranges.length)
    assert.deepEqual(new Set(ids), new Set(ranges))
    for (const offset of [0, ids.length - 50]) {
      const rows = await page.evaluate(offset =>
        window.api.notes.list({ global: true, kind: 'range', sort: 'created', direction: 'desc', offset, limit: 50 }), offset)
      assert.deepEqual(ids.slice(offset, offset + 50), rows.items.map(row => row.id))
    }
  })
  queue.results = ranges.length
  queue.selectedMs = await measure(async () => {
    const played = await page.evaluate(async catalogId => {
      const notes = (await window.api.notes.queue({ sort: 'created', direction: 'desc' })).slice(0, 201)
      return window.api.playback.playNotes({ catalogId, mode: 'queue', queueMode: 'sequential', notes })
    }, session.catalogId)
    assert.ok(played.ok, played.error)
    const live = await waitForState(page, s => s?.phase === 'playing' && s.clip?.total === 201, '201 selected')
    await page.evaluate(id => window.api.playback.control(id, { kind: 'stop' }), live.sessionId)
  })
  ranges.length = queue.count
  assert.equal(queue.results, 60066)
  let list
  const change = input => page.evaluate(({ catalogId, input }) => window.api.notes.changePlaylist(catalogId, input),
    { catalogId: session.catalogId, input })
  queue.createMs = await measure(async () => { list = await change({ action: 'create', name: '全片转场', ids: ranges }) })
  const reversed = ranges.toReversed()
  queue.reorderMs = await measure(async () => { list = await change({ action: 'reorder', playlist: list, ids: reversed }) })
  const finalPage = await page.evaluate(id => window.api.notes.list({ playlistId: id, offset: 9950, limit: 50 }), list.id)
  assert.equal(finalPage.total, 10000)
  assert.deepEqual(finalPage.items.map(n => n.id), reversed.slice(-50))
  for (const queueMode of ['sequential', 'shuffle']) {
    const before = performance.now()
    const launch = await page.evaluate(async ({ playlistId, catalogId, queueMode }) => {
      const start = performance.now()
      const notes = await window.api.notes.queue({ playlistId })
      const fetched = performance.now()
      const played = await window.api.playback.playNotes({ catalogId, playlistId, mode: 'queue', queueMode, notes })
      return { played, readMs: fetched - start }
    }, { playlistId: list.id, catalogId: session.catalogId, queueMode })
    assert.ok(launch.played.ok, launch.played.error)
    const live = await waitForState(page, s => s?.phase === 'playing' && s.clip?.total === 10000, '10k ' + queueMode)
    const launchMs = ms(performance.now() - before)
    assert.ok(!live.recordingProgress)
    const ids = await page.evaluate(async id => (await window.api.playback.noteQueue(id)).notes.map(n => n.id), live.sessionId)
    assert.equal(ids.length, 10000)
    if (queueMode === 'sequential') assert.deepEqual(ids, reversed)
    else assert.deepEqual(new Set(ids), new Set(reversed))
    const timings = queue[queueMode] = { readMs: ms(launch.readMs), launchMs, workingMiB: await memory() }
    const send = command => page.evaluate(({ id, command }) => window.api.playback.control(id, command),
      { id: live.sessionId, command })
    await send({ kind: 'pause', paused: true })
    const panel = page.getByRole('complementary', { name: '播放队列' })
    const current = panel.locator('[data-film-row][aria-current]')
    timings.openMs = await measure(async () => {
      await page.getByRole('button', { name: '播放队列', exact: true }).click()
      await current.waitFor()
    })
    timings.visibleRows = await panel.locator('[data-film-row]').count()
    assert.ok(timings.visibleRows > 0 && timings.visibleRows < 30)
    timings.searchMs = await measure(async () => {
      await panel.getByRole('searchbox').fill('寒夜站台')
      await panel.getByText(/^匹配 [1-9]\d* 段/).waitFor()
      await panel.locator('[data-film-row]').first().waitFor()
    })
    timings.locateMs = await measure(async () => {
      await panel.getByRole('button', { name: '定位当前片段' }).click()
      await current.waitFor()
    })
    const order = () => page.evaluate(async id => (await window.api.playback.noteQueue(id)).notes.map(n => n.id), live.sessionId)
    let changed
    timings.moveMs = await measure(async () => {
      await send({ kind: 'clip', action: 'move', queueId: live.clip.queueId, noteId: ids.at(-1), beforeId: ids[1] })
      changed = await waitForState(page, s => s?.clip?.queueId !== live.clip.queueId, 'move last before second')
    })
    assert.deepEqual(await order(), [ids[0], ids.at(-1), ...ids.slice(1, -1)])
    timings.removeMs = await measure(async () => {
      await send({ kind: 'clip', action: 'remove', queueId: changed.clip.queueId, noteId: ids.at(-1) })
      await waitForState(page, s => s?.clip?.total === 9999 && s.paused, 'remove from 10k clips')
    })
    assert.deepEqual(await order(), ids.slice(0, -1))
    await page.evaluate(id => window.api.playback.control(id, { kind: 'stop' }), live.sessionId)
  }
  result.playlist = queue
  console.log('clip playlist', queue)
  assert.deepEqual(errors, [])
  fs.writeFileSync(path.join(output, 'notes-performance-' + mode + '.json'), JSON.stringify(result, null, 2))
} finally {
  try {
    if (app) await closeAcceptance(app)
  } finally {
    if (server) await server.stop()
    if (remote) fs.rmSync(host, { recursive: true, force: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
