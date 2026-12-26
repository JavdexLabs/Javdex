import assert from 'node:assert/strict'
import path from 'node:path'
import sharp from 'sharp'
import { contrast } from '../lib/color-contrast.mjs'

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

async function checkDisclosureHover(page, trigger) {
  await trigger.scrollIntoViewIfNeeded()
  const sample = async () => {
    const { data, info } = await sharp(await trigger.screenshot({ scale: 'css' }))
      .removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const pixel = (x, y) => {
      const start = (y * info.width + x) * info.channels
      return Array.from(data.subarray(start, start + 3))
    }
    const x = Math.floor(info.width * 0.6)
    const y = Math.floor(info.height / 2)
    return { size: [info.width, info.height], edge: [pixel(x, 2), pixel(x, info.height - 3), pixel(2, y)], fill: pixel(x, y) }
  }
  await page.mouse.move(0, 0)
  const idle = await sample()
  await trigger.hover()
  const hovered = await sample()
  assert.deepEqual(hovered.size, idle.size)
  assert.deepEqual(hovered.edge, idle.edge, 'Hover must leave space between the fill and the divider')
  assert.notDeepEqual(hovered.fill, idle.fill, 'The middle of the row must visibly respond to hover')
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
  } else if (name === 'settings-offline') {
    const card = scroller.getByRole('button').filter({ hasText: '查看资料库连接' })
    assert.equal(await scroller.getByText('媒体库尚未配置来源目录').count(), 0)
    assert.equal(await scroller.getByText('0 个媒体库').count(), 0)
    assert.equal(await scroller.getByRole('button', { name: '高级刮削' }).count(), 0)
    await card.click()
    await page.waitForURL(/#\/settings\/storage\/mode$/)
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '媒体库', exact: true }).click()
    await scroller.getByText('无法连接远程资料库', { exact: true }).waitFor()
    assert.equal(await scroller.getByRole('button', { name: '新建媒体库' }).count(), 0)
    const fullListReads = () => page.evaluate(() => window.fixtureCalls.filter(call =>
      call.name === 'mediaLibraries.list' && call.args[0]?.includeArchived).length)
    assert.equal(await fullListReads(), 0)
    await scroller.getByRole('button', { name: '重新连接' }).click()
    await scroller.getByRole('tab', { name: '常规' }).click()
    const libraryName = scroller.getByRole('textbox', { name: '媒体库名称' })
    const savedName = await libraryName.inputValue()
    await libraryName.fill('重连后保留的草稿')
    await page.evaluate(() => window.fixtureDisconnectCatalog())
    await scroller.getByText('无法连接远程资料库', { exact: true }).waitFor()
    assert.equal(await libraryName.count(), 0)
    await scroller.getByRole('button', { name: '重新连接' }).click()
    await libraryName.waitFor()
    assert.equal(await libraryName.inputValue(), '重连后保留的草稿')
    assert.ok(await fullListReads() >= 2)

    await page.evaluate(() => window.fixtureDisconnectCatalog('replacement-catalog'))
    await scroller.getByText('无法连接远程资料库', { exact: true }).waitFor()
    await scroller.getByRole('button', { name: '重新连接' }).click()
    await libraryName.waitFor()
    assert.equal(await libraryName.inputValue(), savedName)
  } else if (name === 'appearance') {
    metrics.ratios = {}
    for (const label of ['界面模式', '封面显示方式', '封面大小', '列表加载方式']) {
      const group = page.getByRole('group', { name: label, exact: true })
      assert.equal((await group.boundingBox()).height, 32)
      metrics.ratios[label] = await checkContrast(group.getByRole('button', { pressed: true }), label)
    }
    assert.equal(await page.getByRole('switch', { name: '防窥模式' }).count(), 0)
  } else if (name === 'models-usage') {
    const row = scroller.locator('summary').filter({ hasText: '高级参数' }).first()
    await checkDisclosureHover(page, row)
    await row.click({ position: { x: 2, y: 2 } })
    assert.ok(await row.evaluate(el => el.parentElement.open), 'The clear edge is part of the hit target')
    await row.press('Space')
    assert.equal(await row.evaluate(el => el.parentElement.open), false)
  } else if (name === 'privacy') {
    const row = page.getByRole('button', { name: /已选择 7 项，开启后生效/ })
    await checkDisclosureHover(page, row)
    await row.click()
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
    const player = scroller.getByRole('region', { name: '播放器', exact: true })
    const sources = scroller.getByRole('region', { name: '在线字幕来源' })
    const provider = sources.getByRole('switch', { name: '迅雷' })
    const original = await provider.isChecked()
    await provider.click()
    await player.getByRole('button', { name: '取消更改' }).click()
    assert.ok(await player.getByRole('switch', { name: '保存续播进度' }).isChecked())
    assert.equal(await provider.isChecked(), !original)
    assert.ok(await sources.getByRole('button', { name: '保存来源' }).isEnabled())
    await sources.getByRole('button', { name: '取消更改' }).click()
    assert.equal(await provider.isChecked(), original)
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
  } else if (name === 'librarySettings-recognition') {
    await page.waitForFunction(() => location.hash === '#/settings/library/sources?library=3')
    await scroller.getByRole('tab', { name: '来源与扫描', selected: true }).waitFor()
    await scroller.getByRole('region', { name: '版本识别' }).waitFor()
  } else if (name === 'librarySettings') {
    metrics.addRootRatio = await checkContrast(page.getByRole('button', { name: '添加目录' }), '添加目录')
    assert.ok(await page.getByRole('button', { name: '扫描并导入' }).isDisabled())
    const tabs = scroller.getByRole('tablist', { name: '媒体库设置页签' })
    assert.equal(await tabs.getByRole('tab', { name: '版本识别' }).count(), 0)
    const recognition = scroller.getByRole('region', { name: '版本识别', exact: true })
    assert.equal(await recognition.getByRole('switch').count(), 2)
    await checkStickySurface(tabs, false)
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
    await checkStickySurface(tabs, true)
    await capture('pinned')
    assert.equal(await recognition.getByRole('textbox').count(), 0)
    const original = recognition.getByRole('switch', { name: '自动判断原片是否有码', exact: true })
    const edition = recognition.getByRole('switch', { name: '自动识别文件版本', exact: true })
    assert.equal(await scroller.getByText(/所有厂商制作库共用|仅当前库/).count(), 0)
    assert.ok(await original.isChecked() && await edition.isChecked())
    assert.equal((await original.boundingBox()).x, (await edition.boundingBox()).x)
    const summary = title => recognition.locator('summary').filter({ hasText: title })
    assert.equal(await summary('高级设置').count(), 0)
    const bounds = await recognition.boundingBox()
    const bar = await tabs.boundingBox()
    const viewport = await scroller.boundingBox()
    assert.ok(bounds.y >= bar.y + bar.height && bounds.y + bounds.height <= viewport.y + viewport.height + 1,
      'The collapsed recognition panel must fit below the sticky tabs')
    for (const [title, text, suffix] of [
      ['无码番号白名单', 'ABCD-123', 'prefix'],
      ['破解无码标记', 'ABC-123-UCC.mp4', 'decensored'],
      ['流出标记', 'ABC-123-LEAKS.mp4', 'leaked']
    ]) {
      const row = summary(title)
      const details = recognition.locator('details').filter({ has: page.locator('summary', { hasText: title }) })
      await row.press('Enter')
      await details.getByText(text, { exact: false }).first().waitFor()
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(await details.getByRole('textbox').count(), 1)
      assert.ok(await scroller.evaluate(el => el.scrollWidth <= el.clientWidth), 'Expanded settings overflow')
      await page.waitForFunction(el => el.getBoundingClientRect().bottom <=
        el.closest('[data-settings-scroll-region]').getBoundingClientRect().bottom + 1, await details.elementHandle())
      const top = await tabs.boundingBox()
      assert.ok((await row.boundingBox()).y >= top.y + top.height, 'Sticky tabs must not obscure an open rule')
      await capture(suffix)
      await row.press('Space')
      await details.getByText(text, { exact: false }).first().waitFor({ state: 'hidden' })
      await row.evaluate(el => { if (el !== document.activeElement) throw new Error('Rule row lost focus') })
    }
    await summary('破解无码标记').click()
    await summary('流出标记').click()
    assert.equal(await recognition.getByRole('textbox').count(), 2)
    await scroller.getByRole('textbox', { name: '添加流出标记' }).fill('UC')
    await scroller.getByRole('textbox', { name: '添加流出标记' }).press('Enter')
    await scroller.getByRole('alert').filter({ hasText: '不能同时' }).waitFor()
    await summary('流出标记').click()
    await summary('流出标记').click()
    assert.equal(await scroller.getByRole('textbox', { name: '添加流出标记' }).inputValue(), 'UC')
    await scroller.getByRole('textbox', { name: '添加流出标记' }).fill('')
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
