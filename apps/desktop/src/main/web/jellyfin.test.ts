import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { addMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { isBrowserRequest } from '@http/browserRoutes'
import { hashPassword, verifyPassword, WebSessions } from '@http/auth'
import { JELLYFIN_DEVICES_FILE, reconcileJellyfinCredentials } from '@http/jellyfin/credentials'
import { JellyfinCatalogQueryReader, makeJellyfinId } from '@http/jellyfin/catalogQuery'
import { WebCatalog } from '@http/catalog'
import { WebServer } from '@http/server'
import { startFetchServer } from '../../../../../scripts/test-http'

const password = 'fixture web password'
const browser = 'MediaBrowser Client="Fixture", Device="Test Apple TV", DeviceId="fixture", Version="1"'
const crossSite = { Origin: 'https://player.test', 'Sec-Fetch-Site': 'cross-site' }
const fixtureBytes = Buffer.from('0123456789abcdef')
async function jsonAs<T>(response: Response): Promise<T> {
  return await response.json() as T
}
interface MoviePage {
  Items: { Id: string; Name: string; Overview?: string; ProductionYear?: number; ImageTags: { Primary?: string } }[]
  TotalRecordCount: number
  StartIndex: number
}

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-jellyfin-'))
  const priorUserData = process.env.JAVDEX_TEST_USER_DATA
  process.env.JAVDEX_TEST_USER_DATA = root
  let server: WebServer | undefined
  t.after(async () => {
    await server?.stop()
    closeDatabase()
    if (priorUserData === undefined) delete process.env.JAVDEX_TEST_USER_DATA
    else process.env.JAVDEX_TEST_USER_DATA = priorUserData
    fs.rmSync(root, { recursive: true, force: true })
  })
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
  const cover = 'covers/alpha.png'
  const coverPath = mediaAssetStore.resolve(cover)
  fs.mkdirSync(path.dirname(coverPath), { recursive: true })
  await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#d02020' } })
    .composite([{ left: 800, top: 0, input: { create: { width: 400, height: 600, channels: 3, background: '#2020d0' } } }])
    .png().toFile(coverPath)
  db.prepare('UPDATE videos SET cover_path=?, release_date=? WHERE id=?').run(cover, '2023-01-01', first.videoId)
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
  const launch = async () => {
    await server?.stop()
    server = new WebServer({ username: 'viewer', passwordHash: hash, staticRoot: root, catalog: browserCatalog,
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
  return { db, launch, first, second, secondRootId: root2.id, offline, devicesFile, setNamespace: (id: string) => { namespace = id } }
}

test('Jellyfin uses current per-library membership, selects local resources and serves poster and byte ranges', async t => {
  const f = await fixture(t)
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  const { request, login, origin } = await f.launch()
  const instance = await jsonAs<{ localAddress: string; version: string }>(await request('/System/Info/Public'))
  assert.equal(instance.localAddress, origin)
  assert.equal(instance.version, '12.4.0')
  assert.equal((await request('/UserViews')).status, 401)
  const { authorization, token, userId } = await login()
  const currentUser = await request('/Users/Me', authorization)
  assert.equal(currentUser.status, 200)
  const currentUserData = await currentUser.json()
  const userById = await request('/Users/' + userId, authorization)
  assert.equal(userById.status, 200)
  assert.deepEqual(await userById.json(), currentUserData)
  assert.equal((await request('/Users/' + userId)).status, 401)
  const foreignUserId = 'a'.repeat(32)
  assert.equal((await request('/Users/' + foreignUserId, authorization)).status, 403)
  assert.equal((await request('/Users/' + foreignUserId + '/Views', authorization)).status, 403)
  assert.equal((await request('/Users/Me?api_key=' + token)).status, 401)
  assert.equal((await request('/api/session', authorization)).status, 401)
  assert.equal((await request('/Items?UserId=' + foreignUserId, authorization)).status, 403)

  const libraryA = makeJellyfinId('catalog-test', 'library', 1)
  const a = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const b = makeJellyfinId('catalog-test', 'movie', 2, f.first.videoId)
  const offline = makeJellyfinId('catalog-test', 'movie', 1, f.offline.videoId)
  const openedFiles = t.mock.method(fs.promises, 'open')
  const openedMovie = () => openedFiles.mock.calls.some(call => String(call.arguments[0]).endsWith('movie.mp4'))
  const item = await request('/Items/' + a, authorization)
  assert.equal(item.status, 200, 'direct ID works before browsing')
  const itemByUser = await request('/Users/' + userId + '/Items/' + a + '?Fields=ShareLevel', authorization)
  assert.equal(itemByUser.status, 200)
  const detail = await jsonAs<{ Name: string; Overview: string; UserData: { Played: boolean; PlaybackPositionTicks: number };
    MediaSources: { Name: string; Container: string; Path: string }[] }>(itemByUser)
  assert.deepEqual(detail, await item.json())
  assert.equal(detail.Name, 'A%100 Alpha')
  assert.equal(detail.Overview, 'Public overview')
  assert.equal(detail.UserData.Played, false)
  assert.equal(detail.UserData.PlaybackPositionTicks, 0)
  assert.equal(detail.MediaSources[0].Container, 'mp4')
  assert.equal(detail.MediaSources[0].Name, detail.Name)
  assert.match(detail.MediaSources[0].Path, /^\/Videos\//)
  assert.doesNotMatch(detail.MediaSources[0].Path, /movie\.mp4|api_key|Token=/i)
  assert.equal(openedMovie(), false, 'title and detail source info do not wait on opening the original')
  assert.equal((await request('/Users/' + userId + '/Items/' + a)).status, 401)
  assert.equal((await request('/Users/' + foreignUserId + '/Items/' + a, authorization)).status, 403)
  const views = await jsonAs<MoviePage>(await request('/UserViews?UserId=' + userId, authorization))
  assert.deepEqual(views.Items.map((item: { Name: string }) => item.Name), ['Library A', 'Library B', 'Library C'])
  const viewsByUser = await request('/Users/' + userId + '/Views', authorization)
  assert.equal(viewsByUser.status, 200)
  assert.deepEqual(await jsonAs<MoviePage>(viewsByUser), views)
  assert.equal((await request('/Users/' + userId + '/Views')).status, 401)
  assert.equal((await request('/Users/' + userId + '/Views?UserId=' + foreignUserId, authorization)).status, 403)
  for (const endpoint of ['/Items/Resume', '/Users/' + userId + '/Items/Resume']) {
    const resume = await request(endpoint + '?StartIndex=2', authorization)
    assert.equal(resume.status, 200)
    assert.deepEqual(await resume.json(), { Items: [], TotalRecordCount: 0, StartIndex: 2 })
    assert.equal((await request(endpoint)).status, 401)
  }
  assert.equal((await request('/Users/' + foreignUserId + '/Items/Resume', authorization)).status, 403)
  const all = await jsonAs<MoviePage>(await request('/Items?IncludeItemTypes=Movie&Limit=1&StartIndex=1&SortBy=SortName', authorization))
  assert.equal(all.TotalRecordCount, 3)
  assert.equal(all.StartIndex, 1)
  assert.equal(all.Items[0].Id, b)
  assert.equal(all.Items[0].Name, 'A%100 Alpha')
  const itemsByUser = await request('/Users/' + userId + '/Items?IncludeItemTypes=Movie&Limit=1&StartIndex=1&SortBy=SortName', authorization)
  assert.equal(itemsByUser.status, 200)
  assert.deepEqual(await jsonAs<MoviePage>(itemsByUser), all)
  assert.equal((await request('/Users/' + userId + '/Items')).status, 401)
  assert.equal((await request('/Users/' + foreignUserId + '/Items', authorization)).status, 403)
  const search = await jsonAs<MoviePage>(await request(`/Items?ParentId=${libraryA}&Fields=Overview&SearchTerm=%25`, authorization))
  assert.equal(search.TotalRecordCount, 1)
  assert.equal(search.Items[0].Overview, 'Public overview')
  assert.equal((await jsonAs<MoviePage>(await request('/Items?IncludeItemTypes=Series', authorization))).TotalRecordCount, 0)
  assert.equal((await request('/Items?Limit=-1', authorization)).status, 400)
  assert.equal((await request('/Items?SortBy=constructor', authorization)).status, 400)
  const poster = await request('/Items/' + a + '/Images/Primary?maxWidth=320', authorization)
  assert.equal(poster.status, 200)
  assert.equal(poster.headers.get('content-type'), 'image/webp')
  const smallPoster = await sharp(Buffer.from(await poster.arrayBuffer())).metadata()
  assert.deepEqual([smallPoster.width, smallPoster.height], [213, 320])
  const tag = search.Items[0].ImageTags.Primary
  assert.ok(tag)
  const posterPath = `/Items/${a}/Images/Primary`
  const taggedPoster = await request(`${posterPath}?tag=${tag}`)
  assert.equal(taggedPoster.status, 200)
  const { data, info } = await sharp(Buffer.from(await taggedPoster.arrayBuffer())).raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [400, 600])
  assert.ok(data[2] > 160 && data[0] < 80, 'the poster begins in the blue area at the right edge of the original')
  assert.equal((await request(`${posterPath}?tag=${tag}`, undefined, { method: 'HEAD' })).status, 200)
  assert.equal((await request(`${posterPath}?tag=${tag}`, undefined, { method: 'HEAD', headers: crossSite })).status, 200)
  assert.equal((await request(posterPath, authorization, { headers: crossSite })).status, 200)
  assert.equal((await request(posterPath, undefined, { headers: crossSite })).status, 401)
  assert.equal((await request('/Items/' + a, authorization, { headers: crossSite })).status, 403)
  assert.equal((await request(`/api/videos/${f.first.videoId}/images/cover?tag=${tag}`, authorization, { headers: crossSite })).status, 403)
  assert.equal((await request(`${posterPath}?tag=${tag}`, authorization, { method: 'DELETE', headers: crossSite })).status, 403)
  assert.equal((await request(posterPath)).status, 401)
  assert.equal((await request(`/Items/${b}/Images/Primary?tag=${tag}`)).status, 401)
  assert.equal((await request(`/Items/${a}?tag=${tag}`)).status, 401)
  assert.equal((await request(`/Videos/${a}/stream?tag=${tag}`)).status, 401)
  const tamperedTag = tag.slice(0, -1) + (tag.endsWith('0') ? '1' : '0')
  assert.equal((await request(`${posterPath}?tag=${tamperedTag}`)).status, 401)
  assert.equal((await request(`${posterPath}?tag=${tamperedTag}`, undefined, { headers: crossSite })).status, 401)
  const setCover = f.db.prepare('UPDATE videos SET cover_path = ? WHERE id = ?')
  setCover.run('covers/replaced.png', f.first.videoId)
  assert.equal((await request(`${posterPath}?tag=${tag}`)).status, 404)
  setCover.run('covers/alpha.png', f.first.videoId)
  clock.mock.mockImplementation(() => now + 60 * 60 * 1000)
  try {
    assert.equal((await request(`${posterPath}?tag=${tag}`)).status, 401)
  } finally {
    clock.mock.mockImplementation(() => now)
  }

  const playback = await jsonAs<{ MediaSources: { Id: string; Path: string; Container: string; Size: number }[] }>(await request('/Items/' + a + '/PlaybackInfo', authorization))
  assert.equal(openedMovie(), true, 'requesting playback info opens the original to probe track metadata')
  const source = playback.MediaSources[0]
  assert.equal(source.Id, makeJellyfinId('catalog-test', 'source', 1, f.first.videoId, f.first.fileId))
  assert.equal(source.Container, 'mp4')
  assert.equal(source.Size, fixtureBytes.length)
  assert.doesNotMatch(JSON.stringify(source), /\/var\/|\/tmp\/|api_key|Token=/i)
  const playbackUrl = new URL(source.Path, origin)
  assert.equal(playbackUrl.pathname, `/Videos/${a}/stream.mp4`)
  assert.deepEqual(Object.fromEntries(playbackUrl.searchParams), { Static: 'true', MediaSourceId: source.Id })
  assert.equal((await request('/Items/' + a + '/PlaybackInfo', authorization, { method: 'POST' })).status, 200)
  const report = { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ItemId: a, PositionTicks: 125_000_000 }) }
  for (const endpoint of ['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped']) {
    assert.equal((await request(endpoint, undefined, report)).status, 401)
    assert.equal((await request(endpoint, authorization, report)).status, 204)
  }
  const afterReport = await jsonAs<typeof detail>(await request('/Items/' + a, authorization))
  assert.equal(afterReport.UserData.PlaybackPositionTicks, 0)
  const offlineDetail = await request('/Items/' + offline, authorization)
  assert.equal(offlineDetail.status, 200)
  const offlineDto = await jsonAs<{ Name: string; MediaSources: unknown[] }>(offlineDetail)
  assert.equal(offlineDto.Name, 'ZETA')
  assert.deepEqual(offlineDto.MediaSources, [])
  f.db.prepare('UPDATE videos SET title = ? WHERE id = ?').run('ZETA Offline title', f.offline.videoId)
  const prefixed = await jsonAs<MoviePage['Items'][number]>(await request('/Items/' + offline, authorization))
  assert.equal(prefixed.Name, 'ZETA Offline title')
  const offlinePlayback = await request('/Items/' + offline + '/PlaybackInfo', authorization)
  assert.equal(offlinePlayback.status, 404)
  assert.deepEqual(await offlinePlayback.json(), { error: '原片文件不存在' })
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
  assert.equal((await request(`${posterPath}?tag=${tag}`)).status, 404)
  for (const route of ['/Items/' + a, '/Items/' + a + '/Images/Primary', '/Items/' + a + '/PlaybackInfo', source.Path]) {
    assert.equal((await request(route, authorization)).status, 404, route)
  }
  assert.equal((await request('/Items/' + b, authorization)).status, 200)
  f.db.prepare("UPDATE media_library_roots SET inode = '0' WHERE id = ?").run(f.secondRootId)
  const rootUnavailable = await request('/Items/' + b, authorization)
  assert.equal(rootUnavailable.status, 200)
  const unavailableDetail = await jsonAs<typeof detail>(rootUnavailable)
  assert.equal(unavailableDetail.Name, detail.Name)
  assert.deepEqual(unavailableDetail.MediaSources, [])
  f.db.prepare("UPDATE media_library_roots SET state = 'disabled' WHERE id = ?").run(f.secondRootId)
  const rootPlayback = await request('/Items/' + b + '/PlaybackInfo', authorization)
  assert.equal(rootPlayback.status, 404)
  assert.deepEqual(await rootPlayback.json(), { error: '原片所在媒体库目录暂不可用' })
  f.setNamespace('after-restore')
  assert.equal((await request('/Items/' + b, authorization)).status, 404)
})

test('Jellyfin accepts the Filmly query token only for authenticated original streams', async t => {
  const f = await fixture(t)
  const { request, login } = await f.launch()
  const { authorization, token } = await login()
  const id = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const source = makeJellyfinId('catalog-test', 'source', 1, f.first.videoId, f.first.fileId)
  const otherSource = makeJellyfinId('catalog-test', 'source', 2, f.first.videoId, f.second)
  const route = `/Videos/${id}/stream`
  const original = `${route}.mp4?Static=true&MediaSourceId=${source}`
  const signedIn = `${original}&X-Emby-Token=${token}`
  const range = await request(signedIn, undefined, { headers: { Range: 'bytes=0-' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 0-15/16')
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), fixtureBytes)
  const head = await request(`${route}?x-emby-token=${token}`, undefined, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')

  assert.equal((await request(original)).status, 401)
  assert.equal((await request(`${original}&X-Emby-Token=`)).status, 401)
  assert.equal((await request(`${original}&X-Emby-Token=${'0'.repeat(43)}`)).status, 401)
  assert.equal((await request(`${signedIn}&x-emby-token=${token}`)).status, 401)
  assert.equal((await request(original + '&X-Emby-Token=invalid', authorization, { method: 'HEAD' })).status, 200)
  assert.equal((await request(signedIn, `${browser}, Token="invalid"`)).status, 401)
  assert.equal((await request(signedIn, undefined, { headers: crossSite })).status, 403)
  for (const path of ['/Users/Me', '/Items', `/Items/${id}/PlaybackInfo`, `/Items/${id}/Images/Primary`]) {
    assert.equal((await request(`${path}?X-Emby-Token=${token}`)).status, 401, path)
  }
  assert.equal((await request(signedIn.replace(source, otherSource))).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden = 1 WHERE video_id = ? AND library_id = 1').run(f.first.videoId)
  assert.equal((await request(signedIn)).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden = 0 WHERE video_id = ? AND library_id = 1').run(f.first.videoId)
  assert.equal((await request('/Sessions/Logout', authorization, { method: 'POST' })).status, 204)
  assert.equal((await request(signedIn)).status, 401)
})

test('Jellyfin filters both item routes by release year before counting and paginating', async t => {
  const f = await fixture(t)
  f.db.prepare("UPDATE videos SET release_date = '2024-06-01' WHERE code IN ('ZETA', 'HIDDEN', 'STRM')").run()
  const { request, login } = await f.launch()
  const { authorization, userId } = await login()
  const readPage = async (url: string) => {
    const response = await request(url, authorization)
    assert.equal(response.status, 200)
    return jsonAs<MoviePage>(response)
  }

  const single = await readPage('/Items?Years=2024')
  assert.equal(single.TotalRecordCount, 1)
  assert.deepEqual(single.Items.map(item => [item.Name, item.ProductionYear]), [['ZETA', 2024]])

  const legacy = `/Users/${userId}/Items`
  const multi = await readPage(`${legacy}?years=2023,2024&Years=2023&SortBy=ProductionYear&SortOrder=Descending&StartIndex=1&Limit=1`)
  assert.equal(multi.TotalRecordCount, 3)
  assert.equal(multi.StartIndex, 1)
  assert.deepEqual(multi.Items.map(item => item.ProductionYear), [2023])

  const libraryB = makeJellyfinId('catalog-test', 'library', 2)
  const scoped = await readPage(`${legacy}?ParentId=${libraryB}&Years=2023,2024&SearchTerm=Alpha`)
  assert.equal(scoped.TotalRecordCount, 1)
  assert.equal(scoped.Items[0].ProductionYear, 2023)
  assert.deepEqual(await readPage('/Items?Years=1900'), { Items: [], TotalRecordCount: 0, StartIndex: 0 })
  assert.equal((await request('/Items?Years=2024,invalid', authorization)).status, 400)

  f.db.prepare('UPDATE videos SET release_date = NULL WHERE id = ?').run(f.offline.videoId)
  assert.deepEqual(await readPage('/Items?Years=2024'), { Items: [], TotalRecordCount: 0, StartIndex: 0 })
  assert.equal((await readPage('/Items?Years=')).TotalRecordCount, 3)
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
  const movieId = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const item = await jsonAs<MoviePage['Items'][number]>(await host.request('/Items/' + movieId, first.authorization))
  const image = `/Items/${movieId}/Images/Primary?tag=${item.ImageTags.Primary}`
  assert.equal((await host.request(image)).status, 200)
  assert.equal((await host.request(`/Items/${movieId}/Images/Primary`, undefined, { headers: { ...crossSite, Cookie: cookie } })).status, 401)
  assert.equal((await host.request('/Sessions/Logout', first.authorization, { method: 'POST' })).status, 204)
  assert.equal((await host.request('/Users/Me', first.authorization)).status, 401)
  assert.equal((await host.request(image)).status, 401)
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
  const openPausedStream = (streamPath: string, authorization?: string): Promise<http.IncomingMessage> =>
    new Promise((resolve, reject) => {
      http.get(host.origin + streamPath, { headers: authorization ? { Authorization: authorization } : {} }, response => {
        response.pause()
        response.on('error', () => {})
        t.after(() => response.destroy())
        resolve(response)
      }).once('error', reject)
    })
  const awaitClose = (stream: http.IncomingMessage): Promise<void> =>
    new Promise(resolve => stream.once('close', resolve))

  const stream = await openPausedStream(`/Videos/${id}/stream?X-Emby-Token=${a.token}`)
  assert.equal(stream.statusCode, 200)
  const closed = awaitClose(stream)
  host.server.removePlayer(host.server.playerDevices[0].id)
  stream.resume()
  await closed
  assert.equal(stream.complete, false)
  assert.equal((await host.request('/Users/Me', b.authorization)).status, 200)

  const restoreStream = await openPausedStream(`/Videos/${id}/stream`, b.authorization)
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
    ['GET', `/Users/${id}`], ['GET', `/Users/${id}/Views`], ['GET', `/Users/${id}/Items/Resume`],
    ['GET', `/Users/${id}/Items`], ['GET', `/Users/${id}/Items/${id}`],
    ['POST', '/Sessions/Logout'], ['POST', `/Items/${id}/PlaybackInfo`],
    ['POST', '/Sessions/Playing'], ['POST', '/Sessions/Playing/Progress'], ['POST', '/Sessions/Playing/Stopped'],
    ['HEAD', `/Items/${id}/Images/Primary/0`], ['HEAD', `/Videos/${id}/stream.mkv`]
  ]) assert.equal(isBrowserRequest(method, url), true, url)
  for (const [method, url] of [
    ['GET', '/System/Info'], ['POST', '/manage/v1/browser.playerRemove'], ['DELETE', `/Items/${id}`],
    ['DELETE', `/Users/${id}`], ['POST', `/Users/${id}/Views`], ['GET', '/Sessions/Playing'], ['POST', '/Sessions/Playing/Ping'],
    ['POST', `/Videos/${id}/stream`], ['GET', `/Videos/${id}/master.m3u8`],
    ['GET', '/Videos/catalog-id/stream'], ['GET', `/Items/${id}/Images/Backdrop`]
  ]) assert.equal(isBrowserRequest(method, url), false, url)
})
