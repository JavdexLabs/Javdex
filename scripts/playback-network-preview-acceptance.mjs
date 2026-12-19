import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, seedAcceptanceCatalog, waitForState } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('network-preview-')
const file = path.join(directory, 'fixture.mp4')
const ranges = []
const server = createServer((req, res) => {
  if (req.url === '/entry') return res.writeHead(302, { location: '/signed?key=fixture' }).end()
  const size = fs.statSync(file).size
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  const start = Number(range?.[1] ?? 0), end = Math.min(size - 1, Number(range?.[2] || size - 1))
  if (start > end) return res.writeHead(416).end()
  if (req.headers['user-agent'] === 'Javdex') ranges.push(range?.[2] ? end - start + 1 : Infinity)
  res.writeHead(range ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', etag: '"fixture"',
    'content-length': end - start + 1, ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }) })
  const stream = fs.createReadStream(file, { start, end })
  res.once('close', () => stream.destroy())
  stream.pipe(res)
})
let app
try {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=30',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file])
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const link = path.join(directory, 'test.strm')
  fs.writeFileSync(link, origin + '/entry')
  const [strm, direct] = seedAcceptanceCatalog(directory, [link, file])
  const db = new DatabaseSync(path.join(directory, 'data', 'library.db'))
  try {
    db.prepare("UPDATE video_resources SET kind='web', strm_source_path=locator, locator=? WHERE id=?").run(origin + '/entry', strm.resourceId)
    db.prepare("UPDATE video_resources SET kind='direct', root_id=NULL, source_identity=NULL, locator=? WHERE id=?").run(origin + '/video.mp4', direct.resourceId)
  } finally { db.close() }
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({
    mode: 'local', playbackVolume: 0, playerPreference: 'external', useSystemPlayer: true
  }))
  app = await launchAcceptance(directory, 'network-preview.log')
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => window.api?.playback && document.querySelector('nav'))
  const slider = page.getByRole('slider', { name: '播放进度' })
  const hint = page.locator('[data-seek-preview]')
  const toggle = async enabled => {
    await page.evaluate(networkSeekPreview => window.api.thisComputer.update({ networkSeekPreview }), enabled)
    await waitForState(page, state => state.networkSeekPreview === enabled, 'preference applied live')
  }
  for (const target of [strm, direct]) {
    // Exercise the normal resource action, including the system-default player preference.
    const result = await page.evaluate(t => window.api.player.openResource(t.libraryId, t.resourceId, t.videoId), target)
    assert.ok(result.ok, result.error)
    const playing = await waitForState(page, s => s?.phase === 'playing' && s.seekable && s.position > 0, 'network playback')
    assert.equal(playing.source, target === strm ? 'strm' : 'direct')
    assert.equal(playing.networkSeekPreview, true)
    const control = action => page.evaluate(([id, command]) => window.api.playback.control(id, command), [playing.sessionId, action])
    await control({ kind: 'pause', paused: true })
    const paused = await waitForState(page, s => s?.phase === 'paused', 'pause')
    ranges.length = 0
    await page.mouse.move(10, 10)
    await slider.hover()
    await page.mouse.move(10, 10)
    await page.waitForTimeout(700)
    assert.deepEqual(ranges, [], 'passing through the slider does not fetch')
    await slider.hover()
    await page.waitForFunction(() => document.querySelector('[data-seek-preview] img')?.naturalWidth === 256)
    const count = ranges.length, bytes = ranges.reduce((sum, size) => sum + size, 0)
    assert.ok(count > 0 && count <= 16 && bytes <= 8 * 1024 * 1024)
    await page.mouse.move(10, 10)
    await slider.hover()
    await hint.locator('img').waitFor()
    await page.waitForTimeout(800)
    assert.equal(ranges.length, count, 'repeated hover reuses cached image')
    assert.equal((await page.evaluate(() => window.api.playback.snapshot())).position, paused.position)
    await toggle(false)
    await hint.locator('img').waitFor({ state: 'detached' })
    await page.mouse.move(10, 10)
    await slider.hover()
    await hint.waitFor()
    await page.waitForTimeout(800)
    assert.equal(await hint.locator('img').count(), 0)
    assert.equal(await page.evaluate(id => window.api.playback.seekPreview(id, 17, true), paused.sessionId), null)
    assert.equal(ranges.length, count, 'no thumbnail traffic after disabling previews')
    await page.mouse.move(10, 10)
    await toggle(true)
    await control({ kind: 'stop' })
    console.log(playing.source, { count, bytes }, 'preview enabled, debounce, bounded reads, cache and live disable passed')
  }
} finally {
  if (app) await closeAcceptance(app)
  server.closeAllConnections()
  server.close()
  fs.rmSync(directory, { recursive: true, force: true })
}
