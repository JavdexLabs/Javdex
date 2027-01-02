// The first membership has real media. The others intentionally have metadata only.
// Measure the built app rather than a loop over the queue model.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, output, seedAcceptanceCatalog,
  waitForState, waitForValue } from './playback-acceptance-support.mjs'

const directory = createAcceptanceDirectory('queue-scale-')
const reports = []
let app, page
const elapsed = start => Math.round(performance.now() - start)
const memory = () => app.evaluate(() => Math.round(process.memoryUsage().rss / 1048576))
const state = () => page.evaluate(() => window.api.filmQueue.state())
async function launch() {
  app = await launchAcceptance(directory, 'queue-scale.log')
  page = await app.firstWindow()
  await page.waitForFunction(() => window.api?.filmQueue && document.querySelector('nav'))
}
try {
  const file = path.join(directory, 'scale.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file])
  const [initial] = seedAcceptanceCatalog(directory, [file])
  assert.equal(initial.videoId, 1)
  fs.writeFileSync(path.join(directory, 'this-computer.json'), JSON.stringify({
    mode: 'local', playbackVolume: 0, playerPreference: 'builtin', resumePlayback: false
  }))
  for (const size of [12, 605, 10000]) {
    const db = new DatabaseSync(path.join(directory, 'data', 'library.db'))
    try {
      db.exec(`UPDATE videos SET code='Q00001' WHERE id=1;
        WITH RECURSIVE ids(i) AS (SELECT max(id)+1 FROM videos UNION ALL SELECT i+1 FROM ids WHERE i<${size})
        INSERT INTO videos(id,code,title) SELECT i,printf('Q%05d',i),'影片 ' || i FROM ids;
        INSERT INTO library_video_memberships(library_id,video_id,discovery_key)
        SELECT 1,id,id FROM videos WHERE id NOT IN (SELECT video_id FROM library_video_memberships)`)
    } finally { db.close() }
    await launch()
    const { catalogId, total } = await state()
    const source = { kind: 'catalog', scope: { kind: 'library', libraryId: 1 }, query: { sortBy: 'code', sortDir: 'asc' } }
    const input = { action: 'start', catalogId, selection: { source } }
    let cancelMs
    if (size === 10000) {
      cancelMs = await page.evaluate(async input => {
        let cancellation
        const unsubscribe = window.api.filmQueue.onChanged(q => {
          if (q.build && !cancellation) {
            const start = performance.now()
            cancellation = window.api.filmQueue.command({ action: 'cancelBuild', catalogId: input.catalogId })
              .then(() => Math.round(performance.now() - start))
          }
        })
        const result = await window.api.filmQueue.command(input)
        unsubscribe()
        if (result.ok || !cancellation) throw new Error('cancelled build took effect')
        return cancellation
      }, input)
      assert.equal((await state()).total, total)
      assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
    }
    const rssBeforeMiB = await memory()
    const start = performance.now()
    const { result, progress } = await page.evaluate(async input => {
      const progress = []
      const unsubscribe = window.api.filmQueue.onChanged(q => { if (q.build) progress.push(q.build.done) })
      const result = await window.api.filmQueue.command(input)
      unsubscribe()
      return { result, progress }
    }, input)
    assert.ok(result.ok, result.error)
    const pages = Math.ceil(size / 200)
    assert.deepEqual([...new Set(progress)], Array.from({ length: pages - 1 }, (_, i) => (i + 1) * 200))
    const playing = await waitForState(page, s => s?.phase === 'playing' && s.position > 0.1, 'first playable film')
    const firstMs = elapsed(start)
    await waitForValue(state, s => s.current?.videoId === 1 && s.total === size, 'committed after playback')
    await page.evaluate(id => window.api.playback.control(id, { kind: 'pause', paused: true }), playing.sessionId)
    const rssPlayingMiB = await memory()
    const range = () => page.evaluate(input => window.api.filmQueue.range(input), { catalogId, anchor: 1, end: size })
    const ids = Array.from({ length: size }, (_, i) => i + 1)
    assert.deepEqual(await range(), ids)
    const query = input => page.evaluate(query => window.api.filmQueue.page(query), { catalogId, ...input })
    const searchStart = performance.now()
    const found = await query({ search: 'q' + String(size).padStart(5, '0') })
    const searchMs = elapsed(searchStart)
    assert.deepEqual(found.items.map(v => v.position), [size])
    const nextSearch = performance.now()
    const matches = await query({ search: 'Q', offset: size - 2 })
    const nextSearchMs = elapsed(nextSearch)
    assert.deepEqual(matches.items.map(v => v.position), [size - 1, size])
    const tailStart = performance.now()
    const tail = await query({ offset: Math.max(0, size - 60) })
    const tailMs = elapsed(tailStart)
    assert.deepEqual(tail.items.map(v => v.id), ids.slice(-60))
    const summaryBytes = Buffer.byteLength(JSON.stringify(await state()))
    assert.ok(summaryBytes < 1000)
    await closeAcceptance(app)
    app = undefined
    const reopen = performance.now()
    await launch()
    assert.equal((await state()).total, size)
    assert.deepEqual(await range(), ids)
    const reopenMs = elapsed(reopen)
    assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
    const saveStart = performance.now()
    const saved = await page.evaluate(({ catalogId, size }) => window.api.filmQueue.save({
      catalogId, destination: { name: 'Selection ' + size }
    }), { catalogId, size })
    const saveMs = elapsed(saveStart)
    assert.ok(!saved.incomplete)
    assert.equal(saved.added, size)
    // A user can retry after an interrupted append. Exercise every batch again.
    const again = await page.evaluate(input => window.api.filmQueue.save(input), {
      catalogId, destination: { playlistId: saved.playlistId, ...saved.versions.P }
    })
    assert.ok(!again.incomplete)
    assert.equal(again.added, 0)
    const members = await page.evaluate(async ({ playlistId, size }) => {
      const all = []
      for (let offset = 0; offset < size; offset += 200) {
        const result = await window.api.playlists.videoPage(playlistId, { offset, limit: 200 })
        if (result.total !== size) throw new Error('unexpected saved selection size')
        all.push(...result.videos.map(v => v.id))
      }
      return all
    }, { playlistId: saved.playlistId, size })
    assert.deepEqual(members, ids)
    const metrics = {}
    if (size === 10000) {
      const dock = page.getByRole('region', { name: '内置播放器' })
      const panel = page.getByRole('complementary', { name: '影片播放队列' })
      const current = panel.locator('[data-film-row][aria-current]')
      const open = performance.now()
      await dock.getByRole('button', { name: '正在播放' }).click()
      await current.waitFor()
      metrics.panelMs = elapsed(open)
      metrics.visibleRows = await panel.locator('[data-film-row]').count()
      assert.ok(metrics.visibleRows > 0 && metrics.visibleRows < 30)
      const filter = performance.now()
      await panel.getByRole('searchbox').fill('Q10000')
      await panel.getByText('匹配 1 部').waitFor()
      await panel.locator('[data-film-row="10000"]').waitFor()
      metrics.filterMs = elapsed(filter)
      const locate = performance.now()
      await panel.getByRole('button', { name: '定位当前影片' }).click()
      await current.waitFor()
      metrics.locateMs = elapsed(locate)
      const edit = async action => {
        const begin = performance.now()
        const result = await page.evaluate(command => window.api.filmQueue.command(command), { catalogId, ...action })
        assert.ok(result.ok, result.error)
        return elapsed(begin)
      }
      metrics.moveMs = await edit({ action: 'move', videoIds: [2], beforeId: size })
      assert.deepEqual(await range(), [1, ...ids.slice(2, -1), 2, size])
      metrics.removeMs = await edit({ action: 'remove', videoIds: [2] })
      assert.deepEqual(await range(), [1, ...ids.slice(2)])
      assert.equal((await state()).current.videoId, 1)
    }
    assert.equal(await page.evaluate(() => window.api.playback.snapshot()), null)
    await closeAcceptance(app)
    app = undefined
    const deviceBytes = fs.statSync(path.join(directory, 'film-queues.json')).size
    const resultRow = { size, pages, firstMs, cancelMs, searchMs, nextSearchMs, tailMs, reopenMs, saveMs, rssBeforeMiB, rssPlayingMiB, summaryBytes, deviceBytes, ...metrics }
    reports.push(resultRow)
    console.log(JSON.stringify(resultRow))
  }
  fs.writeFileSync(path.join(output, 'queue-scale.json'), JSON.stringify(reports, null, 2))
} finally {
  if (app) await closeAcceptance(app)
  fs.rmSync(directory, { force: true, recursive: true })
}
