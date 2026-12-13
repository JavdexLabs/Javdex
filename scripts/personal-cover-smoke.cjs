// Run after desktop:build and playback:native:build. Only synthetic inputs and a
// disposable catalog are used. FFmpeg is a test fixture generator, not a runtime dependency.
const { spawnSync } = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

if (!process.versions.electron) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-cover-smoke-')))
  try {
    const run = spawnSync(require('electron'), [__filename], {
      timeout: 90000,
      stdio: 'inherit',
      env: { ...process.env, JAVDEX_TEST_USER_DATA: directory }
    })
    if (run.error) throw run.error
    assert.equal(run.status, 0)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
} else {
  const { app } = require('electron')
  const dir = process.env.JAVDEX_TEST_USER_DATA
  assert.ok(dir && path.basename(dir).startsWith('javdex-cover-smoke-'))
  app.setPath('userData', dir)
  app.setAppPath(path.resolve(__dirname, '..'))
  app.disableHardwareAcceleration()
  require('./register-test-paths.cjs')
  require('tsx/cjs')
  app
    .whenReady()
    .then(async () => {
      const { configureDesktopLibraryTestRuntime } = require('../apps/desktop/src/main/libraryRuntime')
      const { capturePersonalCover } = require('../apps/desktop/src/main/player/personalCoverCapture')
      const { initDatabaseAtPath, closeDatabase } = require('@library/db/database')
      const { ensureCatalogIdentity } = require('@library/catalog/catalogIdentity')
      const { createPersonalCoverQueue } = require('@library/catalog/personalCovers')
      const { createRemotePersonalCoverQueue } = require('../apps/desktop/src/main/application/remotePersonalCovers')
      const { createMediaLibrary } = require('@library/db/mediaLibraryRepo')
      const { mediaAssetStore } = require('@library/mediaAssetStore')
      const { scanCoordinator } = require('../apps/desktop/src/main/scanner/scanCoordinator')
      configureDesktopLibraryTestRuntime()
      const db = initDatabaseAtPath(path.join(dir, 'catalog.db'))
      const identity = ensureCatalogIdentity({ serverId: require('node:crypto').randomUUID() })
      mediaAssetStore.ensureReady()
      const root = path.join(dir, '合成样片')
      fs.mkdirSync(root)
      function fixture(name, source, filter) {
        const result = spawnSync(
          'ffmpeg',
          [
            '-nostdin',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            source,
            ...(filter ? ['-vf', filter] : []),
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            path.join(root, name)
          ],
          { stdio: 'inherit' }
        )
        if (result.error) throw result.error
        assert.equal(result.status, 0)
      }
      fixture('横屏.mp4', 'testsrc2=s=960x540:d=4:r=24', "drawbox=c=black:t=fill:enable='lt(t,2.8)'")
      fixture('竖屏.mp4', 'testsrc2=s=540x960:d=2:r=24')
      fixture('黑场.mp4', 'color=c=black:s=640x360:d=2:r=24')
      fixture('模糊.mp4', 'testsrc2=s=1280x720:d=2:r=24', 'gblur=sigma=24:steps=2')
      // Only the new 10% position has a clear picture.
      fixture('片头.mp4', 'testsrc2=s=640x360:d=4:r=24', "drawbox=c=black:t=fill:enable='not(between(t,0.2,0.6))'")
      // All candidates fail the contrast threshold. Only 65% has a visible edge.
      fixture('低对比度.mp4', 'color=c=0x484848:s=640x360:d=4:r=24',
        "drawbox=x=iw/2:w=iw/2:h=ih:c=0x606060:t=fill:enable='between(t,2.4,2.8)'")
      fixture('HDR.mp4', 'testsrc2=s=1920x1080:d=2:r=24', 'setparams=color_trc=smpte2084')
      const sharp = require('sharp')
      async function checkFallback(bytes) {
        const { stdev } = (await sharp(bytes).stats()).channels[0]
        assert.ok(stdev > 7 && stdev < 15, 'expected the strongest low-contrast candidate at 65%')
      }
      async function verifyResolution(backend, libraryId, title, width, height) {
        const { createResolutionProbe } = require('../apps/desktop/src/main/player/resolutionProbe')
        const { createPlaybackSourceResolver } = require('../apps/desktop/src/main/player/playbackSource')
        const probe = createResolutionProbe(createPlaybackSourceResolver(backend))
        const row = db.prepare('SELECT r.video_id videoId, r.id resourceId, r.quality FROM video_resources r JOIN videos v ON r.video_id=v.id WHERE r.library_id=? AND v.title=?')
        const { videoId, resourceId, quality } = row.get(libraryId, title)
        const target = { libraryId, videoId, resourceId }
        const result = await probe.run({ action: 'probe', id: require('node:crypto').randomUUID(), target })
        assert.deepEqual(result, { width, height })
        assert.equal(row.get(libraryId, title).quality, quality)
        console.log(backend.mode, 'libmpv resolution probe passed', width, height)
      }

      async function verifyStreams(backend, libraryId, folder) {
        const { createResolutionProbe } = require('../apps/desktop/src/main/player/resolutionProbe')
        const { createPlaybackSourceResolver } = require('../apps/desktop/src/main/player/playbackSource')
        const { ipcMutation } = require('../apps/desktop/src/main/application/mutationContext')
        const bytes = fs.readFileSync(path.join(root, '横屏.mp4'))
        const requests = []
        const server = require('node:http').createServer((req, res) => {
          requests.push(req.url)
          if (req.url === '/stream?key=a%2Fb') return res.writeHead(302, { Location: '/movie.mp4' }).end()
          if (req.url === '/page') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>No video</html>')
          if (req.url !== '/movie.mp4') return res.writeHead(404).end()
          const offset = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1] ?? 0)
          if (offset >= bytes.length) return res.writeHead(416).end()
          res.writeHead(req.headers.range ? 206 : 200, {
            'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': bytes.length - offset,
            ...(req.headers.range && { 'Content-Range': 'bytes ' + offset + '-' + (bytes.length - 1) + '/' + bytes.length })
          }).end(bytes.subarray(offset))
        })
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        const probe = createResolutionProbe(createPlaybackSourceResolver(backend))
        let remoteQueue
        try {
          const origin = 'http://127.0.0.1:' + server.address().port
          const add = (kind, url) => backend.videos.importResource({
            libraryId, code: '', title: backend.mode + kind, target: { kind: 'new' }, kind, url
          }, ipcMutation())
          const page = await add('web', origin + '/page')
          assert.equal(requests.length, 0)
          const strmTitle = backend.mode + 'strm'
          fs.writeFileSync(path.join(folder, strmTitle + '.strm'), origin + '/stream?key=a%2Fb')
          await scanCoordinator.run({ libraryId })
          await add('direct', origin + '/movie.mp4')
          if (backend.mode === 'remote') {
            assert.equal((await backend.libraries.coverTargets({})).length, 2)
            remoteQueue = createRemotePersonalCoverQueue(backend, {
              busy: () => false, changed: () => {}, capture: capturePersonalCover
            })
          }
          const covers = db.prepare('SELECT cover_path FROM videos WHERE title=?').pluck()
          const titles = [strmTitle, backend.mode + 'direct']
          for (let i = 0; i < 400; i++) {
            const status = await (remoteQueue ?? queue).command({ libraryId, action: 'status' })
            if (!status.running && status.total) {
              assert.equal(status.failed + status.skipped, 0, JSON.stringify(status))
              break
            }
            await new Promise(resolve => setTimeout(resolve, 50))
          }
          assert.ok(requests.includes('/stream?key=a%2Fb'))
          assert.ok(!requests.includes('/page'))
          assert.equal(covers.get(backend.mode + 'web'), null)
          for (const title of titles) {
            const cover = mediaAssetStore.readBytes(covers.get(title))
            assert.ok((await sharp(cover).stats()).channels[0].stdev > 30)
            await verifyResolution(backend, libraryId, title, 960, 540)
            await verifyPicker(backend, libraryId, title)
          }
          const target = { libraryId, videoId: page.videoId, resourceId: page.resource.id }
          assert.equal(await probe.run({ action: 'probe', id: require('node:crypto').randomUUID(), target }), null)
          assert.ok(requests.includes('/page'))
          console.log(backend.mode, 'STRM redirect, direct link, automatic and manual covers, HTML rejection passed')
        } finally {
          await remoteQueue?.stop()
          probe.dispose()
          server.closeAllConnections()
          server.close()
        }
      }

      async function verifyPicker(backend, libraryId, title) {
        const { randomUUID } = require('node:crypto')
        const { createManualCovers } = require('../apps/desktop/src/main/player/manualCovers')
        const { createPlaybackSourceResolver } = require('../apps/desktop/src/main/player/playbackSource')
        const { registerVideoHandlers } = require('../apps/desktop/src/main/ipc/videoHandlers')
        const { IPC } = require('@shared/ipc-channels')
        const handlers = new Map()
        registerVideoHandlers(backend, undefined, { register: (channel, handler) => handlers.set(channel, handler) })
        const edit = handlers.get(IPC.VIDEO_EDIT)
        const videoId = db.prepare('SELECT id FROM videos WHERE title=?').pluck().get(title)
        const lookup = () => backend.queries.getVideo({ scope: { kind: 'library', libraryId }, videoId })
        const original = await lookup()
        const target = { libraryId, videoId, resourceId: original.resources[0].id }
        const resolver = createPlaybackSourceResolver(backend)
        const picker = createManualCovers(backend, resolver, {}, {})
        const id = randomUUID()
        const run = (action, seconds) => picker.run({ id, action, target, seconds })
        try {
          const first = await run('open')
          assert.equal(first.duration, 4)
          const at = await run('seek', 1)
          assert.equal(at.seconds, 1)
          const next = await run('next')
          assert.ok(Math.abs(next.seconds - 1 - 1 / 24) < 0.001)
          assert.equal((await run('previous')).seconds, 1)
          await run('play')
          await new Promise(resolve => setTimeout(resolve, 160))
          assert.ok((await run('pause')).seconds > 1)
          const dark = await run('seek', 1)
          const light = await run('sample', 3.5)
          assert.notEqual(dark.image, light.image)
          await run('pin')
          assert.equal((await lookup()).cover_path, original.cover_path)
          await run('discard')
          await assert.rejects(edit(videoId, { coverFrameId: id }, { V: first.version }))
          await run('open')
          await run('seek', 1)
          await run('sample', 3.5)
          await run('pin')
          assert.equal(await edit(videoId, { coverFrameId: id }, { V: first.version }), true)
          const updated = await lookup()
          assert.ok(updated.revision > original.revision)
          assert.notEqual(updated.cover_path, original.cover_path)
          const stats = await sharp(mediaAssetStore.readBytes(updated.cover_path)).stats()
          assert.ok(stats.channels[0].stdev < 1, 'save the selected dark frame, not the last suggestion')
          const stale = await run('open')
          await run('pin')
          await edit(videoId, { summary: 'changed' }, { V: stale.version })
          await assert.rejects(edit(videoId, { coverFrameId: id }, { V: stale.version }))
          const pinned = await run('open')
          const sampling = run('sample', 3.5).catch(() => null)
          await run('pin')
          await sampling
          const { strm_source_path: strm, locator, kind } = db.prepare(
            'SELECT strm_source_path, locator, kind FROM video_resources WHERE id=?'
          ).get(target.resourceId)
          const file = strm ?? (kind === 'local' ? locator : null)
          if (file) {
            const { atime, mtime } = fs.statSync(file)
            const previous = strm && fs.readFileSync(file)
            try {
              if (strm) fs.writeFileSync(file, 'https://example.invalid/changed.mp4')
              else fs.utimesSync(file, atime, new Date(mtime.getTime() + 10000))
              await assert.rejects(edit(videoId, { coverFrameId: id }, { V: pinned.version }))
              assert.equal((await lookup()).cover_path, updated.cover_path)
            } finally {
              if (strm) fs.writeFileSync(file, previous)
              fs.utimesSync(file, atime, mtime)
            }
          }
          console.log(backend.mode, 'manual cover selection, save, cancel and stale edit passed')
        } finally {
          picker.dispose()
        }
      }
      async function verifyRemoteCapture() {
        const { randomUUID } = require('node:crypto')
        const { WebServer } = require('@http/server')
        const { inspectPlayStream } = require('@library/catalog/catalogPlay')
        const { claimWriter, issueOneTimeToken } = require('@library/catalog/catalogWriter')
        const { digestToken, generateSecret } = require('@library/catalog/catalogSecrets')
        const { watchRemoteCoverImports } = require('@library/catalog/remotePersonalCovers')
        const { dispatchManageOperation, putManageUpload } = require('../apps/server/src/manageDispatch')
        const { SERVER_APP_VERSION } = require('../apps/server/src/appVersion')
        const {
          createRemoteCatalogBackend
        } = require('../apps/desktop/src/main/backends/remote/remoteCatalogBackend')
        const secret = generateSecret()
        const claimId = randomUUID()
        const { oneTimeToken } = issueOneTimeToken('initialBind')
        claimWriter({
          kind: 'initialBind',
          oneTimeToken,
          candidate: { claimId, secretDigest: digestToken(secret) }
        })
        const stop = watchRemoteCoverImports(db)
        const server = new WebServer({
          staticRoot: path.join(dir, 'empty'),
          username: 'viewer',
          passwordHash: '',
          catalog: {},
          manage: {
            appVersion: SERVER_APP_VERSION,
            dispatch: dispatchManageOperation,
            putUpload: putManageUpload
          },
          play: { inspect: (input) => inspectPlayStream(input, db) }
        })
        let remote, worker
        try {
          const folder = path.join(dir, '远程样片')
          fs.mkdirSync(folder)
          fs.copyFileSync(path.join(root, '横屏.mp4'), path.join(folder, '远程.mp4'))
          fs.copyFileSync(path.join(root, '低对比度.mp4'), path.join(folder, '远程低对比度.mp4'))
          const { id } = createMediaLibrary(
            {
              name: '远程封面验收',
              productionType: 'personal',
              roots: [{ path: folder }]
            },
            claimId
          )
          await scanCoordinator.run({ libraryId: id })
          const baseUrl = `http://127.0.0.1:${await server.start(0, '127.0.0.1')}`
          remote = createRemoteCatalogBackend({
            baseUrl,
            appVersion: SERVER_APP_VERSION,
            deviceIdentity: { serverId: identity.serverId, secret },
            credentials: { isAvailable: async () => true, readWriterSecret: async () => secret }
          })
          assert.equal((await remote.reconnect()).state, 'available')
          assert.equal((await remote.libraries.coverTargets({})).length, 2)
          worker = createRemotePersonalCoverQueue(remote, {
            busy: () => false,
            changed: () => {},
            capture: capturePersonalCover
          })
          for (let i = 0; i < 400; i++) {
            const progress = await worker.command({ action: 'status', libraryId: id })
            if (progress.total && !progress.running) {
              assert.equal(progress.saved, 2, JSON.stringify(progress))
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          const coverPath = db.prepare('SELECT cover_path FROM videos WHERE title=?').pluck()
          const bytes = mediaAssetStore.readBytes(coverPath.get('远程'))
          assert.equal(mediaAssetStore.readImageDimensions(bytes).width, 960)
          await checkFallback(mediaAssetStore.readBytes(coverPath.get('远程低对比度')))
          assert.deepEqual(await remote.libraries.coverTargets({}), [])
          await verifyResolution(remote, id, '远程', 960, 540)
          await verifyPicker(remote, id, '远程')
          await worker.stop()
          worker = undefined
          await verifyStreams(remote, id, folder)
          console.log(
            'Remote HTTP scan, playback, native capture and cover upload passed',
            bytes.length,
            'bytes'
          )
        } finally {
          await worker?.stop()
          await remote?.dispose()
          await server.stop()
          stop()
        }
      }

      const { id: libraryId } = createMediaLibrary({
        name: '封面验收',
        productionType: 'personal',
        roots: [{ path: root }]
      })
      const queue = createPersonalCoverQueue({
        busy: () => false,
        capture: capturePersonalCover,
        changed: () => {}
      })
      try {
        await scanCoordinator.run({ libraryId })
        const status = () => queue.command({ action: 'status', libraryId })
        while (status().running) await new Promise((resolve) => setTimeout(resolve, 50))
        console.log(status())
        assert.equal(status().saved, 6)
        assert.equal(status().skipped, 1)
        assert.equal(status().failed, 0)
        const sizes = { 横屏: [960, 540], 竖屏: [540, 960], 模糊: [1280, 720] }
        for (const { title, cover } of db.prepare('SELECT title,cover_path cover FROM videos').all()) {
          if (title === 'HDR') {
            assert.equal(cover, null)
            continue
          }
          assert.ok(cover, title)
          const data = mediaAssetStore.readBytes(cover)
          const { width, height } = mediaAssetStore.readImageDimensions(data)
          assert.deepEqual([width, height], sizes[title] ?? [640, 360], title)
          if (title === '低对比度') await checkFallback(data)
          if (title === '片头' || title === '横屏') {
            assert.ok((await sharp(data).stats()).channels[0].stdev > 30, 'expected a clear frame, not black')
          }
        }
        assert.equal(fs.readdirSync(root).length, 7)
        const { createLocalCatalogBackend } = require('../apps/desktop/src/main/backends/local/localCatalogBackend')
        const local = createLocalCatalogBackend({ identity: { mode: 'local', catalogId: identity.catalogId } })
        await verifyResolution(local, libraryId, '竖屏', 540, 960)
        await verifyResolution(local, libraryId, 'HDR', 1920, 1080)
        await verifyPicker(local, libraryId, '横屏')
        await verifyStreams(local, libraryId, root)
        await verifyRemoteCapture()
      } finally {
        await queue.stop()
        closeDatabase()
      }
    })
    .then(
      () => app.exit(0),
      (error) => {
        console.error(error)
        app.exit(1)
      }
    )
}
