import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import { openPromise as openZip } from 'yauzl'
import { buffer } from 'node:stream/consumers'
import { createServer } from 'node:http'
// Run against a desktop build. Synthetic silent media and a disposable user profile only.
import { startNoteServer, launchNoteDesktop } from './video-notes-acceptance-support.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import {
  closeAcceptance, createAcceptanceDirectory, output, seedAcceptanceCatalog,
  waitForState, waitForValue, revealFullscreenControls, clickFullscreenControl
} from './playback-acceptance-support.mjs'

// Each workflow gets its own catalog, devices and preferences.
if (process.argv.includes('--enhancements') && !process.argv.some(arg => arg.startsWith('--case='))) {
  const { workflows } = await import('./video-notes-enhancements.mjs')
  const failed = []
  for (const name of workflows) {
    try {
      execFileSync(process.execPath, [...process.execArgv, ...process.argv.slice(1), '--case=' + name], { stdio: 'inherit' })
    } catch { failed.push(name) }
  }
  if (failed.length) console.error('Failed note workflows', failed)
  process.exit(failed.length ? 1 : 0)
}

const directory = createAcceptanceDirectory('notes-')
const cpu = process.argv.includes('--javdex-cpu')
const remote = process.argv.includes('--remote')
const host = remote ? createAcceptanceDirectory('server-notes-') : directory
const mode = (remote ? 'remote-' : '') + (cpu ? 'cpu' : 'auto')
const network = { reads: [], stall: false, pending: 0 }
let mediaServer
async function startStreamFixture(file) {
  const size = fs.statSync(file).size
  mediaServer = createServer((req, res) => {
    network.reads.push(req.headers.range)
    if (network.stall) {
      network.pending++
      res.once('close', () => network.pending--)
      return
    }
    if (req.url === '/entry') return res.writeHead(302, { location: '/movie.mp4?token=fixture' }).end()
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const start = Number(range?.[1] ?? 0), end = Math.min(size - 1, Number(range?.[2] || size - 1))
    if (start > end) return res.writeHead(416).end()
    res.writeHead(range ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', etag: '"movie"',
      'content-length': end - start + 1, ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) })
    const stream = fs.createReadStream(file, { start, end })
    res.once('close', () => stream.destroy())
    stream.pipe(res)
  })
  await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve))
  return 'http://127.0.0.1:' + mediaServer.address().port
}

let server
const peerDirectory = remote ? createAcceptanceDirectory('notes-peer-') : null
let peer
let other
const evidence = name => path.join(output, 'notes-' + mode + '-' + name + '.png')
let app
let page
const errors = []
acceptance: try {
  const media = path.join(host, 'media')
  fs.mkdirSync(media)
  const files = ['trip-CD1', 'trip-CD2', 'city'].map(name => path.join(media, name + '.mp4'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', files[0]])
  for (const file of files.slice(1)) fs.copyFileSync(files[0], file)
  if (process.argv.includes('--case=clipStart')) {
    // Red is confined to the lead-in. Keep the clip starts between keyframes.
    for (const [file, color, firstFrame] of [[files[1], 'lime', 106], [files[2], 'blue', 178]]) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
        `color=${color}:s=640x360:r=25:d=30,drawbox=color=red:t=fill:enable='lt(n,${firstFrame})'`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '250', '-sc_threshold', '0', '-preset', 'ultrafast', file])
    }
  }
  if (process.argv.includes('--case=pureFrame')) {
    const subtitle = path.join(host, 'overlay.srt')
    fs.writeFileSync(subtitle, '1\n00:00:01,000 --> 00:00:09,000\nSoft subtitle 123 ABC\n\n')
    fs.rmSync(files[1])
    files[1] = path.join(media, 'trip-CD2.mkv')
    fs.copyFileSync(subtitle, path.join(media, 'trip-CD2.zh-ja.ai.srt'))
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=black:size=640x360:rate=25:duration=10,drawbox=x=24:y=24:w=100:h=36:color=white:t=fill',
      '-i', subtitle, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:s', 'srt', files[1]])
    fs.copyFileSync(subtitle, path.join(directory, 'external.srt'))
  }
  if (process.argv.includes('--case=frameClock')) {
    // Ten black/white stripes encode the hard-burned frame number, LSB first.
    const clock = "nullsrc=size=640x360:rate=25:duration=14,geq=lum='if(bitand(N,pow(2,floor(X/64))),235,16)':cb=128:cr=128"
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', clock,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', files[1]])
  }
  if (process.argv.includes('--case=specialSources')) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=12',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-bsf:v',
      'h264_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9', files[1]])
    const transfer = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=color_transfer',
      '-of', 'default=nw=1:nk=1', files[1]], { encoding: 'utf8' })
    assert.equal(transfer.trim(), 'smpte2084', 'PQ metadata must reach the decoder')
  }
  if (process.argv.includes('--case=largeFrame')) {
    for (const [file, size] of [[files[2], '2048x1152'], [files[1], '1152x2048']]) {
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=' + size + ':rate=25:duration=7',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', file])
    }
  }
  const online = process.argv.some(arg => ['--case=networkMotion', '--case=networkFrame'].includes(arg))
  const origin = online ? await startStreamFixture(files[0]) : undefined
  if (origin) {
    files[1] = path.join(media, 'trip-CD2.strm')
    fs.writeFileSync(files[1], origin + '/entry')
  }
  const [first, second, city] = seedAcceptanceCatalog(host, files)
  const db = new DatabaseSync(path.join(host, 'data', 'library.db'))
  try {
    const update = db.prepare("UPDATE video_resources SET version_key='trip', version_label='双盘版', video_id=?, is_primary=?, part_number=?, duration_seconds=30 WHERE id=?")
    update.run(first.videoId, 1, 1, first.resourceId)
    update.run(first.videoId, 0, 2, second.resourceId)
    db.prepare('DELETE FROM videos WHERE id=?').run(second.videoId)
    db.prepare('UPDATE video_resources SET duration_seconds=30 WHERE id=?').run(city.resourceId)
    if (origin) {
      db.prepare("UPDATE video_resources SET kind='web', strm_source_path=locator, locator=? WHERE id=?").run(origin + '/entry', second.resourceId)
      db.prepare("UPDATE video_resources SET kind='direct', root_id=NULL, source_identity=NULL, locator=? WHERE id=?").run(origin + '/movie.mp4', city.resourceId)
    }
    if (process.argv.includes('--case=specialSources')) {
      db.prepare("UPDATE video_resources SET projection='vr360' WHERE id=?").run(city.resourceId)
    }
    second.videoId = first.videoId
  } finally { db.close() }
  if (remote) server = await startNoteServer(host, media)
  async function desktop(profile, oneTimeToken, log) {
    const client = await launchNoteDesktop({ profile, oneTimeToken, log, cpu, errors, server })
    client.page.setDefaultTimeout(6000)
    return client
  }
  if (remote) {
    const secondary = await desktop(peerDirectory, server.oneTimeToken, 'notes-peer-' + mode + '.log')
    peer = secondary.app
    other = secondary.page
  }
  const primary = await desktop(directory, server?.issuePairingCode(), 'notes-' + mode + '.log')
  app = primary.app
  page = primary.page
  if (remote) console.log(mode, 'two isolated desktop pairings and restarts passed')
  await page.waitForFunction(() => window.api?.notes && document.querySelector('nav'))
  const appearance = {
    theme: remote ? 'graphite' : 'light', appearanceMode: cpu ? 'glass' : 'classic', glassTone: remote ? 'day' : 'night'
  }
  await page.evaluate(value => window.api.settings.update(value), appearance)
  await page.reload()
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme && document.querySelector('nav'),
    cpu ? 'glass-' + appearance.glassTone : appearance.theme)
  const { session: { catalogId, mode: catalogMode } } = await page.evaluate(() => window.api.desktop.getSession())
  assert.equal(catalogMode, remote ? 'remote' : 'local')
  assert.ok(catalogId)
  if (other) {
    const otherCatalog = await other.evaluate(async () => (await window.api.desktop.getSession()).session.catalogId)
    assert.equal(otherCatalog, catalogId)
  }
  const button = name => page.getByRole('button', { name, exact: true })
  const field = name => page.getByLabel(name, { exact: true })
  const snapshot = () => page.evaluate(() => window.api.playback.snapshot())
  const control = async command => {
    const { sessionId } = await snapshot()
    await page.evaluate(([id, cmd]) => window.api.playback.control(id, cmd), [sessionId, command])
  }
  const list = (query = {}) => page.evaluate(q => window.api.notes.list(q), query)
  const shot = (name, target = page) => target.screenshot({ path: evidence(name), scale: 'css' })
  const pausedAt = (target, at) => waitForState(page, s => s?.target.resourceId === target.resourceId &&
    s.phase === 'paused' && !s.seeking && Math.abs(s.position - at) < 0.2, 'paused at ' + at)
  if (process.argv.includes('--trace')) await page.context().tracing.start({ screenshots: true, snapshots: true })
  const win = await app.browserWindow(page)
  if (cpu) await win.evaluate((window, height) => window.setSize(1000, height), remote ? 640 : 700)
  if (process.argv.includes('--enhancements')) {
    const { runEnhancements } = await import('./video-notes-enhancements.mjs')
    await runEnhancements({ network, page, app, directory, mode, other, button, field, catalogId, list, snapshot, control, shot, first, second, city })
    assert.deepEqual(errors, [])
    break acceptance
  }
  const opened = await page.evaluate(t => window.api.playback.open(t), second)
  assert.ok(opened.ok, opened.error)
  await waitForState(page, s => s?.phase === 'playing' && s.target.resourceId === second.resourceId && s.position > 0.1, 'CD2')
  await button('笔记面板').waitFor()
  assert.equal(await button('截图到笔记').count(), 0)
  assert.equal(await button('记下此刻').count(), 0)
  await page.keyboard.press('n')
  await page.getByText(/已存书签/).waitFor()
  assert.equal(await button('添加备注').count(), 0)
  await button('笔记面板').click()
  await button('添加备注').waitFor()
  const [point] = (await list()).items
  assert.equal(point.resourceId, second.resourceId)
  assert.equal(point.endMs, null)
  await waitForState(page, s => s?.phase === 'playing' && s.position * 1000 > point.startMs + 400, 'non-blocking mark')
  await button('添加备注').click()
  await field('备注').waitFor()
  await waitForState(page, s => s?.phase === 'paused' && s.paused, 'pause before editing')
  // Exercise Chromium's composition lifecycle without depending on the host's input method.
  await field('备注').focus()
  const titleTop = (await field('备注').boundingBox()).y
  const ime = await page.context().newCDPSession(page)
  try {
    await ime.send('Input.imeSetComposition', { text: 'zhantai', selectionStart: 7, selectionEnd: 7 })
    assert.equal(await field('备注').inputValue(), 'zhantai')
    await ime.send('Input.insertText', { text: '站台转场' })
  } finally { await ime.detach() }
  assert.equal(await field('备注').inputValue(), '站台转场')
  await field('备注').fill('')
  await field('备注').pressSequentially('nio')
  assert.equal(await field('备注').inputValue(), 'nio')
  await field('备注').fill('站台转场')
  await shot('editor')
  const saveVisible = () => button('保存笔记').evaluate(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect()
    return [top + 3, bottom - 3].every(y => el.contains(document.elementFromPoint((left + right) / 2, y)))
  })
  assert.ok(await saveVisible(), 'saving a note remains in view while editing the body')
  assert.equal((await field('备注').boundingBox()).y, titleTop, 'draft status does not move the fields')
  assert.equal(await button('预览').count(), 0)
  assert.equal(await field('笔记标题').count(), 0)
  assert.equal(await button('截取当前画面').count(), 0)
  await button('保存笔记').click()
  await waitForState(page, s => s?.phase === 'playing', 'resume after saving')
  const saved = await list()
  assert.equal(saved.total, 1)
  assert.equal(saved.items[0].title, '')
  assert.equal(saved.items[0].startMs, point.startMs)
  assert.equal(saved.items[0].body, '站台转场')
  await button('关闭笔记面板').click()
  console.log(mode, 'quick mark, comment, editing focus, resume and original disc/time passed')
  await control({ kind: 'pause', paused: true })
  await control({ kind: 'seek', seconds: 5 })
  await pausedAt(second, 5)
  const player = page.getByRole('dialog', { name: '内置播放器', exact: true })
  await player.focus()
  await page.keyboard.press('i')
  await page.getByText(/已设起点/).waitFor()
  await page.keyboard.press('Escape')
  await page.getByText(/已设起点/).waitFor({ state: 'hidden' })
  assert.equal((await list()).total, 1)
  await page.keyboard.press('i')
  await page.getByText(/已设起点/).waitFor()
  await control({ kind: 'seek', seconds: 7 })
  await pausedAt(second, 7)
  await page.keyboard.press('o')
  await field('笔记标题').fill('构图')
  await field('添加标签').fill('车站')
  await field('添加标签').press('Enter')
  await button('保存笔记').click()
  const { items: [segment] } = await waitForValue(() => list({ kind: 'range' }), r => r.total === 1, 'range')
  assert.equal(segment.startMs, 5000)
  assert.equal(segment.endMs, 7000)
  assert.deepEqual(segment.tags, ['车站'])
  await pausedAt(second, 7)
  console.log(mode, 'I/O, cancel, tag and paused state passed')
  const slider = page.getByRole('slider', { name: '播放进度' })
  const track = page.getByRole('group', { name: '笔记标记轨' })
  await track.getByRole('button', { name: /构图/ }).waitFor()
  const box = await slider.boundingBox()
  const height = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * 0.7, height)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.4, height, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await field('笔记标题').fill('窗外夜景')
  await pausedAt(second, 7)
  const startHandle = button('拖动起点')
  const originalEnd = await field('终点').inputValue()
  const originalStart = await field('起点').inputValue()
  await field('起点').fill('00:12')
  await field('终点').fill('00:12.050')
  for (const [bound, direction] of [['起点', -1], ['终点', 1]]) {
    const handle = button('拖动' + bound)
    await waitForValue(() => handle.evaluate((el, side) => {
      const { x, width, y, height } = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(x + width / 2 + side * 3, y + height / 2))
    }, direction), Boolean, 'both edges of a short selection remain reachable', 1200)
  }
  await field('终点').fill(originalEnd)
  await field('起点').fill(originalStart)
  await waitForValue(() => startHandle.getAttribute('title'), title => title === originalStart, 'restore the selection')
  const thumb = await startHandle.boundingBox()
  assert.ok(thumb && thumb.width >= 24 && thumb.height >= 24, 'the trim handle has a usable pointer target')
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, height, { steps: 8 })
  await page.mouse.up()
  await shot('handles')
  const selectedRange = await page.getByRole('img', { name: '笔记选区' }).boundingBox()
  assert.ok(selectedRange && Math.abs(selectedRange.width - box.width * 0.2) < 10,
    'the selected range follows corrections to the start handle')
  await button('保存笔记').click()
  const { items: [dragged] } = await waitForValue(() => list({ search: '窗外夜景' }), r => r.total === 1, 'drag')
  assert.ok(Math.abs(dragged.startMs - 15000) < 100, 'drag start ' + dragged.startMs)
  assert.ok(Math.abs(dragged.endMs - 21000) < 160, 'drag end ' + dragged.endMs)
  await pausedAt(second, 7)
  console.log(mode, 'reverse Shift-drag, handle correction and original playback position passed')
  const create = input => page.evaluate(([id, data]) => window.api.notes.create(id, data), [catalogId, input])
  const ref = ({ id, revision, generation }) => ({ id, revision, generation })
  const overlap = await create({ videoId: second.videoId, resourceId: second.resourceId,
    startMs: 5000, endMs: 7000, title: '声音', tags: ['声音'] })
  await create({ videoId: first.videoId, title: '拍摄手记', body: '**色彩** 与运镜' })
  await button('笔记面板').click()
  await button('显示设置').click()
  await page.getByRole('switch', { name: '在进度条上方显示标记' }).waitFor()
  await shot('panel-settings')
  await button('显示设置').click()
  await button('选取片段').click()
  assert.ok(await button('设为终点').isDisabled())
  await shot('panel-selection')
  await button('取消选段').click()
  await track.getByRole('button', { name: /声音/ }).waitFor()
  await control({ kind: 'seek', seconds: 5.5 })
  await pausedAt(second, 5.5)
  await waitForValue(() => track.locator('[aria-current=time]').count(), count => count === 2, 'highlight both tracks')
  await waitForValue(() => page.locator('article[aria-current=time]').count(), count => count === 2, 'highlight both rows')
  await shot('panel')
  const markerBox = await track.boundingBox()
  const seekBox = await slider.boundingBox()
  assert.ok(markerBox && seekBox && markerBox.y + markerBox.height <= seekBox.y + 0.5 && seekBox.height >= 24,
    'the marker track leaves a separate seek target')
  const marks = track.getByRole('button')
  const focusedMark = () => marks.evaluateAll(nodes => nodes.findIndex(node => node === document.activeElement))
  await marks.first().focus()
  await page.keyboard.press('Tab')
  assert.equal(await focusedMark(), -1, 'one tab stop for the entire track')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await focusedMark(), 0)
  await page.keyboard.press('ArrowRight')
  assert.equal(await focusedMark(), 1, 'arrow keys move between markers without seeking')
  await page.keyboard.press('End')
  assert.equal(await focusedMark(), (await marks.count()) - 1)
  await page.keyboard.press('Home')
  assert.equal(await focusedMark(), 0)
  await pausedAt(second, 5.5)
  const pointRow = page.getByRole('article').filter({ hasText: '站台转场' })
  const paragraph = await pointRow.locator('p').boundingBox()
  assert.ok(paragraph && paragraph.width > 0.8 * (await pointRow.boundingBox()).width,
    'side panel comments use the width below the action buttons')
  const pointLink = pointRow.getByRole('button', { name: '从起点播放' })
  const timeLines = await pointLink.evaluate(el => {
    const range = document.createRange()
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (text.nextNode()) {
      if (/\d+:\d+/.test(text.currentNode.data)) {
        range.selectNodeContents(text.currentNode)
        return range.getClientRects().length
      }
    }
    return 0
  })
  assert.equal(timeLines, 1, 'a short timestamp fits on one line')
  const activeRow = page.locator('article[aria-current=time]').first()
  const jumpTo = await activeRow.getByRole('button', { name: '从起点播放' }).boundingBox()
  const loopAt = await activeRow.getByRole('button', { name: '循环播放' }).boundingBox()
  assert.ok(jumpTo && loopAt && Math.abs(jumpTo.y - loopAt.y) < 6, 'short timestamps and playback modes share a row')
  if (cpu) {
    const width = await player.evaluate(el => el.clientWidth)
    const video = await player.getByRole('button', { name: /^视频画面/ }).boundingBox()
    assert.ok(video && video.width > width * 0.9, 'narrow windows overlay the notes panel')
  }
  await track.getByRole('button', { name: /构图/ }).click({ button: 'right' })
  await shot('overlap')
  const chooser = page.getByRole('dialog', { name: '选择笔记', exact: true })
  assert.ok((await chooser.boundingBox()).height < 300, 'a short list of overlapping notes uses a compact dialog')
  await button('选择 声音').click()
  const popup = page.getByRole('dialog', { name: '片段', exact: true })
  await shot('marker')
  assert.ok((await popup.boundingBox()).height < 300, 'one note does not reserve space for a long picker')
  await popup.getByRole('button', { name: '仅播放此段' }).click()
  const clipEnd = await waitForState(page, s => s?.clip?.ended && s.phase === 'paused' && !s.seeking, 'pause at end')
  assert.equal(clipEnd.position, 7)
  assert.equal(clipEnd.recordingProgress, false)
  await shot('ended')
  await button('返回原位置').click()
  await pausedAt(second, 5.5)
  assert.ok(!(await snapshot()).clip)
  await button('关闭笔记面板').click()
  console.log(mode, 'overlapping track and list, end pause and return passed')
  const final = await create({ videoId: city.videoId, resourceId: city.resourceId, startMs: 13000, endMs: 14400, title: '远景' })
  await page.evaluate(([id, entry]) => window.api.notes.trash(id, entry), [catalogId, overlap])
  const recent = () => page.evaluate(() => window.api.recentPlayback.page({ limit: 10, offset: 0 }))
  const beforeQueue = await recent()
  const filmQueue = () => page.evaluate(() => window.api.filmQueue.state())
  const originalFilms = await filmQueue()
  assert.ok(originalFilms.current, 'the source film actually started')
  const play = (mode, notes) => page.evaluate(command => window.api.playback.playNotes(command), { catalogId, mode, notes })
  const result = await play('queue', [ref(segment), overlap, final])
  assert.ok(result.ok, result.error)
  await waitForState(page, s => s?.clip?.index === 0 && s.phase === 'playing' && s.position >= 5, 'queue on CD2')
  const end = await waitForState(page, s => s?.target.resourceId === city.resourceId && s.clip?.index === 2 &&
    s.clip.ended && !s.seeking, 'queue on second video')
  assert.equal(end.phase, 'paused')
  assert.equal(end.position, 14.4)
  assert.equal(end.clip.failures.length, 1)
  assert.equal(end.clip.failures[0].index, 1)
  assert.equal((await filmQueue()).current.videoId, originalFilms.current.videoId)
  assert.equal((await filmQueue()).total, originalFilms.total)
  assert.deepEqual(await recent(), beforeQueue)
  await shot('queue')
  await button('返回原位置').click()
  await pausedAt(second, 5.5)
  assert.deepEqual(await recent(), beforeQueue)
  assert.deepEqual((await filmQueue()).current, originalFilms.current)
  console.log(mode, 'cross-video queue, skipped deleted item, summary, paused return and recent list isolation passed')
  {
    const full = async enter => {
      await Promise.all([
        win.evaluate((window, active) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Fullscreen transition timed out')), 10000)
          window.once(active ? 'enter-full-screen' : 'leave-full-screen', () => { clearTimeout(timer); resolve() })
        }), enter),
        control({ kind: 'presentation', value: enter ? 'fullscreen' : 'expanded' })
      ])
      await waitForState(page, s => s?.presentation === (enter ? 'fullscreen' : 'expanded'), 'presentation')
    }
    await full(true)
    const reveal = () => revealFullscreenControls(page)
    const press = name => clickFullscreenControl(page, button(name))
    await press('笔记面板')
    await button('关闭笔记面板').waitFor()
    await reveal()
    await track.getByRole('button', { name: /构图/ }).waitFor()
    await shot('fullscreen')
    await press('播放设置')
    await button('关闭播放设置').waitFor()
    assert.equal(await button('关闭笔记面板').count(), 0)
    await button('关闭播放设置').click()
    await button('关闭笔记面板').click()
    await reveal()
    await track.getByRole('button', { name: /构图/ }).click({ button: 'right' })
    await button('编辑笔记').click()
    await button('拖动终点').waitFor()
    await shot('fullscreen-edit')
    await button('取消').click()
    await full(false)
    await pausedAt(second, 5.5)
    console.log(mode, 'fullscreen track, adjacent panel, settings and marker editor passed')
  }
  const loop = await play('loop', [final])
  assert.ok(loop.ok, loop.error)
  await waitForState(page, s => s?.clip?.mode === 'loop' && s.position > 14 && !s.seeking, 'reach near end')
  await waitForState(page, s => s?.clip?.mode === 'loop' && s.position > 12.9 && s.position < 13.7 &&
    s.phase === 'playing' && !s.seeking, 'repeat')
  await control({ kind: 'seek', seconds: 1 })
  await waitForState(page, s => !s?.seeking && s?.position >= 13 && s.position < 13.7, 'clamped seek')
  assert.deepEqual(await recent(), beforeQueue)
  await control({ kind: 'stop' })
  await waitForState(page, s => !s, 'stopped without returning')
  assert.deepEqual(await recent(), beforeQueue)
  await page.locator('nav').getByText('笔记', { exact: true }).click()
  await page.getByText('拍摄手记', { exact: true }).waitFor()
  await shot('center')
  const firstNote = page.getByRole('article').filter({ hasText: '远景' })
  const check = await firstNote.getByRole('checkbox').boundingBox()
  const film = await firstNote.getByRole('button', { name: /PLAYBACK-3/ }).boundingBox()
  assert.ok(check && film && Math.abs(check.y + check.height / 2 - film.y - film.height / 2) < 2,
    'selection and the film link share a centerline')
  const sortAt = await button('笔记排序').boundingBox()
  const viewsAt = await button('紧凑列表').boundingBox()
  assert.ok(sortAt && viewsAt && Math.abs(sortAt.y - viewsAt.y) < 5,
    'note sort and view controls should share a toolbar row at the minimum window width')
  await button('缩略图网格').click()
  await page.waitForFunction(() => document.querySelectorAll('article img[src^="data:"]').length === 4, null, { timeout: 15000 })
  const bars = await page.getByRole('article').filter({ hasText: '构图' }).locator('img').evaluate(async image => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const color = x => Array.from(ctx.getImageData(Math.floor(x * canvas.width), Math.floor(canvas.height / 4), 1, 1).data)
    return [color(0.08), color(0.57)]
  })
  const [red, blue] = bars
  assert.ok(red[0] > 185 && red[2] < 60 && red[3] === 255 && blue[2] > 185 && blue[0] < 60 && blue[3] === 255,
    'thumbnail should retain the red and blue test pattern bars: ' + JSON.stringify(bars))
  await shot('grid')
  const title = page.getByText('拍摄手记', { exact: true })
  assert.equal(await title.evaluate(el => el.getClientRects().length), 1, 'a short title fits on one line')
  const interval = page.getByRole('article').filter({ hasText: '窗外夜景' })
  const once = await interval.getByRole('button', { name: '仅播放此段' }).boundingBox()
  const repeat = await interval.getByRole('button', { name: '循环播放' }).boundingBox()
  assert.ok(once && repeat && Math.abs(once.y - repeat.y) < 1, 'related playback controls stay together')
  const gridJump = await interval.getByRole('button', { name: '从起点播放' }).boundingBox()
  assert.ok(gridJump && Math.abs(once.y + once.height / 2 - gridJump.y - gridJump.height / 2) < 2,
    'the interval and playback controls stay on the same grid line')
  await field('搜索笔记').fill('站台')
  await waitForValue(() => page.locator('article').count(), count => count === 1, 'find point')
  const originUrl = page.url()
  await page.getByRole('article').getByRole('button', { name: /PLAYBACK-1/ }).click()
  await button('书签与片段').click()
  await button('添加书签或片段').click()
  await button('片段').click()
  await button('版本与分盘').click()
  await page.getByRole('option', { name: /双盘版.*CD2/ }).click()
  await field('起点').fill('00:23.125')
  await field('终点').fill('00:24')
  await field('笔记标题').fill('银幕余晖')
  await field('备注').focus()
  await page.keyboard.insertText('从影片详情选定第二盘')
  await page.keyboard.press('Escape')
  await waitForValue(() => button('添加书签或片段').evaluate(el => el === document.activeElement),
    focused => focused, 'restore detail button focus', 2000)
  await page.getByRole('button', { name: /恢复草稿.*银幕余晖/ }).click()
  assert.equal(await field('起点').inputValue(), '00:23.125')
  assert.equal(await field('备注').inputValue(), '从影片详情选定第二盘')
  await shot('detail-draft')
  assert.ok(await saveVisible(), 'saving a restored draft stays in view')
  if (other) {
    const visible = await other.evaluate(async () => (await window.api.notes.list({ search: '银幕余晖' })).total)
    assert.equal(visible, 0, 'the second desktop cannot read an unpublished draft')
  }
  await button('保存笔记').click()
  const detailNote = await waitForValue(() => list({ search: '银幕余晖' }), r => r.total === 1, 'detail clip')
  assert.equal(detailNote.items[0].resourceId, second.resourceId)
  assert.equal(detailNote.items[0].startMs, 23125)
  await page.getByText('银幕余晖', { exact: true }).waitFor()
  await shot('detail')
  const detailRow = page.getByRole('article').filter({ hasText: '银幕余晖' })
  await detailRow.getByRole('button', { name: '编辑笔记' }).click()
  await field('备注').fill('我的独立补充')
  const bodyWidth = (await field('备注').boundingBox()).width
  const edit = page.getByRole('dialog', { name: '编辑书签或片段' })
  const writer = other ?? page
  await writer.evaluate(([catalog, version]) => window.api.notes.update(catalog, version, { body: '另一台电脑的修改' }),
    [catalogId, ref(detailNote.items[0])])
  await button('保存笔记').click()
  await button('查看最新版').click()
  await edit.getByText('另一台电脑的修改', { exact: true }).waitFor()
  assert.equal(await field('备注').inputValue(), '我的独立补充')
  await shot('conflict')
  assert.equal((await field('备注').boundingBox()).width, bodyWidth, 'conflict feedback keeps the text column stable')
  assert.ok(await edit.getByText('另一台电脑的修改', { exact: true }).evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  }), 'viewing the latest edit reveals its content')
  await button('另存为新笔记').click()
  await waitForValue(() => list({ search: '银幕余晖' }), r => r.total === 2, 'save a conflict as another note')
  console.log(mode, 'conflicting desktop edit, view latest and save a separate copy passed')
  if (other) {
    const shared = await other.evaluate(() => window.api.notes.list({ search: '银幕余晖' }))
    assert.deepEqual(shared.items.map(row => row.body).sort(), ['另一台电脑的修改', '我的独立补充'].sort())
    const copy = shared.items.find(row => row.body === '我的独立补充')
    await other.evaluate(async ([id, ref]) => {
      const marked = await window.api.notes.update(id, ref, { favorite: true })
      await window.api.notes.trash(id, marked)
    }, [catalogId, ref(copy)])
    const removed = (await list({ section: 'trash', search: '银幕余晖' })).items[0]
    assert.equal(removed.id, copy.id)
    assert.equal(removed.revision, copy.revision + 2)
    assert.equal(removed.favorite, true)
    await page.evaluate(([id, ref]) => window.api.notes.restore(id, ref), [catalogId, ref(removed)])
    const found = await other.evaluate(id => window.api.notes.get(id), copy.id)
    assert.equal(found.revision, removed.revision + 1)
    assert.equal(found.deletedAt, null)
    assert.equal(found.favorite, true)
    console.log(mode, 'isolated draft, shared favorite, cross-desktop trash and restore passed')
  }
  await page.evaluate(() => history.back())
  await page.waitForURL(originUrl)
  assert.equal(await field('搜索笔记').inputValue(), '站台')
  assert.equal(await button('缩略图网格').getAttribute('aria-pressed'), 'true')
  console.log(mode, 'grid to detail, disc choice, draft, focus restoration and back navigation passed')
  await button('从起点播放').click()
  const jump = await waitForState(page, s => s?.target.resourceId === second.resourceId && s.phase === 'playing' && !s.seeking, 'point jump')
  assert.ok(!jump.clip && jump.position < 3)
  await control({ kind: 'stop' })
  console.log(mode, 'loop, constrained seek, stop, center, thumbnails, search and ordinary jump passed')
  // Supply only the native dialog results. Exercise the real UI, preload, handlers and files.
  const zip = path.join(directory, 'roundtrip.zip')
  const mixed = path.join(directory, 'mixed.zip')
  const markdown = path.join(directory, 'roundtrip.md')
  await app.evaluate(({ dialog }, files) => {
    dialog.showSaveDialog = async options => ({
      canceled: false, filePath: options.defaultPath.endsWith('.md') ? files.markdown : files.zip
    })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.mixed] })
  }, { mixed, markdown, zip })
  await page.getByRole('checkbox', { name: '选择 站台转场' }).check()
  for (const format of ['Markdown', 'ZIP']) {
    await button('导出').click()
    await button('导出 ' + format).click()
    await page.getByRole('dialog', { name: '导出笔记' }).waitFor({ state: 'hidden' })
  }
  const text = fs.readFileSync(markdown, 'utf8')
  assert.match(text, /站台转场/)
  assert.ok(text.includes('双盘版 · CD2') && text.includes(saved.items[0].body))
  const archive = await openZip(zip, { lazyEntries: true, autoClose: false })
  let contents
  try {
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName === 'notes.json') contents = (await buffer(await archive.openReadStreamPromise(entry))).toString()
    }
  } finally { archive.close() }
  assert.ok(contents && !contents.includes(media))
  const file = JSON.parse(contents)
  assert.equal(file.version, 1)
  assert.equal(file.complete, true)
  assert.equal(file.notes.length, 1)
  const [original] = file.notes
  assert.equal(original.id, point.id)
  assert.equal(original.startMs, point.startMs)
  file.notes.push({ ...original, id: randomUUID(), body: '导入的新标记' },
    { ...original, id: randomUUID(), body: '未知来源', origin: null })
  const modified = new ZipFile()
  const writing = pipeline(modified.outputStream, fs.createWriteStream(mixed, { flags: 'wx' }))
  modified.addBuffer(Buffer.from(JSON.stringify(file)), 'notes.json')
  modified.end()
  await writing
  await page.getByRole('checkbox', { name: '选择 站台转场' }).uncheck()
  await button('导入笔记').click()
  await page.getByText('新增 2 · 重复 1 · 冲突 0 · 无法关联 1', { exact: true }).waitFor()
  await shot('import')
  await button('确认导入').click()
  await page.getByText('已导入 2 条，跳过 1 条', { exact: true }).waitFor()
  assert.equal((await list({ search: '站台转场' })).total, 1)
  const imported = (await list({ search: '导入的新标记' })).items[0]
  assert.equal(imported.resourceId, second.resourceId)
  assert.equal(imported.startMs, point.startMs)
  const detached = (await list({ search: '未知来源', section: 'detached' })).items[0]
  assert.equal(detached.resourceId, null)
  assert.equal(detached.partNumber, 2)
  assert.equal(detached.startMs, point.startMs)
  console.log(mode, 'Markdown, ZIP export, mixed ZIP import preview and detached record passed')
  const search = field('搜索笔记')
  await search.fill('')
  await page.getByText('构图', { exact: true }).waitFor()
  const focused = target => target.evaluate(element => element === document.activeElement)
  async function tabTo(target, key = 'Tab') {
    await target.waitFor()
    for (let i = 0; i < 30; i++) {
      if (await focused(target)) return
      await page.keyboard.press(key)
    }
    throw new Error('Keyboard traversal did not reach ' + target)
  }
  await tabTo(button('筛选'))
  await page.keyboard.press('Enter')
  const option = page.getByRole('checkbox', { name: '标签 车站' })
  await tabTo(option)
  await page.keyboard.press('Space')
  await waitForValue(() => option.isChecked(), Boolean, 'tag selection')
  await tabTo(button('查看结果'))
  await shot('filter')
  assert.ok(await button('查看结果').evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  }), 'the last file transfer notice must not obstruct filter results')
  await page.keyboard.press('Enter')
  await waitForValue(() => focused(button('筛选')), Boolean, 'return focus after filtering')
  await waitForValue(() => page.locator('article').count(), count => count === 1, 'single result for tag')
  assert.match(await page.locator('article').innerText(), /构图/)
  await tabTo(page.getByRole('checkbox', { name: '选择 构图' }))
  await page.keyboard.press('Space')
  await tabTo(button('收藏'), 'Shift+Tab')
  await page.keyboard.press('Enter')
  await waitForValue(() => list({ tags: ['车站'], favorite: true }), page => page.total === 1, 'keyboard favorite')
  console.log(mode, 'keyboard tag filter, focus restoration, selection and favorite passed')
  if (process.argv.includes('--trace')) await page.context().tracing.stop({ path: path.join(output, 'notes-' + mode + '.zip') })
  assert.deepEqual(errors, [])
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: evidence('failed'), timeout: 3000, scale: 'css' }).catch(() => {})
    console.error(errors, await page.evaluate(async () => {
      const s = await window.api?.playback.snapshot()
      return [s?.phase, s?.position, s?.error, s?.clip, document.body.innerText.slice(-350)]
    }).catch(() => 'page unavailable'))
  }
  throw error
} finally {
  try {
    try { if (app) await closeAcceptance(app) }
    finally { if (peer) await closeAcceptance(peer) }
  } finally {
    mediaServer?.closeAllConnections()
    mediaServer?.close()
    if (peerDirectory) fs.rmSync(peerDirectory, { recursive: true, force: true })
    if (server) await server.stop()
    if (remote) fs.rmSync(host, { recursive: true, force: true })
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
