// Measure the built application, never a developer's library. See VIDEO_NOTES_IMPLEMENTATION_PLAN.md.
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

const directory = createAcceptanceDirectory('notes-performance-')
const cpu = process.argv.includes('--javdex-cpu')
const remote = process.argv.includes('--remote')
const host = remote ? createAcceptanceDirectory('server-notes-perf-') : directory
const media = path.join(host, 'media')
const mode = (remote ? 'remote-' : '') + (cpu ? 'cpu' : 'auto')
const result = {
  platform: process.platform, arch: process.arch, release: os.release(), cpu: os.cpus()[0].model,
  version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
  base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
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
  const db = new DatabaseSync(path.join(host, 'data', 'library.db'))
  try {
    db.exec('BEGIN; UPDATE video_resources SET duration_seconds=30')
    const insert = db.prepare(`INSERT INTO video_notes
      (id,video_id,resource_id,start_ms,end_ms,title,body,favorite,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    const tag = db.prepare('INSERT INTO tags(name) VALUES (?)')
    const tags = ['转场', '对白', '构图', '色彩'].map(name => tag.run(name).lastInsertRowid)
    const link = db.prepare('INSERT INTO video_note_tag(note_id,tag_id) VALUES (?,?)')
    for (const [index, video] of videos.entries()) {
      for (let i = 0; i < result.markers; i++) {
        const id = randomUUID()
        const created = new Date(Date.UTC(2026, 0, 1, index, i)).toISOString()
        const start = i * 29
        const film = index > 0 && i % 10 === 0
        insert.run(id, video.videoId, film ? null : video.resourceId, film ? null : start,
          film || i % 3 === 0 ? null : start + 900, '场景 ' + i, i === 911 ? '寒夜站台' : '夜景片段，记录这次拍摄中的机位和色调。',
          Number(i % 8 === 0), created, created)
        link.run(id, tags[i % tags.length])
      }
    }
    db.exec('COMMIT')
  } finally { db.close() }
  return { empty, dense: videos[0] }
}

let app
let server
try {
  const { empty, dense } = seed()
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.waitForFunction(() => document.querySelectorAll('article').length === 50)
  })
  const top = await page.locator('article').first().textContent()
  result.nextVisibleMs = await measure(async () => {
    await button('下一页').click()
    await page.waitForFunction(previous => document.querySelectorAll('article').length === 50 &&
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
    const start = await nativeEvidence(app)
    const cadence = await frames(180)
    const current = await waitForState(page, s => s?.phase === 'playing' && s.position >= 5, '5 s playback')
    const end = await nativeEvidence(app)
    assert.ok(end.renderedFrames > start.renderedFrames)
    result.playback[kind] = { openMs, markers, cadence, mode: current.info.playbackMode, decoder: current.info.hardwareDecoder,
      droppedFrames: current.info.droppedFrames, position: current.position,
      rendered: end.renderedFrames - start.renderedFrames, workingMiB: await memory() }
    console.log(kind, result.playback[kind])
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
  console.log('dense notes panel', result.panel)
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
