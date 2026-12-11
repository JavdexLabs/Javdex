import assert from 'node:assert/strict'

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
    const [field, trigger, sort, size, primary, count] = await Promise.all([
      search, filter, release, cover, add, header.locator('[data-width="media"]')
    ].map(control => control.boundingBox()))
    const stacked = w <= 1128
    const sameRow = (a, b) => Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2
    assert.ok(Math.abs(bounds.outerGapDifference) < 1 && Math.abs(bounds.middleGapDifference) < 1, id)
    assert.ok(Math.abs(field.x - bounds.left) <= 1 && Math.abs(count.x + count.width - bounds.right) <= 1, id)
    assert.equal(sort.y >= field.y + field.height, stacked, id)
    assert.ok(sameRow(sort, size) && sameRow(sort, count), id)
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
  const dialog = page.getByRole('dialog', { name: '筛选', exact: true })
  if (!glass) {
    const status = dialog.getByRole('button', { name: /刮削状态/ })
    assert.match(await status.evaluate(el => getComputedStyle(el).backgroundImage),
      /linear-gradient\(45deg.*linear-gradient\(135deg/, `${id}: filter select arrow`)
    await status.click()
    await page.getByRole('option', { name: '未刮削', exact: true }).click()
    const chip = header.getByRole('status').getByText('未刮削', { exact: true })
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
  const frame = await header.boundingBox()
  assert.ok(box.x >= frame.x && box.x + box.width <= frame.x + frame.width, 'filter stays within the workspace')
  assert.ok(box.y + box.height <= height, 'filter actions stay on screen')
  const done = dialog.getByRole('button', { name: '完成' })
  await dialog.getByPlaceholder('输入系列前缀').fill('FIX')
  await header.getByText('系列 FIX', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '重置' }).click()
  await header.getByText('系列 FIX', { exact: true }).waitFor({ state: 'hidden' })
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
