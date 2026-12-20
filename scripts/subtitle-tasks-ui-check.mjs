import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'

const repo = process.cwd(), temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-subtitle-ui-'))
let server, browser
try {
  server = await createServer({ configFile: false, root: path.join(repo, 'scripts/ui-regression'), cacheDir: path.join(temporary, 'vite'),
    plugins: [react()], resolve: { alias: { '@shared': path.join(repo, 'packages/contracts/src'), react: path.join(repo, 'node_modules/react'), 'react-dom': path.join(repo, 'node_modules/react-dom') } },
    server: { host: '127.0.0.1', port: 0, watch: null, fs: { allow: [repo] } } })
  await server.listen()
  browser = await chromium.launch({ ...(process.env.JAVDEX_BROWSER_EXECUTABLE ? { executablePath: process.env.JAVDEX_BROWSER_EXECUTABLE }
    : { channel: process.env.JAVDEX_BROWSER_CHANNEL || 'chrome' }), headless: true })
  for (const [width, height, theme] of [[1440, 900, 'slate'], [1440, 900, 'light'], [1000, 640, 'light']]) {
    const viewport = { width, height }
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' }), errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/subtitle-tasks.html?theme=${theme}`)
    const resourceMenu = page.locator('[data-resource-row]').getByRole('button', { name: '更多', exact: true })
    await resourceMenu.waitFor()
    assert.equal(await page.getByRole('button', { name: '字幕管理', exact: true }).count(), 0, 'resource row keeps subtitle management inside its menu')
    await resourceMenu.click()
    await page.getByRole('menuitem', { name: '字幕管理', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '字幕管理', exact: true })
    await dialog.waitFor()
    assert.equal(await dialog.evaluate(element => {
      const box = element.getBoundingClientRect()
      // inert suppresses hit testing, but does not prevent an opaque sibling from covering the dialog.
      const inertElements = [...document.querySelectorAll('[inert]')]
      try {
        for (const item of inertElements) item.inert = false
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      } finally {
        for (const item of inertElements) item.inert = true
      }
    }), true, 'subtitle management dialog must be painted above the main content')
    const backdrop = await dialog.evaluate(element => {
      const box = element.parentElement.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height }
    })
    assert.deepEqual(backdrop, { x: 0, y: 0, ...viewport }, 'backdrop must cover the entire viewport')
    await page.getByRole('article', { name: 'ABC-123.zh.srt' }).waitFor()
    await page.getByRole('article', { name: 'ABC-123.en.srt' }).getByText('不可用', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.preparations), 0, 'file management must not prepare AI models')
    assert.equal(await page.getByRole('menu').count(), 0, 'resource menu closes without unmounting the subtitle dialog')
    const before = await dialog.boundingBox()
    await page.getByRole('button', { name: '关联字幕文件', exact: true }).click()
    await page.getByRole('article', { name: 'ABC-123.zh-Hans.ass' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.associations[0]), { libraryId: 1, videoId: 2, resourceId: 3 })
    await page.getByRole('button', { name: '关联字幕文件', exact: true }).click()
    assert.equal(await page.getByRole('article', { name: 'ABC-123.zh-Hans.ass' }).count(), 1)
    await page.evaluate(() => { window.cancelAssociation = true })
    await page.getByRole('button', { name: '关联字幕文件', exact: true }).click()
    assert.equal(await page.getByRole('article').count(), 4, 'cancelling the file picker preserves associations')
    assert.deepEqual(await dialog.boundingBox(), before, 'association changes do not resize the modal')
    const linkedSubtitle = dialog.getByRole('article', { name: 'ABC-123.ja.ass', exact: true })
    const removeSubtitle = linkedSubtitle.getByRole('button', { name: '删除字幕 ABC-123.ja.ass', exact: true })
    const deletion = page.getByRole('dialog', { name: '删除字幕文件', exact: true })
    await removeSubtitle.click()
    await deletion.getByText('D:/Subtitles/手动收集/ABC-123.ja.ass', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await deletion.waitFor({ state: 'detached' })
    assert.equal(await removeSubtitle.evaluate(element => element === document.activeElement), true)
    assert.deepEqual(await page.evaluate(() => window.subtitleDeletions), [])
    await page.evaluate(() => { window.staleSubtitleDeletion = true })
    await removeSubtitle.click()
    const confirmation = await deletion.boundingBox()
    await deletion.getByRole('button', { name: '删除文件', exact: true }).click()
    await deletion.getByText('字幕文件已变化，请刷新列表后重新确认', { exact: true }).waitFor()
    assert.deepEqual(await deletion.boundingBox(), confirmation, 'deletion errors keep the confirmation frame in place')
    await deletion.getByRole('button', { name: '取消', exact: true }).click()
    await page.evaluate(() => { window.staleSubtitleDeletion = false })
    await removeSubtitle.click()
    await deletion.getByRole('button', { name: '删除文件', exact: true }).click()
    await linkedSubtitle.waitFor({ state: 'detached' })
    await dialog.getByText('字幕文件已删除。', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.subtitleDeletions), [{ target: { libraryId: 1, videoId: 2, resourceId: 3 }, revision: 'b'.repeat(64) }])
    assert.equal(await dialog.getByRole('button', { name: '刷新字幕文件', exact: true }).evaluate(element => element === document.activeElement), true)
    assert.deepEqual(await dialog.boundingBox(), before, 'file deletion preserves the parent layout')
    if (viewport.width === 1440) await page.screenshot({ path: path.join(repo, `out/subtitle-file-management-${theme}.png`) })
    if (width === 1440 && theme === 'light') {
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await resourceMenu.evaluate(element => element === document.activeElement), true)
      assert.deepEqual(errors, [])
      await page.close()
      continue
    }
    await page.getByRole('button', { name: 'AI 生成', exact: true }).click()
    const audioSelector = dialog.locator('label').filter({ hasText: '识别音轨' }).getByRole('button')
    await audioSelector.waitFor()
    await page.evaluate(() => {
      window.audioTracks = [{ index: 4, label: '音轨 5 · eng' }]
      window.existingOutputs = { bilingual: { name: 'ABC-123.zh-ja.ai.ass', revision: 'a'.repeat(64) } }
    })
    await dialog.getByRole('button', { name: '刷新字幕与音轨' }).click()
    await audioSelector.waitFor({ state: 'detached' })
    const overwrite = dialog.getByRole('checkbox', { name: /覆盖并重新生成 ABC-123.zh-ja.ai.ass/ })
    await overwrite.waitFor()
    assert.equal(await dialog.getByRole('button', { name: '生成 AI 字幕', exact: true }).isDisabled(), true)
    await overwrite.check()
    await page.getByRole('button', { name: '生成 AI 字幕', exact: true }).click()
    await page.getByText('待保存', { exact: true }).waitFor()
    await page.getByRole('button', { name: '重试保存', exact: true }).click()
    await page.getByText('已保存', { exact: true }).waitFor()
    assert.deepEqual(await dialog.boundingBox(), before, 'task progress must not resize the dialog')
    await page.getByRole('button', { name: /更多操作$/ }).click()
    await page.getByRole('menuitem', { name: '移除任务', exact: true }).click()
    await page.getByText('移除任务及中间结果，已保存的字幕文件保留。', { exact: false }).waitFor()
    await page.getByRole('button', { name: '确认移除', exact: true }).click()
    await page.getByText('暂无字幕任务', { exact: true }).waitFor()
    const commands = await page.evaluate(() => window.subtitleCommands)
    assert.deepEqual(commands.map(command => command.action), ['enqueue', 'retry-save', 'remove'])
    assert.deepEqual(commands[0].target, { libraryId: 1, videoId: 2, resourceId: 3 })
    assert.equal(commands[0].audioIndex, 4)
    assert.equal(commands[0].replaceRevision, 'a'.repeat(64))
    assert.equal(await page.evaluate(() => window.preparations), 2)
    await page.getByRole('button', { name: '字幕文件', exact: true }).click()
    await page.getByRole('article', { name: 'ABC-123.zh-Hans.ass' }).waitFor()
    await page.evaluate(() => { window.delayInspection = true })
    await dialog.getByRole('button', { name: 'AI 生成', exact: true }).click()
    await dialog.getByText('正在检查影片', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '字幕文件', exact: true }).click()
    await page.waitForFunction(() => window.pendingInspection && window.cancelledInspection === window.pendingInspection)
    await page.evaluate(() => { window.delayInspection = false; window.modelUnavailable = true })
    await page.getByRole('button', { name: 'AI 生成', exact: true }).click()
    await page.getByText('AI 模型尚未准备，请先安装模型', { exact: true }).waitFor()
    await page.getByRole('button', { name: '字幕文件', exact: true }).click()
    await page.getByRole('button', { name: '关联字幕文件', exact: true }).click()
    await page.getByRole('article', { name: 'ABC-123.zh-Hans.ass' }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await resourceMenu.evaluate(element => element === document.activeElement), true)
    await resourceMenu.click()
    await page.getByRole('menuitem', { name: '字幕管理', exact: true }).click()
    await dialog.getByRole('button', { name: 'AI 生成', exact: true }).click()
    await dialog.getByRole('link', { name: '前往本地模型', exact: true }).click()
    await page.getByRole('heading', { name: '本地模型', exact: true }).waitFor()
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
  const remotePage = await browser.newPage({ viewport: { width: 1000, height: 640 } })
  await remotePage.goto(`http://127.0.0.1:${server.httpServer.address().port}/subtitle-tasks.html?mode=remote`)
  const remoteMenu = remotePage.locator('[data-resource-row]').getByRole('button', { name: '更多', exact: true })
  await remoteMenu.focus()
  await remotePage.keyboard.press('Enter')
  await remotePage.keyboard.press('End')
  assert.equal(await remotePage.getByRole('menuitem', { name: '删除 STRM 源文件' }).evaluate(item => item === document.activeElement), true)
  await remotePage.keyboard.press('Home')
  assert.equal(await remotePage.getByRole('menuitem', { name: '字幕管理' }).evaluate(item => item === document.activeElement), true)
  await remotePage.keyboard.press('Enter')
  const remoteDialog = remotePage.getByRole('dialog', { name: '字幕管理', exact: true })
  await remoteDialog.getByRole('article', { name: 'ABC-123.zh.srt' }).waitFor()
  assert.deepEqual(await remotePage.evaluate(() => window.subtitleFileTarget), { libraryId: 1, videoId: 2, resourceId: 3 })
  assert.deepEqual(await remotePage.evaluate(() => window.subtitleTaskTarget), { libraryId: 1, videoId: 2, resourceId: 3 })
  await remoteDialog.getByText('关联时将 SRT / ASS 的副本保存到服务器上的片源同目录。', { exact: true }).waitFor()
  await remoteDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await remotePage.getByRole('button', { name: '播放设置中的字幕管理', exact: true }).click()
  await remoteDialog.getByRole('article', { name: 'ABC-123.zh.srt' }).waitFor()
  await remotePage.close()
  for (const theme of ['slate', 'light', 'glass-night', 'glass-day']) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 }, reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/subtitle-tasks.html?mode=remote&theme=${theme}`)
    await page.getByRole('button', { name: '播放设置中的字幕管理', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '字幕管理', exact: true })
    await dialog.getByRole('button', { name: '关联字幕文件', exact: true }).click()
    const results = dialog.getByRole('list', { name: '关联结果' })
    await results.waitFor()
    assert.deepEqual(await results.locator('li > span').allTextContents(), ['成功', '冲突', '失败', '待核对'])
    assert.equal(await results.evaluate(el => el.scrollWidth <= el.clientWidth), true)
    await dialog.getByText('已关联 1 / 4 个文件', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '刷新字幕文件', exact: true }).click()
    await results.waitFor({ state: 'detached' })
    await page.close()
  }
  for (const [width, height, theme] of [[1440, 900, 'light'], [1000, 640, 'glass-night'], [1000, 720, 'glass-day']]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/subtitle-tasks.html?scene=batch&theme=${theme}`)
    const dialog = page.getByRole('dialog', { name: '批量生成 AI 字幕' })
    const policy = dialog.getByRole('group', { name: '已有字幕', exact: true })
    const skip = policy.getByRole('button', { name: '跳过' }), overwrite = policy.getByRole('button', { name: '覆盖' })
    const submit = dialog.getByRole('button', { name: /加入队列/ })
    assert.equal(await skip.getAttribute('aria-pressed'), 'true')
    assert.equal(await submit.innerText(), '加入队列（1）')
    await overwrite.click()
    assert.equal(await dialog.getByText('将覆盖', { exact: true }).count(), 2)
    assert.equal(await submit.innerText(), '加入队列（3 部，覆盖 2 部）')
    await dialog.getByRole('checkbox', { name: /覆盖并重新生成 DEMO-1/ }).click()
    await dialog.getByText('已单独调整 1 部').waitFor()
    assert.equal(await submit.innerText(), '加入队列（2 部，覆盖 1 部）')
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    await dialog.getByRole('button', { name: '仅日语' }).click()
    assert.equal(await submit.innerText(), '加入队列（3）')
    await dialog.getByRole('button', { name: '日中双语' }).click()
    assert.equal(await overwrite.getAttribute('aria-pressed'), 'true')
    assert.equal(await submit.innerText(), '加入队列（3 部，覆盖 2 部）')
    await skip.click()
    assert.equal(await submit.innerText(), '加入队列（1）')
    const useOverwrite = theme !== 'glass-day'
    if (useOverwrite) {
      await overwrite.click()
      await dialog.getByRole('button', { name: 'DEMO-2 音轨' }).click()
      await page.getByRole('option', { name: '第二音轨' }).click()
    }
    await submit.click()
    await dialog.getByRole('heading', { name: (useOverwrite ? 3 : 1) + ' 部影片已加入字幕队列' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.subtitleCommands.map(({ videoId, existingPolicy, output, audioIndex }) =>
      [videoId, existingPolicy, output, audioIndex])), (useOverwrite ? [1, 2, 3] : [3]).map(id =>
      [id, useOverwrite ? 'overwrite' : 'skip', 'bilingual', id === 2 ? 2 : 1]))
    await page.close()
  }
  console.log('Subtitle management passed: wide and narrow workflows, local and remote entry points, light and dark previews, resource menu/focus, associations, AI creation/save/removal, batch skip/overwrite and stable layout (synthetic RPC).')
} finally {
  await browser?.close(); await server?.close()
  if (path.dirname(temporary) !== path.resolve(os.tmpdir())) throw new Error('Unexpected fixture directory')
  await fs.rm(temporary, { recursive: true, force: true })
}
