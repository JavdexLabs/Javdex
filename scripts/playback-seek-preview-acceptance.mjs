import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, output, seedAcceptanceCatalog, waitForState, waitForValue } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('seek-preview-')
const cpu = process.argv.includes('--javdex-cpu')
const mode = cpu ? 'cpu' : 'auto'
let app
try {
  const file = path.join(directory, 'preview.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=30',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-pix_fmt', 'yuv420p', file])
  const [target] = seedAcceptanceCatalog(directory, [file])
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({ mode: 'local', playbackVolume: 0 }))
  app = await launchAcceptance(directory, 'seek-preview-' + mode + '.log', cpu ? ['--javdex-cpu'] : [])
  const page = await app.firstWindow()
  const main = await app.browserWindow(page)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => window.api?.playback && document.querySelector('nav'))
  const opened = await page.evaluate(t => window.api.playback.open(t), target)
  assert.ok(opened.ok, opened.error)
  const playing = await waitForState(page, state => state?.phase === 'playing' && state.position > 0.2, 'playing')
  const control = command => page.evaluate(([id, action]) => window.api.playback.control(id, action), [playing.sessionId, command])
  const range = page.getByRole('slider', { name: '播放进度' })
  const preview = page.locator('[data-seek-preview]')
  const image = preview.locator('img')
  const move = async ratio => {
    const rect = await range.boundingBox()
    assert.ok(rect)
    await page.mouse.move(rect.x + rect.width * ratio, rect.y + rect.height / 2)
  }
  await move(0.4)
  await image.waitFor()
  await waitForState(page, s => s?.phase === 'playing' && s.position > playing.position && s.position < 10, 'hover preserves playback')
  await control({ kind: 'pause', paused: true })
  const paused = await waitForState(page, s => s?.phase === 'paused', 'pause')
  for (const presentation of ['expanded', 'fullscreen']) {
    await page.mouse.move(10, 10)
    if (presentation !== 'expanded') await control({ kind: 'presentation', value: presentation })
    await waitForValue(() => main.evaluate(win => win.isFullScreen()), value => value === (presentation === 'fullscreen'), 'native presentation')
    await page.locator('[data-playback-session][data-presentation="' + presentation + '"]').waitFor()
    await page.mouse.move(20, (await page.evaluate(() => innerHeight)) - 10)
    await range.waitFor()
    for (const ratio of [0.004, 0.75, 0.996]) {
      // The native resize can move the slider away from the pointer after the presentation IPC.
      await waitForValue(async () => {
        // macOS can restore the physical pointer after the fullscreen screenshot, hiding the controls.
        if (presentation === 'fullscreen' && !await range.isVisible()) {
          await page.mouse.move(20, (await page.evaluate(() => innerHeight)) - 10)
          return false
        }
        await move(ratio)
        return range.evaluate(async input => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          return input.matches(':hover')
        })
      }, Boolean, 'pointer over the visible slider', 5000)
      // Wait for this hover position, not an already decoded frame from the previous move.
      const visible = await page.waitForFunction(target => {
        const box = document.querySelector('[data-seek-preview]')
        if (box?.querySelector('img')?.naturalWidth !== 256 || Math.abs(Number(box.textContent.split(':').at(-1)) - target) > 1) return
        const bounds = box.getBoundingClientRect()
        return { left: bounds.left, right: bounds.right, top: bounds.top, width: innerWidth }
      }, 30 * ratio, { timeout: 5000 }).catch(async error => {
        const details = await page.evaluate(() => {
          const input = document.querySelector('input[aria-label="播放进度"]')
          const box = document.querySelector('[data-seek-preview]')
          return { time: box?.textContent, width: box?.querySelector('img')?.naturalWidth,
            hovered: input?.matches(':hover'), disabled: input?.disabled, focused: document.hasFocus() }
        })
        console.error({ mode, presentation, ratio, details })
        throw error
      })
      const bounds = await visible.jsonValue()
      assert.ok(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.width, presentation + ' at ' + ratio)
      if (ratio === 0.75) {
        await page.screenshot({ path: path.join(output, 'seek-preview-' + mode + '-' + presentation + '.png') })
      }
    }
    assert.equal((await page.evaluate(() => window.api.playback.snapshot())).position, paused.position)
    await page.mouse.move(10, (await page.evaluate(() => innerHeight)) - 10)
    await preview.waitFor({ state: 'hidden' })
  }
  await move(0.2)
  await page.mouse.down()
  await move(0.6)
  await image.waitFor()
  assert.equal((await page.evaluate(() => window.api.playback.snapshot())).position, paused.position)
  await page.mouse.up()
  await waitForState(page, s => !s.seeking && Math.abs(s.position - 18) < 0.5, 'commit only on release')
  await control({ kind: 'presentation', value: 'docked' })
  await waitForValue(() => main.evaluate(win => win.isFullScreen()), value => !value, 'leave native fullscreen')
  await page.locator('[data-playback-session][data-presentation="docked"]').waitFor()
  await range.hover()
  await page.mouse.down()
  await move(0.4)
  assert.equal(await page.evaluate(id => window.api.playback.seekPreview(id, 5, true), paused.sessionId), null)
  assert.equal(await preview.count(), 0, 'docked slider must never show a preview or time label')
  await page.mouse.up()
  await waitForState(page, s => !s.seeking && Math.abs(s.position - 12) < 0.5, 'docked seek remains usable')
  await control({ kind: 'stop' })
  await preview.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(id => window.api.playback.seekPreview(id, 5, true), paused.sessionId), null)
  assert.deepEqual(errors, [])
  console.log(mode, 'hover, bounds, drag, release, docked exclusion and stale session passed')
} finally {
  if (app) await closeAcceptance(app)
  fs.rmSync(directory, { recursive: true, force: true })
}
