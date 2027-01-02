import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { installStableScreenshots } from './lib/stable-screenshot.mjs'
import { dockPlayback, revealFullscreenControls } from './playback-settings-ui.mjs'

/** Exercise the production queue surface against an isolated playback boundary. */
export async function checkFilmQueue(browser, url) {
  const output = process.env.JAVDEX_QUEUE_SCREENSHOTS
  if (output) fs.mkdirSync(output, { recursive: true })
  for (const [width, height, theme, fullscreen] of [[1000, 640, 'glass-day', false], [1440, 900, 'graphite', true]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    if (output) installStableScreenshots(page)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const capture = async label => {
      if (output) await page.screenshot({ path: path.join(output, width + '-' + label + '.png') })
    }
    const button = name => page.getByRole('button', { name, exact: true })
    const checkDialog = async (name, label) => {
      const dialog = page.getByRole('dialog', { name })
      await dialog.waitFor()
      await capture(label)
      assert.ok(await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const backdrop = el.parentElement
        return Math.abs(rect.x + rect.width / 2 - innerWidth / 2) < 1 &&
          Math.abs(rect.y + rect.height / 2 - innerHeight / 2) < 1 &&
          backdrop.contains(document.elementFromPoint(innerWidth - 24, innerHeight - 24))
      }), label + ' should be centered over the entire window, including controls')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
    try {
      page.setDefaultTimeout(6000)
      await page.goto(url + '?films=1' + (fullscreen ? '&fullscreen=1' : ''))
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
      const surface = page.locator('[data-playback-session]')
      await surface.waitFor()
      await revealFullscreenControls(page)
      await button('正在播放').waitFor()
      await page.keyboard.press('p')
      const queue = page.getByRole('complementary', { name: '影片播放队列' })
      const active = queue.locator('[data-film-row][aria-current]')
      await active.waitFor()
      assert.equal(await active.getAttribute('data-film-row'), '524')
      assert.ok(await active.evaluate(el => el.getBoundingClientRect().bottom < innerHeight))
      assert.ok(await queue.locator('[data-film-row]').count() < 30, 'bounded rows')
      await capture('open')
      await active.hover()
      assert.ok(await active.locator('img').evaluate(el => {
        const rect = el.getBoundingClientRect()
        return el.closest('button').contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }), 'clicking the cover still plays the film')
      assert.ok(await queue.getByText('指定版本已失效').evaluate(el => el.scrollWidth <= el.clientWidth),
        'show the whole reason when a version is unavailable')
      assert.ok(await surface.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'toolbar stays within window')
      const search = queue.getByRole('searchbox')
      const positionLabel = queue.getByText('524 / 10,000', { exact: true })
      const positionHeight = (await positionLabel.boundingBox()).height
      const locateBefore = await button('定位当前影片').boundingBox()
      await search.fill('FILM-10000')
      await button('播放 FILM-10000').waitFor()
      await capture('search')
      assert.equal((await positionLabel.boundingBox()).height, positionHeight, 'queue position stays on one line while filtering')
      assert.deepEqual(await button('定位当前影片').boundingBox(), locateBefore, 'filtering cannot move panel actions')
      assert.ok(await queue.getByText('10000', { exact: true }).evaluate(el => el.scrollWidth <= el.clientWidth),
        'a five-digit position has its own space')
      await button('清空搜索').click()
      assert.equal(await search.inputValue(), '')
      assert.ok(await search.evaluate(el => el === document.activeElement), 'clearing the filter keeps typing focus')
      await search.fill('FILM-9898')
      await button('播放 FILM-9898').waitFor()
      await search.press('Shift+N')
      assert.equal(await page.evaluate(() => window.queueCommands.some(c => c.action === 'next')), false)
      await search.fill('FILM-00000')
      await queue.getByRole('status').filter({ hasText: '没有匹配的影片' }).waitFor()
      await capture('empty')
      await button('定位当前影片').click()
      await active.waitFor()
      const trigger = button('FILM-524 更多操作')
      await trigger.press('Enter')
      const menu = page.getByRole('menu')
      // FloatingLayer positions the menu before moving keyboard focus on the next frame.
      const focused = menu.locator('[role="menuitem"]:focus')
      await focused.waitFor()
      assert.equal(await focused.innerText(), '播放')
      await capture('menu')
      assert.ok(await menu.evaluate(el => el.closest('[data-control-surface]')?.getAttribute('data-control-surface') === 'playback'),
        'the portaled queue menu retains the playback palette')
      await page.keyboard.press('End')
      assert.equal(await focused.innerText(), '移出队列')
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      await page.waitForFunction(el => document.activeElement === el, await trigger.elementHandle())
      await button('清空队列').click()
      await checkDialog('清空播放队列并停止播放？', 'clear')
      await queue.getByRole('checkbox', { name: '选择 FILM-523' }).click()
      await queue.getByRole('checkbox', { name: '选择 FILM-524' }).click({ modifiers: ['Shift'] })
      await queue.getByText('已选择 2 部').waitFor()
      await page.mouse.move(20, 80)
      const position = queue.getByText('523', { exact: true })
      await page.waitForFunction(el => getComputedStyle(el).opacity === '1', await position.elementHandle())
      await capture('selection')
      assert.notEqual(await active.evaluate(el => getComputedStyle(el).backgroundColor),
        await queue.locator('[data-film-row="523"]').evaluate(el => getComputedStyle(el).backgroundColor),
        'the playing film remains distinct in a multi-selection')
      assert.equal(await queue.getByRole('checkbox', { checked: true }).count(), 2)
      assert.ok(await queue.getByRole('group', { name: '播放队列操作' }).evaluate(el => {
        const centers = Array.from(el.children, child => {
          const rect = child.getBoundingClientRect()
          return rect.y + rect.height / 2
        })
        return Math.max(...centers) - Math.min(...centers) < 1
      }), 'selection tools stay on one line')
      assert.ok(await active.getByRole('checkbox', { checked: true }).evaluate(el =>
        el.checkVisibility({ checkOpacity: true })), 'checked films remain identifiable')
      const grip = active.locator('[title="拖动调序"]')
      const start = await grip.boundingBox()
      assert.ok(start.width >= 24 && start.height >= 24, 'provide a usable drag target')
      const bounds = await queue.boundingBox()
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
      await page.mouse.down()
      await page.mouse.move(start.x, bounds.y + bounds.height - 8, { steps: 12 })
      await queue.locator('[data-film-row="527"]').waitFor()
      await page.waitForFunction(() => !document.querySelector('[data-film-row="523"]'))
      await page.mouse.up()
      await page.waitForFunction(() => window.queueCommands.at(-1).action === 'move')
      const moved = await page.evaluate(() => window.queueCommands.at(-1))
      assert.deepEqual(moved.videoIds, [523, 524])
      assert.ok(moved.beforeId > 525)
      await button('定位当前影片').click()
      await active.waitFor()
      await page.evaluate(() => { document.documentElement.dataset.privacyMode = 'true'; document.documentElement.dataset.privacyCovers = 'true' })
      assert.match(await active.locator('img').evaluate(el => getComputedStyle(el).filter), /blur/)
      await page.keyboard.press('Escape')
      await queue.waitFor({ state: 'hidden' })
      await revealFullscreenControls(page)
      await button('播放设置').click()
      await button('正在播放').click()
      assert.equal(await button('播放设置').getAttribute('aria-expanded'), 'false')
      await queue.waitFor()
      await page.evaluate(() => window.previewNext())
      await button('取消连播').waitFor()
      const feedback = page.getByRole('group', { name: '影片连播' })
      await feedback.getByText('原版 · 1080p').waitFor()
      const previewBounds = await feedback.boundingBox()
      await page.evaluate(() => window.previewNext({}, 3))
      await feedback.getByText('3 秒后播放下一部').waitFor()
      assert.deepEqual(await feedback.boundingBox(), previewBounds, 'a countdown tick must not shift the buttons')
      await capture('countdown')
      assert.ok(await button('取消连播').evaluate(el => {
        const rect = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }), 'fullscreen controls cannot cover the countdown buttons')
      await dockPlayback(page)
      await page.getByRole('region', { name: '内置播放器' }).waitFor()
      await queue.waitFor({ state: 'hidden' })
      await button('正在播放').click()
      await queue.waitFor()
      await capture('docked')
      const card = await feedback.boundingBox()
      assert.ok(card.x >= 0 && card.x + card.width + 8 <= (await queue.boundingBox()).x,
        'docked preview and queue panel have space between them')
      assert.ok(await feedback.getByText('原版 · 1080p').evaluate(el => el.scrollWidth <= el.clientWidth),
        'the common version label fits in the docked preview')
      const dock = page.getByRole('region', { name: '内置播放器' })
      const resize = async width => {
        await page.setViewportSize({ width, height })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      }
      await resize(480)
      await capture('compact')
      const title = await dock.getByRole('link').boundingBox()
      assert.ok(title.width >= 80, 'keep the film title readable next to the queue count and playback status')
      assert.ok(await dock.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        'compact dock stays within its allotted space')
      const narrowCard = await feedback.boundingBox()
      assert.ok(narrowCard.y + narrowCard.height + 8 <= (await queue.boundingBox()).y,
        'the countdown stacks above the queue when they cannot fit side by side')
      assert.ok(await feedback.evaluate(el => el.scrollWidth <= el.clientWidth), 'countdown actions fit')
      await resize(width)
      await button('保存为清单').click()
      await page.getByText('周末', { exact: true }).waitFor()
      await checkDialog(/^保存为清单/, 'save')
      await trigger.click()
      await page.getByRole('menuitem', { name: '更换版本' }).click()
      await checkDialog(/^更换版本/, 'versions')
      await page.evaluate(() => window.previewNext({
        countdown: undefined, ended: true, failures: [{ videoId: 526, reason: '指定版本已失效，请重新选择播放版本' }]
      }))
      await feedback.getByText('已跳过 1 部影片').click()
      await feedback.getByText('播放完毕').waitFor()
      await capture('ended')
      await feedback.getByRole('button', { name: '清空队列' }).click()
      await checkDialog('清空播放队列并停止播放？', 'ended-clear')
      await button('浏览资料库').click()
      await page.keyboard.press('Shift+P')
      assert.equal(await page.evaluate(() => window.queueCommands.some(c => c.action === 'previous')), false)
      await button('正在播放').press('Shift+P')
      await page.waitForFunction(() => window.queueCommands.at(-1).action === 'previous')
      await page.keyboard.press('Escape')
      await queue.waitFor({ state: 'hidden' })
      const progress = page.getByRole('slider', { name: '播放进度' })
      const playingTrack = await progress.boundingBox()
      await button('播放 更多操作').click()
      await page.getByRole('menuitem', { name: '停止播放' }).click()
      await button('展开播放').waitFor()
      await capture('waiting')
      assert.ok(await progress.isDisabled())
      assert.deepEqual(await progress.boundingBox(), playingTrack, 'the timeline stays aligned after stopping playback')
      assert.deepEqual(errors, [])
      console.log('Film queue', width, theme, 'PASS')
    } catch (error) {
      await capture('failure')
      if (errors.length) console.error(errors)
      throw error
    } finally { await page.close() }
  }
}
