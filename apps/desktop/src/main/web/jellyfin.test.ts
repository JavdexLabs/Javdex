import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { addMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { isBrowserRequest } from '@http/browserRoutes'
import { hashPassword, verifyPassword, WebSessions } from '@http/auth'
import { JELLYFIN_DEVICES_FILE, reconcileJellyfinCredentials } from '@http/jellyfin/credentials'
import { JellyfinCatalogQueryReader, makeJellyfinId } from '@http/jellyfin/catalogQuery'
import { WebCatalog } from '@http/catalog'
import { WebServer } from '@http/server'
import { startFetchServer } from '../../../../../scripts/test-http'

const password = 'fixture web password'
const browser = 'MediaBrowser Client="Fixture", Device="Test Apple TV", DeviceId="fixture", Version="1"'
const fixtureBytes = Buffer.from('0123456789abcdef')
async function jsonAs<T>(response: Response): Promise<T> {
  return await response.json() as T
}
interface MoviePage {
  Items: { Id: string; Name: string; Overview?: string }[]
  TotalRecordCount: number
  StartIndex: number
}

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-jellyfin-'))
  const libraryPath = path.join(root, 'media')
  fs.mkdirSync(libraryPath)
  const secondLibraryPath = path.join(root, 'media-b')
  fs.mkdirSync(secondLibraryPath)
  const db = initDatabaseAtPath(path.join(root, 'data.db'))
  const root1 = addMediaLibraryRoot({ libraryId: 1, expectedRevision: 1, root: { path: libraryPath } })
  db.exec("UPDATE media_libraries SET name = 'Library A' WHERE id = 1; INSERT INTO media_libraries (id,name,position) VALUES (2,'Library B',10),(3,'Library C',20)")
  const root2 = addMediaLibraryRoot({ libraryId: 2, expectedRevision: 1, root: { path: secondLibraryPath } })
  fs.writeFileSync(path.join(libraryPath, 'movie.mp4'), fixtureBytes)
  fs.writeFileSync(path.join(secondLibraryPath, 'same.mkv'), fixtureBytes)
  fs.writeFileSync(path.join(libraryPath, 'offline.mp4'), fixtureBytes)
  const first = insertTestVideoWithFile(db, { code: 'A%100', title: 'Alpha', summary: 'Public overview',
    filePath: path.join(libraryPath, 'movie.mp4'), rootId: root1.id, isPrimary: false })
  const offline = insertTestVideoWithFile(db, { code: 'ZETA', title: 'Zeta', filePath: path.join(libraryPath, 'offline.mp4'), rootId: root1.id })
  const strm = insertTestVideoWithFile(db, { code: 'STRM', filePath: path.join(libraryPath, 'strm.mp4'), rootId: root1.id })
  const hidden = insertTestVideoWithFile(db, { code: 'HIDDEN', filePath: path.join(libraryPath, 'hidden.mp4'), rootId: root1.id })
  db.prepare('UPDATE library_video_memberships SET is_hidden=1 WHERE video_id=?').run(hidden.videoId)
  db.prepare("UPDATE video_resources SET kind='direct', root_id=NULL, strm_source_path=?, locator=? WHERE id=?")
    .run('/synthetic/only.strm', 'https://example.invalid/a', strm.fileId)
  db.prepare('UPDATE videos SET cover_path=?, release_date=? WHERE id=?').run('covers/alpha.png', '2023-01-01', first.videoId)
  db.prepare(`INSERT INTO video_resources(library_id, video_id, kind, locator, resource_key, source_identity, strm_source_path, is_primary)
    VALUES(1,?,'direct','https://example.invalid/main','strm-main','strm-source','/synthetic/main.strm',1)`).run(first.videoId)
  ensureVideoMembership({ libraryId: 2, videoId: first.videoId, addedVia: 'shared' }, db)
  const second = Number(db.prepare(`INSERT INTO video_resources(library_id,video_id,kind,locator,root_id,resource_key,source_identity,is_primary)
    VALUES(2,?,'local',?,?,'second','second-identity',1)`).run(first.videoId, path.join(secondLibraryPath, 'same.mkv'), root2.id).lastInsertRowid)
  fs.unlinkSync(path.join(libraryPath, 'offline.mp4'))
  const reader = new JellyfinCatalogQueryReader(db)
  const browserCatalog = new WebCatalog(db)
  const hash = await hashPassword(password)
  const devicesFile = path.join(root, JELLYFIN_DEVICES_FILE)
  let namespace = 'catalog-test'
  let server: WebServer | undefined
  const launch = async () => {
    await server?.stop()
    const catalog = {
      home: browserCatalog.home.bind(browserCatalog), collections: browserCatalog.collections.bind(browserCatalog),
      browse: browserCatalog.browse.bind(browserCatalog), detail: browserCatalog.detail.bind(browserCatalog),
      media: browserCatalog.media.bind(browserCatalog),
      image: async (video: number) => {
        assert.equal(video, first.videoId)
        return { body: Buffer.from('poster fixture'), mime: 'image/png' }
      }
    }
    server = new WebServer({ username: 'viewer', passwordHash: hash, staticRoot: root, catalog,
      sessions: new WebSessions(Date.now, path.join(root, 'web-devices.json')),
      jellyfin: { database: () => db, namespace: () => namespace,
        read: async query => reader.read(query), sessions: new WebSessions(Date.now, devicesFile) } })
    const port = await startFetchServer(p => server!.start(p, '127.0.0.1'))
    const origin = `http://127.0.0.1:${port}`
    const request = (url: string, authorization?: string, init?: RequestInit) =>
      fetch(origin + url, { ...init, headers: { ...(authorization ? { Authorization: authorization } : {}), ...init?.headers } })
    const login = async () => {
      const response = await request('/Users/AuthenticateByName', browser, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'viewer', Pw: password })
      })
      assert.equal(response.status, 200, await response.clone().text())
      assert.equal(response.headers.has('set-cookie'), false)
      const auth = await jsonAs<{ AccessToken: string; User: { Id: string } }>(response)
      return { authorization: `${browser}, Token="${auth.AccessToken}"`, token: auth.AccessToken, userId: auth.User.Id }
    }
    return { server, request, login, origin, port }
  }
  t.after(async () => {
    await server?.stop()
    closeDatabase()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { db, launch, first, second, offline, devicesFile, setNamespace: (id: string) => { namespace = id } }
}

test('Jellyfin uses current per-library membership, selects local resources and serves poster and byte ranges', async t => {
  const f = await fixture(t)
  const { request, login, origin } = await f.launch()
  const instance = await jsonAs<{ localAddress: string; version: string }>(await request('/System/Info/Public'))
  assert.equal(instance.localAddress, origin)
  assert.equal(instance.version, '12.4.0')
  assert.equal((await request('/UserViews')).status, 401)
  const { authorization, token, userId } = await login()
  assert.equal((await request('/Users/Me', authorization)).status, 200)
  assert.equal((await request('/Users/Me?api_key=' + token)).status, 401)
  assert.equal((await request('/api/session', authorization)).status, 401)
  assert.equal((await request('/Items?UserId=' + 'a'.repeat(32), authorization)).status, 403)

  const libraryA = makeJellyfinId('catalog-test', 'library', 1)
  const a = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const b = makeJellyfinId('catalog-test', 'movie', 2, f.first.videoId)
  const offline = makeJellyfinId('catalog-test', 'movie', 1, f.offline.videoId)
  assert.equal((await request('/Items/' + a, authorization)).status, 200, 'direct ID works before browsing')
  const views = await jsonAs<MoviePage>(await request('/UserViews?UserId=' + userId, authorization))
  assert.deepEqual(views.Items.map((item: { Name: string }) => item.Name), ['Library A', 'Library B', 'Library C'])
  const all = await jsonAs<MoviePage>(await request('/Items?IncludeItemTypes=Movie&Limit=1&StartIndex=1&SortBy=SortName', authorization))
  assert.equal(all.TotalRecordCount, 3)
  assert.equal(all.StartIndex, 1)
  assert.equal(all.Items[0].Id, b)
  const search = await jsonAs<MoviePage>(await request(`/Items?ParentId=${libraryA}&Fields=Overview&SearchTerm=%25`, authorization))
  assert.equal(search.TotalRecordCount, 1)
  assert.equal(search.Items[0].Overview, 'Public overview')
  assert.equal((await jsonAs<MoviePage>(await request('/Items?IncludeItemTypes=Series', authorization))).TotalRecordCount, 0)
  assert.equal((await request('/Items?Limit=-1', authorization)).status, 400)
  assert.equal((await request('/Items?SortBy=constructor', authorization)).status, 400)
  const poster = await request('/Items/' + a + '/Images/Primary?maxWidth=320', authorization)
  assert.equal(poster.headers.get('content-type'), 'image/png')
  assert.equal(await poster.text(), 'poster fixture')

  const playback = await jsonAs<{ MediaSources: { Id: string; Path: string; Container: string; Size: number }[] }>(await request('/Items/' + a + '/PlaybackInfo', authorization))
  const source = playback.MediaSources[0]
  assert.equal(source.Id, makeJellyfinId('catalog-test', 'source', 1, f.first.videoId, f.first.fileId))
  assert.equal(source.Container, 'mp4')
  assert.equal(source.Size, fixtureBytes.length)
  assert.doesNotMatch(JSON.stringify(source), /\/var\/|\/tmp\/|api_key|Token=/i)
  assert.equal((await request('/Items/' + a + '/PlaybackInfo', authorization, { method: 'POST' })).status, 200)
  assert.equal((await request('/Items/' + offline + '/PlaybackInfo', authorization)).status, 404)
  const ranged = await request(source.Path, authorization, { headers: { Range: 'bytes=3-7' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('content-range'), 'bytes 3-7/16')
  assert.equal(await ranged.text(), '34567')
  const head = await request('/Videos/' + a + '/stream?static=true', authorization, { method: 'HEAD', headers: { Range: 'bytes=-3' } })
  assert.equal(head.status, 206)
  assert.equal(await head.text(), '')
  const outside = await request(source.Path, authorization, { headers: { Range: 'bytes=999-' } })
  assert.equal(outside.status, 416)
  assert.equal(outside.headers.get('content-range'), 'bytes */16')
  const otherSource = makeJellyfinId('catalog-test', 'source', 2, f.first.videoId, f.second)
  assert.equal((await request('/Videos/' + a + '/stream?MediaSourceId=' + otherSource, authorization)).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden = 1 WHERE video_id = ? AND library_id = 1').run(f.first.videoId)
  for (const route of ['/Items/' + a, '/Items/' + a + '/Images/Primary', '/Items/' + a + '/PlaybackInfo', source.Path]) {
    assert.equal((await request(route, authorization)).status, 404, route)
  }
  assert.equal((await request('/Items/' + b, authorization)).status, 200)
  f.setNamespace('after-restore')
  assert.equal((await request('/Items/' + b, authorization)).status, 404)
})

test('player scope, restart, expiry by logout, selective revocation and unified stop', async t => {
  const f = await fixture(t)
  let host = await f.launch()
  const first = await host.login()
  const second = await host.login()
  const web = await host.request('/api/login', undefined, { method: 'POST', headers: {
    Origin: host.origin, 'X-Javdex-Client': 'web', 'Content-Type': 'application/json'
  }, body: JSON.stringify({ username: 'viewer', password, remember: true }) })
  const cookie = web.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await host.request('/Users/Me', undefined, { headers: { Cookie: cookie } })).status, 401)
  assert.ok(!fs.readFileSync(f.devicesFile, 'utf8').includes(first.token))

  host = await f.launch()
  assert.equal((await host.request('/Users/Me', first.authorization)).status, 200)
  assert.equal((await host.request('/Sessions/Logout', first.authorization, { method: 'POST' })).status, 204)
  assert.equal((await host.request('/Users/Me', first.authorization)).status, 401)
  assert.equal((await host.request('/Users/Me', second.authorization)).status, 200)
  const third = await host.login()
  const playerId = host.server.playerDevices[0].id
  host.server.removePlayer(playerId)
  assert.equal((await host.request('/Users/Me', second.authorization)).status, 401)
  assert.equal((await host.request('/api/session', undefined, { headers: { Cookie: cookie } })).status, 200)

  host.server.setBrowserEnabled(false)
  assert.equal((await host.request('/System/Info/Public')).status, 404)
  assert.equal((await host.request('/Users/Me', third.authorization)).status, 404)
  host.server.setBrowserEnabled(true)
  assert.equal((await host.request('/Users/Me', third.authorization)).status, 401)
})

test('web and Jellyfin password attempts share one login budget', async t => {
  const f = await fixture(t)
  const host = await f.launch()
  const browserLogin = (password: string) => host.request('/api/login', undefined, { method: 'POST', headers: {
    Origin: host.origin, 'X-Javdex-Client': 'web', 'Content-Type': 'application/json'
  }, body: JSON.stringify({ username: 'viewer', password }) })
  const playerLogin = (pw: string, origin?: string) => host.request('/Users/AuthenticateByName', browser, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ Username: 'viewer', Pw: pw })
  })
  assert.equal((await playerLogin(password, 'http://other.test')).status, 403)
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await browserLogin('incorrect password')).status, 401)
    assert.equal((await playerLogin('incorrect password')).status, 401)
  }
  assert.equal((await browserLogin(password)).status, 429)
  assert.equal((await playerLogin(password)).status, 429)
})

test('player revocation interrupts streams and a failed restore revocation blocks old tokens', async t => {
  const f = await fixture(t)
  const host = await f.launch()
  const a = await host.login()
  const b = await host.login()
  const file = path.join(path.dirname(f.db.name), 'media', 'movie.mp4')
  fs.truncateSync(file, 32 * 1024 * 1024)
  const id = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const openPausedStream = (authorization: string): Promise<http.IncomingMessage> =>
    new Promise((resolve, reject) => {
      http.get(host.origin + '/Videos/' + id + '/stream', { headers: { Authorization: authorization } }, response => {
        response.pause()
        response.on('error', () => {})
        t.after(() => response.destroy())
        resolve(response)
      }).once('error', reject)
    })
  const awaitClose = (stream: http.IncomingMessage): Promise<void> =>
    new Promise(resolve => stream.once('close', resolve))

  const stream = await openPausedStream(a.authorization)
  assert.equal(stream.statusCode, 200)
  const closed = awaitClose(stream)
  host.server.removePlayer(host.server.playerDevices[0].id)
  stream.resume()
  await closed
  assert.equal(stream.complete, false)
  assert.equal((await host.request('/Users/Me', b.authorization)).status, 200)

  const restoreStream = await openPausedStream(b.authorization)
  assert.equal(restoreStream.statusCode, 200)
  const restoreClosed = awaitClose(restoreStream)
  const rename = fs.renameSync
  const failSave = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === f.devicesFile) throw new Error('disk failure')
    rename(from, to)
  })
  try {
    f.setNamespace('restored-catalog')
    assert.throws(() => host.server.revokePlayersForRestore(), /设备记录保存失败/)
    restoreStream.resume()
    await restoreClosed
    assert.equal(restoreStream.complete, false)
    assert.equal((await host.request('/Users/Me', b.authorization)).status, 503)
    assert.equal((await host.request('/UserViews', b.authorization)).status, 503)
  } finally {
    failSave.mock.restore()
  }
  host.server.revokePlayersForRestore()
  assert.equal((await host.request('/Users/Me', b.authorization)).status, 401)
  const afterRestore = await host.login()
  assert.equal((await host.request('/UserViews', afterRestore.authorization)).status, 200)
})

test('environment credential version distinguishes a fresh salt from an actual credential change', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-player-credentials-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, JELLYFIN_DEVICES_FILE)
  let sessions = new WebSessions(Date.now, file)
  const same = (verifier: string) => verifyPassword(password, verifier)
  const first = await hashPassword(password)
  await reconcileJellyfinCredentials(root, sessions, 'viewer', first, same)
  const token = sessions.create(true)
  sessions = new WebSessions(Date.now, file)
  const second = await hashPassword(password)
  assert.notEqual(first, second)
  await reconcileJellyfinCredentials(root, sessions, 'viewer', second, same)
  assert.equal(sessions.check(token), true)
  const changed = 'different fixture password'
  await reconcileJellyfinCredentials(root, sessions, 'viewer', await hashPassword(changed), verifier => verifyPassword(changed, verifier))
  assert.equal(sessions.check(token), false)
  const explicit = await hashPassword(changed)
  await reconcileJellyfinCredentials(root, sessions, 'viewer', explicit)
  const newToken = sessions.create(true)
  await reconcileJellyfinCredentials(root, sessions, 'viewer', explicit)
  assert.equal(sessions.check(newToken), true)
  await reconcileJellyfinCredentials(root, sessions, 'new-viewer', explicit)
  assert.equal(sessions.check(newToken), false)
})

test('gateway whitelist is limited to exact methods, IDs and player routes', () => {
  const id = '12345678-1234-1234-1234-123456789012'
  for (const [method, url] of [
    ['GET', '/System/Info/Public'], ['POST', '/Users/AuthenticateByName'], ['GET', '/UserViews'],
    ['POST', '/Sessions/Logout'], ['POST', `/Items/${id}/PlaybackInfo`],
    ['HEAD', `/Items/${id}/Images/Primary/0`], ['HEAD', `/Videos/${id}/stream.mkv`]
  ]) assert.equal(isBrowserRequest(method, url), true, url)
  for (const [method, url] of [
    ['GET', '/System/Info'], ['POST', '/manage/v1/browser.playerRemove'], ['DELETE', `/Items/${id}`],
    ['POST', `/Videos/${id}/stream`], ['GET', `/Videos/${id}/master.m3u8`],
    ['GET', '/Videos/catalog-id/stream'], ['GET', `/Items/${id}/Images/Backdrop`]
  ]) assert.equal(isBrowserRequest(method, url), false, url)
})
