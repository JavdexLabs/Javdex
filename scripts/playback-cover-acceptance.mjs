// Exercise both renderer entry points through real preload IPC and a disposable catalog.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, output, seedAcceptanceCatalog, waitForState } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('cover-')
const cpu = process.argv.includes('--javdex-cpu')
const mode = cpu ? 'cpu' : 'auto'
let app
try {
  const file = path.join(directory, 'cover.mp4')
  const ffmpeg = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file], { stdio: 'inherit' })
  assert.equal(ffmpeg.status, 0)
  const [target] = seedAcceptanceCatalog(directory, [file], { personal: true })
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({ mode: 'local', playbackVolume: 0 }))
  app = await launchAcceptance(directory, 'cover-' + mode + '.log', cpu ? ['--javdex-cpu'] : [])
  const page = await app.firstWindow()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => window.api?.playback && document.querySelector('nav'))
  await page.evaluate(() => window.api.thisComputer.update({ playerPreference: 'builtin', resumePlayback: false }))
  await page.evaluate(glass => window.api.settings.update({
    theme: 'light', appearanceMode: glass ? 'glass' : 'classic', glassTone: 'night'
  }), cpu)
  await page.reload()
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme && document.querySelector('nav'),
    cpu ? 'glass-night' : 'light')
  const detail = () => page.evaluate(t => window.api.videos.get({ kind: 'library', libraryId: t.libraryId }, t.videoId), target)
  const button = name => page.getByRole('button', { name, exact: true })
  const original = await detail()
  assert.ok(original.personal)
  await page.evaluate(t => { location.hash = '/libraries/' + t.libraryId + '/video/' + t.videoId }, target)
  await button('整理版本').click()
  await button('探测清晰度').click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="清晰度"]')?.value === '360p')
  assert.equal((await detail()).resources[0].quality, original.resources[0].quality)
  assert.equal((await page.evaluate(() => window.api.playback.observation())).snapshot, null)
  await button('保存整理').click()
  await button('整理版本').waitFor()
  assert.equal((await detail()).resources[0].quality, '360p')
  console.log(mode, 'manual resolution probe and explicit save passed')
  await button('编辑').click()
  await button('从视频选取').click()
  const picker = page.getByRole('dialog', { name: '从视频选取封面' })
  await picker.getByRole('group', { name: '候选画面' }).locator('img').nth(6).waitFor()
  await button('下一帧').click()
  await picker.getByText('00:00:06.040').waitFor()
  await picker.screenshot({ path: path.join(output, 'cover-picker-' + mode + '.png') })
  await button('使用此帧').click()
  assert.equal((await detail()).cover_path, original.cover_path)
  await page.getByRole('dialog', { name: '编辑影片资料' }).getByRole('button', { name: '保存' }).click()
  await page.getByRole('dialog', { name: '编辑影片资料' }).waitFor({ state: 'hidden' })
  const edited = await detail()
  assert.ok(edited.cover_path)
  const opened = await page.evaluate(t => window.api.player.openResource(t.libraryId, t.resourceId, t.videoId), target)
  assert.ok(opened.ok, opened.error)
  const playing = await waitForState(page, state => state?.phase === 'playing' && state.position > 0.5, 'play')
  await page.evaluate(id => window.api.playback.control(id, { kind: 'pause', paused: true }), playing.sessionId)
  const paused = await waitForState(page, state => state?.phase === 'paused', 'pause')
  if (cpu) {
    await page.evaluate(id => window.api.playback.control(id, { kind: 'presentation', value: 'fullscreen' }), paused.sessionId)
    await waitForState(page, state => state?.presentation === 'fullscreen', 'fullscreen')
    await page.waitForFunction(() => Math.abs(innerWidth - screen.width) < 4 && Math.abs(innerHeight - screen.height) < 48)
  }
  const confirm = page.getByRole('dialog', { name: '使用当前画面' })
  for (const action of ['取消', '设为封面']) {
    if (cpu) {
      const player = page.locator('[data-renderer-fullscreen]')
      await player.waitFor()
      await page.mouse.move(32, await page.evaluate(() => innerHeight - 24), { steps: 4 })
      await player.locator('[aria-label="将当前画面设为封面"]').waitFor({ state: 'visible' })
    }
    await button('将当前画面设为封面').click()
    await confirm.getByRole('img', { name: '所选封面预览' }).waitFor()
    await confirm.screenshot({ path: path.join(output, 'cover-player-' + mode + '.png') })
    await confirm.getByRole('button', { name: action }).click()
    await confirm.waitFor({ state: 'hidden' })
    const current = await detail()
    if (action === '取消') assert.equal(current.cover_path, edited.cover_path)
    else assert.notEqual(current.cover_path, edited.cover_path)
  }
  const after = await waitForState(page, state => state?.phase === 'paused', 'still paused')
  assert.equal(after.sessionId, paused.sessionId)
  assert.equal(after.position, paused.position)
  assert.deepEqual(pageErrors, [])
  console.log(mode, 'editor and player cover actions passed')
} finally {
  if (app) await closeAcceptance(app)
  fs.rmSync(directory, { recursive: true, force: true })
}
