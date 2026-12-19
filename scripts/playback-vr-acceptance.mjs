import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { captureAcceptanceImage, closeAcceptance, createAcceptanceDirectory, launchAcceptance,
  seedAcceptanceCatalog, waitForState, waitForValue } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('vr-')
const cpu = process.argv.includes('--javdex-cpu')
const mode = cpu ? 'cpu' : 'gpu'
let app
try {
  // Each eye has a green centre, blue right and red left. The unused eye is magenta.
  const tags = ['vr180', 'vr360', 'vr', 'flat', null]
  const sub = path.join(directory, 'label.srt')
  fs.writeFileSync(sub, '1\n00:00:00,000 --> 00:00:19,000\nVR TEST\n')
  const files = tags.map(tag => {
    const file = path.join(directory, (tag ?? 'untagged') + '.mp4')
    const eye = tag === 'vr360' || tag === null ? 1280 : 640
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=magenta:size=1280x640:rate=24:duration=20,drawbox=x=0:y=0:w=' + eye + ':h=640:c=red:t=fill,' +
      'drawbox=x=' + eye * .4 + ':y=0:w=' + eye * .2 + ':h=640:c=lime:t=fill,' +
      'drawbox=x=' + eye * .6 + ':y=0:w=' + eye * .4 + ':h=640:c=blue:t=fill,drawbox=x=0:y=0:w=1280:h=240:c=cyan:t=fill',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=20', '-i', sub, '-c:s', 'mov_text', '-disposition:s:0', 'default',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '24', '-pix_fmt', 'yuv420p', file])
    return file
  })
  const firstDisc = tags.indexOf('flat')
  const secondFile = path.join(directory, 'second.mp4')
  fs.copyFileSync(files[firstDisc], secondFile)
  for (const [file, language] of [[files[firstDisc], 'zh-ja'], [secondFile, 'ja']]) {
    fs.writeFileSync(file.replace(/\.mp4$/, '.' + language + '.ai.srt'),
      '1\n00:00:00,000 --> 00:00:19,000\n' + language + '\n')
  }
  const targets = seedAcceptanceCatalog(directory, [...files, secondFile])
  const second = targets.pop()
  const db = new DatabaseSync(path.join(directory, 'data', 'library.db'))
  try {
    const stamp = db.prepare('UPDATE video_resources SET projection=? WHERE id=?')
    targets.forEach((target, i) => stamp.run(tags[i], target.resourceId))
    db.prepare("UPDATE video_resources SET version_key='paired',part_number=1 WHERE id=?").run(targets[firstDisc].resourceId)
    db.prepare("UPDATE video_resources SET is_primary=0,video_id=?,version_key='paired',part_number=2,projection='vr360' WHERE id=?")
      .run(targets[firstDisc].videoId, second.resourceId)
  } finally { db.close() }
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({ mode: 'local', playbackVolume: 0 }))
  app = await launchAcceptance(directory, 'vr-' + mode + '.log', cpu ? ['--javdex-cpu'] : [])
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.waitForFunction(() => window.api?.playback && document.querySelector('nav'))
  const read = () => page.evaluate(() => window.api.playback.snapshot())
  const aiSwitch = page.getByRole('switch', { name: 'AI 字幕', exact: true })
  const checkAi = async (state, output, enabled = true) => {
    await waitForValue(() => page.evaluate(() => window.api.playback.aiSubtitleSnapshot()),
      ai => ai.sessionId === state.sessionId && ai.enabled === enabled &&
        ai.savedSubtitle?.output === output && ai.savedSubtitle.active === enabled, 'AI subtitles ' + output)
    await page.waitForFunction(on => document.querySelector('input[aria-label="AI 字幕"]')?.checked === on, enabled)
  }
  const stop = async sessionId => {
    await page.evaluate(id => window.api.playback.control(id, { kind: 'stop' }), sessionId)
    await page.locator('[data-playback-session]').waitFor({ state: 'detached' })
  }
  const center = () => captureAcceptanceImage(app, { inspect: ((_, { frame }) => {
    const offset = (Math.floor(frame.height / 2) * frame.width + Math.floor(frame.width / 2)) * 4
    return Array.from(frame.data.subarray(offset, offset + 3))
  }).toString() })
  const green = p => p[1] > 170 && p[0] < 80 && p[2] < 80
  const blue = p => p[0] > 170 && p[1] < 80 && p[2] < 80
  const cyan = p => p[0] > 170 && p[1] > 170 && p[2] < 80
  const caption = () => captureAcceptanceImage(app, { inspect: ((_, { frame }) => {
    let left = frame.width, right = 0, top = frame.height, bottom = 0
    for (let y = Math.floor(frame.height * .55); y < frame.height; y++) {
      for (let x = 0; x < frame.width; x++) {
        const i = (y * frame.width + x) * 4
        if (Math.min(frame.data[i], frame.data[i + 1], frame.data[i + 2]) < 220) continue
        left = Math.min(left, x); right = Math.max(right, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y)
      }
    }
    return { left, right, top, bottom }
  }).toString() })
  for (const [i, target] of targets.entries()) {
    const opened = await page.evaluate(t => window.api.playback.open(t), target)
    assert.ok(opened.ok, opened.error)
    const playing = await waitForState(page, s => s?.target.resourceId === target.resourceId && s.phase === 'playing' && s.position > .25, 'playing')
    assert.equal(playing.info.playbackMode, mode)
    const automatic = tags[i] === 'vr180' || tags[i] === 'vr360'
    assert.equal(playing.vrView?.mode, automatic ? tags[i] : 'flat')
    const control = action => page.evaluate(([id, command]) => window.api.playback.control(id, command), [playing.sessionId, action])
    if (tags[i] === 'vr180') {
      const sub = playing.tracks.find(track => track.type === 'sub')
      assert.ok(sub)
      if (!sub.selected) await control({ kind: 'track', type: 'sub', id: sub.id })
      await control({ kind: 'vr-view', view: { ...playing.vrView, yaw: 38 } })
      await waitForValue(center, blue, 'pan while playing', 5000)
      await page.keyboard.press('r')
      await waitForValue(center, green, 'reset during playback', 5000)
    }
    await control({ kind: 'pause', paused: true })
    const paused = await waitForState(page, s => s?.phase === 'paused', 'pause')
    const surface = page.locator('button[data-vr-pan]')
    const selected = automatic ? tags[i] : tags[i] === null ? 'vr360' : 'vr180'
    if (!automatic) {
      assert.equal(await surface.count(), 0)
      await page.locator('button[aria-label="播放设置"]').click()
      await page.locator('button[aria-label="投影方式"]').click()
      await page.getByRole('option', { name: selected.toUpperCase() }).click()
      await page.locator('button[aria-label="关闭播放设置"]').click()
      await waitForState(page, s => s?.vrView?.mode === selected, 'manual ' + selected)
    }
    await surface.waitFor()
    await waitForValue(center, green, 'projected centre', 5000)
    const bounds = i === 0 && await waitForValue(caption, b => b.right - b.left > 30, 'embedded subtitle', 5000)
    const box = await surface.boundingBox()
    await page.mouse.move(box.x + box.width * .81, box.y + box.height * .5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * .25, box.y + box.height * .5, { steps: 10 })
    await page.mouse.up()
    // The CPU renderer throttles intermediate pointer updates. Compare discs
    // only after the full drag reaches the 180° projection's right boundary.
    const turned = await waitForState(page, s => selected === 'vr180'
      ? Math.abs(s?.vrView?.yaw - 45) < .01 : s?.vrView?.yaw > 37, 'completed mouse pan')
    await waitForValue(center, blue, 'paused frame moved right', 5000)
    if (bounds) assert.deepEqual(await caption(), bounds, 'subtitle stays fixed on screen')
    await page.waitForTimeout(700)
    assert.equal((await read()).phase, 'paused', 'drag should not trigger a click')
    if (i === firstDisc) {
      await checkAi(turned, 'bilingual', false)
      await aiSwitch.click()
      await checkAi(turned, 'bilingual')
      await page.getByRole('button', { name: '切换分盘，当前 CD1' }).click()
      await page.getByRole('dialog', { name: '切换分盘' }).getByRole('button', { name: /CD2/ }).click()
      const next = await waitForState(page, s => s?.target.resourceId === second.resourceId && s.phase === 'playing', 'CD2')
      assert.deepEqual(next.vrView, turned.vrView)
      await waitForValue(center, blue, 'second disc retains projection and direction', 5000)
      await checkAi(next, 'japanese')
      await page.locator('button[aria-label="播放设置"]').click()
      await page.locator('button[aria-label="播放来源"]').click()
      await page.getByRole('option', { name: '测试视频 ' + (firstDisc + 1), exact: true }).click()
      const back = await waitForState(page, s => s?.target.resourceId === target.resourceId && s.phase === 'playing', 'CD1')
      assert.deepEqual(back.vrView, turned.vrView)
      await checkAi(back, 'bilingual')
      await page.evaluate(id => window.api.playback.control(id, { kind: 'seek', seconds: 18 }), back.sessionId)
      const advanced = await waitForState(page, s => s?.target.resourceId === second.resourceId &&
        s.sessionId !== next.sessionId && s.phase === 'playing', 'automatic CD2')
      assert.deepEqual(advanced.vrView, turned.vrView)
      await checkAi(advanced, 'japanese')
      await stop(advanced.sessionId)
      console.log(mode, 'disc menu, source selector and autoplay retain VR view and use per-disc AI subtitles')
      continue
    }
    await page.keyboard.press('r')
    await waitForValue(center, green, 'reset paused view', 5000)
    assert.ok(Math.abs((await read()).position - paused.position) < .1)
    if (tags[i] === 'vr360') {
      const x = box.x + box.width / 2
      await page.mouse.move(x, box.y + box.height * .14)
      await page.mouse.down()
      await page.mouse.move(x, box.y + box.height * .89, { steps: 6 })
      await page.mouse.up()
      await waitForValue(center, cyan, 'drag down to look up', 5000)
      await page.keyboard.press('r')
      await waitForValue(center, green, 'reset pitch', 5000)
      await page.locator('button[aria-label="播放设置"]').click()
      await page.locator('button[aria-label="画面布局"]').click()
      await page.getByRole('option', { name: /上下分屏/ }).click()
      await page.locator('button[aria-label="关闭播放设置"]').click()
      await waitForValue(center, cyan, 'top half layout', 5000)
    }
    if (!automatic) {
      await page.locator('button[aria-label="播放设置"]').click()
      await page.locator('button[aria-label="投影方式"]').click()
      await page.getByRole('option', { name: '原始画面' }).click()
      await page.locator('button[aria-label="关闭播放设置"]').click()
      await surface.waitFor({ state: 'detached' })
      await waitForValue(center, tags[i] === null ? green : p => p[0] > 170 && p[1] < 80, 'restore original frame', 5000)
    }
    await stop(playing.sessionId)
    console.log(mode, tags[i] ?? 'untagged', 'passed')
  }
  assert.deepEqual(errors, [])
} finally {
  if (app) await closeAcceptance(app)
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
