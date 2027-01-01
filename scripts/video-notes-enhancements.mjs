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

async function waitForClipFrames(page) {
  await waitForValue(() => page.locator('[data-motion-thumb] img').evaluateAll(
    images => images.filter(image => image.complete && image.naturalWidth > 0).length
  ), count => count >= 3, 'the three clip thumbnails')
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
  await field('笔记标题').waitFor()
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
    const ref = await window.api.notes.create(catalogId, { videoId, title, screenshots }, op)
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

const cases = {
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
    await markRange(context, 1, 3)
    await context.button('插入时间引用').click()
    await context.button('手动指定').click()
    await context.field('引用分盘').click()
    const disc = page.getByRole('option', { name: /双盘版.*CD2/ })
    await disc.waitFor()
    assert.ok(await disc.isEnabled(), 'playable STRM is a valid reference target')
    await disc.click()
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('展开全部').click()
    const links = page.getByRole('article').getByRole('button', { name: /^回看 / })
    assert.equal(await links.count(), 100)
    await button('查看截图 100').click()
    const viewer = page.getByRole('dialog', { name: '查看笔记截图' })
    await viewer.waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    await button('编辑笔记').click()
    await field('截图说明 100').fill('远景')
    await button('前移截图 100').click()
    await button('保存笔记').click()
    await field('笔记正文').waitFor({ state: 'hidden' })
    const saved = (await list()).items[0]
    assert.deepEqual(saved.screenshots.map(shot => shot.id), [...ids.slice(0, 98), ids[99], ids[98]])
    assert.equal(saved.screenshots[98].caption, '远景')
    assert.equal(saved.body, text)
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
    const { page, field, button } = context
    const note = await screenshotNote(context, '旅途', [3])
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('编辑笔记').click()
    const path = 'attachments/' + note.screenshots[0].id + '.jpg'
    const code = '`![示例](' + path + ')`'
    const body = '保留 ' + code + '\n\n![车站](' + path + ' "进站")\n\n![车窗](' + path + ')'
    await field('笔记正文').fill(body)
    await button('移除截图 1').click()
    const dialog = page.getByRole('dialog', { name: '移除截图' })
    assert.match(await dialog.textContent(), /2 处展示/)
    await button('确认移除').click()
    assert.equal(await field('笔记正文').inputValue(), '保留 ' + code + '\n\n\n\n')
    await button('撤销移除').click()
    assert.equal(await field('笔记正文').inputValue(), body)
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
  async exportWindow(context) {
    const { page, button, field, directory, app, shot } = context
    await seedList(context, '分盘')
    const filePath = path.join(directory, 'part.zip')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, filePath)
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await field('搜索笔记').fill('站台')
    await waitForValue(() => page.getByRole('article').count(), n => n === 2, 'filter down to two notes')
    await button('导出当前结果').click({ timeout: 1800 })
    const dialog = page.getByRole('dialog', { name: '导出笔记' })
    await dialog.getByText(/2 条笔记.*0 张截图/).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('article').first().getByRole('button', { name: /PLAYBACK-1/ }).click()
    await button('导出影片笔记').click()
    await dialog.getByText(/2 条笔记.*0 张截图/).waitFor()
    await button('导出范围').click()
    await page.getByRole('option', { name: /双盘版.*CD2/ }).click()
    await field('起点').fill('00:03')
    await field('终点').fill('00:02')
    assert.ok(await button('导出 ZIP').isDisabled())
    await field('终点').fill('00:05')
    await dialog.getByText(/1 条笔记.*0 张截图/).waitFor()
    await shot('export-window')
    await button('导出 ZIP').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(fs.statSync(filePath).size > 100)
  },
  async exportClips(context) {
    const { page, button, app, directory, catalogId, shot } = context
    const { list, ids } = await seedList(context, '列车日记')
    const smart = await page.evaluate(({ catalogId }) => window.api.notes.changePlaylist(catalogId,
      { action: 'create', name: '快照', rule: { sort: 'created', direction: 'asc' } }), { catalogId })
    const zip = path.join(directory, 'playlists.zip')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    }, zip)
    await openLists(context)
    await button('导出清单').click({ timeout: 1600 })
    const dialog = page.getByRole('dialog', { name: '导出笔记' })
    await dialog.getByRole('checkbox', { name: '列车日记' }).check()
    await dialog.getByRole('checkbox', { name: '快照' }).check()
    await dialog.getByText(/2 份清单.*3 条笔记/).waitFor()
    await shot('export-clips')
    await dialog.getByRole('button', { name: '导出 ZIP' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.evaluate(async ({ catalogId, lists }) => {
      for (const playlist of lists) await window.api.notes.changePlaylist(catalogId, { action: 'delete', playlist })
    }, { catalogId, lists: [list, smart] })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('导入笔记').click()
    await page.getByText(/清单.*新增 2.*重复 0.*冲突 0/).waitFor()
    await button('确认导入').click()
    await page.getByText(/已导入.*2 份清单/).waitFor()
    await openLists(context)
    await button('打开片段清单 快照').click()
    const toolbar = page.getByRole('toolbar', { name: '片段清单操作' })
    await toolbar.getByRole('button', { name: '更多' }).click()
    await page.getByText('导出此清单', { exact: true }).click()
    await dialog.getByText(/1 份清单.*3 条笔记/).waitFor()
    const restored = await page.evaluate(id => window.api.notes.queue({ playlistId: id }), smart.id)
    assert.deepEqual(restored.map(item => item.id), ids)
  },
  async exportFrames(context) {
    const { page, button, app, directory, shot, list, catalogId } = context
    const note = await screenshotNote(context, '出站帧')
    const zip = path.join(directory, 'clip-notes.zip')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    }, zip)
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.getByRole('checkbox', { name: '选择 出站帧' }).check()
    await button('导出').click()
    const dialog = page.getByRole('dialog', { name: '导出笔记' })
    await dialog.getByText(/1 条笔记.*2 张截图原图.*约.*KB/).waitFor({ timeout: 2400 })
    await dialog.getByText(/未加密/).first().waitFor()
    await shot('export-frames')
    await button('导出 ZIP').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(fs.statSync(zip).size > 10000)
    await page.evaluate(async ({ catalogId, ref }) => {
      await window.api.notes.purge(catalogId, await window.api.notes.trash(catalogId, ref))
    }, { catalogId, ref: { id: note.id, revision: note.revision, generation: note.generation } })
    await page.reload()
    await button('导入笔记').click()
    await button('确认导入').click()
    await page.getByText('出站帧', { exact: true }).waitFor()
    const [restored] = (await list()).items
    assert.deepEqual(restored.screenshots.map(item => item.origin), note.screenshots.map(item => item.origin))
    await button('查看截图 2').click()
    await page.getByRole('dialog', { name: '查看笔记截图' }).getByText(/CD2.*00:06/).waitFor()
  },
  async privateMotion(context) {
    const { page, button, field, catalogId, snapshot, control } = context
    const { ids } = await seedList(context, '纯文字')
    const still = await screenshotNote(context, '画面收藏', [4])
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('缩略图网格').click()
    const row = page.getByRole('article').filter({ hasText: '画面收藏' })
    await row.waitFor()
    assert.equal(await page.getByRole('article').locator('img').count(), 0)
    assert.equal(await button('动态预览').count(), 0)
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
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
  async markerMotion(context) {
    const { page, catalogId, second, snapshot, control, shot } = context
    await seedList(context, '对白')
    await page.evaluate(async ({ catalogId, second }) => {
      for (const title of ['远景', '切换']) await window.api.notes.create(catalogId, {
        videoId: second.videoId, resourceId: second.resourceId, title, startMs: 16000
      })
    }, { catalogId, second })
    await openAt(context, 22)
    const current = await snapshot()
    const track = page.getByRole('group', { name: '笔记标记轨' })
    const single = track.getByRole('button', { name: /进站/ })
    const overlap = track.getByRole('button', { name: /2 条笔记/ })
    const preview = page.getByRole('img', { name: '静音动态预览' })
    await single.hover()
    await preview.waitFor({ timeout: 4700 })
    await shot('timeline-motion')
    const paused = await snapshot()
    for (const key of ['position', 'sessionId', 'phase', 'volume', 'muted', 'tracks']) {
      assert.deepEqual(paused[key], current[key])
    }
    // The blank part of this same track must stop the decoder as soon as the marker is left.
    const bounds = await track.boundingBox()
    await page.mouse.move(bounds.x + bounds.width * 0.85, bounds.y + bounds.height / 2)
    await preview.waitFor({ state: 'hidden', timeout: 700 })
    await single.press('Shift+F10')
    const popup = page.getByRole('dialog', { name: '片段笔记', exact: true })
    await popup.getByRole('button', { name: '动态预览', exact: true }).press('Enter')
    await preview.waitFor()
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'hidden' })
    assert.ok(await popup.isVisible())
    await page.keyboard.press('Escape')
    await overlap.hover()
    const candidate = page.getByRole('button', { name: '选择 远景' })
    await candidate.waitFor({ timeout: 1000 })
    assert.equal(await preview.count(), 0)
    await candidate.hover()
    await preview.waitFor()
    await shot('timeline-overlap')
    assert.ok(Number(await preview.getAttribute('data-position-ms')) >= 16000)
    assert.equal((await snapshot()).position, current.position)
    await page.mouse.move(2, 2)
    await preview.waitFor({ state: 'hidden', timeout: 700 })
    await control({ kind: 'stop' })
  },
  async inlineMotion(context) {
    const { page, button, shot } = context
    await seedList(context, '短预览')
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('缩略图网格').click()
    const row = page.getByRole('article').filter({ hasText: '灯影' })
    const thumbnail = row.locator('img').first()
    const preview = row.getByRole('img', { name: '静音动态预览' })
    await thumbnail.waitFor({ timeout: 16000 })
    await thumbnail.hover({ position: { x: 12, y: 22 } })
    await preview.waitFor({ timeout: 4800 })
    assert.deepEqual(await preview.boundingBox(), await thumbnail.boundingBox())
    const position = () => preview.getAttribute('data-position-ms').then(Number)
    await waitForValue(position, time => time >= 2750, 'advancing frame')
    const b = await thumbnail.boundingBox()
    await page.mouse.move(b.x + b.width - 10, b.y + 10, { steps: 12 })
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
    const first = button('从这里连播 站台 · 进站').locator('..')
    await first.locator('img').first().hover({ timeout: 16000, position: { x: 10, y: 10 } })
    await first.getByRole('img', { name: '静音动态预览' }).waitFor()
    await page.mouse.move(2, 2)
    await first.getByRole('button', { name: '动态预览', exact: true }).press('Enter')
    await first.getByRole('img', { name: '静音动态预览' }).waitFor()
    await shot('clip-motion')
  },
  async moving(context) {
    const { page, shot, snapshot } = context
    await seedList(context, '运动轨迹')
    await page.locator('nav').getByText('笔记', { exact: true }).click()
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
    await page.getByText(/较大附件/).waitFor()
    await page.getByText(/光源记录.*00:06/).waitFor()
    await shot('storage')
  },
  async attention(context) {
    const { page, button, catalogId } = context
    const { ids } = await seedList(context, '夜行')
    await page.evaluate(async ({ catalogId, ids }) => {
      const [a, b] = await Promise.all(ids.map(async id => {
        const { revision, generation } = await window.api.notes.get(id)
        return { id, revision, generation }
      }))
      await window.api.notes.trash(catalogId, a)
      await window.api.notes.update(catalogId, b, { endMs: null })
    }, { catalogId, ids })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.getByText('灯影', { exact: true }).waitFor()
    await button('需要处理').click({ timeout: 1000 })
    await page.getByText('需要补充终点', { exact: true }).waitFor()
    await page.getByText('笔记已删除', { exact: true }).waitFor()
    assert.equal(await page.getByRole('article').count(), 2)
    await button('恢复笔记').click()
    await page.getByText('笔记已删除', { exact: true }).waitFor({ state: 'hidden' })
    await button('编辑笔记').click()
    await page.getByLabel('终点', { exact: true }).fill('00:05')
    await button('保存笔记').click()
    await page.getByText('没有需要处理的笔记', { exact: true }).waitFor()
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.getByRole('article').filter({ hasText: '灯影' }).getByRole('button', { name: '编辑笔记' }).click()
    await field('笔记正文').fill('尚未保存的想法')
    await (other ?? page).evaluate(async ({ catalogId, id }) => {
      const { generation, revision } = await window.api.notes.get(id)
      return window.api.notes.update(catalogId, { id, generation, revision }, { body: '刚从另一台设备保存', startMs: 3222 })
    }, { catalogId, id: ids[1] })
    await button('保存笔记').click()
    await button('查看最新版').click()
    await page.getByText('刚从另一台设备保存', { exact: true }).first().waitFor()
    assert.equal(await field('笔记正文').inputValue(), '尚未保存的想法')
    await button('按最新版重新编辑').click({ timeout: 1100 })
    assert.equal(await field('笔记正文').inputValue(), '刚从另一台设备保存')
    assert.equal(await field('起点').inputValue(), '00:03.222')
    await button('回到本机草稿').click()
    assert.equal(await field('笔记正文').inputValue(), '尚未保存的想法')
    await button('按最新版重新编辑').click()
    await field('笔记正文').fill('核对完成')
    await button('保存笔记').click()
    await waitForValue(() => list({ search: '核对完成' }), notes => notes.total === 1, 'new revision')
    assert.equal((await list()).total, 3)
  },
  async shiftDraft(context) {
    const { page, button, field, second, control, catalogId, list } = context
    await seedList(context, '时间校正')
    await openAt(context, 2)
    await markRange(context, 2, 6)
    await button('截取当前画面').click()
    await page.getByText('截图附件 · 1', { exact: true }).waitFor()
    await field('笔记标题').fill('待校时')
    await button('取消').click()
    await control({ kind: 'stop' })
    await page.evaluate(async ({ catalogId, resourceId }) => {
      const query = { resourceId, offsetMs: 1500 }
      const { token } = await window.api.notes.previewShift(query)
      await window.api.notes.shift(catalogId, { ...query, token })
    }, { catalogId, resourceId: second.resourceId })
    await page.reload()
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await button('继续编辑 00:02–00:06').click()
    assert.equal(await field('起点').inputValue(), '00:02')
    await button('应用偏移 +1.5 秒').waitFor({ timeout: 1200 })
    assert.equal(await button('保存笔记').isEnabled(), false)
    await button('应用偏移 +1.5 秒').click()
    await button('保存笔记').click()
    const { items } = await waitForValue(() => list({ search: '待校时' }), notes => notes.total, 'draft correction')
    assert.deepEqual([items[0].startMs, items[0].endMs, items[0].screenshots[0].origin.timeMs], [3500, 7500, 6000])
  },
  async pendingSave(context) {
    const { page, button, list } = context
    await openAt(context, 3)
    await markRange(context, 3, 5)
    const enabled = await button('截取当前画面').evaluate(async capture => {
      capture.click()
      await Promise.resolve()
      return [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '保存笔记').matches(':enabled')
    })
    assert.equal(enabled, false, 'do not save a partial draft while a frame is being captured')
    await button('保存笔记').click()
    await waitForValue(list, notes => notes.items[0]?.screenshots?.length === 1, 'saved the pending screenshot')
    await waitForDrafts(context, 0)
  },
  async discardRemoved(context) {
    const { page, button, field, control, list } = context
    await openAt(context, 3)
    await markRange(context, 3, 5)
    await button('截取当前画面').click()
    await button('移除截图 1').click()
    await button('确认移除').click()
    await field('笔记标题').fill('只剩文字')
    await button('取消').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    await control({ kind: 'stop' })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    const row = page.getByRole('article').filter({ hasText: '配乐' })
    await row.getByRole('button', { name: '管理片段清单' }).click()
    await page.getByText(/相同时间段的不同笔记/).waitFor({ timeout: 1100 })
    await page.getByRole('checkbox', { name: '转场', exact: true }).check()
    await button('应用').click()
    await waitForValue(() => page.evaluate(id => window.api.notes.queue({ playlistId: id }), list.id),
      items => items.length === 4 && items.at(-1).title === '配乐', 'distinct notes')
  },
  async trashImpact(context) {
    const { page, button, catalogId } = context
    const { ids } = await seedList(context, '初选')
    await page.evaluate(async ({ catalogId, ids }) => {
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '定稿', ids: ids.slice(1) })
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '灯光', rule: { search: '灯影' } })
    }, { catalogId, ids })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    const row = page.getByRole('article').filter({ hasText: '灯影' })
    await row.getByRole('button', { name: '删除笔记', exact: true }).click()
    const prompt = page.getByRole('dialog', { name: '删除笔记' })
    await prompt.getByText(/影响 3 份片段清单/).waitFor({ timeout: 1700 })
    await button('移入回收站').click()
    await row.waitFor({ state: 'hidden' })
    await openLists(context)
    await button('打开片段清单 初选').click()
    await page.getByText('笔记已删除', { exact: true }).waitFor()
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
    await screenshotNote(context, '画面收藏')
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('查看截图 2').click()
    await button('设为笔记展示图').click()
    await waitForValue(list, result => result.items[0].screenshots[1].display, 'use second for display')
    await page.keyboard.press('Escape')
    await button('缩略图网格').click()
    const image = page.getByAltText('笔记展示图', { exact: true })
    await image.waitFor({ timeout: 1800 })
    await image.evaluate(img => img.decode())
    assert.equal(await image.getAttribute('src'), await button('查看截图 2').locator('img').getAttribute('src'))
    await shot('grid-display')
  },
  async insertAttachment(context) {
    const { page, button, field, list, shot } = context
    const original = await screenshotNote(context, '色彩', [3, 6])
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('编辑笔记').click()
    await field('笔记正文').fill('前景，背景')
    await field('笔记正文').evaluate(el => el.setSelectionRange(2, 2))
    await button('插入附件').click({ timeout: 1300 })
    const dialog = page.getByRole('dialog', { name: '插入截图附件' })
    await dialog.getByRole('button', { name: '插入第 2 张截图' }).click()
    assert.equal(await field('笔记正文').inputValue(), '前景![截图](attachments/' + original.screenshots[1].id + '.jpg)，背景')
    await button('预览').click()
    const preview = page.getByRole('region', { name: '正文预览' })
    await preview.locator('img').evaluate(image => image.decode())
    const frame = await preview.locator('img').boundingBox()
    const bounds = await preview.boundingBox()
    assert.ok(frame.y + frame.height <= bounds.y + bounds.height, 'one inline frame fits without scrolling the preview')
    await shot('editor')
    await button('保存笔记').click()
    await field('笔记正文').waitFor({ state: 'hidden' })
    assert.equal((await list()).items[0].screenshots.length, 2)
  },
  async related(context) {
    const { page, field, button, second, catalogId, shot } = context
    await page.evaluate(async ({ catalogId, second }) => {
      const source = await window.api.notes.source({ videoId: second.videoId, resourceId: second.resourceId })
      const sample = '[窗口](javdex-note:' + source.key + '/' + second.videoId + '/' + second.resourceId + '/00:04)'
      const note = await window.api.notes.create(catalogId, { videoId: second.videoId, resourceId: second.resourceId,
        startMs: 2000, endMs: 5000, body: sample + '、' + sample + ' 和 `' + sample + '`', tags: ['夜'] })
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '通勤', ids: [note.id] })
      await window.api.notes.changePlaylist(catalogId, { action: 'create', name: '夜晚片段', rule: { tags: ['夜'] } })
    }, { catalogId, second })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('编辑笔记').click()
    const summary = page.locator('summary').filter({ hasText: '关联信息' })
    await summary.waitFor({ timeout: 1400 })
    assert.equal(await summary.evaluate(el => el.parentElement.open), false)
    assert.ok((await field('笔记标题').boundingBox()).y < (await field('笔记正文').boundingBox()).y)
    assert.ok((await field('笔记正文').boundingBox()).y < (await field('起点').boundingBox()).y)
    await summary.click()
    const details = page.locator('details').filter({ hasText: '关联信息' })
    await details.getByText(/手动.*通勤/).waitFor()
    await details.getByText(/智能.*夜晚片段/).waitFor()
    assert.equal(await details.getByRole('button', { name: '回看 00:04' }).count(), 2)
    assert.match(await details.innerText(), /截图附件 · 0/)
    await shot('related')
  },
  async linkModes(context) {
    const { page, catalogId, second, control, button, snapshot } = context
    await page.evaluate(async ({ catalogId, second }) => {
      const source = await window.api.notes.source({ videoId: second.videoId, resourceId: second.resourceId })
      const body = '[运镜](javdex-note:' + source.key + '/' + second.videoId + '/' + second.resourceId + '/00:03-00:06)'
      await window.api.notes.create(catalogId, { videoId: second.videoId, body })
    }, { catalogId, second })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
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
      await window.api.notes.update(catalogId, { id: note.id, revision: note.revision, generation: note.generation }, { body })
      const notes = await window.api.notes.queue({ playlistId: id })
      return window.api.playback.playNotes({ catalogId, mode: 'queue', playlistId: id, notes })
    }, { catalogId, id: list.id, noteId: ids[0], city })
    assert.ok(started.ok, started.error)
    await waitForState(page, s => s?.clip?.mode === 'queue' && s.phase === 'playing' && !s.seeking, 'playing list')
    await control({ kind: 'pause', paused: true })
    await button('笔记面板').click()
    const row = page.locator('article').filter({ hasText: '站台 · 进站' })
    await row.getByRole('button', { name: '编辑笔记' }).click()
    await field('笔记标题').fill('留在本机')
    await button('预览').click()
    await button('回看 00:04').click()
    const dialog = page.getByRole('dialog', { name: '回看将退出当前连播' })
    await dialog.waitFor({ timeout: 1500 })
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    const same = await snapshot()
    assert.equal(same.target.resourceId, second.resourceId)
    assert.equal(same.clip.playlistId, list.id)
    await button('回看 00:04').click()
    await button('退出连播并回看').click()
    await waitForState(page, s => s?.target.resourceId === city.resourceId && s.clip?.point, 'left list')
    assert.equal(await button('返回原位置').count(), 0)
    await control({ kind: 'stop' })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await page.getByText('留在本机', { exact: true }).waitFor()
  },
  async fixLink(context) {
    const { page, button, second, catalogId, field, list } = context
    const old = '[旧镜头](javdex-note:' + 'c'.repeat(32) + '/' + second.videoId + '/' + second.resourceId + '/00:04)'
    await page.evaluate(async ({ catalogId, second, old }) => {
      await window.api.notes.create(catalogId, { videoId: second.videoId, title: '对照', body: old + ' 与 ' + old })
    }, { catalogId, second, old })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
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
      navigator.clipboard.writeText = async text => { window.copiedTime = text }
    }, { catalogId, second })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('复制时间引用').click({ timeout: 1300 })
    const markdown = await waitForValue(() => page.evaluate(() => window.copiedTime), Boolean, 'copied time link')
    assert.match(markdown, /Synthetic video 1.*双盘版.*CD2.*00:07.001–00:09.01.*javdex-note:/)
    await button('编辑笔记').click()
    await field('笔记正文').fill('02:15 ' + markdown + ' ![网络图片](https://example.invalid/a.png) [链接](https://example.invalid)')
    await button('预览').click()
    const region = page.getByRole('region', { name: '正文预览' })
    await button('回看 00:07.001–00:09.01').waitFor()
    assert.equal(await region.locator('img, a').count(), 0)
  },
  async manualLink(context) {
    const { page, field, button, city, control, shot } = context
    await openAt(context, 2, city)
    await markRange(context, 2, 6)
    await button('插入时间引用').click()
    await button('手动指定').click({ timeout: 1200 })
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
      await window.api.notes.create(catalogId, { videoId: city.videoId, title: '看片日记' })
      return ref
    }, { second, city, catalogId })
    const nav = page.locator('nav')
    await nav.getByText('笔记', { exact: true }).click()
    const article = page.locator('article').filter({ hasText: '看片日记' })
    await article.getByRole('button', { name: '编辑笔记' }).click()
    await button('插入时间引用').click()
    await button('已有笔记').click({ timeout: 1500 })
    await field('查找已有笔记').fill('窗前')
    await button('选择笔记 窗前').click()
    await button('插入引用').click()
    const body = await field('笔记正文').inputValue()
    assert.match(body, /(?:PLAYBACK-1|Synthetic video 1).*双盘版.*CD2.*00:03.2–00:05.5/)
    assert.equal(body.includes(copied.id), false)
    await button('保存笔记').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    await page.evaluate(async ({ catalogId, copied }) => {
      const edited = await window.api.notes.update(catalogId, copied, { title: '已改名', startMs: 4800 })
      await window.api.notes.trash(catalogId, edited)
    }, { catalogId, copied })
    await page.reload()
    assert.equal((await list()).total, 1)
    await button('回看 00:03.2–00:05.5').click()
    await waitForState(page, s => s?.target.resourceId === second.resourceId && s.clip?.startMs === 3200 &&
      s.clip.endMs === 5500 && s.phase === 'playing', 'copy remains fixed')
    await control({ kind: 'stop' })
  },
  async selectionLink(context) {
    const { page, field, button, control, snapshot, list } = context
    await openAt(context, 2)
    await markRange(context, 2, 7)
    await button('插入时间引用').click()
    await button('当前选段').click({ timeout: 1300 })
    await field('引用文字').fill('进站 [特写]')
    await button('插入引用').click()
    await field('起点').fill('00:03')
    await button('预览').click()
    const link = button('回看 00:02–00:07')
    assert.equal(await link.innerText(), '进站 [特写]')
    await link.click()
    await waitForState(page, s => s?.clip?.reference && s.position >= 2 && s.position < 5 && !s.seeking, 'play original selection')
    assert.equal((await snapshot()).clip.endMs, 7000)
    await button('返回原位置').click()
    await waitForState(page, s => !s?.clip && s.paused && Math.abs(s.position - 7) < 0.1, 'return after time reference')
    await button('保存笔记').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    const { total, items: [only] } = await list()
    assert.equal(total, 1)
    assert.equal(only.startMs, 3000)
    assert.ok(only.body.includes('00:02-00:07'))
    await control({ kind: 'stop' })
  },
  async timeMarkup(context) {
    const { page, field, button, control, list, shot } = context
    await openAt(context, 2)
    await markRange(context, 2, 7)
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('回看 00:07').click()
    await waitForState(page, s => s?.clip?.point && s.clip.startMs === 7000, 'fixed time from body')
    await control({ kind: 'stop' })
  },
  async locateFrame(context) {
    const { page, button, second, control } = context
    const original = await screenshotNote(context, '回看剧照', [6])
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('查看截图 1').click()
    await button('定位到原画面').click({ timeout: 1600 })
    await waitForState(page, s => s?.clip?.point && s.clip.startMs === 6000 && s.target.resourceId === second.resourceId &&
      s.position >= 6 && s.position < 7 && !s.seeking, 'locate original frame')
    await control({ kind: 'stop' })
    assert.ok(original.screenshots[0].origin.key)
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
    await button('继续正常播放').click()
    await waitForState(page, s => !s?.clip, 'switch to normal playback')
    await control({ kind: 'stop' })
  },
  async redirectShot(context) {
    const { page, city, catalogId, button, control, list } = context
    const ref = await page.evaluate(({ catalogId, city }) => window.api.notes.create(catalogId, {
      videoId: city.videoId, resourceId: city.resourceId, startMs: 1200, endMs: 2200, title: '片尾'
    }), { catalogId, city })
    await openAt(context, 9)
    await page.keyboard.press('s')
    await button('更换截图目标').click({ timeout: 1800 })
    await button('选择笔记 片尾').click()
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const { items: [note], total } = await list()
    assert.equal(total, 1)
    assert.equal(note.id, ref.id)
    assert.deepEqual([note.startMs, note.endMs, note.screenshots[0].origin.timeMs], [1200, 2200, 9000])
    await control({ kind: 'stop' })
  },
  async seriesTarget(context) {
    const { city, page, button, field, list, control } = context
    const existing = await screenshotNote(context, '第一站', [2])
    await openAt(context, 4, city)
    await button('连续截图到同一笔记').click()
    await button('更换连续截图目标').click({ timeout: 1500 })
    await button('选择笔记 第一站').click()
    for (const at of [4, 6]) {
      await seekPaused(context, at)
      await button('截图到笔记').click()
      await waitForDrafts(context, at === 4 ? 1 : 2)
    }
    await page.getByText(/第一站 · 已截图 2 张/).first().waitFor()
    await button('更换连续截图目标').click()
    await button('新建当前影片笔记').click()
    await seekPaused(context, 8)
    await button('截图到笔记').click()
    await waitForDrafts(context, 3)
    await button('编辑截图草稿').click()
    await field('笔记标题').fill('第二站')
    await button('保存笔记').click()
    await waitForDrafts(context, 2)
    assert.equal((await list({ videoId: city.videoId, kind: 'film' })).total, 1)
    await control({ kind: 'stop' })
    await page.reload()
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await button('继续编辑 影片笔记').click()
    assert.equal(await field('笔记标题').inputValue(), '第一站')
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const updated = await page.evaluate(id => window.api.notes.get(id), existing.id)
    assert.deepEqual(updated.screenshots.map(shot => shot.origin.timeMs), [2000, 4000, 6000])
    assert.equal(updated.screenshots[2].origin.videoId, city.videoId)
  },
  async attachElsewhere(context) {
    const { page, city, second, catalogId, button, field, list, control } = context
    const existing = await page.evaluate(({ catalogId, city }) => window.api.notes.create(catalogId, {
      videoId: city.videoId, title: '城市夜景', body: '对比灯光'
    }), { catalogId, city })
    await openAt(context, 3)
    await page.keyboard.press('s')
    await waitForDrafts(context, 1)
    await control({ kind: 'stop' })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await button('更换截图目标 00:03').click({ timeout: 1800 })
    await field('查找已有笔记').fill('城市')
    await button('选择笔记 城市夜景').click()
    assert.equal(await field('笔记正文').inputValue(), '对比灯光')
    await page.getByText(/来自其他影片/).first().waitFor()
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const { total, items: [updated] } = await list()
    assert.equal(total, 1)
    assert.equal(updated.id, existing.id)
    assert.equal(updated.videoId, city.videoId)
    assert.deepEqual(updated.screenshots.map(s => s.origin.resourceId), [second.resourceId])
  },
  async fastFinish(context) {
    const { page, field, button, list, control } = context
    await openAt(context, 2)
    await page.keyboard.press('i')
    await page.getByText(/已设起点/).waitFor()
    await seekPaused(context, 5)
    await page.keyboard.press('s')
    await page.keyboard.press('o')
    await waitForDrafts(context, 1)
    await field('笔记标题').waitFor({ timeout: 1500 })
    await page.getByText('截图附件 · 1', { exact: true }).waitFor()
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const { items: [note], total } = await list()
    assert.equal(total, 1)
    assert.deepEqual([note.startMs, note.endMs, note.screenshots[0].origin.timeMs], [2000, 5000, 5000])
    await control({ kind: 'stop' })
  },
  async recoverStart(context) {
    const { page, button, field, control, list } = context
    await openAt(context, 2)
    await page.keyboard.press('i')
    await page.getByText(/已设起点/).waitFor()
    await seekPaused(context, 6)
    await page.keyboard.press('s')
    await control({ kind: 'stop' })
    await page.reload()
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await button('继续编辑 00:02').click()
    assert.equal(await field('起点').inputValue(), '00:02')
    await field('终点').fill('00:07')
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const note = (await list()).items[0]
    assert.deepEqual([note.startMs, note.endMs, note.screenshots[0].origin.timeMs], [2000, 7000, 6000])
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
    const note = await screenshotNote(context, '画面收藏')
    const jpeg = path.join(directory, 'still.jpg')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, jpeg)
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.getByText('画面收藏', { exact: true }).waitFor()
    assert.equal(await button('查看截图 1').count(), 1)
    await button('查看截图 1').click()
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
  async attachments(context) {
    const { page, field, button, list, control, shot } = context
    await openAt(context, 2)
    await markRange(context, 2, 6)
    for (const i of [1, 2]) {
      await seekPaused(context, i + 6)
      await button('截取当前画面').click()
      await page.getByText('截图附件 · ' + i, { exact: true }).waitFor()
    }
    assert.equal(await field('截图说明 1').count(), 1)
    await field('截图说明 1').fill('车站全景')
    await button('设为展示图 1').click()
    await field('笔记正文').fill('同一画面，两个角度。')
    await button('插入截图 1').click()
    await button('插入截图 1').click()
    await button('预览').click()
    const preview = page.getByRole('region', { name: '正文预览' })
    await preview.getByRole('img', { name: '车站全景' }).last().waitFor()
    assert.equal(await preview.getByRole('img').count(), 2)
    await button('移除截图 1').click()
    await page.getByText(/正文中有 2 处/).waitFor()
    await button('确认移除').click()
    assert.equal(await preview.getByRole('img').count(), 0)
    await button('撤销移除').click()
    await field('拖动截图 2').dragTo(field('拖动截图 1'))
    await page.waitForFunction(() => document.querySelector('[aria-label="截图说明 2"]')?.value === '车站全景')
    const overflow = await field('截图说明 1').evaluate(input => {
      const strip = input.closest('details').querySelector('div:has(input[aria-label="截图说明 2"])')
      return strip.scrollWidth - strip.clientWidth
    })
    assert.ok(overflow < 2, 'two screenshots should fit the narrow panel without cutting off an action')
    await shot('note-attachment-edit')
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const note = (await list()).items[0]
    assert.deepEqual(note.screenshots.map(s => s.origin.timeMs), [8000, 7000])
    assert.equal(note.screenshots[1].display, true)
    assert.equal(note.body.split(note.screenshots[1].id).length, 3)
    await control({ kind: 'stop' })
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await page.locator('article').getByRole('img', { name: '车站全景', exact: true }).first().waitFor()
    await button('编辑笔记').click()
    await button('移除截图 2').click()
    await button('确认移除').click()
    await button('保存笔记').click()
    await field('笔记正文').waitFor({ state: 'hidden' })
    const after = (await list()).items[0]
    assert.equal(after.screenshots.length, 1)
    assert.ok(!after.body.includes(note.screenshots[1].id))
  },
  async series(context) {
    const { page, button, field, list, control } = context
    await openAt(context, 3)
    assert.equal(await button('连续截图到同一笔记').count(), 1)
    await button('连续截图到同一笔记').click()
    for (const at of [3, 4]) {
      await seekPaused(context, at)
      await page.keyboard.press('s')
      await waitForDrafts(context, at - 2)
    }
    await page.getByText('已截图 2 张', { exact: false }).first().waitFor()
    await button('编辑截图草稿').click()
    await field('笔记标题').fill('列车')
    await field('笔记正文').pressSequentially('sinos')
    assert.equal((await waitForDrafts(context, 2)).length, 2)
    await seekPaused(context, 7)
    await button('截取当前画面').click()
    await page.getByText('截图附件 · 3', { exact: true }).waitFor()
    assert.equal(await field('笔记标题').inputValue(), '列车')
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const saved = (await list()).items[0]
    assert.deepEqual(saved.screenshots.map(s => s.origin.timeMs), [3000, 4000, 7000])
    assert.equal(saved.body, 'sinos')
    assert.equal(saved.startMs, 3000)
    await button('设置起点').click()
    await button('截图到笔记').click()
    await page.getByText('已截图 1 张', { exact: false }).first().waitFor()
    await page.keyboard.press('Escape')
    await button('保留草稿').click()
    assert.equal((await list()).total, 1)
    await waitForDrafts(context, 1)
    await control({ kind: 'stop' })
  },
  async fastClose(context) {
    const { page, control, list, catalogId } = context
    await openAt(context, 4)
    await page.keyboard.press('i')
    await page.getByText(/已设起点/).waitFor()
    await page.keyboard.press('s')
    await control({ kind: 'stop' })
    await page.reload()
    await page.waitForFunction(() => document.querySelector('nav'))
    const shots = await page.evaluate(id => window.api.notes.draftShots(id), catalogId)
    assert.equal(shots.length, 1)
    assert.equal((await list()).total, 0)
  },
  async drafts(context) {
    const { page, button, list, shot, control } = context
    await openAt(context, 3)
    assert.ok(await button('截图到笔记').isEnabled())
    await page.keyboard.press('s')
    await button('编辑截图草稿').waitFor()
    await seekPaused(context, 6)
    await page.keyboard.press('s')
    await waitForDrafts(context, 2)
    await control({ kind: 'stop' })
    await page.reload()
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('未完成草稿').click()
    await button('继续编辑 00:03').waitFor()
    const drafts = page.getByRole('dialog', { name: '未完成草稿' })
    for (const text of ['Synthetic video 1', '00:03 · 1 张', '00:06 · 1 张']) {
      const label = drafts.getByText(text, { exact: true }).first()
      assert.ok(await label.evaluate(node => node.clientWidth >= node.scrollWidth), 'draft label clipped: ' + text)
    }
    await shot('note-drafts')
    assert.equal((await list()).total, 0)
    await button('继续编辑 00:03').click()
    assert.equal(await page.getByLabel('起点', { exact: true }).inputValue(), '00:03')
    await button('保存笔记').click()
    await waitForDrafts(context, 1)
    assert.equal((await list({ kind: 'point' })).total, 1)
    await button('未完成草稿').click()
    await button('存为影片笔记 00:06').click()
    await button('保存笔记').click()
    await waitForDrafts(context, 0)
    const saved = (await list({ kind: 'film' })).items[0]
    assert.equal(saved.title, '')
    assert.equal(saved.screenshots[0].origin.timeMs, 6000)
    await page.getByText('截图 · 00:06', { exact: true }).waitFor()
  },
  async rangeShots(context) {
    const { page, catalogId, field, button, list, shot, control } = context
    const dest = await page.evaluate(id => window.api.notes.changePlaylist(id, { action: 'create', name: '车窗' }), catalogId)
    await openAt(context, 2)
    const composing = await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 's', code: 'KeyS', bubbles: true, cancelable: true, isComposing: true
    })))
    assert.ok(composing, 'the player leaves S to the input method during composition')
    await page.keyboard.press('i')
    await page.getByText(/已设起点/).waitFor()
    assert.equal(await button('截图到笔记').count(), 1)
    for (let i = 1; i <= 3; i++) {
      await seekPaused(context, 2 + i)
      await page.keyboard.press('s')
      await waitForDrafts(context, i)
      await page.getByText('已截图 ' + i + ' 张', { exact: false }).first().waitFor()
    }
    await seekPaused(context, 7)
    await page.keyboard.press('o')
    await field('笔记标题').fill('列车进站')
    await page.getByText('截图附件 · 3', { exact: true }).waitFor()
    await field('笔记正文').fill('车窗 ')
    await field('笔记正文').pressSequentially('sino')
    assert.equal(await field('笔记正文').inputValue(), '车窗 sino')
    await shot('note-captures')
    const actions = await Promise.all(['取消', '保存并加入清单', '保存笔记'].map(label =>
      button(label).boundingBox()))
    assert.ok(actions.every(box => box && box.height >= 32 && Math.abs(box.y - actions[0].y) < 2),
      'keep the three save actions on one line with local draft status ' + JSON.stringify(actions))
    await button('保存并加入清单').click()
    await field('车窗').check()
    await page.keyboard.press('s')
    await button('保存并加入').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    const { items, total } = await list({ playlistId: dest.id })
    assert.equal(total, 1)
    assert.equal(items[0].body, '车窗 sino')
    assert.deepEqual(items[0].screenshots.map(item => item.origin.timeMs), [3000, 4000, 5000])
    assert.deepEqual([items[0].startMs, items[0].endMs], [2000, 7000])
    assert.deepEqual(await page.evaluate(id => window.api.notes.draftShots(id), catalogId), [])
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
    await field('笔记正文').fill('先试播再保存')
    assert.equal(await button('仅播放此段').count(), 1)
    await button('仅播放此段').click()
    await waitForState(page, s => s?.clip?.mode === 'once' && s.phase === 'playing', 'audition without saving')
    assert.equal((await list()).total, 0)
    await button('返回原位置').click()
    await waitForState(page, s => !s?.clip && s?.phase === 'paused' && s?.position >= 5.9, 'return to editing')
    assert.equal(await field('笔记正文').inputValue(), '先试播再保存')
    await button('循环播放').click()
    await waitForState(page, s => s?.clip?.mode === 'loop' && s.phase === 'playing', 'loop unsaved range')
    await button('返回原位置').click()
    await button('保存笔记').click()
    await field('笔记正文').waitFor({ state: 'hidden' })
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
    await field('笔记标题').fill('列车进站')
    await button('保存并加入清单').click()
    await field('轨道').check()
    await button('保存并加入').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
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
    await button('新建独立笔记').click()
    await field('轨道').check()
    await button('保存并加入').click()
    await field('笔记标题').waitFor({ state: 'hidden' })
    assert.equal((await list({ playlistId: dest.id })).total, 2)
    await control({ kind: 'stop' })
  },
  async saveQueue(context) {
    const { page, button, field, snapshot, control } = context
    await seedList(context, '暂存素材')
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    for (const title of ['站台 · 离站', '灯影']) await field('选择 ' + title).check()
    await button('片段连播').click()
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
  async resume(context) {
    const { button, page, shot, control, catalogId } = context
    const { list, ids } = await seedList(context, '续播')
    await openLists(context)
    await button('打开片段清单 续播').click()
    await button('灯影').waitFor()
    await button('从这里连播 灯影').click()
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
    await button('随机播放').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.queueMode === 'shuffle', 'shuffle')
    await control({ kind: 'stop' })
    await button('继续播放').click()
    await waitForState(page, s => s?.phase === 'playing' && s.clip?.queueMode === 'shuffle', 'remember shuffle')
    await control({ kind: 'stop' })
  },
  async smart(context) {
    const { page, field, button, catalogId, list, shot } = context
    const { ids } = await seedList(context, '收集')
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    await button('筛选').click()
    await field('笔记类型').click()
    await page.getByRole('option', { name: '时间段', exact: true }).click()
    await field('最短时长（秒）').fill('7')
    for (const tag of ['列车', '转场']) {
      await field('标签 ' + tag).click()
      await page.waitForFunction(name => document.querySelector('[aria-label="' + name + '"]')?.checked, '标签 ' + tag)
    }
    await shot('smart-filter')
    await button('查看结果').click()
    await field('搜索笔记').fill('站台')
    await page.locator('article').filter({ hasText: '灯影' }).waitFor({ state: 'hidden' })
    assert.equal(await button('保存为智能清单').count(), 1)
    await button('保存为智能清单').click()
    await field('清单名称').fill('站台剪影')
    await button('创建').click()
    await field('清单名称').waitFor({ state: 'hidden' })
    const info = () => page.evaluate(async () => (await window.api.notes.playlists()).find(item => item.name === '站台剪影'))
    const current = await info()
    assert.equal(current.total, 2)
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
    assert.equal(await field('搜索笔记').inputValue(), '站台')
    await field('搜索笔记').clear()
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
    await field('截图附件').click()
    await page.getByRole('option', { name: '无截图', exact: true }).click()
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
    await page.locator('nav').getByText('笔记', { exact: true }).click()
    const check = name => page.getByRole('checkbox', { name, exact: true })
    const selected = ['站台 · 进站', '站台 · 离站']
    for (const item of selected) await check('选择 ' + item).check()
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
    await page.locator('article').filter({ hasText: '站台 · 进站' }).getByRole('button', { name: '管理片段清单' }).click()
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
    const result = await page.evaluate(async ({ catalogId, second, city }) => {
      const notes = []
      for (const { videoId, resourceId } of [second, city]) {
        const startMs = notes.length ? 7140 : 4260
        notes.push(await window.api.notes.create(catalogId, {
          videoId, resourceId, startMs, endMs: startMs + 1800, title: '片段 ' + videoId
        }))
      }
      return window.api.playback.playNotes({ catalogId, mode: 'queue', notes })
    }, { catalogId, second, city })
    assert.ok(result.ok, result.error)
    // Sample the composited window, since the session clock can miss a visible paused frame.
    const win = await app.browserWindow(page)
    const samples = await win.evaluate(async window => {
      const [width, height] = window.getContentSize()
      const rect = { x: Math.floor(width / 2), y: Math.floor(height / 2), width: 8, height: 8 }
      const counts = { opening: 0, transition: 0, green: 0, blue: 0 }
      const deadline = Date.now() + 20000
      while (Date.now() < deadline && counts.blue < 3) {
        const [b, g, r] = (await window.webContents.capturePage(rect)).toBitmap()
        if (r > 180 && g < 80 && b < 80) counts[counts.green ? 'transition' : 'opening']++
        if (g > 180 && r < 80 && b < 80) counts.green++
        if (b > 180 && r < 80 && g < 80) counts.blue++
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      return counts
    })
    console.log('Clip compositor samples', samples)
    assert.ok(samples.green && samples.blue, 'both requested clips should be visible')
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
    await control({ kind: 'clip', action: 'pick', index: 1 })
    await waitForState(page, s => s?.clip?.index === 1 && s.position < 2, 'jump in frozen queue')
    await control({ kind: 'stop' })
  }
}

export const workflows = Object.keys(cases)
