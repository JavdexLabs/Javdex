import assert from 'node:assert/strict'
import path from 'node:path'

// Resolve the actual CSS colors in Chromium, including OKLCH, color-mix() and alpha.
async function checkThemeContrast(page) {
  const readings = await page.evaluate(() => {
    const css = getComputedStyle(document.documentElement)
    const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    const token = name => css.getPropertyValue('--' + name).trim()
    function luminance(layers) {
      ctx.clearRect(0, 0, 1, 1)
      for (const color of layers) {
        if (!CSS.supports('color', color)) throw Error('Invalid contrast sample ' + color)
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
      }
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, value => {
        const s = value / 255
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const pairs = []
    function check(foreground, background, minimum = 4.5, base = [token('surface-panel'), token(background)]) {
      const a = luminance(base)
      const b = luminance([...base, token(foreground)])
      pairs.push({ foreground, background, minimum, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) })
    }
    check('text-on-accent', 'accent')
    check('text-on-accent', 'accent-hover')
    check('field-placeholder', 'surface-control')
    if (!document.documentElement.dataset.theme.startsWith('glass-')) {
      check('text-warning', 'surface-panel')
      for (const star of ['rating-filled', 'rating-empty']) check(star, 'surface-control', 3)
      return pairs
    }
    for (const background of ['surface-base', 'surface-panel', 'surface-control']) {
      for (const foreground of ['text-primary', 'text-secondary', 'text-muted', 'text-accent']) check(foreground, background)
    }
    check('border-field', 'surface-control', 3)
    check('surface-progress-track', 'surface-panel', 3)
    // Use the extremes of a photo with the minimum window tint and the actual rating surface.
    const tint = `color-mix(in srgb, ${token('palette-photo-base')} ${token('palette-photo-tint')}, transparent)`
    const ratingSurface = `color-mix(in srgb, ${token('surface-control')} 44%, transparent)`
    for (const photo of ['black', 'white']) {
      for (const star of ['rating-filled', 'rating-empty']) check(star, photo, 3, [photo, tint, ratingSurface])
    }
    for (const status of ['danger', 'warning', 'success']) check('text-' + status, 'surface-' + status)
    return pairs
  })
  for (const reading of readings) assert.ok(reading.ratio >= reading.minimum, JSON.stringify(reading))
}

export async function checkAppearance({ page, name, width, theme, output }) {
  const host = page.locator('[data-appearance-host]')
  const preview = host.locator('[data-avatar-composition-preview]')
  const frame = host.locator('[data-avatar-composition-frame]')
  const batch = host.locator('[data-avatar-batch-row]')
  const image = frame.locator('img')
  const snapshot = async suffix => {
    await page.waitForTimeout(200)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.screenshot({ path: path.join(output, `${name}-${width}-${theme}${suffix}.png`), caret: 'hide' })
  }
  await host.getByRole('radiogroup', { name: '界面主题' }).waitFor()
  const accents = ['rgb(90, 143, 200)', 'rgb(169, 150, 106)', 'rgb(99, 167, 173)', 'rgb(63, 111, 181)']
  for (let index = 0; index < accents.length; index++) {
    const radio = host.getByRole('radio').nth(index)
    const swatch = radio.locator('[data-theme]')
    assert.ok((await swatch.evaluate(el => getComputedStyle(el).backgroundImage)).includes(accents[index]))
  }
  const inactiveSurfaces = await host.getByRole('radio', { checked: false }).evaluateAll(items =>
    items.map(item => getComputedStyle(item).backgroundColor))
  assert.equal(new Set(inactiveSurfaces).size, 1, 'only the swatch previews an inactive palette')
  if (name === 'appearanceError') await preview.getByText('预览不可用', { exact: true }).waitFor()
  else if (name === 'appearancePending') await preview.getByText('检测中…', { exact: true }).waitFor()
  await image.evaluate(async el => {
    if (!el.complete) await new Promise(resolve => el.addEventListener('load', resolve, { once: true }))
    if (!el.naturalWidth) throw Error('Composition sample did not load')
  })
  assert.equal(await frame.evaluate(el => getComputedStyle(el).width), '128px')
  assert.equal(await preview.getAttribute('aria-busy'), name === 'appearancePending' ? 'true' : 'false')
  await snapshot('')
  if (name !== 'appearanceReady') {
    await preview.scrollIntoViewIfNeeded()
    await snapshot('-preview')
    return
  }
  const radios = host.getByRole('radio')
  if (width === 1440 && theme === 'graphite') {
    for (const palette of ['light', 'slate', 'warm', 'graphite']) {
      await radios.filter({ has: page.locator(`[data-theme="${palette}"]`) }).click()
      await page.waitForFunction(value => document.documentElement.dataset.theme === value, palette)
      await checkThemeContrast(page)
    }
  }
  await radios.first().focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.evaluate(() => window.lastAppearanceTheme), 'warm')
  assert.equal(await radios.nth(1).getAttribute('aria-checked'), 'true')
  await page.waitForFunction(color =>
    getComputedStyle(document.querySelector('[role="radio"][aria-checked="true"]')).borderTopColor === color,
  accents[1])
  assert.equal(await radios.nth(1).evaluate(el => getComputedStyle(el).borderTopColor), accents[1])
  await snapshot('-theme')
  const glass = host.getByRole('button', { name: '液态玻璃', exact: true })
  const classic = host.getByRole('button', { name: '经典模式', exact: true })
  const palette = () => page.locator('html').getAttribute('data-theme')
  await glass.click()
  assert.equal(await palette(), 'glass-day')
  assert.equal(await glass.getAttribute('aria-pressed'), 'true')
  assert.equal(await radios.count(), 2)
  await checkThemeContrast(page)
  await snapshot('-glass-day')
  await radios.first().focus()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await palette(), 'glass-night')
  assert.equal(await radios.last().getAttribute('aria-checked'), 'true')
  assert.equal(await radios.last().evaluate(el => el === document.activeElement), true)
  await checkThemeContrast(page)
  await snapshot('-glass-night')
  await classic.click()
  assert.equal(await palette(), 'warm')
  await glass.click()
  assert.equal(await palette(), 'glass-night')
  if (width === 1440 && theme === 'graphite') {
    const session = await page.context().newCDPSession(page)
    const surfaces = () => page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      const token = name => style.getPropertyValue(name).trim()
      return {
        solidChrome: token('--surface-chrome') === token('--surface-panel'),
        filters: [token('--material-filter'), token('--dialog-filter') || 'none']
      }
    })
    const glassSurfaces = await surfaces()
    assert.equal(glassSurfaces.solidChrome, false)
    for (const filter of glassSurfaces.filters) assert.match(filter, /blur/)
    for (const [name, value] of [['prefers-reduced-transparency', 'reduce'], ['prefers-contrast', 'more']]) {
      await session.send('Emulation.setEmulatedMedia', { features: [{ name, value }] })
      assert.deepEqual(await surfaces(), { solidChrome: true, filters: ['none', 'none'] }, name)
      await checkThemeContrast(page)
    }
    await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await session.detach()
  }
  await classic.click()
  const pageSize = host.getByRole('button', { name: '每页显示数量' })
  await host.getByRole('button', { name: '滚动加载', exact: true }).click()
  assert.ok(await pageSize.isDisabled())
  await host.getByText('切换到翻页加载后可调整').waitFor()
  await host.getByRole('button', { name: '翻页加载', exact: true }).click()
  assert.ok(await pageSize.isEnabled())
  const ratio = host.getByRole('slider', { name: '智能头像构图范围' })
  await ratio.focus()
  await page.keyboard.press('ArrowRight')
  await host.getByRole('button', { name: '脸部', exact: true }).click()
  await host.getByRole('switch', { name: '保留完整头部' }).click()
  assert.equal(await host.getByRole('button', { name: '构图全部头像', exact: true }).isDisabled(), true)
  await preview.scrollIntoViewIfNeeded()
  await snapshot('-draft')
  await host.getByRole('button', { name: '保存', exact: true }).click()
  await page.waitForFunction(() => window.lastAppearancePatch.avatarFaceRatio === 0.63)
  assert.equal(await page.evaluate(() => window.lastAppearancePatch.avatarCenteringMode), 'face')
  const privacy = host.getByRole('switch', { name: '防窥模式', exact: true })
  await host.getByText('已选择 7 项，开启后生效').waitFor()
  await privacy.click()
  await host.getByText('正在保护 7 项').waitFor()
  await host.getByRole('switch', { name: '封面', exact: true }).waitFor()
  await host.getByRole('switch', { name: '封面', exact: true }).click()
  assert.equal(await page.evaluate(() => window.lastAppearancePatch.privacyModeScopes.includes('covers')), false)
  await host.getByText('正在保护 6 项').waitFor()
  const disclosure = host.getByRole('button', { name: /保护范围/ })
  const scopes = host.locator('[id="privacy-mode-scope-list"]')
  assert.equal(await scopes.getByRole('switch').count(), 7)
  assert.equal(await scopes.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const card = el.parentElement.parentElement.getBoundingClientRect()
    return bounds.height > 200 && bounds.top >= card.top && bounds.bottom <= card.bottom
  }), true, 'Expanded privacy scopes must not be clipped by their card')
  await scopes.scrollIntoViewIfNeeded()
  await snapshot('-privacy')
  await disclosure.click()
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
  assert.equal(await scopes.count(), 0)
  await snapshot('-privacy-collapsed')
  await disclosure.click()
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'true')
  await scopes.getByRole('switch', { name: '图片编辑', exact: true }).scrollIntoViewIfNeeded()
  await snapshot('-privacy-end')
  for (const scope of await scopes.getByRole('switch').all()) {
    if (await scope.isChecked()) await scope.click()
  }
  await disclosure.getByText('未选择范围，开启后默认保护全部').waitFor()
  assert.equal(await privacy.isChecked(), false)
  await privacy.click()
  await disclosure.getByText('正在保护 7 项').waitFor()
  await batch.scrollIntoViewIfNeeded()
  await host.getByRole('button', { name: '构图全部头像', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '批量智能构图', exact: true })
  await confirm.waitFor()
  await snapshot('-confirm')
  await confirm.getByRole('button', { name: '开始构图', exact: true }).click()
  await batch.getByText('正在处理 测试演员长名称', { exact: true }).waitFor()
  await batch.scrollIntoViewIfNeeded()
  await snapshot('-running')
  await batch.getByRole('button', { name: '查看日志', exact: true }).click()
  assert.equal(await page.evaluate(() => window.openedAppearanceLogs), true)
  await batch.getByRole('button', { name: '停止', exact: true }).click()
  await batch.getByRole('button', { name: '正在停止…', exact: true }).waitFor()
  assert.equal(await batch.getByRole('button', { name: '正在停止…', exact: true }).isDisabled(), true)
  await snapshot('-cancelling')
  await page.evaluate(() => window.finishAppearanceBatch())
  await batch.getByText('已停止：成功 18，失败 2，跳过 0', { exact: true }).waitFor()
  await snapshot('-done')
}
