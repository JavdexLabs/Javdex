import assert from 'node:assert/strict'
import path from 'node:path'
import sharp from 'sharp'

function luminance(rgb) {
  const [r, g, b] = Array.from(rgb, value => {
    const s = value / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(foreground, background) {
  const text = luminance(foreground)
  const bg = luminance(background)
  return (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05)
}

// Sample both ends at mid-height so inset rounded outlines do not skew the fill contrast.
async function checkContrast(button, name) {
  const foreground = await button.evaluate(el => {
    const ctx = new OffscreenCanvas(1, 1).getContext('2d')
    ctx.fillStyle = getComputedStyle(el).color
    ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  const { data, info } = await sharp(await button.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const ratio = Math.min(...[9, info.width - 10].map(x => {
    const offset = (info.width * Math.floor(info.height / 2) + x) * info.channels
    return contrast(foreground, data.subarray(offset, offset + 3))
  }))
  assert.ok(ratio >= 4.5, `${name} contrast ${ratio.toFixed(2)}`)
  return Number(ratio.toFixed(2))
}

async function checkStickySurface(control, stuck) {
  const state = await control.evaluate(async el => {
    // Scroll-state queries update after layout, on the next frame.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    let bar = el
    while (bar && getComputedStyle(bar).position !== 'sticky') bar = bar.parentElement
    if (!bar) throw new Error('Expected a sticky ancestor')
    const style = getComputedStyle(bar)
    const cover = getComputedStyle(bar, '::before')
    return {
      background: style.backgroundColor, image: style.backgroundImage,
      filter: style.backdropFilter, shadow: style.boxShadow,
      covered: cover.content !== 'none' && cover.backgroundColor !== 'rgba(0, 0, 0, 0)'
    }
  })
  assert.deepEqual(state, {
    background: 'rgba(0, 0, 0, 0)', image: 'none', filter: 'none', shadow: 'none', covered: stuck
  })
}

export async function checkSettingsPage({ page, name, width, id, output }) {
  if (name === 'models-advanced' || name === 'legacyConnection') {
    const target = name === 'models-advanced' ? '/settings/models/providers' : '/settings/storage/mode'
    await page.waitForFunction(path => location.hash === `#${path}`, target)
  }
  const scroller = page.locator('[data-settings-scroll-region]')
  const nav = await page.getByRole('navigation', { name: '设置分类' }).boundingBox()
  assert.ok(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth), `${id}: settings overflow`)
  const metrics = { nav }
  const headings = await scroller.getByRole('heading', { level: 3 }).evaluateAll(elements => {
    // Composite inherited text and translucent card fills over the current palette base.
    const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    const paint = color => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
    }
    const rgb = () => [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    return elements.map(el => {
      ctx.clearRect(0, 0, 1, 1)
      paint(getComputedStyle(el).getPropertyValue('--surface-base'))
      const fills = []
      for (let node = el; node; node = node.parentElement) fills.push(getComputedStyle(node).backgroundColor)
      fills.reverse().forEach(paint)
      const background = rgb()
      paint(getComputedStyle(el).color)
      return { title: el.textContent, background, foreground: rgb() }
    })
  })
  for (const heading of headings) {
    const ratio = contrast(heading.foreground, heading.background)
    assert.ok(ratio >= 4.5, `${id}: ${heading.title} contrast ${ratio.toFixed(2)}`)
  }
  metrics.headingCount = headings.length
  const capture = suffix => page.screenshot({ path: path.join(output, `${id}-${suffix}.png`), caret: 'hide' })
  const checkPendingSave = async () => {
    const save = page.getByRole('button', { name: '保存', exact: true })
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await checkStickySurface(save, false)
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
    if (width === 1000 && name === 'player') await checkStickySurface(save, true)
    const bounds = await scroller.boundingBox()
    metrics.save = await save.boundingBox()
    assert.ok(metrics.save.y >= bounds.y && metrics.save.y + metrics.save.height <= bounds.y + bounds.height)
    assert.ok(await save.isEnabled())
    await capture('dirty')
  }
  if (name === 'settings') {
    const grid = page.locator('[data-settings-status-grid]')
    const cards = grid.getByRole('button')
    assert.equal(await cards.count(), 8)
    assert.equal(await grid.getByText('暂无插件').count(), 2)
    const defaults = page.getByRole('button', { name: '刮削未刮削项' })
    assert.equal(await defaults.count(), 2)
    for (const button of await defaults.all()) assert.ok(await button.isDisabled())
    metrics.columns = await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)
    assert.equal(metrics.columns, width === 1440 ? 4 : 2)
    metrics.cardHeight = (await cards.first().boundingBox()).height
    assert.ok(metrics.cardHeight <= 76)
  } else if (name === 'appearance') {
    metrics.ratios = {}
    for (const label of ['界面模式', '封面显示方式', '封面大小', '列表加载方式']) {
      const group = page.getByRole('group', { name: label, exact: true })
      assert.equal((await group.boundingBox()).height, 32)
      metrics.ratios[label] = await checkContrast(group.getByRole('button', { pressed: true }), label)
    }
    assert.equal(await page.getByRole('switch', { name: '防窥模式' }).count(), 0)
  } else if (name === 'privacy') {
    await page.getByRole('button', { name: /已选择 7 项，开启后生效/ }).click()
    assert.equal(await page.getByRole('switch', { name: '防窥模式', exact: true }).isChecked(), false)
    assert.equal(await page.locator('#privacy-mode-scope-list').getByRole('switch', { checked: true }).count(), 7)
    await capture('scopes')
  } else if (name === 'catalogConnection') {
    await page.getByRole('radio', { name: '远程资料库' }).click()
    const header = scroller.getByRole('heading', { name: '资料库配置' })
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await checkStickySurface(header, false)
    await capture('dirty')
    await page.getByRole('button', { name: '取消更改' }).click()
  } else if (name === 'player') {
    await page.getByRole('switch', { name: '保存续播进度' }).click()
    await checkPendingSave()
    await page.getByRole('tab', { name: '资料库连接' }).click()
    const dialog = page.getByRole('dialog', { name: '有未保存的设置' })
    await dialog.getByText(/以下设置尚未保存：播放器/).waitFor()
    await dialog.getByRole('button', { name: '继续编辑' }).click()
    await page.getByRole('button', { name: '取消更改' }).click()
    assert.ok(await page.getByRole('switch', { name: '保存续播进度' }).isChecked())
  } else if (name === 'proxy') {
    const features = page.getByRole('region', { name: '按功能设置' })
    for (const selector of await features.getByRole('button', { name: /连接方式$/ }).all()) {
      await selector.click()
      await page.getByRole('option', { name: '手动代理' }).click()
    }
    assert.equal(await features.getByRole('textbox').count(), 4)
    await checkPendingSave()
    await page.getByRole('button', { name: '取消更改' }).click()
    assert.equal(await features.getByRole('textbox').count(), 0)
  } else if (name === 'about') {
    const project = scroller.getByRole('region', { name: '项目信息' })
    const terms = scroller.getByRole('region', { name: '开源与隐私' })
    const updates = scroller.getByRole('region', { name: '版本更新' })
    const license = terms.getByRole('button', { name: /查看 GPL 许可证/ })
    const left = await project.boundingBox()
    const right = await terms.boundingBox()
    assert.ok(left.x + left.width < right.x && left.y === right.y, `${id}: expected two aligned columns`)
    assert.ok(await terms.getByText(/不提供任何保证/).isVisible())
    assert.ok(await terms.getByText(/云端模型/).isVisible())
    metrics.aboutHeight = await project.evaluate(el => el.parentElement.getBoundingClientRect().height)
    const footer = await scroller.getByText(/Copyright ©/).boundingBox()
    const viewport = await scroller.boundingBox()
    assert.ok(footer.y + footer.height <= viewport.y + viewport.height, `${id}: about footer below fold`)
    await scroller.getByRole('button', { name: 'GitHub 项目' }).click()
    await updates.getByRole('button', { name: '所有版本与下载' }).click()
    await updates.getByRole('button', { name: '检查更新' }).press('Tab')
    assert.ok(await license.evaluate(el => document.activeElement === el))
    await license.press('Enter')
    const targets = await page.evaluate(() => window.fixtureCalls
      .filter(call => call.name === 'appUpdate.openProjectPage').map(call => call.args[0]))
    assert.deepEqual(targets, ['project', 'releases', 'license'])
  } else if (name === 'librarySettings') {
    metrics.addRootRatio = await checkContrast(page.getByRole('button', { name: '添加目录' }), '添加目录')
    assert.ok(await page.getByRole('button', { name: '扫描并导入' }).isDisabled())
    const tabs = scroller.getByRole('tablist', { name: '媒体库设置页签' })
    await checkStickySurface(tabs, false)
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
    await checkStickySurface(tabs, true)
    await capture('pinned')
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await checkStickySurface(tabs, false)
  } else if (name === 'librarySettings-general') {
    await scroller.getByRole('textbox', { name: '媒体库名称' }).fill('媒体库修改预览')
    const save = scroller.getByRole('button', { name: '保存', exact: true })
    if (width === 1000) await checkStickySurface(save, true)
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
    await checkStickySurface(save, false)
    await page.getByRole('button', { name: '取消更改' }).click()
  }
  return metrics
}
