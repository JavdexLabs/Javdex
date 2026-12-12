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
        const {
          createRemotePersonalCoverQueue
        } = require('../apps/desktop/src/main/application/remotePersonalCovers')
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
          const { id } = createMediaLibrary(
            {
              name: '远程封面验收',
              productionType: 'personal',
              autoPersonalCover: true,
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
          assert.equal((await remote.libraries.coverTargets({})).length, 1)
          worker = createRemotePersonalCoverQueue(remote, {
            busy: () => false,
            changed: () => {},
            capture: capturePersonalCover
          })
          for (let i = 0; i < 400; i++) {
            const progress = await worker.command({ action: 'status', libraryId: id })
            if (progress.total && !progress.running) {
              assert.equal(progress.saved, 1, JSON.stringify(progress))
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          const rel = db.prepare("SELECT cover_path FROM videos WHERE title='远程'").pluck().get()
          const bytes = mediaAssetStore.readBytes(rel)
          assert.equal(mediaAssetStore.readImageDimensions(bytes).width, 960)
          assert.deepEqual(await remote.libraries.coverTargets({}), [])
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
        autoPersonalCover: true,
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
        assert.equal(status().saved, 2)
        assert.equal(status().skipped, 2)
        for (const { title, cover } of db.prepare('SELECT title,cover_path cover FROM videos').all()) {
          if (title === '黑场' || title === '模糊') assert.equal(cover, null)
          else {
            const data = mediaAssetStore.readBytes(cover)
            const dimensions = mediaAssetStore.readImageDimensions(data)
            assert.equal(dimensions.width, title === '横屏' ? 960 : 540)
            assert.equal(dimensions.height, title === '横屏' ? 540 : 960)
          }
        }
        assert.equal(fs.readdirSync(root).length, 4)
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
