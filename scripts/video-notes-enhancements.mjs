import fs from 'node:fs'
import path from 'node:path'
// Additional public workflows, using the isolated desktop(s) and synthetic discs of the note acceptance test.
import assert from 'node:assert/strict'
import { waitForState, waitForValue } from './playback-acceptance-support.mjs'

export async function runEnhancements(context) {
  const selected = process.argv.find(arg => arg.startsWith('--case='))?.slice(7)
  assert.ok(Object.hasOwn(cases, selected), 'unknown note workflow ' + selected)
  await cases[selected](context)
  console.log(context.mode, selected, 'passed')
}

async function waitForClipFrames(page, expected = 3) {
  await waitForValue(() => page.locator('[data-motion-thumb] img').evaluateAll(
    images => images.filter(image => image.complete && image.naturalWidth > 0).length
  ), count => count >= expected, 'clip thumbnails')
}

async function seedList({ page, catalogId, first, second, city }, name) {
  return page.evaluate(async ({ catalogId, first, second, city, name }) => {
    const entries = [[second, '站台 · 进站'], [city, '灯影'], [first, '站台 · 离站']]
    const ids = []
    for (const [target, title] of entries) {
      const ref = await window.api.notes.create(catalogId, {
        videoId: target.videoId, resourceId: target.resourceId, title, tags: ['列车', '转场'],
        startMs: 1500 + ids.length * 1000, endMs: 11250 + ids.length * 1000
      })
      ids.push(ref.id)
    }
    const list = await window.api.notes.changePlaylist(catalogId, { action: 'create', name, ids, description: '光线与运动方向' })
    return { list, ids }
  }, { catalogId, first, second, city, name })
}

async function openLists({ page, button }) {
  await page.locator('nav').getByText('清单', { exact: true }).click()
  await button('片段清单').click()
}


function waitForDrafts({ page, catalogId }, count) {
  return waitForValue(() => page.evaluate(id => window.api.notes.draftShots(id), catalogId),
    shots => shots.length === count, count + ' locally persisted frames', 6000)
}

async function openAt({ page, control, second }, at, target = second) {
  const result = await page.evaluate(t => window.api.playback.open(t), target)
  assert.ok(result.ok, result.error)
  await waitForState(page, s => s?.phase === 'playing' && s.position > 0, 'open test disc')
  await control({ kind: 'pause', paused: true })
  await seekPaused({ page, control }, at)
  await page.getByRole('dialog', { name: '内置播放器', exact: true }).focus()
}

async function seekPaused({ page, control }, at) {
  await control({ kind: 'seek', seconds: at })
  await waitForState(page, s => s?.phase === 'paused' && !s.seeking && Math.abs(s.position - at) < 0.1, 'paused at ' + at)
}

async function markRange({ page, control, field }, at, end) {
  await seekPaused({ page, control }, at)
  await page.getByRole('dialog', { name: '内置播放器', exact: true }).focus()
  await page.keyboard.press('i')
  await page.getByText(/已设起点/).waitFor()
  await seekPaused({ page, control }, end)
  await page.keyboard.press('o')
  await field('片段标题').waitFor()
}

async function openPlayingFilm({ control, page }) {
  await control({ kind: 'presentation', value: 'docked' })
  await page.getByRole('link', { name: /^查看影片详情/ }).click()
  return page.getByRole('region', { name: '笔记', exact: true })
}

async function writeReflection(context) {
  const { button, field } = context
  await openPlayingFilm(context)
  await button('写笔记').click()
  await field('笔记正文').waitFor()
}

async function insertFrame({ button, field, page }, number) {
  await button('插入图片').click()
  await page.getByRole('img', { name: '当前画面预览' }).waitFor()
  await button('插入正文').click()
  await waitForValue(() => field('笔记正文').inputValue(), value => value.includes('](#' + number + ')'), 'inline frame ' + number)
}

async function screenshotNote(context, title, times = [3, 6]) {
  const { page, catalogId, second, control, snapshot } = context
  await openAt(context, times[0])
  const { sessionId } = await snapshot()
  const ids = []
  for (const time of times) {
    await seekPaused(context, time)
    ids.push(await page.evaluate(({ sessionId, catalogId }) => window.api.playback.captureNote(
      { sessionId, catalogId, draftId: crypto.randomUUID() }).then(item => item.id), { sessionId, catalogId }))
  }
  await control({ kind: 'stop' })
  return page.evaluate(async ({ catalogId, videoId, title, ids }) => {
    const op = crypto.randomUUID()
    const screenshots = await window.api.notes.stageDraftShots(catalogId, ids, op)
    const body = ids.map(id => '![画面](attachments/' + id + '.jpg)').join('\n\n')
    const ref = await window.api.notes.create(catalogId, { videoId, title, body, screenshots }, op)
    await window.api.notes.discardDraftShots(catalogId, ids)
    return window.api.notes.get(ref.id)
  }, { catalogId, videoId: second.videoId, title, ids })
}

async function expectStill(context, target, expected) {
  const { page, snapshot, control, catalogId } = context
  await openAt(context, 5, target)
  const { sessionId } = await snapshot()
  const dimensions = await page.evaluate(async ({ sessionId, catalogId }) => {
    const id = (await window.api.playback.captureNote({ sessionId, catalogId, draftId: crypto.randomUUID() })).id
    const image = new Image()
    image.src = await window.api.notes.draftImage(catalogId, id)
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  }, { sessionId, catalogId })
  console.log('note image', dimensions)
  assert.deepEqual(dimensions, expected)
  await control({ kind: 'stop' })
}

async function openNotesSearch(page) {
  await page.getByRole('button', { name: '全局搜索', exact: true }).click()
  await page.getByRole('button', { name: '笔记结果', exact: true }).click()
}

async function openDrafts(page) {
  await page.locator('nav').getByText('任务中心', { exact: true }).click()
  const drafts = page.getByRole('link', { name: /^未完成草稿 [1-9]\d*$/ })
  await drafts.waitFor()
  await page.getByRole('link', { name: '需要处理 0', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /^查看 \d+ 项需要处理的事项$/ }).count(), 0)
  assert.equal(await page.getByRole('link', { name: '查看笔记', exact: true }).getAttribute('href'), await drafts.getAttribute('href'))
  await drafts.click()
}

async function noteMenu(page, name, row = page) {
  if (row !== page) await row.hover()
  const more = row === page ? '片段 更多操作' : / 更多操作$/
  await row.getByRole('button', { name: more, exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

const cases = {
  async globalSearch(context) {
    const { page, button, catalogId, second, shot } = context
    await seedList(context, '转场')
    await page.evaluate(async ({ catalogId, target }) => {
      const { videoId, resourceId } = target
      await window.api.notes.create(catalogId, { videoId, resourceId, startMs: 5000, body: '站台广播' })
      await window.api.notes.create(catalogId, { videoId, title: '车站', body: '空荡的站台' })
    }, { catalogId, target: second })
    await button('全局搜索').click()
    await page.waitForFunction(() => document.activeElement?.id === 'global-search-input')
    const input = page.getByRole('searchbox', { name: '跨媒体库搜索' })
    const tabs = page.getByRole('group', { name: '搜索结果分类' })
    const names = ['影片', '片段', '书签', '笔记']
    assert.deepEqual(await tabs.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
      names.map(name => name + '结果'))
    assert.equal(await button('影片结果').getAttribute('aria-pressed'), 'true')
    const allFilms = async () => {
      assert.equal(await input.inputValue(), '')
      await page.getByText('共 2 部', { exact: true }).waitFor()
      for (const code of ['PLAYBACK-1', 'PLAYBACK-3']) await page.getByText(code, { exact: true }).first().waitFor()
      await button('全部播放').waitFor()
    }
    await allFilms()
    await shot('search-all-films')
    const libraries = page.getByRole('group', { name: '按媒体库筛选' })
    await libraries.getByRole('button', { name: '默认媒体库' }).click()
    await button('播放结果').waitFor()
    await libraries.getByRole('button', { name: '全部' }).click()
    await allFilms()
    await input.fill('站台')
    await waitForValue(() => button('片段结果').innerText(), text => text.includes('2'), 'clip count')
    for (const [name, match, count, option] of [
      ['片段', '站台 · 进站', 2, '片段备注'], ['书签', '站台广播', 1, '书签备注'], ['笔记', '空荡的站台', 1, '笔记截图']
    ]) {
      await button(name + '结果').click()
      await page.getByRole('article').filter({ hasText: match }).first().waitFor()
      assert.equal(await page.getByRole('article').count(), count)
      assert.equal(await input.inputValue(), '站台')
      assert.equal(await page.getByRole('group', { name: '笔记分类' }).count(), 0)
      assert.ok((await button(name + '结果').innerText()).includes(String(count)))
      if (name === '片段') await waitForClipFrames(page, count)
      await shot('search-' + name)
      await button('筛选').click()
      const dialog = page.getByRole('dialog', { name: '筛选' + name })
      await dialog.getByLabel(option, { exact: true }).first().waitFor()
      await dialog.getByRole('button', { name: '重置' }).click()
      await dialog.getByRole('button', { name: '查看结果' }).click()
      assert.equal(await button(name + '结果').getAttribute('aria-pressed'), 'true')
    }
    await page.keyboard.press('ControlOrMeta+k')
    await page.waitForFunction(() => document.activeElement?.id === 'global-search-input' &&
      document.activeElement.selectionEnd === 2 && document.activeElement.selectionStart === 0)
    assert.equal(await button('笔记结果').getAttribute('aria-pressed'), 'true')
    await button('影片结果').click()
    await libraries.waitFor()
    assert.equal(await input.inputValue(), '站台')
    await page.getByText('没有匹配的影片', { exact: true }).waitFor()
    await input.clear()
    await allFilms()
  },
  async center(context) {
    const { page, app, catalogId, button, field, second, list, shot, control } = context
    await seedList(context, '转场')
    await page.evaluate(async ({ catalogId, target }) => {
      const { videoId, resourceId } = target
      await window.api.notes.create(catalogId, { videoId, resourceId, startMs: 10500 })
      await window.api.notes.create(catalogId, { videoId, title: '那些没有对白的路段',
        body: '最喜欢沿海公路这一段。前半段的对话一直没停，到了这里，风声慢慢盖过了车里的音乐。' })
      await window.api.notes.create(catalogId, { videoId, resourceId, startMs: 12500, body: '第一次听见汽笛声' })
    }, { catalogId, target: second })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    assert.equal(await page.getByRole('group', { name: '笔记分类' }).count(), 0)
    const win = await app.browserWindow(page)
    await win.evaluate(w => w.setSize(1440, 900))
    await page.evaluate(() => { document.documentElement.dataset.theme = 'graphite' })
    await waitForClipFrames(page)
    await shot('center-list')
    await field('搜索片段').fill('站台')
    await waitForValue(() => button('缩略图网格').getAttribute('aria-pressed'), value => value === 'true', 'clips default to grid')
    await waitForValue(() => page.getByRole('article').filter({ hasText: '站台' }).count(), n => n === 2, 'search survives tab switch')
    await field('搜索片段').clear()
    await waitForClipFrames(page)
    await shot('center-clips')
    await win.evaluate(w => w.setSize(1000, 640))
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const row = page.getByRole('article').filter({ hasText: '站台 · 进站' })
    await page.getByText('已更新书签备注', { exact: true }).waitFor({ state: 'hidden' })
    await shot('center-clips-narrow')
    await row.hover()
    await row.getByRole('checkbox').check()
    await page.getByRole('article').filter({ hasText: '灯影' }).getByRole('checkbox').check()
    await button('播放所选').waitFor()
    await shot('center-select')
    await button('取消选择').click()
    await row.getByRole('button', { name: '仅播放此段' }).click()
    await waitForState(page, s => s?.clip?.mode === 'once' && s.target.resourceId === second.resourceId, 'cover plays only the clip')
    await control({ kind: 'stop' })
    await row.getByRole('button', { name: '从起点播放' }).click()
    await waitForState(page, s => !s?.clip && s?.target.resourceId === second.resourceId && s.phase === 'playing', 'ordinary playback')
    await control({ kind: 'stop' })
    await button('全局搜索').click()
    await button('书签结果').click()
    await button('添加备注').click()
    await field('书签备注').fill('车厢里的灯亮了')
    await field('书签备注').press('Enter')
    await page.getByText('车厢里的灯亮了', { exact: true }).waitFor()
    assert.equal((await list({ kind: 'point', hasText: false })).total, 0)
    await button('笔记结果').click()
    await page.getByText('那些没有对白的路段', { exact: true }).waitFor()
    await shot('center-narrow')
  },
  async clipSteps(context) {
    const { page, button, field, city, shot, list, snapshot } = context
    await openAt(context, 8, city)
    await markRange(context, 8, 21)
    const preview = page.locator('[data-seek-preview]')
    await field('起点').fill('00:08.137')
    await field('终点').fill('00:20.974')
    await field('片段标题').focus()
    assert.equal(await preview.count(), 0, 'time input alone does not start a step preview')
    assert.equal(await field('起点').inputValue(), '00:08.1')
    assert.equal(await field('终点').inputValue(), '00:21.0')
    for (const [edge, direction, time, name] of [
      ['起点', '后移', '00:08.2', 'step-start'], ['终点', '前移', '00:20.9', 'step-end']
    ]) {
      await button(edge + direction + ' 0.1 秒').click()
      await preview.locator('img').waitFor({ timeout: 3000 })
      assert.equal(await field(edge).inputValue(), time)
      assert.equal(await preview.innerText(), edge + ' · ' + time)
      const handle = await button('拖动' + edge).boundingBox()
      const frame = await preview.boundingBox()
      assert.ok(Math.abs(frame.x + frame.width / 2 - handle.x - handle.width / 2) < 1 && frame.y + frame.height <= handle.y,
        'the frame is anchored to the adjusted ' + edge)
      await shot(name)
    }
    await preview.waitFor({ state: 'hidden', timeout: 3500 })
    assert.equal((await snapshot()).position, 21)
    await button('终点后移 0.1 秒').click()
    await preview.locator('img').waitFor({ timeout: 3000 })
    await field('片段封面位置').hover()
    await page.locator('[data-cover-preview]').waitFor()
    assert.equal(await preview.count(), 1, 'the cover replaces the timed edge preview')
    await button('保存片段').click()
    await preview.waitFor({ state: 'hidden' })
    const clip = await waitForValue(() => list({ kind: 'range' }), result => result.total === 1, 'save adjusted clip')
    assert.equal(clip.items[0].startMs, 8237)
    assert.equal(clip.items[0].endMs, 20974)
  },
  async panel(context) {
    const { app, page, button, field, list, city, shot, control } = context
    const win = await app.browserWindow(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await win.evaluate(window => window.setSize(1440, 900))
    await openAt(context, 3, city)
    await button('书签面板').click()
    const panel = page.getByRole('complementary', { name: '书签与片段' })
    await panel.getByText('还没有书签或片段').waitFor()
    const editor = page.getByRole('complementary', { name: '编辑书签或片段' })
    const selecting = page.getByRole('group', { name: '正在选取片段' })
    const slider = page.getByRole('slider', { name: '播放进度' })
    await seekPaused(context, 0)
    await button('选取片段').click()
    await selecting.getByText('等待终点').waitFor()
    await seekPaused(context, 0.16)
    await selecting.getByText(/已选/).waitFor()
    await shot('start-near-thumb')
    await button('取消选段').click()
    await selecting.waitFor({ state: 'hidden' })
    await seekPaused(context, 3)
    assert.equal(await button('截图到笔记').count(), 0)
    await page.keyboard.press('s')
    assert.equal(await button('写笔记').count(), 0)
    assert.equal(await button('插入图片').count(), 0)
    assert.equal((await list({ kind: 'film' })).total, 0)
    await seekPaused(context, 3)
    await button('记下此刻').click()
    await button('添加备注').click()
    assert.equal(await field('位置').inputValue(), '00:03')
    assert.equal(await field('终点').count(), 0)
    assert.equal(await field('片段标题').count(), 0)
    assert.equal(await field('添加标签').count(), 0)
    assert.equal(await button('插入图片').count(), 0)
    await field('备注').fill('第一次听到主题曲')
    await shot('bookmark', editor)
    await button('保存书签').click()
    await panel.getByText('第一次听到主题曲').waitFor()
    await seekPaused(context, 5)
    await button('选取片段').click()
    const savedTrack = await page.getByRole('group', { name: '书签与片段标记轨' }).boundingBox()
    const preview = await selecting.boundingBox()
    const seek = await slider.boundingBox()
    assert.ok(savedTrack.y + savedTrack.height <= preview.y && preview.y + preview.height <= seek.y,
      'the temporary range leaves both saved markers and the seek target available')
    await seekPaused(context, 4)
    await selecting.getByText('请移到起点后').waitFor()
    assert.ok(await button('设为终点').isDisabled())
    const grip = selecting.getByRole('slider', { name: '片段起点' })
    const gripBox = await grip.boundingBox()
    const grabX = gripBox.x + gripBox.width - 12
    const grabY = gripBox.y + gripBox.height / 2
    const startPreview = page.locator('[data-seek-preview]')
    await page.mouse.move(grabX, grabY)
    await page.mouse.down()
    assert.equal(await grip.getAttribute('aria-valuenow'), '5000', 'grabbing the hint does not shift the start')
    await page.mouse.move(grabX + 160, grabY - 40, { steps: 6 })
    await startPreview.locator('img').waitFor()
    assert.ok(Number(await grip.getAttribute('aria-valuenow')) > 15000)
    const movedGrip = await grip.boundingBox()
    assert.ok(Math.abs(movedGrip.x - gripBox.x - 160) < 1 && Math.abs(movedGrip.width - gripBox.width) < 0.1,
      'the label follows the grabbed point as the time changes ' + JSON.stringify({ gripBox, movedGrip }))
    assert.equal(await startPreview.innerText(), '起点 · ' + await grip.getAttribute('aria-valuetext'))
    await shot('drag-start')
    await page.mouse.move(grabX - 30, grabY, { steps: 6 })
    await selecting.getByText(/已选/).waitFor()
    assert.ok(await button('设为终点').isEnabled())
    await page.mouse.move(grabX, grabY)
    await page.mouse.up()
    await startPreview.waitFor({ state: 'hidden' })
    assert.equal(await grip.getAttribute('aria-valuenow'), '5000')
    assert.equal((await context.snapshot()).position, 4, 'adjusting the start leaves paused playback in place')
    await page.mouse.move(seek.x + seek.width * 0.1, seek.y + seek.height / 2)
    await page.mouse.down()
    await page.mouse.move(seek.x + seek.width / 2, seek.y + seek.height / 2, { steps: 5 })
    await selecting.getByText(/已选 00:(39|40)/).waitFor()
    assert.ok(await button('设为终点').isDisabled(), 'a drag preview cannot commit an old playback position')
    await page.mouse.up()
    await waitForState(page, s => !s?.seeking && Math.abs(s?.position - 45) < 0.2, 'seek for the prospective end')
    await shot('selection-timeline', slider.locator('..'))
    await seekPaused(context, 12)
    await selecting.getByText('已选 00:07.0').waitFor()
    await shot('selecting')
    await button('设为终点').click()
    await selecting.waitFor({ state: 'hidden' })
    assert.equal(await field('起点').inputValue(), '00:05.0')
    assert.equal(await field('终点').inputValue(), '00:12.0')
    const cover = field('片段封面位置')
    const bubble = page.locator('[data-cover-preview]')
    const track = await cover.boundingBox()
    await editor.getByRole('img', { name: '片段封面预览' }).waitFor()
    await cover.hover()
    await bubble.locator('img').waitFor()
    assert.match(await bubble.innerText(), /00:08\.[45]/, 'the midpoint uses the clip start and end')
    assert.equal(await cover.inputValue(), '5000', 'hover does not pick a cover')
    await shot('cover-hover', editor)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width * 0.8, track.y + track.height / 2, { steps: 8 })
    await bubble.locator('img').waitFor()
    assert.equal(await bubble.innerText(), await cover.getAttribute('aria-valuetext'))
    assert.ok(Number(await cover.inputValue()) > 10000)
    await page.mouse.up()
    await bubble.waitFor({ state: 'hidden' })
    assert.equal((await context.snapshot()).position, 12)
    await button('恢复默认').click()
    await field('片段标题').fill('列车进站')
    await field('添加标签').fill('夜景')
    await field('添加标签').press('Enter')
    await field('备注').fill('镜头从窗外的灯光切到站台。')
    assert.equal(await button('插入图片').count(), 0)
    assert.equal(await button('插入附件').count(), 0)
    await seekPaused(context, 8)
    await button('用当前画面').click()
    await editor.getByRole('img', { name: '片段封面预览' }).waitFor()
    assert.equal(await field('片段封面位置').inputValue(), '8000')
    await button('恢复默认').click()
    assert.equal(await field('片段封面位置').inputValue(), '5000')
    await button('用当前画面').click()
    await editor.getByRole('img', { name: '片段封面预览' }).waitFor()
    await shot('clip', editor)
    await button('保存片段').click()
    await panel.getByText('列车进站').waitFor()
    assert.equal(await panel.getByRole('img', { name: '片段封面', exact: true }).count(), 0)
    const clip = (await list({ kind: 'range' })).items[0]
    assert.equal(clip.coverMs, 8000)
    assert.deepEqual(clip.tags, ['夜景'])
    assert.equal(clip.screenshots, undefined)
    const card = panel.locator('button[data-note-id][aria-current=time]').filter({ hasText: '列车进站' })
    await card.waitFor()
    for (const [width, height] of [[1440, 900], [1000, 640]]) {
      await win.evaluate((window, [w, h]) => window.setSize(w, h), [width, height])
      await page.waitForFunction(w => Math.abs(window.innerWidth - w) < 4, width)
      assert.ok(await panel.evaluate(el => Array.from(el.querySelectorAll('button')).every(button =>
        button.scrollWidth <= button.clientWidth + 1)), 'note labels fit at ' + width)
      await shot('notes-' + width)
      await shot('sidebar-' + width, panel)
      await card.click()
      await panel.getByRole('img', { name: '片段封面', exact: true }).waitFor()
      await shot('clip-detail-' + width, panel)
      await button('列车进站 更多操作').click()
      const menu = page.getByRole('menu', { name: '列车进站 更多操作' })
      await menu.getByRole('menuitem', { name: '复制时间引用' }).waitFor()
      assert.equal(await menu.getByRole('menuitem', { name: /收藏/ }).count(), 0)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      await button('返回书签列表').click()
      await card.waitFor()
    }
    await card.click()
    await panel.getByRole('button', { name: '编辑片段' }).click()
    assert.equal(await field('片段封面位置').inputValue(), '8000')
    await editor.getByRole('img', { name: '片段封面预览' }).waitFor()
    await cover.hover()
    await bubble.locator('img').waitFor()
    const frame = await bubble.boundingBox()
    assert.ok(frame.x >= 0 && frame.x + frame.width <= 1000 && frame.y >= 0 && frame.y + frame.height <= 640)
    await shot('cover-narrow')
    await field('片段封面位置').press('Home')
    await bubble.waitFor({ state: 'hidden' })
    await button('恢复默认').click()
    await button('保存片段').click()
    await waitForValue(() => list({ kind: 'range' }), result => result.items[0]?.coverMs === null, 'reset saved clip cover')
    await button('返回书签列表').waitFor()
    await panel.getByRole('img', { name: '片段封面', exact: true }).waitFor({ state: 'hidden' })
    await button('关闭书签面板').click()
    await page.keyboard.press('s')
    await seekPaused(context, 88)
    await page.keyboard.press('i')
    await selecting.getByText(/已设起点/).waitFor()
    await seekPaused(context, 89)
    const label = await selecting.locator('[id]').boundingBox()
    const narrowSeek = await slider.boundingBox()
    assert.ok(label.x + label.width <= narrowSeek.x + narrowSeek.width, 'the start label stays inside the timeline near the end')
    await shot('selecting-end')
    await grip.press('ArrowLeft')
    assert.equal(await grip.getAttribute('aria-valuenow'), '87900')
    assert.equal((await context.snapshot()).position, 89)
    await grip.press('i')
    await selecting.getByText('等待终点').waitFor()
    await page.keyboard.press('s')
    await page.keyboard.press('Escape')
    await selecting.waitFor({ state: 'hidden' })
    await seekPaused(context, 8)
    await waitForDrafts(context, 0)
    assert.equal((await list({ hasScreenshots: true })).total, 0)
    assert.equal(await button('书签面板').getAttribute('aria-expanded'), 'false')
    await button('书签面板').click()
    await panel.waitFor()
    await control({ kind: 'presentation', value: 'docked' })
    await panel.waitFor({ state: 'hidden' })
    await control({ kind: 'presentation', value: 'expanded' })
    await button('书签面板').waitFor()
    assert.equal(await button('书签面板').getAttribute('aria-expanded'), 'false')
    // Progress is only recorded after the decoder has presented consecutive moving frames.
    await control({ kind: 'pause', paused: false })
    await waitForState(page, s => s?.recordingProgress && s.phase === 'playing' && s.position > 9, 'record playback progress')
    await control({ kind: 'pause', paused: true })
    await seekPaused(context, 41)
    await button('书签面板').click()
    await panel.waitFor()
    await control({ kind: 'stop' })
    await panel.waitFor({ state: 'hidden' })
    const reopened = await page.evaluate(target => window.api.playback.open(target), city)
    assert.ok(reopened.ok, reopened.error)
    await button('继续 00:00:41').waitFor()
    await waitForState(page, s => s?.phase === 'paused' && s.resumePosition != null, 'waiting for a resume choice')
    assert.equal(await button('书签面板').getAttribute('aria-expanded'), 'false')
    assert.equal(await panel.count(), 0)
    await shot('resume-closed')
    await button('继续 00:00:41').click()
    await waitForState(page, s => s?.phase === 'playing' && s.position >= 41, 'continue with notes closed')
    assert.equal(await button('书签面板').getAttribute('aria-expanded'), 'false')
    await button('书签面板').click()
    await panel.getByText('列车进站').waitFor()
    await control({ kind: 'stop' })
  },
  async networkFrame(context) {
    const { page, catalogId, control, snapshot, second, city } = context
    for (const target of [second, city]) {
      await openAt(context, 4, target)
      const current = await snapshot()
      const shot = await page.evaluate(args => window.api.playback.captureNote(args), {
        sessionId: current.sessionId, draftId: crypto.randomUUID(), catalogId
      })
      assert.equal(shot.origin.resourceId, target.resourceId)
      assert.ok(Math.abs(shot.origin.timeMs - 4000) <= 40, 'capture on the paused network source')
      assert.doesNotMatch(JSON.stringify(shot), /token=|127\.0\.0\.1|http:|\.strm/)
      const after = await snapshot()
      assert.ok(after.paused && after.sessionId === current.sessionId && after.position === current.position)
      await control({ kind: 'stop' })
      const play = await page.evaluate(({ catalogId, videoId, resourceId, key }) =>
        window.api.playback.playNotes({ catalogId, mode: 'once', notes: [],
          reference: { videoId, resourceId, key, startMs: 4000 } }), shot.origin)
      assert.ok(play.ok, play.error)
      await waitForState(page, s => s?.target.resourceId === target.resourceId && s.clip?.point && s.phase === 'playing',
        'replay a captured frame on the original network resource')
      await control({ kind: 'stop' })
    }
    // Manually linking a playable STRM disc is supported even when the active file is local.
    await openAt(context, 1, context.first)
    await writeReflection(context)
    await context.button('插入时间引用').click()
    await context.button('手动指定').click()
    await context.field('引用分盘').click()
    const disc = page.getByRole('option', { name: /双盘版.*CD2/ })
    await disc.waitFor()
    assert.ok(await disc.isEnabled(), 'playable STRM is a valid reference target')
    await disc.click()
    await context.field('引用起点').fill('00:01')
    await context.field('引用终点').fill('00:03')
    await context.button('插入引用').click()
    const body = await context.field('笔记正文').inputValue()
    assert.match(body, /CD2.*00:01–00:03/)
    assert.doesNotMatch(body, /token=|127\.0\.0\.1|http:|\.strm/)
    await control({ kind: 'stop' })
  },
  async denseNote(context) {
    const { page, field, button, control, catalogId, second, snapshot, list } = context
    await openAt(context, 5)
    const { sessionId } = await snapshot()
    const { ids, text, captureMs, publishMs } = await page.evaluate(async ({ catalogId, sessionId, target }) => {
      const { videoId, resourceId } = target
      const source = await window.api.notes.source({ videoId, resourceId })
      const draftId = crypto.randomUUID()
      const ids = []
      const started = performance.now()
      for (let i = 0; i < 100; i++) {
        const frame = await window.api.playback.captureNote({ sessionId, catalogId, draftId })
        ids.push(frame.id)
      }
      const captured = performance.now()
      const op = crypto.randomUUID()
      const screenshots = await window.api.notes.stageDraftShots(catalogId, ids, op)
      const text = ids.map((_, i) => '[镜头 ' + (i + 1) + '](javdex-note:' + source.key + '/' +
        videoId + '/' + resourceId + '/00:12.' + String(i).padStart(3, '0') + ')').join('\n\n')
      await window.api.notes.create(catalogId, { videoId, title: '场记', screenshots, body: text }, op)
      await window.api.notes.discardDraftShots(catalogId, ids)
      return { ids, text, captureMs: Math.round(captured - started), publishMs: Math.round(performance.now() - captured) }
    }, { catalogId, sessionId, target: second })
    console.log('100 screenshots', { captureMs, publishMs })
    await control({ kind: 'stop' })
    await openNotesSearch(page)
    await button('展开全部').click()
    const links = page.getByRole('article').getByRole('button', { name: /^回看 / })
    assert.equal(await links.count(), 100)
    await button('查看 100 张截图').click()
    await page.getByRole('tab', { name: '第 100 张截图' }).click()
    const viewer = page.getByRole('dialog', { name: '查看笔记截图' })
    await viewer.waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    await button('编辑笔记').click()
    const frames = [...ids.slice(0, 98), ids[99], ids[98]]
    await field('笔记正文').fill(text + '\n\n' + frames.map(id => '![远景](#' + (ids.indexOf(id) + 1) + ')').join('\n'))
    await button('保存笔记').click()
    await field('笔记正文').waitFor({ state: 'hidden' })
    const saved = (await list()).items[0]
    assert.deepEqual(saved.screenshots.map(shot => shot.id), [...ids.slice(0, 98), ids[99], ids[98]])
    assert.equal(saved.body, text + '\n\n' + frames.map(id => '![远景](attachments/' + id + '.jpg)').join('\n'))
    if (await button('展开全部').count()) await button('展开全部').click()
    await links.last().click()
    const current = await waitForState(page, s => s?.clip?.reference && s.phase === 'playing', 'last time link')
    assert.equal(current.clip.startMs, 12099)
    await control({ kind: 'stop' })
  },
  async specialSources(context) {
    const { page, snapshot, catalogId, second, city, control } = context
    for (const [target, reason] of [[second, /SDR|HDR/], [city, /VR/]]) {
      await openAt(context, 4, target)
      const { sessionId } = await snapshot()
      await assert.rejects(page.evaluate(args => window.api.playback.captureNote(args),
        { catalogId, sessionId, draftId: crypto.randomUUID() }), reason)
      await waitForDrafts(context, 0)
      assert.equal((await snapshot()).sessionId, sessionId)
      await control({ kind: 'stop' })
      const result = await page.evaluate(async ({ catalogId, target }) => {
        const ref = await window.api.notes.create(catalogId,
          { videoId: target.videoId, resourceId: target.resourceId, startMs: 3000, endMs: 4000 })
        const requestId = crypto.randomUUID()
        const frame = await window.api.playback.noteMotion({ action: 'start', requestId, catalogId, ref, manual: true })
        await window.api.playback.noteMotion({ action: 'stop', requestId })
        return !!frame
      }, { catalogId, target })
      assert.equal(result, false, 'unconverted HDR and VR must not generate wrong colours or perspective')
    }
  },
  async pureFrame(context) {
    const { page, control, snapshot, catalogId } = context
    await openAt(context, 5)
    const { tracks, sessionId } = await snapshot()
    assert.ok(tracks.some(track => track.type === 'sub'), 'embedded subtitle')
    await context.app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, path.join(context.directory, 'external.srt'))
    await page.evaluate(id => window.api.playback.subtitle(id), sessionId)
    const all = await waitForState(page, state => state.tracks.filter(t => t.type === 'sub').length === 3,
      'embedded, manual and saved AI subtitle tracks')
    await control({ kind: 'track', type: 'sub', id: null })
    const selected = s => s.tracks.find(t => t.type === 'sub' && t.selected)
    await waitForState(page, s => !selected(s) && !s.seeking, 'subtitles off')
    const ai = () => page.evaluate(() => window.api.playback.aiSubtitleSnapshot())
    await waitForValue(ai, state => state.savedSubtitle?.output === 'bilingual', 'saved AI SRT')
    await page.getByRole('switch', { name: 'AI 字幕', exact: true }).click()
    await waitForValue(ai, state => state.savedSubtitle?.active, 'display saved AI SRT')
    const saved = selected(await waitForState(page, s => selected(s) && !s.seeking, 'AI subtitle selected'))
    const others = all.tracks.filter(track => track.type === 'sub' && track.id !== saved.id)
    for (const sub of [saved, ...others]) {
      if (sub !== saved) await control({ kind: 'track', type: 'sub', id: sub.id })
      // mpv may seek again to repaint a paused frame after a subtitle track change.
      const settled = s => s?.phase === 'paused' && !s.seeking && s.position != null &&
        s.tracks.some(t => t.type === 'sub' && t.id === sub.id && t.selected)
      await waitForState(page, settled, 'subtitle selected')
      await waitForValue(async () => {
        if (!settled(await snapshot())) return false
        const visible = await page.evaluate(() => {
          const canvas = document.createElement('canvas')
          canvas.width = 640
          canvas.height = 360
          const g = canvas.getContext('2d')
          g.drawImage(document.querySelector('[data-playback-surface]'), 0, 0, 640, 360)
          return g.getImageData(0, 180, 640, 180).data.some((v, i) => i % 4 === 0 && v > 160)
        })
        return visible && settled(await snapshot())
      }, Boolean, 'subtitle painted and seek complete')
      const sample = await page.evaluate(async ({ catalogId, sessionId }) => {
        function whites(image) {
          const canvas = document.createElement('canvas')
          canvas.width = 640
          canvas.height = 360
          const g = canvas.getContext('2d')
          g.drawImage(image, 0, 0, canvas.width, canvas.height)
          const pixels = g.getImageData(0, 0, 640, 360).data
          const white = (from, to) => {
            let count = 0
            for (let i = from * 640 * 4; i < to * 640 * 4; i += 4) if (pixels[i] > 160) count++
            return count
          }
          return { burned: white(0, 180), lower: white(180, 360) }
        }
        const seen = whites(document.querySelector('[data-playback-surface]'))
        const frame = await window.api.playback.captureNote({ catalogId, sessionId, draftId: crypto.randomUUID() })
        const image = new Image()
        image.src = await window.api.notes.draftImage(catalogId, frame.id)
        await image.decode()
        return { seen, saved: whites(image) }
      }, { catalogId, sessionId })
      console.log('pure video pixels', sub.id, sub === saved ? 'saved AI SRT' : sub.codec, sample)
      assert.ok(sample.seen.lower > 40, 'the selected soft subtitle must be visible in the player')
      assert.ok(sample.saved.burned > 3300 && sample.saved.lower === 0, 'keep the hard mark, omit the subtitle')
      const after = await snapshot()
      assert.ok(after.paused && after.tracks.some(t => t.type === 'sub' && t.id === sub.id && t.selected))
    }
    await control({ kind: 'stop' })
  },
  async markdownRemoval(context) {
    const { page, field, button, list } = context
    await screenshotNote(context, '旅途', [3])
    await openNotesSearch(page)
    await button('编辑笔记').click()
    const text = field('笔记正文')
    const code = '保留 `![示例](#1)`'
    await text.fill(code + ' ![车站](#1)')
    await text.press('End')
    await text.press('Backspace')
    assert.equal(await text.inputValue(), code + ' ')
    await text.press('ControlOrMeta+z')
    assert.equal(await text.inputValue(), code + ' ![车站](#1)')
    await text.press('Backspace')
    await button('保存笔记').click()
    await text.waitFor({ state: 'hidden' })
    const saved = (await list()).items[0]
    assert.equal(saved.screenshots, undefined)
    assert.equal(saved.body.trim(), code)
  },
  async backupPreflight(context) {
    const { page, button, app, shot } = context
    await screenshotNote(context, '备份预览')
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true })
    })
    await page.evaluate(() => { location.hash = '/settings/storage/backup' })
    await button('创建备份').click()
    const modal = page.getByRole('dialog', { name: '创建资料库备份' })
    await modal.getByText(/1 条笔记.*2 张笔记截图/).waitFor({ timeout: 1900 })
    await modal.getByText(/预计.*需要.*可用/).waitFor()
    await modal.getByText(/未加密/).waitFor()
    await modal.getByText(/64 GiB/).waitFor()
    await shot('backup-estimate')
    await button('选择保存位置').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual((await page.evaluate(() => window.api.backup.control({ action: 'list' }))).jobs, [])
  },
  async reflections(context) {
    const { page, button, field, shot, catalogId, second, list } = context
    await seedList(context, '分盘')
    await page.evaluate(({ catalogId, videoId, resourceId }) =>
      window.api.notes.create(catalogId, { videoId, resourceId, startMs: 1000, body: '车站书签' }),
    { catalogId, videoId: second.videoId, resourceId: second.resourceId })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await page.getByRole('article').filter({ hasText: '站台 · 进站' }).waitFor()
    await button('片段 更多操作').click()
    await page.getByRole('menuitem', { name: '保存为手动清单' }).waitFor()
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['保存为手动清单', '保存为智能清单'])
    await page.keyboard.press('Escape')
    await page.getByRole('article').filter({ hasText: '站台 · 进站' }).getByRole('button', { name: /PLAYBACK-1/ }).click()
    const section = page.getByRole('region', { name: '笔记' })
    await section.locator('[data-empty-variant="compact"]').getByText('暂无笔记').waitFor()
    await section.getByText('0 条', { exact: true }).waitFor()
    assert.equal(await button('书签与片段').count(), 0)
    assert.equal(await button('导出本片笔记').count(), 0)
    assert.equal((await button('写笔记').innerText()).trim(), '')
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await shot('reflections-empty')
    await button('写笔记').click()
    await field('笔记标题').fill('夜车')
    await field('笔记正文').fill('最喜欢最后一段的光线。')
    await button('插入图片').click()
    const dialog = page.getByRole('dialog', { name: '插入图片', exact: true })
    await dialog.getByRole('img', { name: '插图预览' }).waitFor()
    assert.equal(await button('当前画面').isDisabled(), true)
    const height = (await dialog.boundingBox()).height
    await field('画面时间').fill('00:03')
    await dialog.getByRole('img', { name: '插图预览' }).waitFor()
    await shot('note-image-manual', dialog)
    await button('书签与片段').click()
    await button('选择标记 车站书签').click()
    await dialog.getByRole('img', { name: '插图预览' }).waitFor()
    assert.equal(await button('选择标记 灯影').count(), 0)
    assert.equal((await dialog.boundingBox()).height, height)
    await shot('note-image-marker', dialog)
    await dialog.getByRole('button', { name: '取消' }).click()
    assert.equal(await field('笔记正文').inputValue(), '最喜欢最后一段的光线。')
    await waitForDrafts(context, 0)
    await button('插入图片').click()
    await field('画面时间').fill('00:03')
    await button('插入正文').click()
    await waitForValue(() => field('笔记正文').inputValue(), value => value.includes('](#1)'), 'manual frame')
    await button('插入图片').click()
    await button('书签与片段').click()
    await button('选择标记 车站书签').click()
    await button('插入正文').click()
    await waitForValue(() => field('笔记正文').inputValue(), value => value.includes('](#2)'), 'bookmark frame')
    await button('保存笔记').click()
    await section.getByText('1 条', { exact: true }).waitFor()
    await section.getByText('夜车', { exact: true }).waitFor()
    assert.doesNotMatch(await section.innerText(), /车站书签|站台|导出|导入/)
    assert.equal((await list({ videoId: second.videoId })).total, 4)
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await shot('reflections')
    await section.getByRole('button', { name: '编辑笔记' }).click()
    assert.match(await field('笔记正文').inputValue(), /最喜欢最后一段的光线。.*画面 .*画面 /)
    const [manual, mark] = (await list({ videoId: second.videoId, kind: 'film' })).items[0].screenshots
    assert.ok(Math.abs(manual.origin.timeMs - 3000) < 100)
    assert.equal(mark.origin.resourceId, second.resourceId)
    assert.ok(Math.abs(mark.origin.timeMs - 1000) < 100)
    await waitForDrafts(context, 0)
    await button('取消').click()
  },
  async privateMotion(context) {
    const { page, button, field, catalogId, snapshot, control } = context
    const { ids } = await seedList(context, '纯文字')
    const still = await screenshotNote(context, '画面记录', [4])
    const guard = await page.evaluate(async ({ catalogId, id, still }) => {
      const { revision, generation } = await window.api.notes.get(id)
      const ref = { id, revision, generation }
      const motion = window.api.playback.noteMotion
      const requestId = crypto.randomUUID()
      const started = await motion({ action: 'start', requestId, ref, catalogId })
      await window.api.settings.update({ privacyModeEnabled: true })
      let blocked = false
      try { await window.api.notes.shareShot(catalogId, still.screenshots[0].id, 'save', still.id) }
      catch { blocked = true }
      return [!!started, await motion({ action: 'next', requestId }),
        await motion({ action: 'start', requestId: crypto.randomUUID(), ref, catalogId, manual: true }),
        await window.api.playback.notePreview({ action: 'read', requestId: crypto.randomUUID(), ref, catalogId }), blocked]
    }, { catalogId, id: ids[0], still })
    assert.deepEqual(guard, [true, null, null, null, true])
    await page.reload()
    await openNotesSearch(page)
    const row = page.getByRole('article').filter({ hasText: '画面记录' })
    await row.waitFor()
    assert.equal(await page.getByRole('article').locator('img').count(), 0)
    assert.equal(await button('动态预览').count(), 0)
    assert.equal(await button('查看 2 张截图').count(), 0)
    await row.getByRole('button', { name: '编辑笔记' }).click()
    await field('笔记标题').fill('仍可编辑')
    assert.equal(await button('查看截图 1').count(), 0)
    await button('保存笔记').click()
    await page.getByText('仍可编辑', { exact: true }).waitFor()
    await openLists(context)
    await button('打开片段清单 纯文字').waitFor()
    assert.equal(await page.getByAltText('片段清单封面').count(), 0)
    await openAt(context, 2)
    const { sessionId } = await snapshot()
    await assert.rejects(page.evaluate(({ catalogId, sessionId }) => window.api.playback.captureNote(
      { catalogId, sessionId, draftId: crypto.randomUUID() }), { catalogId, sessionId }), /防窥/)
    await control({ kind: 'stop' })
  },
  async networkMotion(context) {
    const { page, network, second, city, catalogId } = context
    const networkReads = network.reads
    await page.evaluate(async ({ catalogId, second, city }) => {
      for (const [target, title] of [[second, 'STRM 来源'], [city, '网络直链']]) {
        await window.api.notes.create(catalogId, { title, startMs: 2200, endMs: 3020,
          videoId: target.videoId, resourceId: target.resourceId })
      }
    }, { catalogId, second, city })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    // Both static network covers are read serially. Measure hover traffic only after they have loaded.
    await waitForValue(() => page.getByRole('img', { name: '片段封面', exact: true }).count(), n => n === 2, 'network covers', 15000)
    const preview = page.getByRole('img', { name: '静音动态预览' })
    const update = patch => page.evaluate(value => window.api.thisComputer.update(value), patch)
    for (const title of ['STRM 来源', '网络直链']) {
      const row = page.getByRole('article').filter({ hasText: title })
      const time = row.getByRole('button', { name: '从起点播放' })
      const manual = row.getByRole('button', { name: '动态预览', exact: true })
      const leave = async () => {
        await page.mouse.move(2, 2)
        await preview.waitFor({ state: 'hidden', timeout: 500 })
      }
      await time.waitFor()
      networkReads.length = 0
      await time.hover()
      await leave()
      await page.waitForTimeout(450)
      assert.equal(networkReads.length, 0)
      await time.hover()
      const t = Date.now()
      await preview.waitFor()
      const first = Date.now()
      const position = () => preview.getAttribute('data-position-ms').then(Number)
      await waitForValue(position, ms => ms > 2360 && ms < 3020, 'advance beyond initial frame')
      await waitForValue(position, ms => ms >= 2200 && ms < 2360, 'loop inside the saved bounds')
      const count = networkReads.length
      assert.ok(count > 0 && count <= 64)
      assert.ok(networkReads.every(header => /^bytes=\d+-\d+$/.test(header)))
      await page.waitForTimeout(1100)
      assert.equal(networkReads.length, count, 'loop does not download again')
      await leave()
      await update({ noteNetworkHover: false })
      await time.hover()
      await page.waitForTimeout(1100)
      assert.equal(networkReads.length, count)
      await manual.press('Enter')
      await preview.waitFor()
      await update({ networkSeekPreview: false })
      await preview.waitFor({ state: 'hidden', timeout: 600 })
      const stopped = networkReads.length
      await leave()
      await time.hover()
      await manual.press('Enter')
      await page.waitForTimeout(1200)
      assert.equal(networkReads.length, stopped)
      assert.equal(await preview.count(), 0)
      await leave()
      console.log(title, 'hover to first ms', first - t, 'requests for first loop', count, 'disabled requests', networkReads.length - stopped)
      await update({ networkSeekPreview: true, noteNetworkHover: true })

      // Stop a real pending range request before it receives even the response headers.
      network.stall = true
      await time.hover()
      await waitForValue(() => network.pending, n => n > 0, 'waiting on the origin server', 3000)
      const leaving = Date.now()
      await leave()
      await waitForValue(() => network.pending, n => n === 0, 'cancel pending network preview', 1500)
      console.log(title, 'leave to closed connection ms', Date.now() - leaving)
      network.stall = false
      await time.hover()
      await preview.waitFor()
      await leave()
    }
  },
  async noteCards(context) {
    const { page, button, catalogId, second, snapshot, shot } = context
    const body = '光线从窗边移到站台。'.repeat(32) + '最后一帧'
    await page.evaluate(async ({ catalogId, second, body }) => {
      const disc = { videoId: second.videoId, resourceId: second.resourceId }
      for (let index = 1; index <= 15; index++) {
        await window.api.notes.create(catalogId, { ...disc, startMs: index * 1000, body: '站台记录 ' + index })
      }
      await window.api.notes.create(catalogId, { ...disc, startMs: 16250, endMs: 22750, title: '光线的变化', tags: ['车站'], body })
    }, { catalogId, second, body })
    await openAt(context, 17)
    const before = await snapshot()
    await button('书签面板').click()
    const panel = page.getByRole('complementary', { name: '书签与片段' })
    const card = panel.getByRole('button', { name: /光线的变化/ })
    await card.focus()
    assert.equal(await card.getAttribute('aria-current'), 'time')
    assert.doesNotMatch(await card.innerText(), /最后一帧|车站/)
    const y = (await card.boundingBox()).y
    await card.press('Enter')
    const back = button('返回书签列表')
    await back.waitFor()
    assert.ok(await back.evaluate(el => el === document.activeElement))
    assert.ok((await panel.innerText()).includes('最后一帧'))
    await panel.getByText('#车站').waitFor()
    await shot('long-detail', panel)
    await page.keyboard.press('Escape')
    await card.waitFor()
    assert.ok(await card.evaluate(el => el === document.activeElement))
    assert.ok(Math.abs((await card.boundingBox()).y - y) < 1, 'restore the scrolled list')
    const after = await snapshot()
    assert.equal(after.position, before.position)
    assert.equal(after.phase, before.phase)
    await card.click()
    await button('光线的变化 更多操作').click()
    await page.getByRole('menuitem', { name: '删除片段' }).click()
    await button('永久删除').click()
    await back.waitFor({ state: 'hidden' })
    await panel.getByText('站台记录 15', { exact: true }).waitFor()
    assert.equal(await card.count(), 0)
  },
  async markerMotion(context) {
    const { page, catalogId, second, snapshot, control, shot } = context
    const memo = '列车从画面右侧入站，镜头跟随车窗。\n' + '留意站台的光线变化。'.repeat(12)
    await page.evaluate(async ({ catalogId, second, memo }) => {
      const disc = { videoId: second.videoId, resourceId: second.resourceId }
      for (const item of [
        { startMs: 1500, endMs: 11250, title: '站台 · 进站', tags: ['列车', '转场'], body: memo },
        { startMs: 13500, body: '第一次响起汽笛声' },
        { startMs: 16000, body: '远景' },
        { startMs: 16000, body: '切换' },
        { startMs: 29000 }
      ]) await window.api.notes.create(catalogId, { ...disc, ...item })
    }, { catalogId, second, memo })
    await openAt(context, 22)
    const current = await snapshot()
    const track = page.getByRole('group', { name: '书签与片段标记轨' })
    const single = track.getByRole('button', { name: /进站/ })
    const overlap = track.getByRole('button', { name: /2 条标记/ })
    const preview = track.getByRole('tooltip')
    const bounds = await track.boundingBox()
    const checkText = async expected => {
      await preview.waitFor({ timeout: 2000 })
      assert.match(await preview.textContent(), expected)
      const box = await preview.boundingBox()
      assert.ok(box.x >= bounds.x - 1 && box.x + box.width <= bounds.x + bounds.width + 1)
      assert.ok(box.y >= 0 && box.y + box.height <= bounds.y + 1)
      assert.equal(await track.locator('img').count(), 0)
    }
    await single.hover({ position: { x: 2, y: 4 } })
    await checkText(/片段00:01.5–00:11.25站台 · 进站列车从.*#列车\s+#转场/s)
    await page.waitForTimeout(550)
    assert.equal(await page.locator('img[alt="静音动态预览"], [data-seek-preview]').count(), 0)
    await shot('marker-clip', preview)
    await track.getByRole('button', { name: /汽笛/ }).hover()
    await checkText(/书签00:13.5第一次响起汽笛声/)
    await shot('marker-bookmark', preview)
    await track.getByRole('button', { name: /00:29/ }).hover()
    await checkText(/书签00:29未添加备注/)
    await page.mouse.move(bounds.x + bounds.width * 0.85, bounds.y + bounds.height / 2)
    await preview.waitFor({ state: 'hidden', timeout: 700 })
    await single.press('Shift+F10')
    const popup = page.getByRole('dialog', { name: '片段', exact: true })
    await popup.waitFor()
    assert.ok((await popup.textContent()).includes(memo))
    assert.equal(await popup.getByRole('button', { name: '动态预览', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await overlap.hover()
    const choices = track.getByRole('group', { name: '重叠标记' })
    const candidate = choices.getByRole('button', { name: '选择 远景' })
    await candidate.hover({ timeout: 2000 })
    assert.match(await choices.textContent(), /书签00:16远景/)
    assert.match(await choices.textContent(), /书签00:16切换/)
    assert.equal(await choices.getByRole('button').count(), 2)
    await shot('marker-overlap', choices)
    const paused = await snapshot()
    for (const key of ['position', 'sessionId', 'phase', 'volume', 'muted', 'tracks']) {
      assert.deepEqual(paused[key], current[key])
    }
    await candidate.click()
    await choices.waitFor({ state: 'hidden' })
    await waitForState(page, s => s?.phase === 'playing' && s.position >= 16 && s.position < 17, 'play selected bookmark')
    await control({ kind: 'stop' })
  },
  async inlineMotion(context) {
    const { page, button, shot } = context
    await seedList(context, '短预览')
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await button('缩略图网格').click()
    const row = page.getByRole('article').filter({ hasText: '灯影' })
    const thumbnail = row.locator('img').first()
    const preview = row.getByRole('img', { name: '静音动态预览' })
    await thumbnail.waitFor({ timeout: 16000 })
    await row.getByRole('button', { name: '仅播放此段' }).hover()
    await preview.waitFor({ timeout: 4800 })
    assert.deepEqual(await preview.boundingBox(), await thumbnail.boundingBox())
    const position = () => preview.getAttribute('data-position-ms').then(Number)
    await waitForValue(position, time => time >= 2750, 'advancing frame')
    const b = await thumbnail.boundingBox()
    await page.mouse.move(b.x + b.width - 10, b.y + b.height / 2, { steps: 12 })
    const time = await position()
    assert.ok(time >= 2750 && time < 4800, 'no timeline seek within a thumbnail')
    await shot('inline-motion')
    await page.mouse.wheel(0, 800)
    await preview.waitFor({ state: 'hidden', timeout: 700 })
    await row.getByRole('button', { name: '动态预览', exact: true }).press('Enter')
    await preview.waitFor()
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await preview.waitFor({ state: 'hidden', timeout: 700 })
    await openLists(context)
    await button('打开片段清单 短预览').click()
    const first = page.getByRole('article').filter({ hasText: '站台 · 进站' })
    await first.getByRole('button', { name: '从此段播放' }).hover({ timeout: 16000 })
    await first.getByRole('img', { name: '静音动态预览' }).waitFor()
    await page.mouse.move(2, 2)
    await first.getByRole('button', { name: '动态预览', exact: true }).press('Enter')
    await first.getByRole('img', { name: '静音动态预览' }).waitFor()
    await shot('clip-motion')
  },
  async moving(context) {
    const { page, shot, snapshot } = context
    await seedList(context, '运动轨迹')
    await page.locator('nav').getByText('片段', { exact: true }).click()
    const row = page.getByRole('article').filter({ hasText: '灯影' })
    const time = row.getByRole('button', { name: '从起点播放' })
    const preview = page.getByRole('img', { name: '静音动态预览' })
    await time.waitFor()
    const before = await snapshot()
    const t = Date.now()
    await time.hover()
    await page.waitForTimeout(240)
    assert.equal(await preview.count(), 0)
    await preview.waitFor({ timeout: 4400 })
    const appeared = Date.now()
    const initial = await preview.getAttribute('src')
    await waitForValue(() => preview.getAttribute('src'), src => src && src !== initial, 'silent frames advance', 1700)
    const position = Number(await preview.getAttribute('data-position-ms'))
    assert.ok(position >= 2500 && position < 8500)
    await shot('moving')
    await page.mouse.move(2, 2)
    await preview.waitFor({ state: 'hidden', timeout: 600 })
    console.log('hover to frame ms', appeared - t, 'first change and stop ms', Date.now() - appeared)
    assert.deepEqual(await snapshot(), before)
    const manual = row.getByRole('button', { name: '动态预览', exact: true })
    await manual.press('Enter')
    await preview.waitFor()
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden', timeout: 500 })
    await manual.click()
    await preview.waitFor()
    await page.mouse.move(5, 5)
    await preview.waitFor({ state: 'hidden', timeout: 600 })
    assert.deepEqual(await snapshot(), before)
  },
  async motionSettings({ page, field, shot }) {
    await page.evaluate(() => { location.hash = '/settings/storage/player' })
    const motion = field('笔记动态预览')
    const hover = field('网络来源自动动态预览')
    const network = field('网络视频预览')
    const save = page.getByRole('region', { name: '播放器', exact: true }).getByRole('button', { name: '保存', exact: true })
    await motion.waitFor({ state: 'attached', timeout: 1800 })
    for (const el of [motion, hover, network]) assert.equal(await el.isChecked(), true)
    await page.getByText('网络来源自动动态预览', { exact: true }).click()
    await save.click()
    const settings = () => page.evaluate(() => window.api.thisComputer.get())
    await waitForValue(settings, s => s.noteNetworkHover === false && s.networkSeekPreview && s.noteMotion, 'manual only')
    await page.getByText('笔记动态预览', { exact: true }).click()
    assert.equal(await hover.isEnabled(), false)
    await save.click()
    await waitForValue(settings, s => s.noteMotion === false, 'motion disabled')
    // The settings guard stays active until React has accepted the persisted form.
    await page.getByRole('region', { name: '播放器', exact: true }).getByRole('status').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' })
    await page.reload()
    await motion.waitFor({ state: 'attached' })
    await page.getByText('已保存', { exact: true }).first().waitFor()
    assert.equal(await motion.isChecked(), false)
    await shot('motion-settings')
  },
  async storage(context) {
    const { page, shot } = context
    await screenshotNote(context, '光源记录')
    await page.evaluate(() => { location.hash = '/settings/storage/assets' })
    await page.getByText('笔记截图占用', { exact: true }).click({ timeout: 1700 })
    await page.getByText(/2 张原图.*KB/i).waitFor()
    await page.getByText(/占用趋势/).waitFor()
    await page.getByText(/较大截图/).waitFor()
    await page.getByText(/光源记录.*00:06/).waitFor()
    await shot('storage')
  },
  async attention(context) {
    const { page, button, catalogId, shot, city } = context
    const { ids } = await seedList(context, '夜行')
    await page.evaluate(async ({ catalogId, ids }) => {
      const [a, b] = await Promise.all(ids.map(async id => {
        const { revision, generation } = await window.api.notes.get(id)
        return { id, revision, generation }
      }))
      await window.api.notes.purge(catalogId, a)
      const rejected = await window.api.notes.update(catalogId, b, { endMs: null }).then(() => false, () => true)
      if (!rejected) throw new Error('片段不允许转为书签')
    }, { catalogId, ids })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await page.getByText('站台 · 离站', { exact: true }).waitFor()
    await page.locator('nav').getByText('任务中心', { exact: true }).click()
    await page.getByRole('link', { name: '需要处理 0', exact: true }).waitFor()
    await shot('task-overview')
    await page.getByRole('link', { name: '需要处理 0', exact: true }).click()
    await button('来源缺失').click()
    await page.getByText('没有来源缺失的笔记', { exact: true }).waitFor()
    await button('位置待确认').click()
    await page.getByText('没有位置待确认的笔记', { exact: true }).waitFor()
    await button('失去关联').click()
    await page.getByText('没有失去关联的笔记', { exact: true }).waitFor()
    await button('全部问题').click()
    await page.getByText('没有需要处理的笔记', { exact: true }).waitFor()
    await shot('note-tasks')
    assert.equal(await button('恢复笔记').count(), 0)
    await page.evaluate(async videoId => {
      const impact = await window.api.videos.previewDeleteGlobally(videoId)
      await window.api.videos.deleteGlobally({ videoId, operationId: crypto.randomUUID(), expectedRevision: impact.revision })
    }, city.videoId)
    await button('刷新任务').click()
    await button('需要处理 1').waitFor()
    await button('查看 1 项需要处理的事项').click()
    await page.getByRole('link', { name: '需要处理 1', exact: true }).click()
    await button('失去关联').click()
    const detached = page.getByRole('article').filter({ hasText: '灯影' })
    await detached.getByRole('button', { name: '重新关联', exact: true }).waitFor()
    assert.equal(await detached.getByRole('button', { name: '仅播放此段' }).count(), 0)
    await shot('task-detached')
    await detached.getByRole('button', { name: '删除片段', exact: true }).click()
    await button('永久删除').click()
    await button('需要处理 0').waitFor()
    await page.getByText('没有失去关联的笔记', { exact: true }).waitFor()
    assert.equal(await button('查看 1 项需要处理的事项').count(), 0)
  },
  async listConflict(context) {
    const { page, button, field, catalogId, other } = context
    const { list, ids } = await seedList(context, '待核对')
    await openLists(context)
    await button('打开片段清单 待核对').click()
    await page.getByRole('toolbar', { name: '片段清单操作' }).getByRole('button', { name: '更多' }).click()
    await page.getByRole('menuitem', { name: '编辑清单' }).click()
    await field('清单名称').fill('本机清单')
    await (other ?? page).evaluate(async ({ catalogId, list, ids }) => {
      const next = await window.api.notes.changePlaylist(catalogId, { action: 'edit', playlist: list, name: '同事的清单' })
      return window.api.notes.changePlaylist(catalogId, { action: 'reorder', playlist: next, ids: ids.toReversed() })
    }, { catalogId, list, ids })
    await button('保存').click()
    await button('查看最新版').click({ timeout: 1800 })
    await page.getByText('同事的清单', { exact: true }).waitFor()
    assert.equal(await field('清单名称').inputValue(), '本机清单')
    await button('按最新版重新编辑').waitFor()
    await button('另存为新清单').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    const lists = await page.evaluate(async () => Promise.all((await window.api.notes.playlists()).map(async item =>
      [item.name, (await window.api.notes.queue({ playlistId: item.id })).map(row => row.id)])))
    assert.deepEqual(Object.fromEntries(lists), { 本机清单: ids, 同事的清单: ids.toReversed() })
  },
  async editLatest(context) {
    const { page, button, field, catalogId, other, list } = context
    const { ids } = await seedList(context, '精选')
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await noteMenu(page, '编辑片段', page.getByRole('article').filter({ hasText: '灯影' }))
    await field('备注').fill('尚未保存的想法')
    await (other ?? page).evaluate(async ({ catalogId, id }) => {
      const { generation, revision } = await window.api.notes.get(id)
      return window.api.notes.update(catalogId, { id, generation, revision }, { body: '刚从另一台设备保存', startMs: 3222 })
    }, { catalogId, id: ids[1] })
    await button('保存片段').click()
    await button('查看最新版').click()
    await page.getByText('刚从另一台设备保存', { exact: true }).first().waitFor()
    assert.equal(await field('备注').inputValue(), '尚未保存的想法')
    await button('按最新版重新编辑').click({ timeout: 1100 })
    assert.equal(await field('备注').inputValue(), '刚从另一台设备保存')
    assert.equal(await field('起点').inputValue(), '00:03.222')
    await button('回到本机草稿').click()
    assert.equal(await field('备注').inputValue(), '尚未保存的想法')
    await button('按最新版重新编辑').click()
    await field('备注').fill('核对完成')
    await button('保存片段').click()
    await waitForValue(() => list({ search: '核对完成' }), notes => notes.total === 1, 'new revision')
    assert.equal((await list()).total, 3)
  },
  async shiftDraft(context) {
    const { page, button, field, second, control, catalogId, list } = context
    await seedList(context, '时间校正')
    await openAt(context, 2)
    await markRange(context, 2, 6)
    await seekPaused(context, 4.5)
    await button('用当前画面').click()
    const frame = Number(await field('片段封面位置').inputValue())
    assert.ok(Math.abs(frame - 4500) < 100)
    await field('片段标题').fill('待校时')
    await button('取消').click()
    await control({ kind: 'stop' })
    await page.evaluate(async ({ catalogId, resourceId }) => {
      const query = { resourceId, offsetMs: 1500 }
      const { token } = await window.api.notes.previewShift(query)
      await window.api.notes.shift(catalogId, { ...query, token })
    }, { catalogId, resourceId: second.resourceId })
    await page.reload()
    await openDrafts(page)
    await button('继续编辑 片段 · 00:02–00:06').click()
    assert.equal(await field('起点').inputValue(), '00:02')
    await button('应用偏移 +1.5 秒').waitFor({ timeout: 1200 })
    assert.equal(await button('保存片段').isEnabled(), false)
    await button('应用偏移 +1.5 秒').click()
    await button('保存片段').click()
    const { items } = await waitForValue(() => list({ search: '待校时' }), notes => notes.total, 'draft correction')
    assert.deepEqual([items[0].startMs, items[0].endMs, items[0].coverMs], [3500, 7500, frame + 1500])
  },
  async pendingSave(context) {
    const { button, list } = context
    await openAt(context, 3)
    await writeReflection(context)
    await button('插入图片').click()
    await context.page.getByRole('img', { name: '当前画面预览' }).waitFor()
    await waitForDrafts(context, 1)
    assert.equal((await list()).total, 0)
    await context.page.keyboard.press('Escape')
    await waitForDrafts(context, 0)
    assert.equal(await button('保存笔记').isEnabled(), false)
    await insertFrame(context, 1)
    await button('保存笔记').click()
    await waitForValue(list, notes => notes.items[0]?.screenshots?.length === 1, 'saved the pending screenshot')
    await waitForDrafts(context, 0)
  },
  async discardRemoved(context) {
    const { page, button, field, control, list } = context
    await openAt(context, 3)
    await writeReflection(context)
    await insertFrame(context, 1)
    await field('笔记正文').press('Backspace')
    assert.equal(await field('笔记正文').inputValue(), '')
    await field('笔记标题').fill('只剩文字')
    await button('取消').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    await control({ kind: 'stop' })
    await openDrafts(page)
    await page.getByRole('button', { name: /^丢弃草稿 / }).click()
    await button('丢弃').click()
    await page.getByText('没有未完成的草稿', { exact: true }).waitFor({ timeout: 1400 })
    await waitForDrafts(context, 0)
    assert.equal((await list()).total, 0)
  },
  async sameRange(context) {
    const { page, button, catalogId, second } = context
    const { list } = await seedList(context, '转场')
    await page.evaluate(({ catalogId, second }) => window.api.notes.create(catalogId, {
      videoId: second.videoId, resourceId: second.resourceId, title: '配乐', startMs: 1500, endMs: 11250
    }), { catalogId, second })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    const row = page.getByRole('article').filter({ hasText: '配乐' })
    await noteMenu(page, '加入片段清单', row)
    await page.getByText(/起止时间相同的片段/).waitFor({ timeout: 1100 })
    await page.getByRole('checkbox', { name: '转场', exact: true }).check()
    await button('应用').click()
    await waitForValue(() => page.evaluate(id => window.api.notes.queue({ playlistId: id }), list.id),
      items => items.length === 4 && items.at(-1).title === '配乐', 'distinct notes')
  },
  async deleteImpact(context) {
    const { page, button, catalogId } = context
    const { ids } = await seedList(context, '初选')
    await page.evaluate(async ({ catalogId, ids }) => {
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '定稿', ids: ids.slice(1) })
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '灯光', rule: { search: '灯影' } })
    }, { catalogId, ids })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    const row = page.getByRole('article').filter({ hasText: '灯影' })
    await noteMenu(page, '删除片段', row)
    const prompt = page.getByRole('dialog', { name: '永久删除片段' })
    await prompt.getByText(/影响 3 份片段清单/).waitFor({ timeout: 1700 })
    await button('永久删除').click()
    await row.waitFor({ state: 'hidden' })
    await openLists(context)
    await button('打开片段清单 初选').click()
    await page.getByText('站台 · 进站', { exact: true }).waitFor()
    assert.equal(await page.getByText('灯影', { exact: true }).count(), 0)
  },
  async pinFrame(context) {
    const { page, button } = context
    await seedList(context, '晴窗')
    await openLists(context)
    await button('打开片段清单 晴窗').click()
    const pin = button('设为清单封面 灯影')
    // Remote stills are intentionally queued and rate limited. Pin only the decoded frame.
    await pin.waitFor({ timeout: 15000 })
    await pin.click()
    const [album] = await waitForValue(() => page.evaluate(() => window.api.notes.playlists()),
      ([a]) => a.pinned, 'use the start frame of another clip')
    assert.match(album.coverPath, /^note_screenshots\//)
    const cover = page.getByAltText('片段清单封面').last()
    await waitForValue(() => cover.getAttribute('src'), src => src?.includes('note_screenshots'), 'stored cover')
    await cover.evaluate(el => el.decode())
  },
  async coverImport(context) {
    const { page, button, field, directory, shot } = context
    const image = path.join(directory, 'cover.png')
    await page.screenshot({ path: image })
    await openLists(context)
    await button('新建片段清单').click()
    await field('清单名称').fill('光影')
    const dialog = page.getByRole('dialog', { name: '新建片段清单' })
    await dialog.locator('input[type=file]').setInputFiles(image, { timeout: 1200 })
    await dialog.locator('img').evaluate(el => el.decode())
    await shot('clip-custom')
    await button('创建').click()
    const card = button('打开片段清单 光影')
    await card.getByAltText('片段清单封面').evaluate(el => el.decode())
    const current = () => page.evaluate(() => window.api.notes.playlists().then(([item]) => item))
    assert.ok((await current()).pinned)
    await card.click()
    await page.getByRole('toolbar', { name: '片段清单操作' }).getByRole('button', { name: '更多' }).click()
    await page.getByRole('menuitem', { name: '编辑清单' }).click()
    await button('恢复自动封面').click()
    await button('保存').click()
    await waitForValue(current, item => !item.pinned, 'revert to automatic cover')
  },
  async autoCover(context) {
    const { page, button } = context
    await seedList(context, '转场')
    await openLists(context)
    const card = button('打开片段清单 转场')
    await card.waitFor()
    const image = card.getByAltText('片段清单封面')
    await image.waitFor({ timeout: 2500 })
    await image.evaluate(img => img.decode())
    assert.match(await image.getAttribute('src'), /^data:image\/jpeg/)
    await card.click()
    await page.getByRole('toolbar', { name: '片段清单操作' }).waitFor({ timeout: 1500 })
    await page.getByAltText('片段清单封面').last().evaluate(img => img.decode())
  },
  async displayShot(context) {
    const { page, button, list, shot } = context
    await screenshotNote(context, '画面记录')
    await openNotesSearch(page)
    await button('查看 2 张截图').click()
    await page.keyboard.press('ArrowRight')
    await page.getByRole('dialog', { name: '查看笔记截图' }).getByText(/CD2.*00:06/).waitFor()
    await button('设为笔记展示图').click()
    await waitForValue(list, result => result.items[0].screenshots[1].display, 'use second for display')
    await page.keyboard.press('Escape')
    await button('查看 2 张截图').click()
    await shot('display-shot')
    await page.getByRole('dialog', { name: '查看笔记截图' }).getByText(/CD2.*00:06/).waitFor()
  },
  async reflectionJump(context) {
    const { page, button, field, list, snapshot } = context
    await openAt(context, 7)
    const { sessionId } = await snapshot()
    await button('书签面板').click()
    await button('记下此刻').click()
    const bookmark = page.getByRole('group', { name: '书签与片段标记轨' }).getByRole('button', { name: /00:07/ })
    await bookmark.waitFor()
    await seekPaused(context, 3)
    await writeReflection(context)
    const text = field('笔记正文')
    await field('笔记标题').fill('镜头变化')
    await text.fill('前景，背景')
    await text.evaluate(el => el.setSelectionRange(2, 2))
    await button('插入图片').click()
    await button('书签与片段').click()
    const choice = page.getByRole('button', { name: /^选择标记 00:07/ })
    await choice.focus()
    await choice.press('Enter')
    await page.getByRole('img', { name: '插图预览' }).waitFor()
    await button('插入正文').click()
    await waitForValue(() => text.inputValue(), value => value.includes('](#1)'), 'picked bookmark')
    const state = await snapshot()
    assert.equal(state.sessionId, sessionId)
    assert.ok(state.paused && Math.abs(state.position - 3) < 0.1)
    assert.equal(await field('笔记标题').inputValue(), '镜头变化')
    assert.equal(await text.inputValue(), '前景![画面 00:07](#1)，背景')
    await button('保存笔记').click()
    await text.waitFor({ state: 'hidden' })
    const reflection = (await list({ kind: 'film' })).items[0]
    assert.equal(reflection.screenshots[0].origin.timeMs, 7000)
    await seekPaused(context, 2)
    await button('编辑笔记').click()
    await text.waitFor()
    assert.equal(await text.inputValue(), '前景![画面 00:07](#1)，背景')
    await button('取消').click()
  },
  async insertFrame(context) {
    const { page, button, field, list, shot } = context
    await openAt(context, 3)
    await writeReflection(context)
    const editor = page.getByRole('dialog', { name: '新建笔记', exact: true })
    const text = field('笔记正文')
    await text.fill('开场的配色很鲜明。三秒。')
    await text.evaluate(el => el.setSelectionRange(9, 9))
    await insertFrame(context, 1)
    const marker = '![画面 00:03](#1)'
    assert.equal(await text.inputValue(), '开场的配色很鲜明。' + marker + '三秒。')
    assert.ok(await text.evaluate(el => el === document.activeElement))
    await page.keyboard.insertText('这里停留了')
    assert.equal(await text.inputValue(), '开场的配色很鲜明。' + marker + '这里停留了三秒。')
    assert.equal(await button('插入附件').count(), 0)
    assert.doesNotMatch(await editor.innerText(), /附件|撤销移除|关联信息/)
    await shot('inline-edit', editor)
    await button('预览').click()
    const preview = page.getByRole('region', { name: '正文预览' })
    await preview.locator('img').evaluate(async image => {
      await image.decode()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.equal(await preview.locator('img').count(), 1)
    await shot('inline-preview', editor)
    await button('保存笔记').click()
    await editor.waitFor({ state: 'hidden' })
    const saved = (await list()).items[0]
    assert.equal(saved.screenshots.length, 1)
    assert.equal(saved.body, '开场的配色很鲜明。![画面 00:03](attachments/' + saved.screenshots[0].id + '.jpg)这里停留了三秒。')
    const panel = page.getByRole('region', { name: '笔记', exact: true })
    await panel.getByRole('button', { name: '查看截图 1' }).click()
    await page.getByRole('dialog', { name: '查看笔记截图' }).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await panel.locator('article img').count(), 1)
  },
  async related(context) {
    const { page, field, button, second, catalogId, shot } = context
    await page.evaluate(async ({ catalogId, second }) => {
      const source = await window.api.notes.source({ videoId: second.videoId, resourceId: second.resourceId })
      const sample = '[窗口](javdex-note:' + source.key + '/' + second.videoId + '/' + second.resourceId + '/00:04)'
      await window.api.notes.create(catalogId, { videoId: second.videoId, body: sample + '、' + sample + ' 和 `' + sample + '`' })
    }, { catalogId, second })
    await openNotesSearch(page)
    await button('编辑笔记').click()
    const summary = page.locator('summary').filter({ hasText: '关联信息' })
    await summary.waitFor({ timeout: 1400 })
    assert.equal(await summary.evaluate(el => el.parentElement.open), false)
    assert.ok((await field('笔记标题').boundingBox()).y < (await field('笔记正文').boundingBox()).y)
    assert.equal(await field('起点').count(), 0)
    await summary.click()
    const details = page.locator('details').filter({ hasText: '关联信息' })
    await details.getByText('正文时间引用 · 2', { exact: true }).waitFor()
    assert.equal(await details.getByRole('button', { name: '回看 00:04' }).count(), 2)
    assert.doesNotMatch(await details.innerText(), /附件/)
    await shot('related')
  },
  async linkModes(context) {
    const { page, catalogId, second, control, button, snapshot } = context
    await page.evaluate(async ({ catalogId, second }) => {
      const source = await window.api.notes.source({ videoId: second.videoId, resourceId: second.resourceId })
      const body = '[运镜](javdex-note:' + source.key + '/' + second.videoId + '/' + second.resourceId + '/00:03-00:06)'
      await window.api.notes.create(catalogId, { videoId: second.videoId, body })
    }, { catalogId, second })
    await openNotesSearch(page)
    await button('时间引用选项').click({ timeout: 1500 })
    await button('循环回看此段').click()
    await waitForState(page, s => s?.clip?.mode === 'loop' && !s.seeking && s.position >= 3, 'loop linked range')
    assert.equal((await snapshot()).recordingProgress, false)
    await control({ kind: 'stop' })
    await button('回看 00:03–00:06').click({ button: 'right' })
    await button('从这里正常播放').click()
    await waitForState(page, s => s?.phase === 'playing' && !s.seeking && s.position >= 3 && s.position < 4, 'normal jump')
    assert.equal((await snapshot()).clip, undefined)
    await control({ kind: 'stop' })
  },
  async queueReference(context) {
    const { page, button, field, second, city, catalogId, snapshot, control } = context
    const { list, ids } = await seedList(context, '回看测试')
    const started = await page.evaluate(async ({ catalogId, id, noteId, city }) => {
      const note = await window.api.notes.get(noteId)
      const source = await window.api.notes.source({ videoId: city.videoId, resourceId: city.resourceId })
      const body = '[夜景](javdex-note:' + source.key + '/' + city.videoId + '/' + city.resourceId + '/00:04)'
      await window.api.notes.create(catalogId, { videoId: note.videoId, title: '夜景感想', body })
      const notes = await window.api.notes.queue({ playlistId: id })
      return window.api.playback.playNotes({ catalogId, mode: 'queue', playlistId: id, notes })
    }, { catalogId, id: list.id, noteId: ids[0], city })
    assert.ok(started.ok, started.error)
    await waitForState(page, s => s?.clip?.mode === 'queue' && s.phase === 'playing' && !s.seeking, 'playing list')
    await control({ kind: 'pause', paused: true })
    const section = await openPlayingFilm(context)
    await section.getByRole('button', { name: '编辑笔记' }).click()
    await field('笔记标题').fill('留在本机')
    await button('预览').click()
    await page.getByRole('region', { name: '正文预览' }).getByRole('button', { name: '回看 00:04' }).click()
    const dialog = page.getByRole('dialog', { name: '回看将退出当前连播' })
    await dialog.waitFor({ timeout: 1500 })
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    const same = await snapshot()
    assert.equal(same.target.resourceId, second.resourceId)
    assert.equal(same.clip.playlistId, list.id)
    await page.getByRole('region', { name: '正文预览' }).getByRole('button', { name: '回看 00:04' }).click()
    await button('退出连播并回看').click()
    await waitForState(page, s => s?.target.resourceId === city.resourceId && s.clip?.point, 'left list')
    assert.equal(await button('返回原位置').count(), 0)
    await control({ kind: 'stop' })
    assert.equal(await field('笔记标题').inputValue(), '留在本机')
    await button('取消').click()
    await openDrafts(page)
    await page.getByText('留在本机', { exact: true }).waitFor()
  },
  async fixLink(context) {
    const { page, button, second, catalogId, field, list } = context
    const old = '[旧镜头](javdex-note:' + 'c'.repeat(32) + '/' + second.videoId + '/' + second.resourceId + '/00:04)'
    await page.evaluate(async ({ catalogId, second, old }) => {
      await window.api.notes.create(catalogId, { videoId: second.videoId, title: '对照', body: old + ' 与 ' + old })
    }, { catalogId, second, old })
    await openNotesSearch(page)
    await button('编辑笔记').click()
    await button('预览').click()
    const region = page.getByRole('region', { name: '正文预览' })
    await region.getByText(/不可定位/).first().waitFor()
    assert.equal(await region.getByRole('button', { name: '回看 00:04' }).first().isEnabled(), false)
    await region.getByRole('button', { name: '修改时间引用' }).nth(1).click({ timeout: 1600 })
    assert.equal(await button('更新引用').isEnabled(), false, 'invalid source needs explicit user selection')
    await field('引用分盘').click()
    await page.getByRole('option', { name: /双盘版.*CD1/ }).click()
    await field('引用起点').fill('00:05.125')
    await field('引用文字').fill('新的位置')
    await button('更新引用').click()
    await button('保存笔记').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    const note = (await list()).items[0]
    assert.ok(note.body.startsWith(old + ' 与 [新的位置]('))
    assert.ok(note.body.endsWith('/00:05.125)'))
    await button('回看 00:05.125').waitFor()
  },
  async copyTime(context) {
    const { page, button, second, catalogId, field } = context
    await page.evaluate(async ({ catalogId, second }) => {
      await window.api.notes.create(catalogId, { videoId: second.videoId, resourceId: second.resourceId,
        title: '构图', startMs: 7001, endMs: 9010 })
      await window.api.notes.create(catalogId, { videoId: second.videoId, title: '画面分析' })
      navigator.clipboard.writeText = async text => { window.copiedTime = text }
    }, { catalogId, second })
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await noteMenu(page, '复制时间引用', page.getByRole('article').filter({ hasText: '构图' }))
    const markdown = await waitForValue(() => page.evaluate(() => window.copiedTime), Boolean, 'copied time link')
    assert.match(markdown, /Synthetic video 1.*双盘版.*CD2.*00:07.001–00:09.01.*javdex-note:/)
    await openNotesSearch(page)
    await page.getByRole('article').filter({ hasText: '画面分析' }).getByRole('button', { name: '编辑笔记' }).click()
    await field('笔记正文').fill('02:15 ' + markdown + ' ![网络图片](https://example.invalid/a.png) [链接](https://example.invalid)')
    await button('预览').click()
    const region = page.getByRole('region', { name: '正文预览' })
    await button('回看 00:07.001–00:09.01').waitFor()
    assert.equal(await region.locator('img, a').count(), 0)
  },
  async referenceDialog(context) {
    const { app, page, first, second, city, catalogId, field, button, shot } = context
    await page.evaluate(async ({ first, second, city, catalogId }) => {
      for (let i = 1; i <= 13; i++) {
        const { videoId, resourceId } = i <= 3 ? first : second
        await window.api.notes.create(catalogId, { videoId, resourceId, startMs: i * 1000,
          ...(i % 2 ? { body: i === 1 ? '列车进站' : '站台 ' + i } :
            { title: '车窗外的夜景 ' + i, endMs: i * 1000 + 1500, tags: ['转场'] }) })
      }
      await window.api.notes.create(catalogId, { videoId: city.videoId, resourceId: city.resourceId, startMs: 0, body: '另一部影片' })
    }, { first, second, city, catalogId })
    await openAt(context, 7)
    await writeReflection(context)
    const win = await app.browserWindow(page)
    const dialog = page.getByRole('dialog', { name: '插入时间引用', exact: true })
    const geometry = () => dialog.evaluate(el => [el, el.querySelector('header'), el.querySelector('[aria-label="引用文字"]'),
      el.querySelector('[data-modal-part="actions"]')].map(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return [x, y, width, height]
    }))
    for (const [width, height, theme] of [[1440, 900, 'graphite'], [1000, 640, 'light']]) {
      await win.evaluate((w, size) => w.setSize(...size), [width, height])
      await page.waitForFunction(w => Math.abs(window.innerWidth - w) < 4, width)
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await button('插入时间引用').click()
      await dialog.getByText('00:07', { exact: true }).waitFor()
      const baseline = await geometry()
      await shot('reference-position-' + theme, dialog)
      await button('书签与片段').click()
      await button('选择标记 列车进站').click()
      await button('选择标记 车窗外的夜景 2').click()
      await waitForValue(() => button('插入引用').isEnabled(), Boolean, 'selected clip resolved')
      assert.equal(await button('选择标记 列车进站').getAttribute('aria-pressed'), 'false')
      assert.deepEqual(await geometry(), baseline)
      await shot('reference-notes-' + theme, dialog)
      await dialog.getByRole('button', { name: '下一页' }).click()
      await button('选择标记 站台 13').waitFor()
      assert.equal(await button('插入引用').isEnabled(), false)
      await field('查找书签与片段').fill('另一部影片')
      await dialog.getByText('本片中没有匹配的书签或片段').waitFor()
      assert.deepEqual(await geometry(), baseline)
      await field('查找书签与片段').fill('进站')
      await button('选择标记 列车进站').click()
      await button('手动指定').click()
      await field('引用起点').fill('00:20')
      await field('引用终点').fill('00:10')
      await dialog.getByRole('alert').waitFor()
      assert.deepEqual(await geometry(), baseline)
      await shot('reference-manual-' + theme, dialog)
      await button('更换影片').click()
      await field('按影片查找').fill('PLAYBACK-')
      await button('PLAYBACK-1 · Synthetic video 1').waitFor()
      assert.deepEqual(await geometry(), baseline)
      await button('书签与片段').click()
      await button('选择标记 列车进站').waitFor()
      assert.equal(await button('选择标记 列车进站').getAttribute('aria-pressed'), 'true')
      await button('插入引用').click()
      assert.match(await field('笔记正文').inputValue(), /双盘版 · CD1 · 00:01/)
    }
  },
  async manualLink(context) {
    const { page, field, button, city, control, shot } = context
    await openAt(context, 2, city)
    await writeReflection(context)
    await button('插入时间引用').click()
    await button('手动指定').click({ timeout: 1200 })
    await button('更换影片').click()
    await field('按影片查找').fill('PLAYBACK-1')
    await button('PLAYBACK-1 · Synthetic video 1').click()
    await field('引用分盘').click()
    await page.getByRole('option', { name: /双盘版.*CD1/ }).click()
    await field('引用起点').fill('00:01.123')
    await field('引用终点').fill('00:33')
    assert.equal(await button('插入引用').isEnabled(), false)
    await field('引用终点').fill('00:02.456')
    await shot('reference')
    await button('插入引用').click()
    const markdown = await field('笔记正文').inputValue()
    assert.match(markdown, /Synthetic video 1.*双盘版.*CD1.*00:01.123–00:02.456/)
    assert.equal(markdown.includes('file:'), false)
    await control({ kind: 'stop' })
  },
  async copiedInterval(context) {
    const { page, second, city, button, field, catalogId, list, control } = context
    const copied = await page.evaluate(async ({ second, city, catalogId }) => {
      const ref = await window.api.notes.create(catalogId, { videoId: second.videoId, resourceId: second.resourceId,
        title: '窗前', startMs: 3200, endMs: 5500 })
      await window.api.notes.create(catalogId, { videoId: second.videoId, title: '看片日记' })
      await window.api.notes.create(catalogId, { videoId: city.videoId, resourceId: city.resourceId,
        body: '窗前 · 其他影片', startMs: 3100 })
      return ref
    }, { second, city, catalogId })
    await openNotesSearch(page)
    const article = page.locator('article').filter({ hasText: '看片日记' })
    await article.getByRole('button', { name: '编辑笔记' }).click()
    await button('插入时间引用').click()
    await button('书签与片段').click({ timeout: 1500 })
    await field('查找书签与片段').fill('窗前')
    await button('选择标记 窗前').click()
    assert.equal(await button('选择标记 窗前 · 其他影片').count(), 0)
    assert.equal(await button('选择标记 窗前').getAttribute('aria-pressed'), 'true')
    await button('插入引用').click()
    const body = await field('笔记正文').inputValue()
    assert.match(body, /双盘版.*CD2.*00:03.2–00:05.5/)
    assert.equal(body.includes(copied.id), false)
    await button('保存笔记').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    await page.evaluate(async ({ catalogId, copied }) => {
      const edited = await window.api.notes.update(catalogId, copied, { title: '已改名', startMs: 4800 })
      await window.api.notes.purge(catalogId, edited)
    }, { catalogId, copied })
    await page.reload()
    assert.equal((await list({ videoId: second.videoId })).total, 1)
    await button('回看 00:03.2–00:05.5').click()
    await waitForState(page, s => s?.target.resourceId === second.resourceId && s.clip?.startMs === 3200 &&
      s.clip.endMs === 5500 && s.phase === 'playing', 'copy remains fixed')
    await control({ kind: 'stop' })
  },
  async timeMarkup(context) {
    const { page, field, button, control, list, shot } = context
    await openAt(context, 7)
    await writeReflection(context)
    await field('笔记正文').fill('普通 02:15 保留文字，见 ')
    await button('插入时间引用').click({ timeout: 1200 })
    await button('当前时间').click()
    await button('插入引用').click()
    const text = await field('笔记正文').inputValue()
    assert.match(text, /^普通 02:15 保留文字，见 \[00:07\]\(javdex-note:[^)]*00:07\)$/)
    await button('预览').click()
    const preview = page.getByRole('region', { name: '正文预览' })
    assert.equal(await preview.getByRole('button', { name: '回看 02:15' }).count(), 0)
    const link = preview.getByRole('button', { name: '回看 00:07', exact: true })
    await waitForValue(() => link.isEnabled(), Boolean, 'original disc resolved')
    assert.match(await link.getAttribute('title'), /双盘版.*CD2/)
    await shot('note-time')
    await button('保存笔记').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    await control({ kind: 'stop' })
    const { items, total } = await list()
    assert.equal(total, 1)
    assert.equal(items[0].body, text)
    await openNotesSearch(page)
    await button('回看 00:07').click()
    await waitForState(page, s => s?.clip?.point && s.clip.startMs === 7000, 'fixed time from body')
    await control({ kind: 'stop' })
  },
  async locateFrame(context) {
    const { page, button, second, control } = context
    const original = await screenshotNote(context, '回看剧照', [6])
    await openNotesSearch(page)
    await button('查看 1 张截图').click()
    await button('定位到原画面').click({ timeout: 1600 })
    await waitForState(page, s => s?.clip?.point && s.clip.startMs === 6000 && s.target.resourceId === second.resourceId &&
      s.position >= 6 && s.position < 7 && !s.seeking, 'locate original frame')
    await control({ kind: 'stop' })
    assert.ok(original.screenshots[0].origin.key)
  },
  async clipExit({ page, button, catalogId, second, control, shot }) {
    const note = await page.evaluate(({ catalogId, second }) => window.api.notes.create(catalogId, {
      videoId: second.videoId, resourceId: second.resourceId, startMs: 2000, endMs: 10000, title: '车窗'
    }), { catalogId, second })
    const start = async () => {
      const result = await page.evaluate(command => window.api.playback.playNotes(command), { catalogId, mode: 'once', notes: [note] })
      assert.ok(result.ok, result.error)
      return waitForState(page, s => s?.clip?.mode === 'once' && s.phase === 'playing' && !s.seeking && s.position > 2, 'play a clip')
    }
    const group = page.getByRole('group', { name: '片段播放' })
    const playing = await start()
    await button('退出片段模式').waitFor()
    assert.equal(await group.getByRole('button').count(), 1)
    await shot('exit-only', group)
    await button('退出片段模式').click()
    await waitForState(page, s => s?.sessionId === playing.sessionId && !s.clip && !s.paused && s.position > playing.position, 'exit while playing')
    await start()
    await control({ kind: 'pause', paused: true })
    await seekPaused({ page, control }, 5)
    await control({ kind: 'presentation', value: 'docked' })
    await button('播放 更多操作').click()
    await page.getByRole('menuitem', { name: '退出片段模式' }).click()
    await waitForState(page, s => s?.phase === 'paused' && !s.clip && Math.abs(s.position - 5) < 0.1, 'exit from the dock while paused')
    await control({ kind: 'presentation', value: 'expanded' })
    await start()
    await control({ kind: 'seek', seconds: 9.6 })
    await waitForState(page, s => s?.clip?.ended && s.paused && !s.seeking, 'stop at the clip end')
    await button('退出片段模式').click()
    await waitForState(page, s => s?.phase === 'paused' && !s.clip && Math.abs(s.position - 10) < 0.1, 'stay paused at the clip end')
    await control({ kind: 'pause', paused: false })
    await waitForState(page, s => s?.phase === 'playing' && s.position > 10.2, 'resume beyond the former clip end')
    await control({ kind: 'stop' })
  },
  async fixedTime(context) {
    const { page, control, button, second, catalogId, snapshot } = context
    const query = { videoId: second.videoId, resourceId: second.resourceId }
    const source = await page.evaluate(input => window.api.notes.source(input), query)
    const reference = { ...query, key: source.key, startMs: 27920 }
    const play = input => page.evaluate(command => window.api.playback.playNotes(command), input)
    const command = { mode: 'once', notes: [], catalogId, reference }
    assert.equal((await play({ ...command, reference: { ...reference, key: 'c'.repeat(32) } })).ok, false)
    const result = await play(command)
    assert.ok(result.ok, result.error)
    await waitForState(page, s => s?.phase === 'playing' && !s.seeking && s.position >= 27.9, 'fixed point')
    await page.getByText(/时间回看 · 00:27.92/).first().waitFor({ timeout: 1500 })
    await waitForState(page, s => s?.phase === 'paused' && s.clip?.ended, 'point stops at EOF')
    assert.equal((await snapshot()).recordingProgress, false)
    await button('退出回看').click()
    await waitForState(page, s => s && !s.clip && s.paused, 'leave time review paused at the end')
    await control({ kind: 'stop' })
  },
  async frameClock(context) {
    const { page, catalogId, control, snapshot } = context
    await openAt(context, 5)
    const { sessionId } = await snapshot()
    await context.app.evaluate(() => {
      globalThis.captureRoutes = []
      process.getBuiltinModule('node:diagnostics_channel').channel('javdex.playback.note-capture')
        .subscribe(route => globalThis.captureRoutes.push(route))
    })
    await control({ kind: 'pause', paused: false })
    await waitForState(page, s => s?.phase === 'playing' && s.position > 5.4, 'running frame clock')
    const frames = await page.evaluate(async ({ catalogId, sessionId }) => {
      const surface = document.querySelector('[data-playback-surface]')
      function frameNo(img) {
        const w = img.videoWidth || img.width
        const h = img.videoHeight || img.height
        const width = Math.min(w, h * 16 / 9)
        const canvas = document.createElement('canvas')
        canvas.width = 100
        canvas.height = 10
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, (w - width) / 2, h / 2 - 5, width, 10, 0, 0, 100, 10)
        const row = ctx.getImageData(0, 5, 100, 1).data
        return Array.from({length: 10}, (_, i) => row[4 * (10 * i + 5)] > 127 ? 2 ** i : 0).reduce((a, b) => a + b, 0)
      }
      const results = []
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve, 107 + i * 23))
        const seen = frameNo(surface)
        const shot = await window.api.playback.captureNote({ sessionId, catalogId, draftId: crypto.randomUUID() })
        const image = new Image()
        image.src = await window.api.notes.draftImage(catalogId, shot.id)
        await image.decode()
        results.push({ seen, actual: frameNo(image), saved: shot.origin.timeMs / 40 })
      }
      return results
    }, { catalogId, sessionId })
    const routes = await context.app.evaluate(() => globalThis.captureRoutes)
    console.log('25 fps frame clock', frames, 'capture routes', routes)
    assert.equal(routes.length, frames.length, 'every successful capture identifies the source of the frame')
    assert.ok(routes.every(route => ['live', 'independent'].includes(route)))
    assert.ok(frames.every(f => f.seen >= 125))
    assert.ok(frames.every(f => Math.abs(f.seen - f.actual) <= 1 && Math.abs(f.saved - f.actual) <= 1))
    await control({ kind: 'stop' })
  },
  async largeFrame(context) {
    await expectStill(context, context.city, [1920, 1080])
    await expectStill(context, context.second, [1080, 1920])
  },
  async highResolution(context) {
    await expectStill(context, context.second, [640, 360])
  },
  async viewer(context) {
    const { app, page, directory, button, list, shot } = context
    const note = await screenshotNote(context, '画面记录')
    const jpeg = path.join(directory, 'still.jpg')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, jpeg)
    await openNotesSearch(page)
    await page.getByText('画面记录', { exact: true }).waitFor()
    assert.equal(await button('查看 2 张截图').count(), 1)
    await button('查看 2 张截图').click()
    const viewer = page.getByRole('dialog', { name: '查看笔记截图', exact: true })
    await viewer.getByText(/双盘版.*CD2.*00:03/).waitFor()
    await page.keyboard.press('ArrowRight')
    await viewer.getByText(/双盘版.*CD2.*00:06/).waitFor()
    await button('原始尺寸').click()
    const displayed = viewer.locator('[data-image-preview-part="image"]')
    await waitForValue(() => displayed.evaluate(img => img.complete && img.naturalWidth), n => n > 0, 'original frame decoded')
    const naturalWidth = await displayed.evaluate(img => img.naturalWidth)
    await button('适应窗口').click()
    await waitForValue(() => displayed.evaluate(img => img.getBoundingClientRect().width),
      width => width > naturalWidth, 'fit a small frame to the viewport', 1000)
    // Inspect the real ClipboardItem without overwriting the user's clipboard.
    const intercepted = await app.evaluate(({ clipboard }) => {
      const capture = async ([item]) => {
        const blob = await item.getType('image/png')
        globalThis.notePreviewBytes = [...new Uint8Array(await blob.arrayBuffer()).slice(0, 4)]
      }
      clipboard.write = capture
      return clipboard.write === capture
    })
    assert.ok(intercepted)
    await button('复制图片').click()
    await waitForValue(() => app.evaluate(() => globalThis.notePreviewBytes), bytes => Array.isArray(bytes), 'image clipboard', 2000)
    assert.deepEqual(await app.evaluate(() => globalThis.notePreviewBytes), [137, 80, 78, 71])
    await page.getByRole('dialog', { name: '查看笔记截图' }).getByText(/CD2.*00:06/).waitFor()
    await button('设为笔记展示图').click()
    await waitForValue(list, result => result.items[0].screenshots[1].display, 'use second for display')
    await shot('note-viewer')
    await button('保存图片').click()
    await page.getByText(/未加密.*JPEG/).waitFor()
    await button('保存到本机').click()
    await page.getByRole('dialog', { name: '保存原图' }).waitFor({ state: 'hidden' })
    await waitForValue(() => viewer.evaluate(element => !element.inert), Boolean, 'focus returned to viewer')
    await waitForValue(() => fs.existsSync(jpeg), Boolean, 'original exported')
    const file = fs.readFileSync(jpeg)
    assert.equal(file.length, note.screenshots[1].bytes)
    assert.equal(file.readUInt16BE(), 0xffd8)
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
  },
  async inlineFrames(context) {
    const { page, field, button, list, control } = context
    await openAt(context, 7)
    await writeReflection(context)
    await insertFrame(context, 1)
    await seekPaused(context, 8)
    await insertFrame(context, 2)
    const text = field('笔记正文')
    assert.equal(await text.inputValue(), '![画面 00:07](#1)![画面 00:08](#2)')
    await text.fill('![车窗](#2) ![车站全景](#1) ![站台](#1)')
    await button('预览').click()
    const preview = page.getByRole('region', { name: '正文预览' })
    assert.equal(await preview.getByRole('img').count(), 3)
    await preview.getByRole('button', { name: '查看截图 2' }).first().click()
    await button('设为笔记展示图').click()
    await page.keyboard.press('Escape')
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const note = (await list()).items[0]
    assert.deepEqual(note.screenshots.map(s => s.origin.timeMs), [8000, 7000])
    assert.equal(note.screenshots[1].display, true)
    assert.equal(note.body.split(note.screenshots[1].id).length, 3)
    await control({ kind: 'stop' })
    await openNotesSearch(page)
    await button('编辑笔记').click()
    assert.equal(await text.inputValue(), '![车窗](#1) ![车站全景](#2) ![站台](#2)')
    await text.fill('![车窗](#1)')
    await button('保存笔记').click()
    await text.waitFor({ state: 'hidden' })
    const after = (await list()).items[0]
    assert.equal(after.screenshots.length, 1)
    assert.ok(!after.body.includes(note.screenshots[1].id))
  },
  async drafts(context) {
    const { page, button, field, list, shot, control } = context
    await openAt(context, 3)
    await writeReflection(context)
    await field('笔记标题').fill('回看列车')
    await insertFrame(context, 1)
    await button('取消').click()
    await control({ kind: 'stop' })
    await page.reload()
    await openDrafts(page)
    const drafts = page.getByRole('region', { name: '未完成草稿' })
    await drafts.getByText('回看列车', { exact: true }).waitFor()
    await shot('drafts')
    await button('继续编辑 笔记').click()
    assert.equal(await field('笔记标题').inputValue(), '回看列车')
    assert.equal(await field('笔记正文').inputValue(), '![画面 00:03](#1)')
    assert.ok(await button('插入图片').isEnabled())
    await button('保存笔记').click()
    const saved = await waitForValue(list, notes => notes.items[0]?.screenshots?.length === 1, 'save a recovered reflection')
    assert.equal(saved.items[0].startMs, null)
    await waitForDrafts(context, 0)
    await drafts.getByText('没有未完成的草稿', { exact: true }).waitFor()
    await button('未完成草稿 0').waitFor()
    await button('需要处理 0').click()
    await button('全部问题').waitFor()
  },
  async rangeShots(context) {
    const { page, button, field, control, list } = context
    await openAt(context, 2)
    await markRange(context, 2, 7)
    assert.equal(await button('插入图片').count(), 0)
    assert.equal(await button('插入时间引用').count(), 0)
    await field('备注').pressSequentially('sino')
    await field('片段封面位置').press('End')
    assert.equal(await field('片段封面位置').inputValue(), '6999')
    await button('保存片段').click()
    const saved = await waitForValue(list, notes => notes.total === 1, 'saved clip without attachments')
    assert.equal(saved.items[0].body, 'sino')
    assert.equal(saved.items[0].coverMs, 6999)
    assert.equal(saved.items[0].screenshots, undefined)
    await page.keyboard.press('s')
    await waitForDrafts(context, 0)
    await control({ kind: 'stop' })
  },
  async frameCommit(context) {
    const { page, snapshot, control, second, catalogId, list } = context
    await openAt(context, 5)
    const { sessionId } = await snapshot()
    const captured = await page.evaluate(({ sessionId, catalogId }) =>
      window.api.playback.captureNote({ sessionId, catalogId, draftId: crypto.randomUUID() }), { sessionId, catalogId })
    await control({ kind: 'stop' })
    const submission = { id: captured.id, op: await page.evaluate(() => crypto.randomUUID()), catalogId, videoId: second.videoId }
    const submit = () => page.evaluate(async ({ id, catalogId, op, videoId }) => {
      const shots = await window.api.notes.stageDraftShots(catalogId, [id], op)
      return window.api.notes.create(catalogId, { videoId, screenshots: shots }, op)
    }, submission)
    const result = await submit()
    await page.reload()
    await page.waitForFunction(() => document.querySelector('nav'))
    assert.deepEqual(await submit(), result)
    const saved = await list({ hasScreenshots: true })
    assert.equal(saved.total, 1)
    assert.equal(saved.items[0].screenshots.length, 1)
    assert.deepEqual(saved.items[0].screenshots[0].origin, captured.origin)
  },
  async frame(context) {
    const { page, snapshot, control, second, catalogId, list } = context
    await openAt(context, 5)
    const { sessionId } = await snapshot()
    const captured = await page.evaluate(({ sessionId, catalogId }) =>
      window.api.playback.captureNote({ sessionId, catalogId, draftId: crypto.randomUUID() }), { sessionId, catalogId })
    assert.equal(captured.origin.resourceId, second.resourceId)
    assert.equal(captured.origin.partNumber, 2)
    assert.equal(captured.origin.versionLabel, '双盘版')
    assert.equal(captured.origin.timeMs, 5000)
    assert.ok(captured.bytes > 1000)
    assert.equal((await snapshot()).position, 5)
    assert.equal((await list()).total, 0)
    await control({ kind: 'stop' })
    await page.reload()
    await page.waitForFunction(() => document.querySelector('nav'))
    const existing = await page.evaluate(id => window.api.notes.draftShots(id), catalogId)
    assert.deepEqual(existing, [captured])
    const data = await page.evaluate(({ catalogId, id }) => window.api.notes.draftImage(catalogId, id), { catalogId, id: captured.id })
    assert.match(data, /^data:image\/jpeg;base64,/)
    const jpeg = Buffer.from(data.split(',')[1], 'base64')
    assert.equal(jpeg.length, captured.bytes)
    assert.equal(jpeg.readUInt16BE(), 0xffd8)
    await assert.rejects(page.evaluate(id => window.api.notes.draftImage(crypto.randomUUID(), id), captured.id))
    await page.evaluate(({ catalogId, id }) => window.api.notes.discardDraftShots(catalogId, [id]), { catalogId, id: captured.id })
    assert.deepEqual(await page.evaluate(id => window.api.notes.draftShots(id), catalogId), [])
  },
  async audition(context) {
    const { page, field, button, list, control } = context
    await openAt(context, 2)
    await markRange(context, 2, 6)
    await field('备注').fill('先试播再保存')
    assert.equal(await button('仅播放此段').count(), 1)
    await button('仅播放此段').click()
    await waitForState(page, s => s?.clip?.mode === 'once' && s.phase === 'playing', 'audition without saving')
    assert.equal((await list()).total, 0)
    await button('返回原位置').click()
    await waitForState(page, s => !s?.clip && s?.phase === 'paused' && s?.position >= 5.9, 'return to editing')
    assert.equal(await field('备注').inputValue(), '先试播再保存')
    await button('循环播放').click()
    await waitForState(page, s => s?.clip?.mode === 'loop' && s.phase === 'playing', 'loop unsaved range')
    await button('返回原位置').click()
    await button('保存片段').click()
    await field('备注').waitFor({ state: 'hidden' })
    assert.equal((await list()).items[0].body, '先试播再保存')
    await control({ kind: 'stop' })
  },
  async captureRange(context) {
    const { page, button, field, control, list, catalogId } = context
    const dest = await page.evaluate(id => window.api.notes.changePlaylist(id, { action: 'create', name: '轨道' }), catalogId)
    await openAt(context, 2)
    await markRange(context, 2, 6)
    assert.equal(await button('加入清单').count(), 1)
    await button('加入清单').click()
    await field('轨道').check()
    await page.getByRole('dialog', { name: /加入片段清单/ }).getByRole('button', { name: '取消' }).click()
    assert.equal((await list()).total, 0)
    await field('片段标题').fill('列车进站')
    await button('保存并加入清单').click()
    await field('轨道').check()
    await button('保存并加入').click()
    await field('片段标题').waitFor({ state: 'hidden' })
    const item = (await list({ playlistId: dest.id })).items[0]
    assert.deepEqual([item.title, item.startMs, item.endMs], ['列车进站', 2000, 6000])
    await markRange(context, 2, 6)
    await button('加入清单').click()
    await button('复用 列车进站').click()
    assert.ok(await field('轨道').isChecked())
    await button('完成').click()
    assert.equal((await list()).total, 1)
    await markRange(context, 2, 6)
    await button('加入清单').click()
    await button('新建片段').click()
    await field('轨道').check()
    await button('保存并加入').click()
    await field('片段标题').waitFor({ state: 'hidden' })
    assert.equal((await list({ playlistId: dest.id })).total, 2)
    await control({ kind: 'stop' })
  },
  async saveQueue(context) {
    const { page, button, field, snapshot, control } = context
    await seedList(context, '暂存素材')
    await page.locator('nav').getByText('片段', { exact: true }).click()
    for (const title of ['站台 · 离站', '灯影']) {
      await page.getByRole('article').filter({ hasText: title }).hover()
      await field('选择 ' + title).check()
    }
    await button('播放所选').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.total === 2, 'temporary queue')
    await button('播放队列').click()
    await button('关闭队列').waitFor()
    await button('保存队列为清单').waitFor()
    const initial = await snapshot()
    await button('保存队列为清单').click()
    await field('清单名称').fill('从临时连播保存')
    await button('创建').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    assert.equal((await snapshot()).sessionId, initial.sessionId)
    const notes = await page.evaluate(async id => {
      const list = (await window.api.notes.playlists()).find(l => l.name === '从临时连播保存')
      const order = (await window.api.playback.noteQueue(id)).notes
      const saved = await window.api.notes.queue({ playlistId: list.id })
      return [order.map(n => n.id), saved.map(n => n.id)]
    }, initial.sessionId)
    assert.deepEqual(notes[0], notes[1])
    await button('第 1 段 站台 · 离站').waitFor()
    await control({ kind: 'stop' })
  },
  async queueEdit(context) {
    const { button, page, control, shot } = context
    const { list, ids } = await seedList(context, '本次编排')
    await openLists(context)
    await button('打开片段清单 本次编排').click()
    await button('灯影').click()
    const start = await waitForState(page, s => s?.phase === 'playing' && s.clip?.index === 1, 'start in middle')
    await control({ kind: 'pause', paused: true })
    await button('播放队列').click()
    const queue = page.getByRole('complementary', { name: '播放队列' })
    const search = queue.getByRole('searchbox')
    await search.fill('站台')
    await queue.getByText('匹配 2 段').waitFor()
    assert.equal(await queue.locator('[title="拖动调序"]').count(), 0)
    await queue.getByRole('button', { name: '定位当前片段' }).click()
    await queue.locator('[data-film-row="1"][aria-current]').waitFor()
    const first = queue.locator('[data-film-row="0"] [title="拖动调序"]')
    const last = queue.locator('[data-film-row="2"]')
    await first.hover()
    const bounds = await last.boundingBox()
    await page.mouse.down()
    await page.mouse.move(bounds.x + 24, bounds.y + bounds.height - 6, { steps: 12 })
    await queue.locator('[data-drop="after"]').waitFor()
    await page.mouse.up()
    await waitForState(page, s => s?.sessionId === start.sessionId && s.paused && s.clip?.index === 0, 'drag preserves current clip')
    const order = await page.evaluate(id => window.api.playback.noteQueue(id), start.sessionId)
    assert.deepEqual(order.originalIds, [ids[1], ids[2], ids[0]])
    await button('移出第 2 段').click()
    await waitForState(page, s => s?.clip?.total === 2 && s.clip.noteId === ids[1], 'remove next')
    await button('第 2 段 站台 · 进站').waitFor()
    await shot('clip-queue-edited')
    await page.getByRole('dialog', { name: '内置播放器' }).getByRole('button', { name: '返回', exact: true }).click()
    await page.getByRole('region', { name: '内置播放器' }).waitFor()
    await button('播放队列').click()
    await queue.locator('[data-film-row="0"][aria-current]').waitFor()
    const panel = await queue.boundingBox()
    assert.ok(panel.height < await page.evaluate(() => innerHeight / 2), 'two clips use a compact panel')
    await shot('clip-queue-docked')
    await button('移出第 1 段').click()
    await waitForState(page, s => s?.clip?.total === 1 && s.clip.noteId === ids[0] && s.paused, 'remove current while paused')
    await button('移出第 1 段').click()
    await waitForState(page, s => !s, 'remove last')
    const source = await page.evaluate(id => window.api.notes.queue({ playlistId: id }), list.id)
    assert.deepEqual(source.map(row => row.id), ids)
  },
  async resume(context) {
    const { button, page, shot, control, catalogId } = context
    const { list, ids } = await seedList(context, '续播')
    await openLists(context)
    await button('打开片段清单 续播').click()
    await button('灯影').waitFor()
    await button('灯影').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.index === 1, 'start in middle')
    assert.equal(await button('播放队列').count(), 1)
    await button('播放队列').click()
    await page.getByText('剩余 1 段', { exact: false }).waitFor()
    const queue = page.getByRole('complementary', { name: '播放队列' })
    assert.equal(await queue.getByRole('checkbox').count(), 0)
    assert.equal(await queue.locator('[draggable=true]').count(), 0)
    await shot('clip-queue')
    await queue.getByRole('button', { name: '第 3 段 站台 · 离站' }).click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.index === 2, 'pick a row')
    await button('上一段').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.index === 1, 'previous clip')
    await control({ kind: 'seek', seconds: 8 })
    await waitForState(page, s => s?.position >= 8 && !s.seeking, 'within clip')
    await control({ kind: 'stop' })
    await button('继续播放').click()
    const live = await waitForState(page, s => s?.phase === 'playing' && s.clip?.noteId === ids[1] && s.position >= 2.5, 'resume note')
    assert.ok(live.position < 4)
    await control({ kind: 'stop' })
    await page.evaluate(({ catalogId, ids, list }) => window.api.notes.changePlaylist(catalogId,
      { action: 'remove', playlist: list, ids: [ids[1]] }), { catalogId, ids, list })
    await button('继续播放').click()
    await page.getByText('上次播放的片段已不在当前结果中', { exact: false }).waitFor()
    await button('从头播放').last().click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.noteId === ids[0], 'restart')
    await control({ kind: 'stop' })
    assert.equal(await button('随机播放').count(), 0)
    await button('全部播放').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.mode === 'queue', 'start in previous mode')
    if (!await queue.isVisible()) {
      await button('播放队列').click()
    }
    await button('片段播放模式').click()
    await page.getByRole('option', { name: '随机播放' }).click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.queueMode === 'shuffle', 'shuffle')
    await control({ kind: 'stop' })
    await button('继续播放').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.queueMode === 'shuffle', 'remember shuffle')
    await control({ kind: 'stop' })
  },
  async smart(context) {
    const { page, field, button, catalogId, list, shot } = context
    const { ids } = await seedList(context, '收集')
    await page.locator('nav').getByText('片段', { exact: true }).click()
    await button('筛选').click()
    await field('最短时长（秒）').fill('7')
    for (const tag of ['列车', '转场']) {
      await field('标签 ' + tag).click()
      await page.waitForFunction(name => document.querySelector('[aria-label="' + name + '"]')?.checked, '标签 ' + tag)
    }
    await shot('smart-filter')
    await button('查看结果').click()
    await field('搜索片段').fill('站台')
    await page.locator('article').filter({ hasText: '灯影' }).waitFor({ state: 'hidden' })
    await noteMenu(page, '保存为智能清单')
    await field('清单名称').fill('站台剪影')
    await button('创建').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    const info = () => page.evaluate(async () => (await window.api.notes.playlists()).find(item => item.name === '站台剪影'))
    const current = await info()
    assert.equal(current.total, 2)
    assert.ok(!('favorite' in current.rule))
    assert.equal(current.rule.minDurationMs, 7000)
    assert.equal(current.rule.tags.length, 2)
    assert.equal(current.rule.search, '站台')
    await openLists(context)
    await button('打开片段清单 站台剪影').click()
    const menu = async name => {
      await button('更多').click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    await menu('另存为手动清单')
    await field('清单名称').fill('固定的站台')
    await button('另存').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    await menu('修改筛选条件')
    await button('更新智能清单').waitFor()
    assert.equal(await field('搜索片段').inputValue(), '站台')
    await field('搜索片段').clear()
    await page.locator('article').filter({ hasText: '灯影' }).waitFor()
    await button('更新智能清单').click()
    await button('保存').click()
    await button('灯影').waitFor()
    assert.equal((await info()).total, 3)
    assert.deepEqual(new Set((await list({ playlistId: current.id })).items.map(n => n.id)), new Set(ids))
    const fixed = await page.evaluate(async () => (await window.api.notes.playlists()).find(item => item.name === '固定的站台'))
    assert.equal(fixed.rule, null)
    assert.equal(fixed.total, 2)
    await page.evaluate(({ catalogId, note }) => {
      const { id, generation, revision } = note
      return window.api.notes.update(catalogId, { id, generation, revision }, { tags: [] })
    }, { catalogId, note: (await list({ playlistId: current.id })).items.find(item => item.id === ids[1]) })
    await button('刷新清单').click()
    await button('灯影').waitFor({ state: 'hidden' })
  },
  async sort(context) {
    const { page, field, button, shot } = context
    const { list } = await seedList(context, '画面排序')
    await openLists(context)
    await button('打开片段清单 画面排序').click()
    await button('灯影').waitFor()
    assert.equal(await field('清单内排序').count(), 1)
    await field('清单内排序').click()
    await page.getByRole('option', { name: '创建时间', exact: true }).click()
    await button('保存当前顺序').waitFor()
    await button('片段网格').click()
    await button('片段列表').waitFor()
    await field('搜索清单内片段').fill('站台')
    await button('播放结果 · 2').waitFor()
    assert.ok(await button('保存当前顺序').isDisabled())
    await field('搜索清单内片段').clear()
    await button('筛选').click()
    await field('最短时长（秒）').fill('10')
    assert.equal(await field('笔记截图').count(), 0)
    await button('查看结果').click()
    await button('播放结果 · 0').waitFor()
    await button('清除全部').click()
    await button('全部播放').waitFor()
    assert.ok(await button('片段列表').isVisible(), 'clearing filters retains the selected grid')
    await waitForClipFrames(page)
    const interval = page.getByText('00:03.5–00:13.25', { exact: false }).first()
    assert.ok(await interval.evaluate(el => el.scrollWidth <= el.clientWidth), 'the grid must show both ends of a range')
    await shot('clip-grid')
    const sorted = await page.evaluate(async id => window.api.notes.queue({ playlistId: id, sort: 'created' }), list.id)
    await button('保存当前顺序').click()
    await button('保存当前顺序').waitFor({ state: 'hidden' })
    assert.deepEqual(await page.evaluate(id => window.api.notes.queue({ playlistId: id }), list.id), sorted)
  },
  async move(context) {
    const { page, button, catalogId } = context
    const { list, ids } = await seedList(context, '移动来源')
    const target = await page.evaluate(({ catalogId, ids }) => window.api.notes.changePlaylist(catalogId,
      { action: 'create', name: '移动目标', ids: [ids[1]] }), { catalogId, ids })
    await openLists(context)
    await button('打开片段清单 移动来源').click()
    const select = name => page.getByRole('checkbox', { name: '选择 ' + name, exact: true }).check()
    const order = current => page.evaluate(id => window.api.notes.queue({ playlistId: id }).then(q => q.map(n => n.id)), current.id)
    await select('灯影')
    await select('站台 · 进站')
    assert.equal(await button('移动到').count(), 1)
    for (const action of ['移动到', '复制到', '移动到']) {
      await button(action).click()
      await button('移动目标').click()
      await page.getByText('目标已收录 1 段', { exact: false }).waitFor()
      if (action === '移动到' && (await order(list)).length === 2) {
        await page.getByRole('checkbox', { name: '同时移出来源中已收录的片段' }).check()
      }
      await button(action === '移动到' ? '确认移动' : '确认复制').click()
      await button(action).waitFor({ state: 'hidden' })
      assert.deepEqual(await order(target), [ids[1], ids[0]])
      if ((await order(list)).length === 1) break
      assert.deepEqual(await order(list), ids.slice(1))
      await select('灯影')
    }
    assert.deepEqual(await order(list), [ids[2]])
  },
  async arrange(context) {
    const { page, catalogId, second, button, field } = context
    const { list, ids } = await page.evaluate(async ({ catalogId, second }) => {
      const ids = []
      for (let i = 0; i < 52; i++) {
        const note = await window.api.notes.create(catalogId, { videoId: second.videoId, resourceId: second.resourceId,
          startMs: i * 50, endMs: 5000, title: '编排镜头 ' + i })
        ids.push(note.id)
      }
      const list = await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '镜头顺序', ids })
      return { list, ids }
    }, { catalogId, second })
    await openLists(context)
    await button('打开片段清单 镜头顺序').click()
    await button('编排镜头 0').waitFor()
    const check = number => page.getByRole('checkbox', { name: '选择 编排镜头 ' + number, exact: true })
    assert.equal(await check(1).count(), 1)
    await check(1).check()
    await button('下一页').click()
    await check(50).check()
    await button('移至顶部').click()
    await button('移至顶部').waitFor({ state: 'hidden' })
    const order = () => page.evaluate(id => window.api.notes.queue({ playlistId: id }).then(q => q.map(n => n.id)), list.id)
    assert.deepEqual((await order()).slice(0, 3), [ids[1], ids[50], ids[0]])
    await button('上一页').click()
    await check(1).check()
    await button('移至底部').click()
    await button('移至底部').waitFor({ state: 'hidden' })
    assert.equal((await order()).at(-1), ids[1])
    await page.getByLabel('拖动 编排镜头 0', { exact: true }).dragTo(button('编排镜头 50'))
    await waitForValue(order, rows => rows[0] === ids[0], 'drag to first position')
    await field('搜索清单内片段').fill('镜头 51')
    await button('播放结果 · 1').waitFor()
    await check(51).check()
    assert.ok(await button('移至顶部').isDisabled())
    await button('移出清单').click()
    await button('确认移出').click()
    await page.getByText('没有匹配的片段', { exact: true }).waitFor()
    assert.equal((await order()).length, 51)
  },
  async manage(context) {
    const { page, field, button } = context
    const { list, ids } = await seedList(context, '原始镜头')
    await openLists(context)
    await button('打开片段清单 原始镜头').click()
    await button('全部播放').waitFor()
    async function menu(name) {
      const more = page.getByRole('toolbar', { name: '片段清单操作' }).getByRole('button', { name: '更多' })
      assert.equal(await more.count(), 1)
      await more.click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    await menu('编辑清单')
    await field('清单名称').fill('定稿')
    await button('保存').click()
    await page.getByRole('heading', { name: '定稿' }).waitFor()
    await menu('复制清单')
    await field('清单名称').fill('留存备份')
    await button('复制').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    await menu('删除清单')
    await button('取消').click()
    assert.deepEqual(await page.evaluate(id => window.api.notes.queue({ playlistId: id }).then(q => q.map(n => n.id)), list.id), ids)
    await menu('删除清单')
    await button('删除清单').click()
    await button('打开片段清单 留存备份').waitFor()
    assert.equal(await button('打开片段清单 定稿').count(), 0)
    await button('打开片段清单 留存备份').click()
    await button('站台 · 离站').waitFor()
  },
  async collect(context) {
    const { page, button, catalogId, shot } = context
    const { list, ids } = await seedList(context, '车站')
    const other = await page.evaluate(id => window.api.notes.changePlaylist(id,
      { action: 'create', name: '路灯' }), catalogId)
    await page.locator('nav').getByText('片段', { exact: true }).click()
    const check = name => page.getByRole('checkbox', { name, exact: true })
    const selected = ['站台 · 进站', '站台 · 离站']
    for (const item of selected) {
      await page.getByRole('article').filter({ hasText: item }).hover()
      await check('选择 ' + item).check()
    }
    const shown = await page.locator('article').allTextContents()
    await button('加入片段清单').click()
    assert.ok(await check('车站').isChecked())
    await check('路灯').check()
    await shot('clip-collect')
    await button('应用').click()
    await check('路灯').waitFor({ state: 'hidden' })
    const getIds = playlistId => page.evaluate(async playlistId => (await window.api.notes.queue({ playlistId })).map(n => n.id), playlistId)
    assert.deepEqual(await getIds(list.id), ids)
    const order = shown.find(text => selected.some(name => text.includes(name)))?.includes(selected[0])
    assert.deepEqual(await getIds(other.id), order ? [ids[0], ids[2]] : [ids[2], ids[0]])
    await noteMenu(page, '加入片段清单', page.getByRole('article').filter({ hasText: '站台 · 进站' }))
    await check('车站').uncheck()
    await button('应用').click()
    await check('路灯').waitFor({ state: 'hidden' })
    assert.deepEqual(await getIds(list.id), ids.slice(1))
  },
  async detail(context) {
    const { page, button, field, shot, control, second } = context
    await seedList(context, '剪辑备忘')
    await openLists(context)
    assert.equal(await page.getByText('清单详情', { exact: true }).count(), 0)
    await field('搜索片段清单').fill('剪辑')
    await button('网格视图').click()
    await button('打开片段清单 剪辑备忘').click()
    await button('全部播放').waitFor()
    await button('站台 · 离站').waitFor()
    await waitForClipFrames(page)
    await shot('clip-detail')
    await field('搜索清单内片段').fill('站台')
    await button('播放结果 · 2').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.total === 2 && s.target.resourceId === second.resourceId,
      'play only the two hits')
    await control({ kind: 'stop' })
    await button('后退').click()
    await button('打开片段清单 剪辑备忘').waitFor()
    await button('列表视图').waitFor()
    assert.equal(await field('搜索片段清单').inputValue(), '剪辑')
  },
  async lists({ page, button, field, shot }) {
    await page.locator('nav').getByText('清单', { exact: true }).click()
    await button('片段清单').click()
    await button('新建片段清单').click()
    await field('清单名称').fill('夜车剪影')
    await field('清单简介').fill('从站台到车窗')
    await button('创建').click()
    await button('打开片段清单 夜车剪影').waitFor()
    await button('网格视图').click()
    await field('搜索片段清单').fill('未匹配')
    await page.getByText('没有匹配的片段清单', { exact: true }).waitFor()
    await field('搜索片段清单').clear()
    await button('打开片段清单 夜车剪影').waitFor()
    await shot('clip-lists')
    await button('影片清单').click()
    await button('创建清单').waitFor()
    assert.equal(await page.getByText('夜车剪影', { exact: true }).count(), 0)
    await button('片段清单').click()
    await button('打开片段清单 夜车剪影').waitFor()
  },
  async clipStart({ app, page, catalogId, second, city }) {
    const editPreload = process.argv.includes('--edit-preload')
    const result = await page.evaluate(async ({ catalogId, second, city, editPreload }) => {
      const notes = []
      for (const { videoId, resourceId } of (editPreload ? [second, city, city] : [second, city])) {
        // The removable segment is entirely red. It must never reach the compositor.
        const startMs = !notes.length ? 4260 : editPreload && notes.length === 1 ? 1000 : 7140
        notes.push(await window.api.notes.create(catalogId, {
          videoId, resourceId, startMs, endMs: startMs + 1800, title: '片段 ' + videoId
        }))
      }
      return window.api.playback.playNotes({ catalogId, mode: 'queue', notes })
    }, { catalogId, second, city, editPreload })
    assert.ok(result.ok, result.error)
    // Sample the composited window, since the session clock can miss a visible paused frame.
    const win = await app.browserWindow(page)
    const samples = await win.evaluate(async (window, edit) => {
      const [width, height] = window.getContentSize()
      const rect = { x: Math.floor(width / 2), y: Math.floor(height / 2), width: 8, height: 8 }
      const counts = { opening: 0, transition: 0, blank: 0, green: 0, blue: 0 }
      const statistics = process.getBuiltinModule('diagnostics_channel').channel('javdex.playback.host.statistics')
      let standbyPid, removedPid, reused = false
      let firstGreen, lastGreen, firstBlue, handoff
      const deadline = Date.now() + 20000
      while (Date.now() < deadline && counts.blue < 3) {
        const [b, g, r] = (await window.webContents.capturePage(rect)).toBitmap()
        if (r > 180 && g < 80 && b < 80) counts[counts.green ? 'transition' : 'opening']++
        if (counts.green && !counts.blue && Math.max(r, g, b) < 80) counts.blank++
        if (g > 180 && r < 80 && b < 80) {
          counts.green++
          lastGreen = Date.now()
          firstGreen ??= lastGreen
        }
        if (b > 180 && r < 80 && g < 80) {
          counts.blue++
          firstBlue ??= Date.now()
        }
        if (counts.green && !reused) {
          const hosts = []
          statistics.publish({ set cpu(host) { hosts.push(host) }, set gpu(host) { hosts.push(host) } })
          const active = hosts.filter(host => host.alive && host.loadedFiles)
          if (!counts.blue && active.length === 2 && active.some(host => host.pause === false)) {
            if (edit && !removedPid) {
              removedPid = active.find(host => host.pause && Math.abs(host['time-pos'] - 1) < 0.05)?.pid
              if (removedPid) await window.webContents.executeJavaScript(`(async () => {
                const { sessionId, clip } = await window.api.playback.snapshot()
                const { notes } = await window.api.playback.noteQueue(sessionId)
                await window.api.playback.control(sessionId, {
                  kind: 'clip', action: 'remove', queueId: clip.queueId, noteId: notes[1].id
                })
              })()`)
            }
            standbyPid = active.find(host => host.pause && Math.abs(host['time-pos'] - 7.14) < 0.05)?.pid
          }
          if (standbyPid && active.length === 1 && active[0].pid === standbyPid) {
            handoff = Date.now()
            reused = true
          }
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      return { ...counts, reused, replaced: !!removedPid && removedPid !== standbyPid, sampleGapMs: firstBlue - lastGreen, handoffToBlueMs: firstBlue - handoff,
        elapsedMs: firstBlue - firstGreen }
    }, editPreload)
    if (editPreload) assert.ok(samples.replaced, 'the original next decoder must be replaced')
    console.log('Clip compositor samples', samples)
    assert.ok(samples.green && samples.blue, 'both requested clips should be visible')
    assert.ok(samples.reused, 'the paused decoder at the next clip start should take over')
    assert.equal(samples.blank, 0, 'the window should hold the old frame until the new film is visible')
    assert.equal(samples.transition, 0, 'the next file head must not appear between clips')
    assert.equal(samples.opening, 0, 'the first clip should also open at its marked position')
    const end = await waitForState(page, s => s?.clip?.index === 1 && s.clip.ended && !s.seeking, 'second clip end')
    console.log('Second clip output', end.info.playbackMode, end.info.hardwareDecoder)
    assert.equal(end.position, 8.94)
    assert.equal(end.recordingProgress, false)
  },
  async queue({ page, catalogId, second, control }) {
    const result = await page.evaluate(async ({ catalogId, second }) => {
      const ids = []
      for (let i = 0; i < 201; i++) {
        const ref = await window.api.notes.create(catalogId, { videoId: second.videoId, resourceId: second.resourceId,
          startMs: 1000 + i * 10, endMs: 20000, title: '转场 ' + i })
        ids.push(ref.id)
      }
      const playlist = await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '全部转场', ids })
      const notes = await window.api.notes.queue({ playlistId: playlist.id })
      const played = await window.api.playback.playNotes({ catalogId, playlistId: playlist.id, mode: 'queue',
        queueMode: 'sequential', notes, startId: ids[200] })
      return { played, id: ids[200] }
    }, { catalogId, second })
    assert.ok(result.played.ok, result.played.error)
    const live = await waitForState(page, s => s?.phase === 'playing' && s.position >= 3 && s.clip?.index === 200,
      'playing the last of 201 entries')
    assert.equal(live.clip.noteId, result.id)
    const order = await page.evaluate(id => window.api.playback.noteQueue(id), live.sessionId)
    assert.equal(order.notes.length, 201)
    await control({ kind: 'clip', action: 'pick', queueId: live.clip.queueId, noteId: order.notes[1].id })
    await waitForState(page, s => s?.clip?.index === 1 && s.position < 2, 'jump in frozen queue')
    await control({ kind: 'stop' })
  }
}

export const workflows = Object.keys(cases)
