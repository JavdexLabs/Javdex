import assert from 'node:assert/strict'
import path from 'node:path'
import sharp from 'sharp'
import { contrast } from '../lib/color-contrast.mjs'

async function checkPhotoTint(page, mode) {
  const { data, info } = await sharp(await page.screenshot({ scale: 'css' })).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x, y) => {
    const offset = (y * info.width + x) * info.channels
    return data.subarray(offset, offset + 3)
  }
  const black = pixel(498, 280)
  const white = pixel(502, 280)
  const lightThroughPhoto = (white[0] - black[0]) / 255
  assert.ok(lightThroughPhoto >= (mode === 'glass' ? 0.30 : 0.29), `${mode}: the photo must remain visible`)
  assert.ok(Math.abs(pixel(800, 54)[0] - pixel(800, 59)[0]) < 5, `${mode}: the title bar and detail must share one tint`)
  if (mode === 'glass') assert.ok(Math.abs(pixel(3, 280)[0] - black[0]) < 12, 'the glass rail margin shares the window tint')

  const ink = await page.getByText('发行日期', { exact: true }).evaluate(label => {
    const ctx = new OffscreenCanvas(1, 1).getContext('2d')
    ctx.fillStyle = getComputedStyle(label).color
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  const ratio = Math.min(contrast(ink, black), contrast(ink, white))
  assert.ok(ratio >= 4.5, `${mode}: metadata over black and white photos, minimum contrast ${ratio.toFixed(2)}`)
}

async function checkDetailPhoto(page, tone) {
  await page.route('**/split-photo.svg', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="640"><path d="M0 0h500v640H0z"/><path fill="white" d="M500 0h500v640H500z"/></svg>'
  }))
  await page.evaluate(() => {
    window.fixtureShell.background.setBackground('video:1', { path: location.origin + '/split-photo.svg' })
    window.fixtureShell.setReading(true)
  })
  await page.locator('[data-background] img[src$="split-photo.svg"]').evaluate(img => img.decode())
  for (const mode of ['classic', 'glass']) {
    await page.evaluate(([mode, tone]) => window.fixtureShell.appearance(mode, tone), [mode, tone])
    await checkPhotoTint(page, mode)
    const css = await page.locator('main').evaluate(main => {
      const style = getComputedStyle(main)
      return [style.getPropertyValue('--detail-scroll-background').trim(), style.getPropertyValue('--list-detail-shell-shadow').trim()]
    })
    assert.deepEqual(css, ['transparent', 'none'])
  }

  const stars = page.getByRole('group', { name: '当前评分 3 星，共 5 星' })
  const third = stars.getByRole('button', { name: '3 星', pressed: true })
  const glyph = button => button.locator('span').evaluate(el => getComputedStyle(el, '::before').content)
  assert.match(await glyph(third), /★/)
  assert.match(await glyph(stars.getByRole('button', { name: '4 星' })), /☆/)
  await third.press('Enter')
  const empty = page.getByRole('group', { name: '尚未评分，共 5 星' })
  await empty.waitFor()
  assert.equal(await empty.getByRole('button', { pressed: true }).count(), 0)
  await empty.getByRole('button', { name: '4 星' }).press('Space')
  await page.getByRole('group', { name: '当前评分 4 星，共 5 星' }).waitFor()

  const scroller = page.locator('[data-detail-pane] [data-scroll-viewport]')
  const veil = await page.locator('[data-background] > div[aria-hidden] > :last-child').elementHandle()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await scroller.evaluate(el => { el.scrollTop = 320 })
  await page.waitForFunction(el => getComputedStyle(el, '::after').content !== 'none' &&
    parseFloat(getComputedStyle(el, '::after').opacity) > 0.6, veil)
  await scroller.evaluate(el => { el.scrollTop = 0 })
  await page.waitForFunction(el => parseFloat(getComputedStyle(el, '::after').opacity) < 0.05, veil)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await scroller.evaluate(el => { el.scrollTop = 320 })
  assert.equal(await veil.evaluate(el => getComputedStyle(el, '::after').animationName), 'none')
  await page.evaluate(() => window.fixtureShell.setReading(false))
}

export async function checkAppShell({ page, name, width, theme, output }) {
  const nav = page.locator('aside nav')
  const library = nav.getByRole('link', { name: '当前媒体库：用于检查长名称截断，2 个来源待移除', exact: true })
  const badge = nav.getByRole('button', { name: '查看 9 项需要处理的事项' })
  await library.waitFor()
  await badge.waitFor()
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme)
  await page.waitForFunction(theme => {
    const expected = theme === 'light' ? 'rgb(28, 35, 43)' : 'rgb(240, 242, 245)'
    return getComputedStyle(document.body).color === expected &&
      getComputedStyle(document.querySelector('[data-fixture-content]')).color === expected
  }, theme)
  const background = page.locator('[data-background] > div[aria-hidden]')
  const route = page.locator('[data-fixture-route]')
  const snapshot = async suffix => {
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished.catch(() => {})))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.screenshot({ path: path.join(output, `${name}-${width}-${theme}${suffix}.png`), caret: 'hide' })
  }
  const metrics = await page.locator('aside').evaluate(el => {
    const brand = document.querySelector('header [aria-label="Javdex"] > span')
    const home = el.querySelector('nav a')
    const currentLibrary = el.querySelector('[aria-label="媒体库列表"] a')
    const tasks = el.querySelector('a[href="/tasks"]')
    const css = node => getComputedStyle(node)
    return { sidebar: el.getBoundingClientRect().width, brand: brand ? css(brand).fontSize : null,
      homeGap: css(home).gap, homePadding: css(home).padding, libraryPadding: css(currentLibrary).padding,
      libraryHeight: css(currentLibrary).height, tasksPadding: css(tasks).padding,
      bottom: el.querySelector('a[href="/settings"]')?.getBoundingClientRect().bottom }
  })
  assert.equal(metrics.sidebar, width > 1120 ? 210 : 176)
  assert.equal(metrics.brand, await page.evaluate(() => navigator.platform.includes('Mac')) ? null : '17px')
  assert.ok(metrics.bottom <= page.viewportSize().height, 'sidebar maintenance stays within the viewport')
  assert.equal(metrics.libraryPadding, '0px 8px')
  assert.equal(metrics.tasksPadding, width > 1120 ? '0px 44px 0px 14px' : '0px 44px 0px 10px')
  assert.equal(await nav.getByRole('link', { name: '已归档' }).count(), 0)
  const bar = page.getByRole('group', { name: '窗口工具栏', exact: true })
  const toggle = bar.locator('[aria-controls="desktop-sidebar"]')
  const sidebar = page.locator('#desktop-sidebar')
  const content = page.locator('[data-fixture-content]')
  const shortcut = await page.evaluate(() => navigator.platform.includes('Mac') ? 'Control+Meta+s' : 'Control+Shift+s')
  assert.equal((await bar.boundingBox()).width, width)
  assert.ok((await toggle.boundingBox()).width >= 32)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await bar.getByText('影片详情', { exact: true }).count(), 1)
  const checkWindowInsets = async () => {
    const fits = await bar.evaluate(async el => {
      const buttons = [...el.querySelectorAll('button')]
      try {
        // Chrome's headless fixtures don't expose the native desktop overlay.
        for (const [start, end] of [[110, 0], [0, 144]]) {
          el.style.setProperty('--window-safe-start', start + 'px')
          el.style.setProperty('--window-safe-end', end + 'px')
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          for (const button of buttons) {
            const rect = button.getBoundingClientRect()
            if (rect.left < start || rect.right > innerWidth - end) return false
          }
        }
        return true
      } finally {
        el.style.removeProperty('--window-safe-start')
        el.style.removeProperty('--window-safe-end')
      }
    })
    assert.ok(fits, 'title bar actions avoid left and right native control areas')
  }
  if (width >= 1000) await checkWindowInsets()
  await snapshot('')
  await page.keyboard.press('Tab')
  const skipToContent = page.getByRole('button', { name: '跳到内容', exact: true })
  assert.equal(await skipToContent.evaluate(button => button === document.activeElement), true)
  await page.keyboard.press('Enter')
  assert.equal(await page.getByRole('main').evaluate(main => main === document.activeElement), true)
  assert.equal(await bar.evaluate(el => el.closest('main') === null), true)
  await content.evaluate(el => { el.scrollTop = 160 })
  await library.focus()
  await page.keyboard.press(shortcut)
  await sidebar.waitFor({ state: 'hidden' })
  assert.equal(await toggle.evaluate(el => el === document.activeElement), true)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await toggle.getAttribute('aria-label'), '显示侧栏')
  assert.equal(await page.evaluate(() => localStorage.getItem('desktop.sidebarHidden')), 'true')
  await snapshot('-hidden')
  assert.equal((await content.boundingBox()).width, width)
  assert.equal(await content.evaluate(el => el.scrollTop), 160)
  await toggle.click()
  await sidebar.waitFor()
  assert.equal(await content.evaluate(el => el.scrollTop), 160)
  assert.equal(await route.innerText(), '/libraries/3/video/1?q=ABC')
  await content.evaluate(el => { el.scrollTop = 0 })
  await library.focus()
  await library.press('Enter')
  await route.getByText('/libraries/3?q=ABC', { exact: true }).waitFor()
  assert.equal(await route.innerText(), '/libraries/3?q=ABC')
  const libraryTitle = bar.getByText('当前媒体库：用于检查长名称截断', { exact: true })
  await libraryTitle.waitFor()
  await toggle.click()
  assert.ok(await libraryTitle.isVisible())
  await toggle.click()
  await nav.getByRole('link', { name: '媒体库 2', exact: true }).click()
  await bar.getByText('媒体库 2', { exact: true }).waitFor()
  assert.equal(await libraryTitle.count(), 0)
  await page.evaluate(() => window.fixtureShell.navigate('/libraries/99'))
  await bar.getByText('已归档', { exact: true }).waitFor()
  await badge.click()
  await route.getByText('/tasks', { exact: true }).waitFor()
  assert.equal(await route.innerText(), '/tasks')
  await nav.getByRole('link', { name: '导演', exact: true }).click()
  await route.getByText('/facet/director', { exact: true }).waitFor()
  assert.equal(await route.innerText(), '/facet/director')
  await snapshot('-facet')
  await page.evaluate(() => window.fixtureShell.navigate('/libraries/3/video/1?q=ABC'))
  await route.getByText('/libraries/3/video/1?q=ABC', { exact: true }).waitFor()
  assert.equal(await bar.getByText('影片详情', { exact: true }).count(), 1)
  assert.equal(await libraryTitle.count(), 0)
  for (const [kind, dimensions] of [['landscape', [800, 400]], ['portrait', [400, 800]]]) {
    await page.route(`**/shell-${kind}.svg`, async request => request.fulfill({ contentType: 'image/svg+xml', body:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${dimensions[0]}" height="${dimensions[1]}"><rect width="100%" height="100%" fill="#4b6372"/><circle cx="200" cy="200" r="120" fill="#bc977d"/></svg>` }))
    await page.evaluate(kind => window.fixtureShell.background.setBackground('video:1', { path: `${location.origin}/shell-${kind}.svg` }), kind)
    await background.locator('img').waitFor()
    await background.locator('img').evaluate(async img => {
      if (!img.complete) await new Promise(resolve => img.addEventListener('load', resolve, { once: true }))
      if (!img.naturalWidth) throw new Error('Background fixture did not load')
    })
    if (kind === 'portrait') await page.waitForFunction(() => {
      const img = document.querySelector('[data-background] > div[aria-hidden] img')
      return img && getComputedStyle(img).objectPosition === '50% 0%'
    })
    await snapshot(`-${kind}`)
    assert.equal(await background.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
    const expectedFrameWidth = Math.min(width, (width === 1440 ? 900 : 640) / 2)
    if (kind === 'portrait') assert.ok(Math.abs((await background.locator('img').boundingBox()).width - expectedFrameWidth) < 0.1)
  }
  if (width === 1000) await checkDetailPhoto(page, theme === 'light' ? 'day' : 'night')
  await page.evaluate(() => window.fixtureShell.privacy(true))
  await background.waitFor({ state: 'detached' })
  await snapshot('-privacy')
  await page.evaluate(() => window.fixtureShell.privacy(false))
  await background.waitFor()
  await page.evaluate(() => { window.closeFixturePreview = window.fixtureShell.preview.register() })
  await background.waitFor({ state: 'detached' })
  await page.evaluate(() => window.closeFixturePreview())
  await background.waitFor()
  await page.evaluate(() => window.fixtureShell.background.clearBackground('video:1'))
  await background.waitFor({ state: 'detached' })
  await page.evaluate(() => window.fixtureShell.appearance('glass', 'day'))
  await bar.getByRole('button', { name: '切换到夜晚配色' }).click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'glass-night')
  await toggle.click()
  await snapshot('-glass-hidden')
  assert.equal((await content.boundingBox()).width, width)
  if (width >= 1000) await checkWindowInsets()
  await page.reload()
  await sidebar.waitFor({ state: 'attached' })
  await bar.waitFor()
  assert.equal(await sidebar.isVisible(), false)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.click()
  await nav.getByRole('button', { name: '新建媒体库' }).click()
  const dialog = page.getByRole('dialog', { name: '新建媒体库' })
  await dialog.waitFor()
  assert.equal(await dialog.evaluate(el => el.closest('aside') == null), true)
  await page.keyboard.press(shortcut)
  assert.equal(await sidebar.isVisible(), true)
  for (const palette of [theme, 'glass-day', 'glass-night']) {
    await page.evaluate(palette => window.fixtureShell.appearance(
      palette.startsWith('glass-') ? 'glass' : 'classic', palette === 'glass-night' ? 'night' : 'day'
    ), palette)
    await snapshot(palette === theme ? '-create' : `-create-${palette}`)
    assert.equal(await page.locator('html').getAttribute('data-theme'), palette)
    const backdrop = await dialog.evaluate(el => el.parentElement.getBoundingClientRect().toJSON())
    const groups = await dialog.locator('[data-option-count="6"]').evaluateAll(items => items.map(group => {
      const buttons = [...group.querySelectorAll('button')]
      const rows = Map.groupBy(buttons, button => button.getBoundingClientRect().top)
      return { width: group.clientWidth, overflow: group.scrollWidth > group.clientWidth,
        perRow: [...rows.values()].map(row => row.length) }
    }))
    assert.equal(groups.length, 2, 'the icon and color groups share the same layout')
    for (const group of groups) {
      assert.equal(group.overflow, false)
      assert.deepEqual(group.perRow, group.width >= 612 ? [6] : group.width >= 310 ? [3, 3] : [2, 2, 2])
    }
    assert.equal(backdrop.width, width)
    assert.equal(backdrop.height, page.viewportSize().height)
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true)
  }
  await page.evaluate(() => window.fixtureShell.appearance('classic', 'night'))
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.evaluate(() => window.fixtureShell.state('empty'))
  await nav.getByText('暂无媒体库', { exact: true }).waitFor()
  await nav.getByRole('button', { name: '查看 6 项需要处理的事项' }).waitFor()
  await snapshot('-empty')
  await page.evaluate(() => window.fixtureShell.state('error'))
  await nav.getByRole('button', { name: '读取失败，重试' }).waitFor()
  await nav.getByRole('button', { name: '待处理数量加载失败，打开任务中心' }).waitFor()
  await snapshot('-error')
  await page.evaluate(() => { void window.fixtureShell.state('loading') })
  await nav.getByText('正在读取…', { exact: true }).waitFor()
  await nav.getByRole('button', { name: '待处理数量加载中，打开任务中心' }).waitFor()
  await snapshot('-loading')
  return metrics
}
