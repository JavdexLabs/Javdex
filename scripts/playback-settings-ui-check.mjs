import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { checkFilmQueue } from './playback-queue-ui.mjs'
import { dockPlayback, stopPlayback, openPlaybackSettings, closePlaybackSettings, selectPlaybackSetting, playbackSettingLabels } from './playback-settings-ui.mjs'

// Actual production PlaybackPanel; synthetic RPC only. No native media or
// software packages are read/downloaded by this development regression.
const repo = process.cwd()
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-playback-settings-'))
async function checkOnlineShortcut(page, trigger) {
  await page.evaluate(() => { window.subtitleRequests = [] })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '字幕管理', exact: true })
  const keyword = dialog.getByRole('searchbox', { name: '字幕关键词' })
  await keyword.waitFor()
  assert.equal(await keyword.inputValue(), 'ABC-123')
  assert.ok(await keyword.evaluate(el => document.activeElement === el))
  assert.deepEqual(await page.evaluate(() => window.subtitleRequests), [{ libraryId: 1, videoId: 2, resourceId: 3 }],
    'opening online search only reads the current resource, without fetching files or sending a query')
  await keyword.press('Enter')
  await dialog.getByText('没有找到字幕', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.subtitleRequests.at(-1)), { provider: 'xunlei', keyword: 'ABC-123' })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.subtitleRequests.at(-1) === 'close')
  assert.ok(await trigger.evaluate(el => document.activeElement === el), 'focus returns to the online subtitle shortcut')
}

let server, browser
try {
  server = await createServer({ configFile: false, root: path.join(repo, 'scripts/ui-regression'),
    cacheDir: path.join(temporary, '.vite'), plugins: [react()],
    resolve: { alias: { '@shared': path.join(repo, 'packages/contracts/src'), react: path.join(repo, 'node_modules/react'), 'react-dom': path.join(repo, 'node_modules/react-dom') } },
    server: { host: '127.0.0.1', port: 5179, watch: null, fs: { allow: [repo] } } })
  await server.listen()
  browser = await chromium.launch({ ...(process.env.JAVDEX_BROWSER_EXECUTABLE
    ? { executablePath: process.env.JAVDEX_BROWSER_EXECUTABLE } : { channel: process.env.JAVDEX_BROWSER_CHANNEL || 'chrome' }), headless: true })
  await checkFilmQueue(browser, `http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html`)
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1000, height: 640 }]) {
    for (const fullscreen of [false, true]) {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html${fullscreen ? '?fullscreen=1' : ''}`)
    const revealControls = async () => {
      if (fullscreen) await page.mouse.move(viewport.width / 2, viewport.height - 5)
    }
    if (fullscreen) {
      await page.getByRole('dialog', { name: '内置播放器', exact: true }).waitFor()
      await revealControls()
    }
    await page.getByRole('button', { name: '播放设置', exact: true }).waitFor()
    page.setDefaultTimeout(3000)
    assert.deepEqual(errors, [], 'the actual production player must have initialized')
    assert.equal(await page.getByRole('button', { name: '在线字幕', exact: true }).count(), 0, 'no toolbar shortcut')
    if (!fullscreen) {
      const header = page.locator('[data-playback-session] > header')
      const back = header.getByRole('button', { name: '返回', exact: true })
      assert.equal(await header.getByRole('button').count(), 1)
      assert.equal(await header.evaluate(el => getComputedStyle(el, '::after').content), 'none')
      assert.ok(await back.evaluate(button => {
        const icon = button.getBoundingClientRect()
        const heading = button.nextElementSibling.getBoundingClientRect()
        return icon.right < heading.left && Math.abs(icon.y + icon.height / 2 - heading.y - heading.height / 2) < 1
      }), 'Back sits to the left and is centered on the two-line heading')
    }
    await openPlaybackSettings(page)
    if (viewport.width === 1000) {
      const player = page.locator('[data-playback-session]')
      const trigger = page.getByRole('button', { name: '音轨', exact: true })
      const initial = await page.locator('html').getAttribute('data-theme')
      const palette = el => {
        const css = getComputedStyle(el)
        return [css.colorScheme, css.backgroundImage, css.backgroundColor, css.color]
      }
      let day
      for (const theme of ['glass-day', 'glass-night']) {
        await page.evaluate(async theme => {
          document.documentElement.dataset.theme = theme
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }, theme)
        await trigger.click()
        const menu = page.getByRole('listbox')
        assert.equal(await menu.getAttribute('data-control-surface'), 'playback')
        assert.equal(await menu.evaluate(el => el.closest('[data-playback-session]') === null), true)
        const colors = [await player.evaluate(palette), await menu.evaluate(palette)]
        for (const [scheme, image] of colors) assert.deepEqual([scheme, image], ['dark', 'none'])
        if (day) assert.deepEqual(colors, day, 'the viewing surface and its menu stay neutral in either shell tone')
        day = colors
        await page.keyboard.press('Escape')
        assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
        const subtitle = page.getByRole('switch', { name: 'AI 字幕', exact: true })
        const decoration = await subtitle.evaluate(input => {
          const card = getComputedStyle(input.closest('[data-show-progress="false"]'))
          return [card.backgroundColor, card.borderColor, getComputedStyle(input.nextElementSibling).boxShadow]
        })
        assert.deepEqual(decoration, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'none'],
          `${theme} AI subtitle switch has no outer capsule or track shadow without progress`)
      }
      await page.evaluate(theme => {
        if (theme == null) delete document.documentElement.dataset.theme
        else document.documentElement.dataset.theme = theme
      }, initial)
    }
    const audioLabels = await playbackSettingLabels(page, '音轨')
    assert.match(audioLabels.find(label => label.startsWith('Main')), /eng.*2 声道/)
    assert.match(audioLabels.find(label => label.startsWith('Dub')), /jpn.*6 声道/)
    await selectPlaybackSetting(page, '音轨', /^Dub/)
    await selectPlaybackSetting(page, '音轨', '关闭音轨')
    await selectPlaybackSetting(page, '音轨', /^Main/)
    await selectPlaybackSetting(page, '倍速', '1.5×')
    await selectPlaybackSetting(page, '章节', 'Ending')
    await selectPlaybackSetting(page, '字幕', /^Plain/)
    await selectPlaybackSetting(page, '字幕字号', '40')
    const delay = page.getByRole('group', { name: '字幕延迟' })
    const resetDelay = delay.getByRole('button', { name: '重置延迟' })
    assert.equal(await resetDelay.isDisabled(), true)
    await delay.getByRole('button', { name: '延后 0.5 秒' }).click()
    await delay.getByText('0.5 秒', { exact: true }).waitFor()
    await resetDelay.click()
    await delay.getByText('0.0 秒', { exact: true }).waitFor()
    await delay.getByRole('button', { name: '提前 0.5 秒' }).click()
    await delay.getByText('-0.5 秒', { exact: true }).waitFor()
    await selectPlaybackSetting(page, '字幕', /^Bitmap/)
    assert.equal(await page.getByRole('button', { name: '字幕字号', exact: true }).isDisabled(), true)
    await selectPlaybackSetting(page, '字幕', /^Styled/)
    assert.equal(await page.getByRole('button', { name: '字幕字号', exact: true }).isDisabled(), true)
    await page.getByText('自带样式', { exact: true }).waitFor()
    await selectPlaybackSetting(page, '字幕', '关闭字幕')
    assert.equal(await delay.locator('button:enabled').count(), 0)
    await closePlaybackSettings(page)
    await closePlaybackSettings(page)
    await revealControls()
    await openPlaybackSettings(page, '信息')
    const subtitlePanel = await openPlaybackSettings(page, '字幕')
    await checkOnlineShortcut(page, subtitlePanel.getByRole('button', { name: '在线字幕', exact: true }))
    await subtitlePanel.getByRole('button', { name: '字幕管理', exact: true }).click()
    await page.getByText('暂无字幕文件', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.subtitleRequests.at(-1)), 'files', 'management still defaults to files')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: '字幕管理' }).waitFor({ state: 'hidden' })
    await subtitlePanel.getByRole('button', { name: '刷新同目录字幕', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.subtitleRequests.at(-1)), { refresh: 'settings-fixture' })
    await closePlaybackSettings(page)
    await revealControls()
    assert.equal(await page.getByRole('button', { name: '播放设置', exact: true }).getAttribute('aria-expanded'), 'false')
    assert.deepEqual(await page.evaluate(() => window.fixtureCommands), [
      { kind: 'track', type: 'audio', id: 2 }, { kind: 'track', type: 'audio', id: null }, { kind: 'track', type: 'audio', id: 1 },
      { kind: 'speed', value: 1.5 }, { kind: 'seek', seconds: 24 },
      { kind: 'track', type: 'sub', id: 4 }, { kind: 'subtitle-size', value: 40 },
      { kind: 'subtitle-delay', seconds: 0.5 }, { kind: 'subtitle-delay', seconds: 0 }, { kind: 'subtitle-delay', seconds: -0.5 },
      { kind: 'track', type: 'sub', id: 5 }, { kind: 'track', type: 'sub', id: 3 }, { kind: 'track', type: 'sub', id: null }
    ])
    await openPlaybackSettings(page)
    const commandsBeforeDismiss = await page.evaluate(() => window.fixtureCommands.length)
    await page.getByRole('button', { name: '视频画面，关闭播放设置', exact: true }).click()
    assert.equal(await page.locator('aside[aria-label="播放设置"]').count(), 0)
    await page.waitForTimeout(650)
    assert.equal(await page.evaluate(() => window.fixtureCommands.length), commandsBeforeDismiss,
      'clicking video while settings are open must not pause, resume or restart playback')
    await revealControls()
    if (fullscreen) {
      await page.getByRole('slider', { name: '播放进度', exact: true }).waitFor({ state: 'visible' })
      const session = await page.context().newCDPSession(page)
      const { nodes } = await session.send('Accessibility.getFullAXTree')
      for (const [role, name] of [['slider', '播放进度'], ['slider', '音量'], ['button', '播放'], ['button', '退出全屏'], ['button', '播放设置']]) {
        assert.ok(nodes.some(node => !node.ignored && node.role?.value === role && node.name?.value === name),
          `the actual accessibility tree must expose ${role}/${name}`)
      }
      await session.detach()
      await page.getByRole('button', { name: '视频画面，单击播放或暂停，双击全屏', exact: true }).focus()
      await page.keyboard.press('Tab')
      assert.equal(await page.getByRole('slider', { name: '播放进度', exact: true }).evaluate(element => document.activeElement === element), true,
        'Tab must enter the real shared progress control')
      await page.keyboard.press('ArrowRight')
      const progressVolume = Number(await page.getByRole('slider', { name: '音量', exact: true }).inputValue())
      await page.keyboard.press('ArrowUp')
      assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: progressVolume + 5 },
        'ArrowUp adjusts volume even when the progress slider owns focus')
      await page.getByRole('slider', { name: '音量', exact: true }).focus()
      await page.keyboard.press('ArrowRight')
      await page.getByRole('button', { name: '播放', exact: true }).focus()
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor()
      await page.getByRole('button', { name: '暂停', exact: true }).click()
      await page.getByRole('button', { name: '静音', exact: true }).click()
      await page.getByRole('button', { name: '取消静音', exact: true }).waitFor()
      await page.waitForFunction(() => window.fixtureViewports.some(value => value.presentation === 'fullscreen'
        && value.visible && value.rect.width > 0 && value.rect.height > 0))
      assert.equal(await page.evaluate(() => window.fixtureViewports.some(value => Object.hasOwn(value, 'occlusions'))), false,
        'HTML fullscreen controls keep a complete Canvas viewport without native cutouts')
      await page.getByRole('button', { name: '退出全屏', exact: true }).click()
      await page.getByRole('button', { name: '全屏', exact: true }).click()
      await page.mouse.move(viewport.width / 2, 5)
      await dockPlayback(page)
      await page.getByRole('button', { name: '恢复展开', exact: true }).click()
      await stopPlayback(page)
      await page.locator('[data-playback-session]').waitFor({ state: 'detached' })
      assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).slice(commandsBeforeDismiss), [
        { kind: 'seek', seconds: 29 }, { kind: 'volume', value: 55 }, { kind: 'seek', relative: true, seconds: 5 },
        { kind: 'pause', paused: false }, { kind: 'pause', paused: true }, { kind: 'mute', muted: true },
        { kind: 'presentation', value: 'expanded' }, { kind: 'presentation', value: 'fullscreen' },
        { kind: 'presentation', value: 'docked' }, { kind: 'presentation', value: 'expanded' },
        { kind: 'presentation', value: 'docked' }, { kind: 'stop' }
      ])
    }
    assert.deepEqual(errors, [])
    console.log(`Playback settings portal select UI: ${viewport.width}x${viewport.height}/${fullscreen ? 'fullscreen AX/keyboard/controls/Canvas' : 'expanded'} PASS (synthetic RPC, no native decoder or screen-reader claim)`)
    await page.close()
    }
  }
  const narrow = await browser.newPage({ viewport: { width: 730, height: 720 }, reducedMotion: 'reduce' })
  await narrow.goto(`http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html?aiSubtitle=installed`)
  for (const theme of ['light', 'graphite', 'glass-day', 'glass-night']) {
    await narrow.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
    for (const [tab, headings] of [
      ['播放', ['播放来源', 'VR 视角', '音轨', '播放控制']],
      ['字幕', ['AI 日中字幕', '字幕轨道']],
      ['信息', ['媒体信息', '解码与输出', '画面快捷键']]
    ]) {
      const settings = await openPlaybackSettings(narrow, tab)
      const body = settings.getByRole('tabpanel', { name: tab, exact: true })
      assert.deepEqual(await body.getByRole('heading').allTextContents(), headings)
      if (tab === '字幕') {
        const search = body.getByRole('button', { name: '在线字幕', exact: true })
        const refresh = body.getByRole('button', { name: '刷新同目录字幕' })
        assert.equal(await narrow.getByRole('button', { name: '在线字幕', exact: true }).count(), 1)
        assert.equal(await search.getAttribute('title'), '在线搜索字幕')
        await refresh.waitFor()
        for (const action of [search, body.getByRole('button', { name: '选择本机外挂字幕' })]) {
          assert.ok(await action.evaluate(button => {
            const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode()
            if (!text?.textContent.trim()) return false
            const label = document.createRange()
            label.selectNodeContents(text)
            const bounds = button.getBoundingClientRect()
            const [line, extra] = label.getClientRects()
            return line && !extra && line.left >= bounds.left && line.right <= bounds.right &&
              line.top >= bounds.top && line.bottom <= bounds.bottom
          }), 'subtitle action labels fit on one line inside their buttons')
        }
      }
      if (tab === '播放') {
        const projection = body.getByRole('button', { name: '投影方式', exact: true })
        assert.ok(await projection.isEnabled())
        assert.match(await projection.innerText(), /原始画面/)
      }
      assert.equal(await body.evaluate(el => el.scrollWidth <= el.clientWidth), true, `${theme}/${tab} fits narrow sidebar`)
      if (tab === '信息') {
        assert.equal(await body.locator('kbd').count(), 11)
        assert.equal(await body.evaluate(el => el.scrollHeight <= el.clientHeight), true, `${theme} shows all shortcut rows`)
      }
    }
  }
  await closePlaybackSettings(narrow)
  await narrow.getByRole('switch', { name: 'AI 字幕', exact: true }).click()
  await narrow.getByRole('group', { name: 'AI 字幕处理位置' }).waitFor()
  for (const width of [730, 800, 1000]) {
    await narrow.setViewportSize({ width, height: 720 })
    const transport = narrow.getByLabel('播放控制', { exact: true })
    assert.ok(await transport.evaluate(el => el.scrollWidth <= el.clientWidth), `controls fit at ${width}px`)
    const start = await transport.getByRole('button', { name: '播放', exact: true }).boundingBox()
    const end = await transport.getByRole('button', { name: '全屏', exact: true }).boundingBox()
    assert.ok(Math.abs(start.y - end.y) < 1, 'AI progress and fullscreen button stay on the same row')
  }
  await narrow.close()
  console.log('Narrow playback, subtitle and information tabs in classic and glass themes: PASS')

  for (const fullscreen of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html?aiSubtitle=1${fullscreen ? '&fullscreen=1' : ''}`)
    const assertSeek = async (key, seconds, message) => {
      const previous = await page.evaluate(() => window.fixtureCommands.length)
      await page.keyboard.press(key)
      assert.deepEqual(await page.evaluate(start => window.fixtureCommands.slice(start), previous),
        [{ kind: 'seek', relative: true, seconds }], message)
    }
    if (fullscreen) {
      await page.getByRole('dialog', { name: '内置播放器', exact: true }).waitFor()
      await page.mouse.move(640, 400)
      await page.mouse.move(640, 795)
      await page.getByRole('button', { name: '播放设置', exact: true }).waitFor({ state: 'visible' })
    }
    await openPlaybackSettings(page)
    await page.getByRole('button', { name: '播放设置', exact: true }).click()
    assert.equal(await page.locator('aside[aria-label="播放设置"]').count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      '视频画面，单击播放或暂停，双击全屏',
      'closing settings from its toolbar button restores focus to the video control')
    await openPlaybackSettings(page)
    await page.getByRole('tab', { name: '字幕', exact: true }).click()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('aside[aria-label="播放设置"]').count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      '视频画面，单击播放或暂停，双击全屏',
      'closing settings from a tab restores focus to the video control without clicking it')
    await page.keyboard.press('ArrowRight')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'seek', relative: true, seconds: 5 })
    await page.evaluate(() => document.activeElement?.blur())
    await page.keyboard.press('ArrowLeft')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'seek', relative: true, seconds: -5 },
      'player shortcuts still work when browser focus has fallen back to the page')
    if (fullscreen) {
      await page.mouse.move(640, 400)
      await page.waitForFunction(() => document.querySelector('[data-playback-session]')?.getAttribute('data-controls-visible') === 'false')
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('[data-playback-session]').getAttribute('data-controls-visible'), 'true',
        'a fullscreen keyboard shortcut reveals controls hidden by the inactivity timer')
    }
    if (fullscreen) await page.mouse.move(640, 795)
    const volumeSlider = page.getByRole('slider', { name: '音量', exact: true })
    await volumeSlider.click()
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      '视频画面，单击播放或暂停，双击全屏',
      'pointer volume adjustment returns focus to playback shortcuts')
    await page.keyboard.press('ArrowRight')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'seek', relative: true, seconds: 5 })
    await volumeSlider.focus()
    const focusedVolume = Number(await volumeSlider.inputValue())
    const beforeKeyboardVolume = await page.evaluate(() => window.fixtureCommands.length)
    await page.keyboard.press('ArrowRight')
    assert.equal((await page.evaluate(() => window.fixtureCommands)).length, beforeKeyboardVolume + 1)
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'seek', relative: true, seconds: 5 },
      'ArrowRight seeks even when the volume slider owns focus')
    assert.equal(Number(await volumeSlider.inputValue()), focusedVolume,
      'seeking must not change the focused volume slider')
    await page.keyboard.press('Shift+ArrowLeft')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'seek', relative: true, seconds: -30 },
      'Shift+ArrowLeft keeps the long seek step while the volume slider owns focus')
    await page.keyboard.press('ArrowUp')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: focusedVolume + 5 },
      'ArrowUp changes volume by the player shortcut step while the slider owns focus')
    await page.keyboard.press('ArrowDown')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: focusedVolume },
      'ArrowDown restores the previous volume by the same step')
    await page.keyboard.press('Shift+ArrowUp')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: focusedVolume + 5 },
      'Shift does not disable the Up/Down volume shortcut')
    if (fullscreen) await page.mouse.move(640, 795)
    const speed = page.getByRole('button', { name: '快捷倍速', exact: true })
    await speed.focus()
    const beforeSelect = await page.evaluate(() => window.fixtureCommands.length)
    await page.keyboard.press('ArrowDown')
    await page.getByRole('listbox').waitFor({ state: 'visible' })
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.evaluate(() => window.fixtureCommands.length), beforeSelect,
      'an open speed menu does not change playback volume or position')
    await page.getByRole('option', { name: '1.5×', exact: true }).click()
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '快捷倍速')
    await assertSeek('ArrowRight', 5, 'right arrow seeks after a quick speed selection')
    await assertSeek('Shift+ArrowLeft', -30, 'shift-left seeks after a quick speed selection')

    await selectPlaybackSetting(page, '倍速', '2×')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '倍速')
    await assertSeek('ArrowLeft', -5, 'left arrow seeks after a speed selection in the settings pane')
    await closePlaybackSettings(page)

    const aiSubtitle = page.getByRole('switch', { name: 'AI 字幕', exact: true })
    const video = page.getByRole('button', { name: '视频画面，单击播放或暂停，双击全屏', exact: true })
    const videoHasFocus = () => video.evaluate(element => document.activeElement === element)
    await aiSubtitle.click()
    await page.waitForFunction(() => document.querySelector('input[aria-label="AI 字幕"]').checked)
    assert.equal(await videoHasFocus(), true, 'the toolbar switch returns focus to the video')
    await assertSeek('ArrowRight', 5, 'right arrow seeks after enabling AI subtitles')
    const volumeWithSubtitles = Number(await volumeSlider.inputValue())
    await page.keyboard.press('ArrowUp')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: volumeWithSubtitles + 5 })
    const wasPaused = await page.evaluate(async () => (await window.api.playback.snapshot()).paused)
    await page.keyboard.press('Space')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'pause', paused: !wasPaused })
    assert.equal(await aiSubtitle.isChecked(), true, 'Space controls playback without toggling subtitles')

    await aiSubtitle.click()
    await page.waitForFunction(() => !document.querySelector('input[aria-label="AI 字幕"]').checked)
    assert.equal(await videoHasFocus(), true, 'disabling subtitles also restores playback focus')
    await assertSeek('ArrowLeft', -5, 'left arrow seeks after disabling AI subtitles')
    await volumeSlider.focus()
    await page.keyboard.press('Tab')
    assert.equal(await speed.evaluate(element => document.activeElement === element), true, 'Tab skips the toolbar subtitle switch')

    const subtitleSettings = await openPlaybackSettings(page, '字幕')
    const disclosure = subtitleSettings.getByRole('button', { name: '模型与生成说明' })
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
    await disclosure.click()
    await subtitleSettings.getByText('日语识别', { exact: true }).waitFor()
    await disclosure.click()
    assert.equal(await subtitleSettings.getByText('日语识别', { exact: true }).isVisible(), false)
    await page.getByRole('switch', { name: 'AI 日中字幕', checked: false, exact: true }).focus()
    await page.keyboard.press('Space')
    await page.getByRole('switch', { name: 'AI 日中字幕', checked: true, exact: true }).waitFor()
    assert.equal(await aiSubtitle.isChecked(), true)
    assert.equal(await subtitleSettings.getByRole('progressbar').count(), 2)
    await page.keyboard.press('Space')
    await page.getByRole('switch', { name: 'AI 日中字幕', checked: false, exact: true }).waitFor()
    assert.equal(await aiSubtitle.isChecked(), false)
    assert.equal(await subtitleSettings.getByRole('progressbar').count(), 0)
    await closePlaybackSettings(page)

    if (fullscreen) await page.mouse.move(640, 795)
    const settings = page.getByRole('button', { name: '播放设置', exact: true })
    await settings.focus()
    const beforeSettings = await page.evaluate(() => window.fixtureCommands.length)
    await page.keyboard.press('Space')
    await page.locator('aside[aria-label="播放设置"]').waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => window.fixtureCommands.length), beforeSettings,
      'Space activates the focused settings button instead of pausing playback')
    await page.keyboard.press('Escape')
    await page.evaluate(() => document.activeElement?.blur())
    const volumeBeforeShortcuts = Number(await volumeSlider.inputValue())
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowDown')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).slice(-3), [
      { kind: 'volume', value: volumeBeforeShortcuts + 5 },
      { kind: 'volume', value: volumeBeforeShortcuts + 10 },
      { kind: 'volume', value: volumeBeforeShortcuts + 5 }
    ])
    await page.keyboard.press('Space')
    assert.equal((await page.evaluate(() => window.fixtureCommands)).at(-1)?.kind, 'pause')
    await page.keyboard.press('m')
    assert.equal((await page.evaluate(() => window.fixtureCommands)).at(-1)?.kind, 'mute')
    await page.keyboard.press('f')
    assert.deepEqual((await page.evaluate(() => window.fixtureCommands)).at(-1),
      { kind: 'presentation', value: fullscreen ? 'expanded' : 'fullscreen' })
    console.log(`Playback focus restoration and page-level seek: ${fullscreen ? 'fullscreen' : 'expanded'} PASS`)
    await page.close()
  }
  const savedPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await savedPage.goto(`http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html?aiSubtitle=saved`)
  const savedSwitch = savedPage.getByRole('switch', { name: 'AI 字幕', exact: true })
  await savedSwitch.click()
  await savedPage.waitForFunction(() => document.querySelector('input[aria-label="AI 字幕"]').checked)
  assert.equal(await savedPage.getByRole('group', { name: 'AI 字幕处理位置' }).count(), 0)
  await openPlaybackSettings(savedPage, '字幕')
  await savedPage.getByText('正在显示已保存的日中双语 AI 字幕', { exact: true }).waitFor()
  await savedPage.getByRole('switch', { name: 'AI 日中字幕', checked: true, exact: true }).click()
  await savedPage.getByText('可使用已保存的日中双语 AI 字幕', { exact: true }).waitFor()
  assert.equal(await savedSwitch.isChecked(), false)
  await savedPage.close()
  console.log('Saved AI subtitles without models: PASS')

  const dockedPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await dockedPage.goto(`http://127.0.0.1:${server.httpServer.address().port}/playback-settings.html`)
  await dockedPage.getByRole('button', { name: '返回', exact: true }).press('Enter')
  await dockedPage.getByRole('region', { name: '内置播放器', exact: true }).waitFor()
  assert.equal(await dockedPage.getByRole('button', { name: '在线字幕', exact: true }).count(), 0)
  await dockedPage.evaluate(() => { document.documentElement.dataset.theme = 'glass-day' })
  assert.equal(await dockedPage.locator('[data-playback-session]').getAttribute('data-control-surface'), null)
  assert.equal(await dockedPage.locator('[data-playback-session]').evaluate(el => getComputedStyle(el).colorScheme), 'light')
  await dockedPage.evaluate(() => document.activeElement?.blur())
  const dockedCommands = await dockedPage.evaluate(() => window.fixtureCommands.length)
  await dockedPage.keyboard.press('ArrowUp')
  assert.equal(await dockedPage.evaluate(() => window.fixtureCommands.length), dockedCommands,
    'docked playback does not take shortcuts from the surrounding library page')
  await dockedPage.getByRole('button', { name: '静音', exact: true }).focus()
  await dockedPage.keyboard.press('ArrowUp')
  assert.deepEqual((await dockedPage.evaluate(() => window.fixtureCommands)).at(-1), { kind: 'volume', value: 55 },
    'focused docked playback retains its own volume shortcut')
  await dockedPage.close()
  console.log('Docked playback shortcut ownership: PASS')
} finally {
  await browser?.close()
  await server?.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
