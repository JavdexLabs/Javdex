// Use the built desktop renderer. A normal browser ignores Electron's drag rectangles.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-window-chrome-'))
const env = { ...process.env, JAVDEX_TEST_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
  theme: 'warm', appearanceMode: 'glass', glassTone: 'day'
}))

let application
try {
  application = await electron.launch({ args: ['.'], env })
  const page = await application.firstWindow()
  const win = await application.browserWindow(page)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(10_000)
  const bar = page.locator('header[aria-label="窗口工具栏"]')
  const button = name => bar.getByRole('button', { name, exact: true })
  const sidebar = page.locator('#desktop-sidebar')
  const drag = () => bar.evaluate(el => getComputedStyle(el).getPropertyValue('app-region'))
  const checkBounds = async () => {
    const { available, buttons, toolbarItems, width, totalWidth, totalHeight } = await bar.evaluate(el => ({
      available: navigator.windowControlsOverlay.getTitlebarAreaRect().toJSON(),
      buttons: [...el.querySelectorAll('button')].map(b => b.getBoundingClientRect().toJSON()),
      toolbarItems: [...el.children, ...el.querySelectorAll('[aria-label="Javdex"]')]
        .map(item => item.getBoundingClientRect().toJSON()),
      width: el.getBoundingClientRect().width,
      totalWidth: innerWidth,
      totalHeight: innerHeight
    }))
    assert.equal(Math.round(width), totalWidth)
    assert.ok(available.width > 0)
    const center = available.top + available.height / 2
    for (const rect of [...toolbarItems, ...buttons]) {
      assert.ok(Math.abs(rect.top + rect.height / 2 - center) <= 1, 'Align with the native window controls')
    }
    // The sidebar slides in from the left on mount and when reopened.
    await sidebar.evaluate(async el => {
      await Promise.all(el.getAnimations().map(animation => animation.finished))
    })
    const rail = await sidebar.boundingBox()
    if (rail) {
      const history = await bar.getByRole('group', { name: '浏览历史' }).boundingBox()
      assert.ok(Math.abs(rail.y - history.y) <= 1, 'Align the glass sidebar and navigation top edges')
      const gapBeside = history.x - (rail.x + rail.width)
      assert.ok(Math.abs(gapBeside - rail.x) <= 1, 'Match the sidebar gap to the outer inset')
      const titleBar = await bar.boundingBox()
      const gapBelow = titleBar.y + titleBar.height - history.y - history.height
      assert.ok(Math.abs(gapBelow - Math.max(8, history.y)) <= 1, 'Keep a compact gap below the native title bar controls')
      const bottom = totalHeight - rail.y - rail.height
      assert.ok(Math.abs(rail.x - rail.y) <= 1 && Math.abs(bottom - rail.y) <= 1, 'Equal glass sidebar insets')
    }
    for (const rect of buttons) {
      assert.ok(rect.left >= available.left && rect.right <= available.right, 'Avoid the native window controls')
    }
    assert.equal(await drag(), 'drag')
    assert.equal(await bar.locator('[aria-controls="desktop-sidebar"]').evaluate(el =>
      getComputedStyle(el).getPropertyValue('app-region')), 'no-drag')
  }

  await button('切换到夜晚配色').waitFor()
  await win.evaluate(w => w.setContentSize(1000, 640))
  // At fractional display scales Electron rounds through physical pixels.
  await page.waitForFunction(() => Math.abs(innerWidth - 1000) <= 1)
  await checkBounds()
  await sidebar.getByRole('link', { name: '演员', exact: true }).click()
  await page.waitForURL(/#\/actresses/)
  await button('隐藏侧栏').click()
  await sidebar.waitFor({ state: 'hidden' })
  await checkBounds()
  await button('后退').click()
  await page.waitForFunction(() => !location.hash || location.hash === '#/')
  await button('前进').click()
  await page.waitForURL(/#\/actresses/)
  await button('切换到夜晚配色').click()
  await page.waitForFunction(async () => (await window.api.settings.get()).glassTone === 'night')
  await page.reload()
  await button('切换到白天配色').waitFor()
  await button('显示侧栏').click()
  await sidebar.getByRole('button', { name: '新建媒体库' }).click()
  const modal = page.getByRole('dialog', { name: '新建媒体库' })
  await modal.waitFor()
  assert.equal(await drag(), 'no-drag')
  await page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  await button('全局搜索').click()
  await page.waitForFunction(() => document.activeElement?.id === 'global-search-input')
  await page.getByRole('group', { name: '搜索结果分类' }).waitFor()
  await checkBounds()

  await sidebar.getByRole('link', { name: '默认媒体库', exact: true }).click()
  const toolbar = page.getByRole('group', { name: '媒体库工具栏' })
  for (const mode of ['glass', 'classic']) {
    if (mode === 'classic') {
      await page.evaluate(() => window.api.settings.update({ appearanceMode: 'classic' }))
      await page.reload()
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'warm')
    }
    for (const name of ['筛选', '封面显示']) {
      const trigger = toolbar.getByRole('button', { name, exact: true })
      const panel = page.getByRole('dialog', { name: name === '筛选' ? '筛选影片' : name, exact: true })
      await trigger.click()
      await panel.waitFor()
      assert.equal(await drag(), 'no-drag', `${mode}: let title bar clicks dismiss ${name}`)
      if (name === '筛选') {
        // Click the modal backdrop at the title bar coordinates.
        const title = await bar.getByText('默认媒体库', { exact: true }).boundingBox()
        await page.mouse.click(title.x + title.width / 2, title.y + title.height / 2)
      } else await bar.click()
      await panel.waitFor({ state: 'hidden' })
      assert.equal(await drag(), 'drag', `${mode}: restore window dragging after ${name} closes`)
    }
  }

  const detail = await page.evaluate(async sourcePath => {
    const [{ id: libraryId }] = await window.api.mediaLibraries.list()
    const { videoId } = await window.api.videos.importLinkResource({
      libraryId, code: 'PREVIEW-001', target: { kind: 'new' }
    })
    await window.api.videos.importSample(videoId, { source: 'file', sourcePath })
    return `#/libraries/${libraryId}/video/${videoId}`
  }, path.resolve('build/icon-256.png'))
  await page.evaluate(hash => { location.hash = hash }, detail)
  const sample = page.getByRole('button', { name: '样张 1', exact: true })
  const preview = page.getByRole('dialog', { name: '样张预览' })
  const header = preview.locator('header')
  const back = header.getByRole('button', { name: '返回', exact: true })
  for (const action of ['back', 'close']) {
    await sample.click()
    await preview.waitFor()
    assert.equal(await drag(), 'no-drag')
    assert.equal(await header.evaluate(el => getComputedStyle(el).getPropertyValue('app-region')), 'drag')
    if (action === 'back') {
      await page.keyboard.press('Tab')
      assert.equal(await back.evaluate(el => document.activeElement === el), true)
      assert.equal(await back.evaluate(el => getComputedStyle(el).getPropertyValue('app-region')), 'no-drag')
      await header.getByRole('button', { name: '放大', exact: true }).click()
      await header.getByText('115%').waitFor()
      await back.click()
    } else {
      await win.evaluate(w => w.close())
    }
    await preview.waitFor({ state: 'detached' })
    await page.waitForFunction(() => !history.state?.avImagePreview)
    assert.equal(await win.evaluate(w => w.isVisible()), true)
    assert.equal(await page.evaluate(() => location.hash), detail)
    assert.equal(await drag(), 'drag')
    assert.equal(await sample.evaluate(el => document.activeElement === el), true)
  }

  assert.deepEqual(errors, [])
  console.log('Desktop window chrome smoke passed on', process.platform)
} finally {
  await application?.close()
  fs.rmSync(profile, { recursive: true, force: true })
}
