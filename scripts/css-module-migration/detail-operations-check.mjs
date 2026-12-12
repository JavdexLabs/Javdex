import assert from 'node:assert/strict'
import path from 'node:path'

export async function checkDetailOperations({ page, name, width, theme, output }) {
  const last = name !== 'videoDetailOperations'
  const strm = name === 'videoDetailLastStrm'
  const toolbar = page.getByRole('toolbar', { name: '影片操作', exact: true })
  const snapshot = async suffix => {
    await page.waitForTimeout(200)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await page.screenshot({ path: path.join(output, `${name}-${width}-${theme}-${suffix}.png`), caret: 'hide' })
  }
  const toolbarMenu = async label => {
    await toolbar.getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
  }
  const resourceMenu = async (index, label) => {
    await page.locator('[data-resource-row]').nth(index).getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
  }
  const rejectCommand = async () => {
    await page.waitForFunction(() => typeof window.rejectDetailCommand === 'function')
    await page.evaluate(() => window.rejectDetailCommand(new Error('操作失败：测试长路径 /fixture/影片资源/暂时不可用，请重试。')))
    const error = page.getByText('操作失败：测试长路径 /fixture/影片资源/暂时不可用，请重试。', { exact: true })
    await error.waitFor({ state: 'attached' })
    if (!(await error.isVisible())) {
      await page.getByText('操作未完成，可重试或查看错误详情', { exact: true }).click()
    }
    await error.waitFor()
  }
  await page.getByRole('heading', { name: /影片详情操作验收/ }).waitFor()
  const meta = await page.locator('[data-primary-meta]').boundingBox()
  const actions = await toolbar.boundingBox()
  assert.ok(meta && actions && actions.y >= meta.y + meta.height, 'Video actions must follow the primary metadata')
  assert.ok(Math.abs(actions.x - meta.x) < 1, 'Video actions must align with the metadata column')
  const buttons = await toolbar.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().y))
  assert.equal(new Set(buttons).size, 1, 'Keep the More button on the same row as Play')
  assert.equal(await page.locator('[data-resource-row]').count(), last ? 1 : 3)
  const source = page.getByRole('group', { name: '播放来源', exact: true })
  const filename = source.getByTitle(strm ? '测试资源 11' : /制作特辑\.mp4$/)
  const file = await filename.boundingBox()
  const kind = await source.getByText(strm ? '视频直链' : '本地文件', { exact: true }).boundingBox()
  assert.ok(file && kind && file.y >= actions.y + actions.height && file.x + file.width <= kind.x,
    'The playback source shows the name followed by its kind beneath the toolbar')
  if (!strm) {
    assert.ok(await filename.evaluate(el => {
      const tail = document.createRange()
      tail.selectNodeContents(el.lastChild)
      return tail.toString().endsWith('.mp4') && tail.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1
    }), 'The filename extension stays visible')
  }
  const switchSource = source.getByRole('button', { name: '切换资源（3）', exact: true })
  assert.equal(await source.getByRole('button').count(), last ? 0 : 1)
  await snapshot('page')
  if (!last) {
    await switchSource.press('Enter')
    const resources = page.getByRole('region', { name: '影片资源', exact: true })
    assert.ok(await resources.evaluate(node => node === document.activeElement), 'Resource switching focuses the list')
  }
  if (last) {
    if (!strm) {
      const playButtons = [
        toolbar.getByRole('button', { name: '播放', exact: true }),
        page.getByRole('button', { name: '播放此文件', exact: true })
      ]
      for (const play of playButtons) {
        await play.click()
        const missing = page.getByRole('dialog', { name: '找不到视频文件，无法播放', exact: true })
        await missing.getByText(/网络共享也可能暂时离线/).waitFor()
        await missing.getByText(/ABC-123-完整影片资源\.mp4$/).waitFor()
        await missing.getByText(/删除该路径下仍存在的视频文件/).waitFor()
        if (play === playButtons[0]) await snapshot('play-missing')
        await missing.getByRole('button', { name: '取消', exact: true }).click()
      }
      await resourceMenu(0, '内置播放')
      const missing = page.getByRole('dialog', { name: '找不到视频文件，无法播放', exact: true })
      await missing.getByText(/ABC-123-完整影片资源\.mp4$/).waitFor()
      await missing.getByRole('button', { name: '取消', exact: true }).click()
    }
    await resourceMenu(0, '在文件夹中显示')
    const missing = page.getByRole('dialog', { name: '找不到文件，无法定位', exact: true })
    await missing.getByText(strm ? /ABC-123-完整影片资源\.strm$/ : /ABC-123-完整影片资源\.mp4$/).waitFor()
    await missing.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal(await page.evaluate(() => window.lastDetailCommand), undefined)
  }
  if (!last) {
    await toolbarMenu('修正番号')
    let dialog = page.getByRole('dialog', { name: /^修正导入\s*ABC-123$/ })
    const code = dialog.getByRole('textbox', { name: '番号', exact: true })
    await code.fill('')
    const beforeError = await dialog.boundingBox()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.getByRole('alert').filter({ hasText: '番号不能为空' }).waitFor()
    assert.deepEqual(await dialog.boundingBox(), beforeError)
    await code.fill('NEW-456')
    assert.equal(await code.evaluate(el => el === document.activeElement), true)
    await snapshot('correct-draft')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await page.waitForFunction(() => window.lastDetailCommand?.name === 'correct')
    assert.deepEqual(await page.evaluate(() => window.lastDetailCommand.input), [1, 'NEW-456', false])
    await snapshot('correct-busy')
    await rejectCommand()
    await snapshot('correct-error')
    assert.equal(await code.inputValue(), 'NEW-456')
    assert.equal(await code.getAttribute('aria-invalid'), 'true')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })

    await toolbarMenu('合并同番号影片')
    dialog = page.getByRole('dialog', { name: /^合并同番号影片/ })
    const merge = dialog.getByRole('button', { name: '合并', exact: true })
    assert.equal(await merge.isDisabled(), true)
    await snapshot('merge-empty')
    await dialog.locator('button[aria-haspopup="listbox"]').click()
    await page.getByRole('option', { name: /ID 2/ }).click()
    await dialog.getByRole('radio', { name: '保留当前影片 ID 1', exact: true }).check()
    assert.equal(await merge.isDisabled(), false)
    const flow = dialog.getByRole('region', { name: '影片合并方向' })
    assert.match(await flow.locator('article').first().innerText(), /影片 #2/)
    assert.match(await flow.locator('article[data-retained]').innerText(), /影片 #1/)
    await snapshot('merge-selected')
    await merge.click()
    await page.waitForFunction(() => window.lastDetailCommand?.name === 'merge')
    assert.deepEqual(await page.evaluate(() => window.lastDetailCommand.input), { retainedVideoId: 1, sourceVideoId: 2 })
    await snapshot('merge-busy')
    await rejectCommand()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '关闭', exact: true }).click()

    await resourceMenu(0, '编辑标签')
    dialog = page.getByRole('dialog', { name: /^编辑本地资源/ })
    const label = dialog.getByRole('textbox')
    await label.fill('新的本地资源标签')
    await snapshot('label-draft')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await page.waitForFunction(() => window.lastDetailCommand?.name === 'label')
    assert.deepEqual(await page.evaluate(() => window.lastDetailCommand.input), [3, 1, 11, '新的本地资源标签'])
    await snapshot('label-busy')
    await rejectCommand()
    assert.equal(await label.inputValue(), '新的本地资源标签')
    await snapshot('label-error')
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await page.evaluate(() => window.resolveDetailCommand(true))
    await dialog.waitFor({ state: 'hidden' })

    await resourceMenu(1, '拆分为独立影片')
    dialog = page.getByRole('dialog', { name: '拆分影片资源', exact: true })
    await snapshot('split')
    await dialog.getByRole('button', { name: '拆分', exact: true }).click()
    await page.waitForFunction(() => window.lastDetailCommand?.name === 'split')
    assert.deepEqual(await page.evaluate(() => window.lastDetailCommand.input), [3, 1, 12])
    await snapshot('split-busy')
    await rejectCommand()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '关闭', exact: true }).click()
  }
  await resourceMenu(last ? 0 : 2, last ? strm ? '删除 STRM 源文件' : '删除本地文件' : '移除链接资源')
  const dialog = page.getByRole('dialog', { name: last ? strm ? '删除 STRM 源文件' : '删除本地文件' : '移除链接资源', exact: true })
  const removeAction = last ? strm ? '删除源文件' : '删除文件' : '移除资源'
  assert.equal(await dialog.getByText(/网络共享也可能暂时离线/).count(), 0)
  if (last) {
    await dialog.getByText(/确认后也会删除待确认的刮削候选和暂存图片/).waitFor()
    assert.equal(await dialog.getByRole('button', { name: '查看删除范围', exact: true }).isEnabled(), true)
  }
  await snapshot('remove')
  await dialog.getByRole('button', { name: removeAction, exact: true }).click()
  await page.waitForFunction(() => window.lastDetailCommand?.name === 'remove')
  const input = await page.evaluate(() => window.lastDetailCommand.input)
  assert.deepEqual(input.slice(0, 3), [3, 1, last ? 11 : 13])
  assert.equal(input[3], last ? 'retain-video' : undefined)
  await snapshot('remove-busy')
  await rejectCommand()
  await snapshot('remove-error')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })

  // Leave room to scroll the same resource to either edge of the detail pane.
  const row = page.locator('[data-resource-row]').last()
  const more = row.getByRole('button', { name: '更多', exact: true })
  await more.focus()
  await row.evaluate(el => {
    el.style.transitionProperty = 'none'
    el.style.marginBlock = '100vh'
    el.scrollIntoView({ block: 'end' })
  })
  const trigger = await more.boundingBox()
  await page.keyboard.press('Enter')
  const menu = row.getByRole('menu')
  await menu.waitFor()
  assert.equal((await more.boundingBox()).y, trigger.y, 'Focusing the menu keeps the resource in place')
  const popup = await menu.boundingBox()
  assert.ok(popup.y >= 0 && popup.y + popup.height <= trigger.y,
    `Resource menu should open above a low trigger: ${JSON.stringify({ popup, trigger })}`)
  assert.ok(await menu.evaluate(el => el.scrollHeight === el.clientHeight), 'The full menu fits above the trigger')
  await row.evaluate(el => el.scrollIntoView({ block: 'start' }))
  await row.locator('[role="menu"][data-placement="bottom"]').waitFor()
  const moved = await more.boundingBox()
  const below = await menu.boundingBox()
  assert.ok(below.y >= moved.y + moved.height && below.y + below.height <= page.viewportSize().height)

  // Neither side fits. The last command stays reachable inside the menu.
  await page.setViewportSize({ width, height: 380 })
  await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-resource-row] [role="menu"]')
    return panel && panel.scrollHeight > panel.clientHeight
  })
  await page.keyboard.press('End')
  assert.ok(await menu.getByRole('menuitem').last().evaluate(el => {
    const item = el.getBoundingClientRect()
    const panel = el.closest('[role="menu"]').getBoundingClientRect()
    return document.activeElement === el && item.top >= panel.top && item.bottom <= panel.bottom &&
      panel.top >= 0 && panel.bottom <= innerHeight
  }))
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  assert.ok(await more.evaluate(el => document.activeElement === el))
}
