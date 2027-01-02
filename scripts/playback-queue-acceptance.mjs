// Drive a built desktop through the public preload API and the actual player.
// The catalog, video, network origin, configuration and remembered queue are disposable.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import {
  closeAcceptance, createAcceptanceDirectory, launchAcceptance, nativeEvidence, output,
  seedAcceptanceCatalog, waitForState, waitForValue
} from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('film-queue-')
const cpu = process.argv.includes('--javdex-cpu')
const personal = process.argv.includes('--personal')
const name = 'queue-' + (personal ? 'personal-' : '') + (cpu ? 'cpu' : 'auto')
const studio = path.join(directory, 'studio')
const personalRoot = personal ? path.join(directory, 'personal') : undefined
const file = path.join(studio, 'film-CD1.mp4')
const requests = []
const server = createServer((req, res) => {
  requests.push(req.url)
  const size = fs.statSync(file).size
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  const start = Number(range?.[1] ?? 0), end = Math.min(size - 1, Number(range?.[2] || size - 1))
  if (start > end) return res.writeHead(416).end()
  res.writeHead(range ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes',
    'content-length': end - start + 1, ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) })
  const stream = fs.createReadStream(file, { start, end })
  res.once('close', () => stream.destroy())
  stream.pipe(res)
})
let app, page
const errors = []
const evidence = []
const launch = async () => {
  app = await launchAcceptance(directory, name + '.log', cpu ? ['--javdex-cpu'] : [])
  page = await app.firstWindow()
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(10000)
  await page.waitForFunction(() => window.api?.filmQueue && document.querySelector('nav'))
}
try {
  fs.mkdirSync(studio)
  if (personalRoot) fs.mkdirSync(personalRoot)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-g', '25', '-c:a', 'aac', '-movflags', '+faststart', file])
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const files = ['film-CD2.mp4', 'single.mp4', 'network.strm', 'direct.mp4']
    .map(f => path.join(personalRoot && f === 'single.mp4' ? personalRoot : studio, f))
  for (const f of files) {
    if (f.endsWith('.strm')) fs.writeFileSync(f, origin + '/strm')
    else fs.copyFileSync(file, f)
  }
  const [first, second, single, strm, direct] = seedAcceptanceCatalog(directory, [file, ...files], { personalRoot })
  const db = new DatabaseSync(path.join(directory, 'data', 'library.db'))
  try {
    const update = db.prepare("UPDATE video_resources SET version_key='film', video_id=?, is_primary=?, part_number=?, duration_seconds=8 WHERE id=?")
    update.run(first.videoId, 1, 1, first.resourceId)
    update.run(first.videoId, 0, 2, second.resourceId)
    db.prepare("UPDATE video_resources SET kind='web', strm_source_path=locator, locator=? WHERE id=?").run(origin + '/strm', strm.resourceId)
    db.prepare("UPDATE video_resources SET kind='direct', root_id=NULL, source_identity=NULL, locator=? WHERE id=?").run(origin + '/direct', direct.resourceId)
  } finally { db.close() }
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({
    mode: 'local', playbackVolume: 0, resumePlayback: false, playerPreference: 'builtin'
  }))
  await launch()
  const state = () => page.evaluate(() => window.api.filmQueue.state())
  const { catalogId } = await state()
  const command = async input => {
    const result = await page.evaluate(cmd => window.api.filmQueue.command(cmd), { catalogId, ...input })
    assert.ok(result.ok, result.error)
  }
  const select = entries => ({ source: { kind: 'snapshot', entries } })
  const order = async () => (await page.evaluate(id => window.api.filmQueue.page({ catalogId: id }), catalogId))
    .items.map(item => item.id)
  const control = (s, cmd) => page.evaluate(([id, input]) => window.api.playback.control(id, input), [s.sessionId, cmd])
  const playing = async target => {
    const s = await waitForState(page, s => s?.phase === 'playing' && s.target.resourceId === target.resourceId &&
      s.position > 0.4, 'playing resource ' + target.resourceId)
    const n = await nativeEvidence(app)
    assert.ok(n.alive && n.audioTracks.length, 'native producer and audio track')
    const { playbackMode, hardwareDecoder, videoCodec, droppedFrames } = s.info
    if (cpu) assert.equal(playbackMode, 'cpu')
    evidence.push({ resourceId: target.resourceId, playbackMode, hardwareDecoder, videoCodec, droppedFrames,
      videoPosition: s.position, audioPosition: n.audioPosition, audioCodec: n.audioTracks[0].codec })
    return s
  }
  const waitCurrent = id => waitForValue(state, s => s.current?.videoId === id, 'real queue start ' + id)
  const capture = stage => page.screenshot({
    path: path.join(output, name + '-' + stage + '.jpg'), scale: 'css', type: 'jpeg', quality: 88
  })
  const recent = page.locator('#home-recent')
  const cards = page.locator('[aria-label="内置清单"] [data-playlist-card]')
  const dock = page.getByRole('region', { name: '内置播放器' })
  await cards.nth(1).waitFor()
  assert.deepEqual((await cards.allTextContents()).map(text => text.replace(/\d+ 部影片.*/, '')), ['收藏', '最近播放'])
  assert.equal(await dock.count(), 0)
  await recent.waitFor()
  const expand = page.locator('[aria-labelledby="home-recent-title"]').getByRole('button', { name: '展开全部' })
  if (await expand.isVisible()) await expand.click()
  const poster = recent.getByRole('button', { name: personal ? /^个人拍摄 · Synthetic video 3/ : /^PLAYBACK-3 ·/ })
  await poster.hover()
  const next = poster.getByRole('button', { name: '下一部播放', exact: true })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    window.dockMotion = []
    document.addEventListener('animationstart', event => {
      if (event.target.matches('[data-presentation="docked"]')) window.dockMotion.push(getComputedStyle(event.target).animationDuration)
    })
  })
  await next.click()
  await next.click()
  await waitForValue(state, q => q.total === 1, 'poster scheduling without duplicates')
  assert.equal(await next.getAttribute('aria-pressed'), null)
  assert.deepEqual(await order(), [single.videoId])
  assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
  await dock.getByRole('button', { name: '正在播放' }).waitFor()
  await dock.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await capture('waiting')
  const beforeDetail = page.url()
  const position = () => recent.evaluate(el => Math.round(el.getBoundingClientRect().top))
  const beforeTop = await position()
  await dock.getByRole('button', { name: '正在播放' }).click()
  const waitingPanel = page.locator('[data-queue-panel]')
  await waitingPanel.locator('[data-film-row][aria-current]').waitFor()
  const shortPanel = await waitingPanel.boundingBox()
  assert.ok(shortPanel.height < await page.evaluate(() => innerHeight / 2), 'a single film uses a compact panel')
  await capture('docked-panel')
  await waitingPanel.getByRole('searchbox').fill('no-such-film')
  await waitingPanel.getByText('没有匹配的影片').waitFor()
  assert.deepEqual(await waitingPanel.boundingBox(), shortPanel, 'search never displaces the panel')
  await waitingPanel.getByRole('button', { name: '清空搜索' }).click()
  await waitingPanel.getByRole('button', { name: /更多操作$/ }).click()
  await page.getByRole('menuitem', { name: '查看详情' }).click()
  await page.locator('main').getByRole('button', { name: '播放', exact: true }).waitFor()
  await waitingPanel.waitFor({ state: 'hidden' })
  await page.goBack()
  await recent.waitFor()
  assert.equal(page.url(), beforeDetail)
  await waitForValue(position, top => Math.abs(top - beforeTop) <= 1, 'return to original scroll position')
  assert.equal(await waitingPanel.count(), 0)
  assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
  await page.keyboard.press('p')
  await page.locator('[data-queue-panel]').waitFor()
  await dock.getByRole('button', { name: '播放', exact: true }).click()
  assert.equal((await playing(single)).presentation, 'docked')
  await page.locator('[data-queue-panel]').waitFor({ state: 'hidden' })
  await dock.getByRole('button', { name: '播放 更多操作' }).click()
  await page.getByRole('menuitem', { name: '停止播放' }).click()
  await dock.getByRole('button', { name: '展开播放', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
  assert.deepEqual(await page.evaluate(() => window.dockMotion), ['0.16s'], 'only the empty-to-waiting transition animates')
  await command({ action: 'clear' })
  await page.locator('[data-presentation="docked"]').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.dockMotion), ['0.16s', '0.16s'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await command({ action: 'schedule', selection: select([single]) })
  await dock.getByRole('button', { name: '展开播放', exact: true }).waitFor()
  await command({ action: 'clear' })
  await page.locator('[data-presentation="docked"]').waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.dockMotion.length), 2)
  await page.evaluate(() => window.api.thisComputer.update({ filmAutoQueue: true }))
  await poster.press('Enter')
  const detailPlay = page.locator('main').getByRole('button', { name: '播放', exact: true })
  await detailPlay.click()
  await playing(single)
  const fromDetail = await waitCurrent(single.videoId)
  assert.equal(fromDetail.current.libraryId, personal ? 2 : 1)
  assert.ok(fromDetail.total > 1, 'the detail page carried its home source')
  assert.equal(fromDetail.current.resourceId, undefined)
  await page.evaluate(async () => {
    await window.api.playback.control((await window.api.playback.snapshot()).sessionId, { kind: 'stop' })
    await window.api.thisComputer.update({ filmAutoQueue: false })
  })
  await page.goBack()
  await recent.waitFor()
  await command({ action: 'start', selection: select([first, single, strm, direct]) })
  const a = await playing(first)
  await waitCurrent(first.videoId)
  await control(a, { kind: 'speed', value: 2 })
  await page.keyboard.press('p')
  const panel = page.locator('[aria-label="影片播放队列"]')
  await panel.waitFor()
  await panel.locator('[aria-current="true"]').waitFor()
  await capture('panel')
  const b = await playing(second)
  assert.equal(b.previousDiscSessionId, a.sessionId)
  assert.equal((await state()).index, 0)
  assert.equal((await state()).countdown, undefined)
  const countdown = id => waitForValue(state, s => s.countdown?.target.videoId === id, 'countdown for ' + id)
  await countdown(single.videoId)
  assert.deepEqual(requests, [], 'no cross-film network preloading')
  await command({ action: 'playNext', videoIds: [strm.videoId] })
  assert.equal((await countdown(strm.videoId)).countdown.seconds, 5)
  assert.deepEqual(await order(), [first, strm, single, direct].map(t => t.videoId))
  const now = page.getByRole('button', { name: '立即播放' })
  await now.waitFor()
  await capture('countdown')
  assert.deepEqual(requests, [], 'countdown reads metadata only')
  await now.click()
  const c = await playing(strm)
  assert.equal(c.previousFilmSessionId, b.sessionId)
  assert.equal(c.presentation, b.presentation)
  assert.equal(c.speed, 2)
  assert.ok(requests.includes('/strm') && !requests.includes('/direct'))
  await panel.waitFor({ state: 'hidden' })
  await waitCurrent(strm.videoId)
  await control(c, { kind: 'pause', paused: true })
  await waitForState(page, s => s?.phase === 'paused', 'paused before removal')
  await command({ action: 'remove', videoIds: [strm.videoId] })
  const d = await waitForState(page, s => s?.phase === 'paused' && s.target.videoId === single.videoId, 'paused successor')
  await control(d, { kind: 'pause', paused: false })
  await playing(single)
  await waitCurrent(single.videoId)
  await countdown(direct.videoId)
  const before = performance.now()
  await playing(direct)
  const delay = Math.round(performance.now() - before)
  assert.ok(delay >= 4750 && requests.includes('/direct'), 'natural countdown switches to direct network media')
  await waitCurrent(direct.videoId)
  const saved = await page.evaluate(catalogId => window.api.filmQueue.save({ catalogId, destination: { name: 'Queue' } }), catalogId)
  assert.equal(saved.added, 3)
  await command({ action: 'mode', shuffle: true })
  const arranged = await order()
  assert.equal(arranged.length, 3)
  assert.deepEqual(errors, [])
  await closeAcceptance(app)
  app = undefined
  const stored = fs.readFileSync(path.join(directory, 'film-queues.json'), 'utf8')
  assert.ok(!stored.includes(directory) && !stored.includes(origin))
  await launch()
  const restored = await waitCurrent(direct.videoId)
  assert.equal(restored.current.resourceId, direct.resourceId)
  assert.equal(restored.shuffle, true)
  assert.deepEqual(await order(), arranged)
  assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
  await page.getByRole('button', { name: '正在播放' }).click()
  const details = page.locator('[data-queue-panel]')
  await details.locator('[aria-current="true"]').waitFor()
  await capture('details')
  await details.getByRole('button', { name: '保存为清单' }).click()
  const dialog = page.getByRole('dialog', { name: '保存为清单' })
  await dialog.getByLabel('搜索或输入新清单名称').fill('Reopened')
  await dialog.getByRole('button', { name: '新建并保存' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await order(), arranged)
  assert.deepEqual(errors, [])
  const report = { platform: process.platform, evidence, delay, arranged, restored: restored.index, saved: saved.added }
  fs.writeFileSync(path.join(output, name + '.json'), JSON.stringify(report, null, 2))
  console.log(name, 'disc, STRM, paused removal, single, countdown, direct, playlist and restart passed', report)
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, name + '-error.png') }).catch(() => {})
  throw error
} finally {
  if (app) await closeAcceptance(app)
  server.close()
  fs.rmSync(directory, { recursive: true, force: true })
}
