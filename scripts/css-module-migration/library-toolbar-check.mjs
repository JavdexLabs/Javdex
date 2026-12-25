import assert from 'node:assert/strict'

async function checkLibraryActions(page, trigger) {
  const menu = page.getByRole('menu', { name: '媒体库操作', exact: true })
  const settings = menu.getByRole('menuitem', { name: '媒体库设置', exact: true })
  const scan = menu.getByRole('menuitem', { name: '扫描当前媒体库', exact: true })
  const current = await page.evaluate(() => location.hash)
  const runs = () => page.evaluate(() => window.fixtureCalls.filter(call => call.name === 'scan.run').map(call => call.args))
  await trigger.click()
  assert.ok(await scan.isDisabled(), 'An empty source list cannot start a scan')
  await menu.getByText('请先添加或启用来源目录').waitFor()
  await settings.click()
  await page.waitForFunction(() => location.hash === '#/settings/library/sources?library=3')
  await page.getByRole('tab', { name: '来源与扫描' }).waitFor()
  assert.deepEqual(await runs(), [])
  await page.goBack()
  await page.waitForFunction(hash => location.hash === hash, current)
  const poster = page.locator('[data-video-card]').first()
  await poster.waitFor()
  const mounted = await poster.elementHandle()
  await page.evaluate(() => window.fixtureEnableLibraryScan())
  await trigger.press('Enter')
  await menu.locator('[role="menuitem"]:enabled').nth(1).waitFor()
  await page.waitForFunction(() => document.activeElement?.textContent === '媒体库设置')
  await page.keyboard.press('ArrowDown')
  assert.ok(await scan.evaluate(el => document.activeElement === el))
  await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'detached' })
  assert.deepEqual(await runs(), [[3]], 'Run one full scan of the active library')
  await trigger.click()
  assert.ok(await menu.getByRole('menuitem', { name: '正在扫描…' }).isDisabled())
  assert.ok(await settings.isEnabled())
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  assert.ok(await trigger.evaluate(el => el === document.activeElement))
  await page.evaluate(() => window.fixtureFinishScan())
  await page.getByText(/扫描完成，新导入 2 部/).waitFor()
  assert.equal(await page.evaluate(() => location.hash), current)
  assert.ok(await mounted.evaluate(el => el.isConnected), 'Starting the scan keeps the list mounted')
  await trigger.click()
  await scan.click()
  await page.evaluate(() => window.fixtureFinishScan('测试目录不可用'))
  await page.getByText(/扫描失败，测试目录不可用/).waitFor()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  assert.deepEqual(await runs(), [[3], [3]])
}

async function checkCoverDisplay(page, trigger) {
  const panel = page.getByRole('dialog', { name: '封面显示' })
  const ratios = panel.getByRole('group', { name: '封面比例' })
  const sizes = panel.getByRole('group', { name: '封面大小' })
  const standard = sizes.getByRole('radio', { name: '标准', exact: true })
  const poster = page.locator('[data-video-card]').first()
  const triggerWidth = (await trigger.boundingBox()).width

  await trigger.press('Enter')
  await page.waitForFunction(() => document.activeElement?.matches('input[type="radio"][value="portrait"]'))
  assert.equal(await panel.evaluate(el => getComputedStyle(el).scrollbarGutter), 'stable')
  await page.emulateMedia({ forcedColors: 'active' })
  const hasSelectionOutline = radio => radio.evaluate(input => {
    const marker = getComputedStyle(input.parentElement, '::after')
    return marker.content !== 'none' && parseFloat(marker.borderTopWidth) > 0
  })
  assert.equal(await hasSelectionOutline(standard), true)
  assert.equal(await hasSelectionOutline(sizes.getByRole('radio', { name: '大', exact: true })), false)
  await page.emulateMedia({ forcedColors: 'none' })
  const width = (await poster.boundingBox()).width
  await page.keyboard.press('ArrowRight')
  assert.ok(await ratios.getByRole('radio', { name: '横版' }).isChecked())
  await page.waitForFunction(() => {
    const thumb = document.querySelector('[data-video-card] [data-mode="landscape"]')?.getBoundingClientRect()
    return thumb && thumb.width > thumb.height
  })
  await page.keyboard.press('Tab')
  assert.ok(await standard.evaluate(el => el === document.activeElement))
  await page.keyboard.press('ArrowRight')
  await trigger.getByText('大封面', { exact: true }).waitFor()
  assert.ok(await ratios.getByRole('radio', { name: '横版' }).isChecked())
  assert.equal((await trigger.boundingBox()).width, triggerWidth)
  await ratios.getByRole('radio', { name: '竖版' }).check()
  await page.waitForFunction(w => {
    const thumb = document.querySelector('[data-video-card] [data-mode="portrait"]')?.getBoundingClientRect()
    return thumb && thumb.width > w && thumb.height > thumb.width
  }, width)
  await standard.check()
  await trigger.getByText('标准封面', { exact: true }).waitFor()
  await page.waitForFunction(w => document.querySelector('[data-video-card]')?.getBoundingClientRect().width === w, width)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => el === document.activeElement))
  await trigger.press('Space')
  await standard.press('Tab')
  await panel.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate(el => document.activeElement !== document.body && document.activeElement !== el))
}

export async function checkLibraryToolbar({ page, width, height, theme, id }) {
  const glass = theme.startsWith('glass-')
  const header = page.getByRole('group', { name: '媒体库工具栏', exact: true })
  const search = header.getByRole('searchbox')
  const button = name => header.getByRole('button', { name, exact: true })
  const filter = button('筛选')
  const add = button('添加影片')
  const more = button('媒体库更多操作')
  const release = button('发行')
  const cover = button('封面显示')
  for (const w of width === 1440 ? [1128, 1280, 1440] : [width]) {
    await page.setViewportSize({ width: w, height })
    const bounds = await header.evaluate(async el => {
      // Resizing can animate the classic command row's inset even with reduced motion.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const box = el.getBoundingClientRect()
      const row = el.firstElementChild.getBoundingClientRect()
      const sidebar = document.querySelector('#desktop-sidebar').getBoundingClientRect()
      return {
        left: row.left, right: row.right,
        outerGapDifference: innerWidth - box.right - sidebar.left,
        middleGapDifference: box.left - sidebar.right - sidebar.left
      }
    })
    const [field, trigger, sort, size, primary, actions, count] = await Promise.all([
      search, filter, release, cover, add, more, header.locator('[data-width="media"]')
    ].map(control => control.boundingBox()))
    const stacked = w <= 1128
    const sameRow = (a, b) => Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2
    assert.ok(Math.abs(bounds.outerGapDifference) < 1 && Math.abs(bounds.middleGapDifference) < 1, id)
    assert.ok(Math.abs(field.x - bounds.left) <= 1 && Math.abs(count.x + count.width - bounds.right) <= 1, id)
    assert.equal(sort.y >= field.y + field.height, stacked, id)
    assert.ok(sameRow(sort, size) && sameRow(sort, count), id)
    assert.ok(sameRow(primary, actions) && actions.x >= primary.x + primary.width, id)
    if (glass) {
      assert.ok(sameRow(field, trigger) && sameRow(field, primary), id)
      assert.ok(Math.abs(field.x + field.width - trigger.x) < 2, 'search and filter share a single field')
      await search.focus()
      await page.keyboard.press('Tab')
      assert.ok(await filter.evaluate(el => el === document.activeElement))
      await page.keyboard.press('Tab')
      assert.ok(await (stacked ? add : release).evaluate(el => el === document.activeElement), 'Tab follows visual row order')
    } else if (stacked) {
      assert.ok(Math.abs(field.x + field.width - bounds.right) < 1 && Math.abs(trigger.x - bounds.left) < 1,
        `${id}: wrapped search and filter align with the header at ${w}px`)
      assert.equal(await search.evaluate(el => getComputedStyle(el.nextElementSibling).borderLeftWidth), '0px')
      assert.ok(sameRow(trigger, primary), id)
    }
  }
  await checkLibraryActions(page, more)
  await checkCoverDisplay(page, cover)
  const firstCard = await page.locator('[data-video-card]').first().elementHandle()
  const count = header.locator('[data-width="media"]')
  const total = (await count.innerText()).match(/共 \d+ 部/)?.[0]
  assert.ok(total, 'the library shows its known total before refreshing')
  await page.evaluate(() => window.fixtureRefreshLibrary('error'))
  await count.getByText('刷新失败').waitFor()
  assert.ok((await count.innerText()).includes(total), 'refresh failure preserves the known total')
  assert.ok(await firstCard.evaluate(el => el.isConnected), 'refresh failure preserves the mounted grid')
  await page.evaluate(() => window.fixtureRefreshLibrary('ready'))
  await count.getByText('刷新失败').waitFor({ state: 'hidden' })
  await filter.press('Enter')
  const dialog = page.getByRole('dialog', { name: '筛选影片', exact: true })
  const cloud = dialog.getByRole('listbox', { name: '标签', exact: true })
  await cloud.getByRole('option').first().waitFor()
  await cloud.locator('[data-tag-id="1"]').click()
  await page.waitForFunction(() => window.fixtureCalls.some(({ name, args }) =>
    name === 'tags.filterOptions' && args[0].libraryId === 3))
  if (width === 1440) {
    for (const id of [200, 300, 400, 420]) {
      await cloud.evaluate(el => { el.scrollTop = el.scrollHeight })
      await cloud.locator('[data-tag-id="' + id + '"]').waitFor()
    }
    assert.ok(await cloud.getByRole('option').count() <= 300)
    await cloud.evaluate(el => { el.scrollTop = 0 })
    await cloud.locator('[data-tag-id="101"]').waitFor()
  }
  await dialog.getByLabel('搜索标签').fill('标签 42')
  await cloud.getByRole('option').first().waitFor()
  await page.waitForFunction(() => window.fixtureCalls.some(({ name, args }) =>
    name === 'tags.filterOptions' && args[0].search === '标签 42'))
  await dialog.getByRole('button', { name: '标签 1 ×', exact: true }).click()
  const choose = async (name, options, choice) => {
    await dialog.getByRole('button', { name, exact: true }).click()
    const menu = page.locator('[data-select-control-menu]')
    await menu.waitFor()
    assert.deepEqual(await menu.getByRole('option').allTextContents(), ['全部', ...options])
    await menu.getByRole('option', { name: choice, exact: true }).click()
  }
  await choose('类型', ['有码', '无码', '未标注'], '有码')
  await choose('版本', ['原版', '流出', '破解无码'], '破解无码')
  await page.waitForFunction(() => window.fixtureCalls.some(({ name, args }) =>
    name === 'videos.list' && args[1]?.censorship === 'censored' && args[1]?.edition === 'decensored'))
  await dialog.getByRole('button', { name: '查看结果' }).click()
  await button('类型 有码').click()
  await button('类型 有码').waitFor({ state: 'hidden' })
  await button('版本 破解无码').waitFor()
  await button('清除全部').click()
  await button('版本 破解无码').waitFor({ state: 'hidden' })
  await filter.press('Enter')
  if (!glass) {
    const status = dialog.getByRole('button', { name: /刮削状态/ })
    assert.match(await status.evaluate(el => getComputedStyle(el).backgroundImage),
      /linear-gradient\(45deg.*linear-gradient\(135deg/, `${id}: filter select arrow`)
    await status.click()
    await page.getByRole('option', { name: '未刮削', exact: true }).click()
    const chip = page.locator('[aria-label="媒体库工具栏"]').getByText('未刮削', { exact: true })
    await chip.waitFor()
    await dialog.getByRole('button', { name: '重置' }).click()
    await chip.waitFor({ state: 'hidden' })
    const checkbox = dialog.getByRole('checkbox', { name: '本地文件' })
    assert.equal(await checkbox.evaluate(el => getComputedStyle(el).colorScheme), theme === 'light' ? 'light' : 'dark')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    return
  }
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  const box = await dialog.boundingBox()
  assert.ok(Math.abs(box.x * 2 + box.width - width) < 2, 'filter is centered in the window')
  assert.ok(box.y + box.height <= height, 'filter actions stay on screen')
  const done = dialog.getByRole('button', { name: '查看结果' })
  await dialog.getByPlaceholder('输入系列前缀').fill('FIX')
  await page.getByText('系列 FIX', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '重置' }).click()
  await page.getByText('系列 FIX', { exact: true }).waitFor({ state: 'hidden' })
  await done.focus()
  await page.keyboard.press('Escape')
  assert.ok(await filter.evaluate(el => el === document.activeElement))
  await button('添加').click()
  await header.getByRole('button', { name: '添加', exact: true, pressed: true }).waitFor()
  await release.click()
  await header.getByRole('button', { name: '发行', exact: true, pressed: true }).waitFor()
  const moreSort = button('排序更多选项')
  await moreSort.press('Enter')
  await page.getByRole('listbox').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await moreSort.evaluate(el => el === document.activeElement))
  await moreSort.click()
  await page.getByRole('option', { name: '自定义评分', exact: true }).click()
  await button('自定义评分降序').click()
  await button('自定义评分升序').click()
  await release.click()
  await header.getByRole('button', { name: '发行', exact: true, pressed: true }).waitFor()
  const poster = page.locator('[data-video-card]').first()
  const before = (await poster.boundingBox()).y
  await poster.hover()
  await poster.getByRole('button', { name: '选择 FIX-001' }).click()
  await page.getByRole('toolbar', { name: '多选操作' }).waitFor()
  assert.ok(Math.abs((await poster.boundingBox()).y - before) < 1, 'selection preserves grid position')
  await button('取消选择').click()
  await page.getByRole('toolbar', { name: '多选操作' }).waitFor({ state: 'hidden' })
  await add.click()
  const importDialog = page.getByRole('dialog', { name: '添加影片', exact: true })
  await importDialog.waitFor()
  await page.keyboard.press('Escape')
  await importDialog.waitFor({ state: 'hidden' })
}
