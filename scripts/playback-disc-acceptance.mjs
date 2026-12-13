// Real renderer, IPC and mpv with two synthetic files in an isolated catalog.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, output, seedAcceptanceCatalog, waitForState } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('discs-')
const cpu = process.argv.includes('--javdex-cpu')
const mode = cpu ? 'cpu' : 'auto'
let app
try {
  const files = [1, 2].map(n => path.join(directory, 'trip-CD' + n + '.mp4'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', files[0]])
  fs.copyFileSync(files[0], files[1])
  for (const [i, language] of ['zh-ja', 'ja'].entries()) {
    fs.writeFileSync(files[i].replace(/\.mp4$/, '.' + language + '.ai.srt'),
      '1\n00:00:00,000 --> 00:00:07,900\nDisc ' + (i + 1) + '\n')
  }
  const targets = seedAcceptanceCatalog(directory, files)
  const db = new DatabaseSync(path.join(directory, 'data', 'library.db'))
  try {
    const update = db.prepare("UPDATE video_resources SET version_key='trip', video_id=?, is_primary=?, part_number=?, duration_seconds=8 WHERE id=?")
    targets.forEach((t, i) => update.run(targets[0].videoId, Number(i === 0), i + 1, t.resourceId))
  } finally { db.close() }
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({ mode: 'local', playbackVolume: 0 }))
  app = await launchAcceptance(directory, 'discs-' + mode + '.log', cpu ? ['--javdex-cpu'] : [])
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(10000)
  await page.waitForFunction(() => window.api?.playback && document.querySelector('nav'))
  await page.evaluate(glass => window.api.settings.update({
    theme: 'light', appearanceMode: glass ? 'glass' : 'classic', glassTone: 'night'
  }), cpu)
  await page.reload()
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme && document.querySelector('nav'),
    cpu ? 'glass-night' : 'light')
  const opened = await page.evaluate(t => window.api.playback.open(t), targets[0])
  assert.ok(opened.ok, opened.error)
  const playing = n => waitForState(page, s => s?.phase === 'playing' && s.target.resourceId === targets[n - 1].resourceId && s.position > 0.1, 'CD' + n)
  const control = (state, command) => page.evaluate(([id, cmd]) => window.api.playback.control(id, cmd), [state.sessionId, command])
  let first = await playing(1)
  await control(first, { kind: 'pause', paused: true })
  await waitForState(page, s => s?.phase === 'paused', 'paused')
  const aiSwitch = page.getByRole('switch', { name: 'AI 字幕', exact: true })
  const revealControls = async state => {
    await page.locator(`[data-playback-session="${state.sessionId}"]`).waitFor()
    if (state.presentation === 'fullscreen') {
      await page.mouse.move(180, 140)
      await page.mouse.move(150, await page.evaluate(() => innerHeight - 26), { steps: 4 })
    }
  }
  const checkAi = async (state, output, enabled = true) => {
    await page.waitForFunction(async ([session, language, on]) => {
      const ai = await window.api.playback.aiSubtitleSnapshot()
      return ai.sessionId === session && ai.enabled === on && ai.savedSubtitle?.active === on && ai.savedSubtitle.output === language
    }, [state.sessionId, output, enabled])
    await revealControls(state)
    assert.equal(await aiSwitch.isChecked(), enabled)
  }
  await checkAi(first, 'bilingual', false)
  await aiSwitch.click()
  await checkAi(first, 'bilingual')
  if (cpu) {
    // The viewport can resize before macOS finishes moving the window to its fullscreen space.
    const playerWindow = await app.browserWindow(page)
    await Promise.all([
      playerWindow.evaluate(win => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Fullscreen transition timed out')), 10000)
        win.once('enter-full-screen', () => { clearTimeout(timer); resolve() })
      })),
      control(first, { kind: 'presentation', value: 'fullscreen' })
    ])
    await page.waitForFunction(() => Math.abs(innerWidth - screen.width) < 4 && Math.abs(innerHeight - screen.height) < 48)
  }
  const at = async (n, seconds) => {
    const state = await waitForState(page, s => s?.target.resourceId === targets[n - 1].resourceId &&
      s.phase === 'paused' && !s.seeking && s.position != null && Math.abs(s.position - seconds) < 0.2, 'paused CD' + n + ' at ' + seconds)
    await revealControls(state)
    return state
  }
  await control(first, { kind: 'seek', seconds: 6 })
  await at(1, 6)
  await page.getByRole('button', { name: '前进 5 秒' }).click()
  const crossed = await at(2, 3)
  await checkAi(crossed, 'japanese')
  assert.equal(crossed.presentation, cpu ? 'fullscreen' : 'expanded')
  assert.equal(crossed.previousDiscSessionId, first.sessionId)
  await page.getByRole('slider', { name: '播放进度' }).press('ArrowLeft')
  first = await at(1, 6)
  await checkAi(first, 'bilingual')
  assert.equal(first.previousDiscSessionId, crossed.sessionId)
  await control(first, { kind: 'pause', paused: false })
  await playing(1)
  await control(first, { kind: 'seek', relative: true, seconds: 5 })
  const moving = await playing(2)
  assert.ok(moving.position >= 2.8 && moving.position < 5, 'continue from the remainder while playing')
  await control(moving, { kind: 'seek', relative: true, seconds: -5 })
  first = await playing(1)
  assert.ok(first.position >= 5.8, 'count backwards from the end of CD1')
  await control(first, { kind: 'pause', paused: true })
  await waitForState(page, s => s?.phase === 'paused', 'paused after returning')
  await checkAi(first, 'bilingual')
  await aiSwitch.click()
  await checkAi(first, 'bilingual', false)
  const open = async n => {
    if (cpu) await page.mouse.move(32, await page.evaluate(() => innerHeight - 24), { steps: 4 })
    await page.getByRole('button', { name: '切换分盘，当前 CD' + n }).click()
  }
  const panel = page.getByRole('dialog', { name: '切换分盘' })
  const select = n => panel.getByRole('button', { name: new RegExp('^CD' + n) }).click()
  await open(1)
  await panel.waitFor()
  const bounds = await panel.boundingBox()
  await page.screenshot({ path: path.join(output, 'discs-' + mode + '.png'), clip: {
    x: bounds.x - 150, y: bounds.y - 30, width: bounds.width + 300, height: bounds.height + 120
  } })
  const toggle = panel.getByRole('switch', { name: '自动连播' })
  assert.equal(await toggle.isChecked(), true)
  await toggle.click()
  await waitForState(page, s => s?.autoAdvance === false, 'disable')
  await select(2)
  const second = await playing(2)
  assert.equal(second.autoAdvance, false)
  assert.equal(second.presentation, cpu ? 'fullscreen' : 'expanded')
  await control(second, { kind: 'pause', paused: true })
  await waitForState(page, s => s?.phase === 'paused', 'pause before disabled back step')
  await control(second, { kind: 'seek', relative: true, seconds: -5 })
  await at(2, 0)
  await checkAi(second, 'japanese', false)
  await aiSwitch.click()
  await checkAi(second, 'japanese')
  await open(2)
  await toggle.click()
  await waitForState(page, s => s?.autoAdvance, 'enable')
  await select(1)
  const again = await playing(1)
  await checkAi(again, 'bilingual')
  await control(again, { kind: 'speed', value: 2 })
  await control(again, { kind: 'mute', muted: true })
  const next = await playing(2)
  await checkAi(next, 'japanese')
  assert.equal(next.muted, true)
  assert.equal(next.speed, 2)
  assert.equal(next.presentation, second.presentation)
  await waitForState(page, s => s?.phase === 'ended' && !s.switchingDisc && s.sessionId === next.sessionId, 'end of version')
  assert.deepEqual(errors, [])
  console.log(mode, 'forward/backward disc seeks, manual disc switch, autoplay, per-disc AI subtitles, speed, mute, presentation and final disc passed')
} catch (error) {
  if (app) {
    const page = await app.firstWindow()
    await page.screenshot({ path: path.join(output, 'discs-failed-' + mode + '.png') })
    console.error(await page.evaluate(() => window.api.playback.snapshot()))
    console.error(await page.evaluate(() => window.api.playback.aiSubtitleSnapshot()))
  }
  throw error
} finally {
  if (app) await closeAcceptance(app)
  fs.rmSync(directory, { recursive: true, force: true })
}
