import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { closeDatabase, initDatabaseAtPath } from '@library/db/database'
import { addMediaLibraryRoot } from '@library/db/mediaLibraryRepo'
import { ensureVideoMembership } from '@library/db/libraryMembershipRepo'
import { videoNoteService } from '@library/catalog/videoNoteService'
import { insertTestVideoWithFile } from '@library/db/testVideoFixtures'
import { mediaAssetStore } from '@library/mediaAssetStore'
import { isBrowserRequest } from '@http/browserRoutes'
import { hashPassword, verifyPassword, WebSessions } from '@http/auth'
import { JELLYFIN_DEVICES_FILE, loadJellyfinSessions, reconcileJellyfinCredentials } from '@http/jellyfin/credentials'
import { JellyfinCatalogQueryReader, makeJellyfinId, readJellyfinSource } from '@http/jellyfin/catalogQuery'
import { WebCatalog } from '@http/catalog'
import { WebServer } from '@http/server'
import { startFetchServer } from '../../../../../scripts/test-http'
import { FilmQueueStore } from '../player/filmQueueStore'

const password = 'fixture web password'
const browser = 'MediaBrowser Client="Fixture", Device="Test Apple TV", DeviceId="fixture", Version="1"'
const crossSite = { Origin: 'https://player.test', 'Sec-Fetch-Site': 'cross-site' }
const fixtureBytes = Buffer.from('0123456789abcdef')
async function jsonAs<T>(response: Response): Promise<T> {
  return await response.json() as T
}
interface MoviePage {
  Items: { Id: string; Name: string; Overview?: string; ProductionYear?: number; CommunityRating?: number; ImageTags: { Primary?: string } }[]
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
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 })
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
    filePath: path.join(libraryPath, 'movie.mp4'), rootId: root1.id, isPrimary: true })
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
    VALUES(1,?,'direct','https://example.invalid/main','strm-main','strm-source','/synthetic/main.strm',0)`).run(first.videoId)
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
        read: async query => reader.read(query), sessions: loadJellyfinSessions(root) } })
    const port = await startFetchServer(p => server!.start(p, '127.0.0.1'))
    const origin = `http://127.0.0.1:${port}`
    const request = (url: string, authorization?: string, init?: RequestInit) =>
      fetch(origin + url, { ...init, headers: { ...(authorization ? { Authorization: authorization } : {}), ...init?.headers } })
    const login = async (deviceId: string | null = randomUUID()) => {
      const header = deviceId ? browser.replace('DeviceId="fixture"', `DeviceId="${deviceId}"`) : browser.replace(', DeviceId="fixture"', '')
      const response = await request('/Users/AuthenticateByName', header, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'viewer', Pw: password })
      })
      assert.equal(response.status, 200, await response.clone().text())
      assert.equal(response.headers.has('set-cookie'), false)
      const auth = await jsonAs<{ AccessToken: string; User: { Id: string }; SessionInfo: { Id: string } }>(response)
      return { authorization: `${header}, Token="${auth.AccessToken}"`, token: auth.AccessToken, userId: auth.User.Id, sessionId: auth.SessionInfo.Id }
    }
    return { server, request, login, origin, port }
  }
  return { db, launch, first, second, libraryPath, secondLibraryPath, secondRootId: root2.id, offline, devicesFile, setNamespace: (id: string) => { namespace = id } }
}

test('Jellyfin only exposes a supported first disc from the default version, Web retains explicit choices', async t => {
  const f = await fixture(t)
  const member = {libraryId:1,videoId:f.first.videoId}
  const source = () => readJellyfinSource(f.db,member)
  const web = new WebCatalog(f.db)
  assert.equal(source()?.id, f.first.fileId)
  f.db.exec('SAVEPOINT unrooted')
  f.db.prepare('UPDATE video_resources SET root_id=NULL WHERE id=?').run(f.first.fileId)
  assert.equal(source(), undefined, 'unrooted local media cannot be streamed')
  f.db.exec('ROLLBACK TO unrooted; RELEASE unrooted')
  const alternate = (f.db.prepare('SELECT id FROM video_resources WHERE library_id=1 AND video_id=? AND is_primary=0')
    .get(member.videoId) as {id:number}).id
  f.db.prepare("UPDATE video_resources SET version_key='disc',part_number=2,is_primary=0 WHERE id=?").run(f.first.fileId)
  f.db.prepare("UPDATE video_resources SET version_key='disc',part_number=1,is_primary=1 WHERE id=?").run(alternate)
  assert.equal(source(),undefined,'unsupported STRM cannot fall through to local CD2')
  f.db.prepare('UPDATE video_resources SET root_id=(SELECT root_id FROM video_resources WHERE id=?) WHERE id=?').run(f.first.fileId,alternate)
  assert.equal(source()?.id,alternate)
  const group = web.detail(member.videoId).resources.filter(r => r.libraryId === 1)
  assert.deepEqual(group.map(r => r.partNumber),[1,2])
  assert.equal(group[0].nextPartId,group[1].id)
  f.db.prepare('UPDATE video_resources SET is_missing=1 WHERE id=?').run(alternate)
  assert.equal(source(),undefined)
  assert.equal(web.detail(member.videoId).resources.find(r => r.id === alternate)?.playable,false)
  assert.throws(() => web.media(member.videoId,alternate))
  f.db.prepare('DELETE FROM video_resources WHERE id=?').run(alternate)
  f.db.prepare('UPDATE video_resources SET is_primary=1 WHERE id=?').run(f.first.fileId)
  assert.equal(source(),undefined,'remaining CD2 is never a start disc')
})

test('Jellyfin uses current per-library membership, selects local resources and serves poster and byte ranges', async t => {
  const f = await fixture(t)
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  const { request, login, origin } = await f.launch()
  const instance = await jsonAs<Record<string, unknown>>(await request('/System/Info/Public'))
  assert.deepEqual(instance, { LocalAddress: origin, ServerName: 'Javdex', Version: '12.4.0',
    ProductName: 'Jellyfin Server', OperatingSystem: '', Id: makeJellyfinId('catalog-test', 'server'),
    StartupWizardCompleted: true })
  assert.equal((await request('/UserViews')).status, 401)
  const { authorization, token, userId } = await login()
  assert.deepEqual(await (await request(`/System/Info/Public?userId=${userId}`, authorization,
    { headers: { Accept: 'application/json' } })).json(), instance)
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
  const grouping = '/UserViews/GroupingOptions'
  assert.equal((await request(grouping)).status, 401)
  assert.equal((await request(grouping + '?UserId=' + foreignUserId, authorization)).status, 403)
  const options = await request(grouping + '?UserId=' + userId, authorization)
  assert.equal(options.status, 200)
  assert.deepEqual(await options.json(), views.Items.map(({ Name, Id }) => ({ Name, Id })))
  const virtualFolders = '/Library/VirtualFolders?UserId=' + userId
  assert.equal((await request(virtualFolders)).status, 401)
  const folderProbe = await request(virtualFolders, authorization)
  assert.equal(folderProbe.status, 403)
  assert.equal(await folderProbe.text(), '')
  const preferences = '/DisplayPreferences/usersettings'
  assert.equal((await request(preferences + '?client=Infuse')).status, 401)
  assert.equal((await request(preferences, authorization)).status, 400)
  assert.equal((await request(preferences + '?client=Infuse&UserId=' + foreignUserId, authorization)).status, 403)
  const display = await request(preferences + '?client=Infuse&UserId=' + userId, authorization)
  assert.equal(display.status, 200)
  assert.deepEqual(await display.json(), {
    Id: '3ce5b65d-e116-d731-65d1-efc4a30ec35c', Client: 'Infuse',
    SortBy: 'SortName', SortOrder: 'Ascending', ScrollDirection: 'Horizontal',
    RememberIndexing: false, RememberSorting: false, ShowBackdrop: true, ShowSidebar: false,
    PrimaryImageHeight: 250, PrimaryImageWidth: 250,
    CustomPrefs: { chromecastVersion: 'stable', skipForwardLength: '30000', skipBackLength: '10000',
      enableNextVideoInfoOverlay: 'False', tvhome: null, dashboardTheme: null }
  })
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
  assert.equal(Object.hasOwn(search.Items[0], 'MediaSources'), false)
  const infuseList = `/Items?ParentId=${libraryA}&SearchTerm=Alpha&Fields=DateCreated,Etag,Genres,MediaSources,Overview,Path,ProviderIds,SortName`
  const listed = await jsonAs<{ Items: { Path: string; MediaSources: { Id: string; Path: string }[];
    UserData: { ItemId: string; Played: boolean }; Genres: unknown[]; ProviderIds: object; Etag: string }[] }>(
    await request(infuseList, authorization))
  const listedMovie = listed.Items[0]
  const listedSource = makeJellyfinId('catalog-test', 'source', 1, f.first.videoId, f.first.fileId)
  assert.equal(listedMovie.Path, `/Videos/${a}/stream.mp4?Static=true&MediaSourceId=${listedSource}`)
  assert.equal(listedMovie.MediaSources[0].Id, listedSource)
  assert.equal(listedMovie.MediaSources[0].Path, listedMovie.Path)
  assert.equal(listedMovie.UserData.ItemId, a)
  assert.equal(listedMovie.UserData.Played, false)
  assert.deepEqual(listedMovie.Genres, [])
  assert.deepEqual(listedMovie.ProviderIds, {})
  assert.match(listedMovie.Etag, /^[a-f0-9]{32}$/)
  const listWithoutUserData = await jsonAs<MoviePage>(await request(infuseList + '&EnableUserData=false', authorization))
  assert.equal(Object.hasOwn(listWithoutUserData.Items[0], 'UserData'), false)
  assert.equal(openedMovie(), false, 'listing media sources uses the catalog without opening original files')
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
  assert.equal((await request('/Items/' + a, authorization, { headers: crossSite })).status, 200)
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
  assert.equal((await request(signedIn, undefined, { method: 'HEAD', headers: crossSite })).status, 200)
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

test('Jellyfin exposes a managed STRM sidecar and redirects original playback only after authentication', async t => {
  const f = await fixture(t)
  const strm = path.join(f.libraryPath, 'managed.strm')
  const locator = 'https://media.invalid/extensionless?signature=fixture'
  fs.writeFileSync(strm, locator)
  const { videoId, fileId } = insertTestVideoWithFile(f.db, { code: 'MANAGED-STRM', filePath: strm,
    rootId: (f.db.prepare('SELECT id FROM media_library_roots WHERE library_id=1').get() as { id: number }).id })
  f.db.prepare("UPDATE video_resources SET kind='web', locator=?, strm_source_path=? WHERE id=?").run(locator, strm, fileId)
  const content = '[Script Info]\nTitle: STRM generated subtitles\n'
  fs.writeFileSync(path.join(f.libraryPath, 'managed.zh-ja.ai.ass'), content)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const id = makeJellyfinId('catalog-test', 'movie', 1, videoId)
  const info = await request(`/Items/${id}/PlaybackInfo`, authorization)
  assert.equal(info.status, 200, await info.clone().text())
  const { MediaSources: [source] } = await jsonAs<{ MediaSources: Array<{ Id: string; Path: string; MediaStreams: Array<{ DeliveryUrl: string }> }> }>(info)
  assert.equal(source.MediaStreams.length, 1)
  assert.equal((await request(source.Path, undefined, { redirect: 'manual' })).status, 401)
  const stream = await request(source.Path, authorization, { redirect: 'manual', headers: { Range: 'bytes=1-2' } })
  assert.equal(stream.status, 307)
  assert.equal(stream.headers.get('location'), locator)
  const subtitle = await request(source.MediaStreams[0].DeliveryUrl)
  assert.equal(subtitle.status, 200)
  assert.equal(await subtitle.text(), content)
  const subtitlePath = source.MediaStreams[0].DeliveryUrl.split('?')[0]
  assert.equal((await request(subtitlePath.replace(source.Id, '1'.repeat(32)), authorization)).status, 404)
  assert.equal((await request(source.MediaStreams[0].DeliveryUrl, authorization, { method: 'PUT', body: 'replace' })).status, 405)
})

test('Jellyfin serves only the visible selected source subtitles, with or without credentials', async t => {
  const f = await fixture(t)
  const { request, login, origin } = await f.launch()
  const { authorization, token } = await login()
  const id = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const otherId = makeJellyfinId('catalog-test', 'movie', 2, f.first.videoId)
  const otherSource = makeJellyfinId('catalog-test', 'source', 2, f.first.videoId, f.second)
  const srt = '1\n00:00:00,000 --> 00:00:01,000\n中文字幕\n'
  const ass = '[Script Info]\nScriptType: v4.00+\n[Events]\nDialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,日中\n'
  const srtFile = path.join(f.libraryPath, 'movie.zh.forced.srt')
  fs.writeFileSync(srtFile, srt)
  fs.writeFileSync(path.join(f.libraryPath, 'movie.zh-ja.ai.ass'), ass)
  fs.writeFileSync(path.join(f.libraryPath, 'movie.cd2.ass'), 'other cut')
  fs.writeFileSync(path.join(f.libraryPath, 'movie.en.vtt'), 'other format')
  fs.writeFileSync(path.join(f.secondLibraryPath, 'same.en.srt'), 'other source')

  type Track = { Index: number; Codec: string; DeliveryMethod: string; DeliveryUrl: string; IsExternal: boolean; Language?: string; DisplayTitle: string; IsForced: boolean }
  type Source = { Id: string; MediaStreams: Track[] }
  const tracks = async (suffix = '', itemId = id) => {
    const result = await request(`/Items/${itemId}${suffix}`, authorization)
    assert.equal(result.status, 200, await result.clone().text())
    return (await jsonAs<{ MediaSources: Source[] }>(result)).MediaSources[0]
  }
  const detail = await tracks()
  const playback = await tracks('/PlaybackInfo')
  assert.equal(detail.Id, playback.Id)
  assert.deepEqual(detail.MediaStreams.map(({ Index }) => Index), playback.MediaStreams.map(({ Index }) => Index))
  assert.deepEqual(playback.MediaStreams.map(({ Codec }) => Codec).sort(), ['ass', 'subrip'])
  assert.ok(playback.MediaStreams.every(track => track.IsExternal && track.DeliveryMethod === 'External'))
  assert.equal((await tracks('/PlaybackInfo', otherId)).MediaStreams.length, 1)
  const subrip = playback.MediaStreams.find(track => track.Codec === 'subrip')!
  const ai = playback.MediaStreams.find(track => track.Codec === 'ass')!
  assert.equal(subrip.Language, 'chi')
  assert.equal(subrip.IsForced, true)
  assert.equal(ai.DisplayTitle, '中日双语（AI）')
  assert.equal((await request(subrip.DeliveryUrl)).headers.get('content-type'), 'application/x-subrip')
  assert.equal(await (await request(subrip.DeliveryUrl)).text(), srt)
  const aiSubtitle = await request(ai.DeliveryUrl)
  assert.equal(aiSubtitle.headers.get('content-type'), 'text/x-ssa')
  assert.equal(await aiSubtitle.text(), ass)

  const signed = new URL(subrip.DeliveryUrl, origin)
  const plain = signed.pathname
  const plainAss = new URL(ai.DeliveryUrl, origin).pathname.replace('/0/Stream.ass', '/Stream.ass')
  const head = await request(plain, undefined, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(srt)))
  assert.equal(await head.text(), '')
  assert.equal(await (await request(`${plain.replace('/0/Stream.srt', '/Stream.subrip')}?api_key=${token}`)).text(), srt)
  assert.equal(await (await request(plain)).text(), srt)
  assert.equal(await (await request(plainAss)).text(), ass)
  assert.equal(await (await request(plainAss, browser)).text(), ass)
  assert.equal((await request(plainAss, `${browser}, Token=""`)).status, 401)
  assert.equal((await request(plainAss, 'Bearer invalid')).status, 401)
  assert.equal((await request(ai.DeliveryUrl, `${browser}, Token=""`)).status, 401)
  assert.equal((await request(ai.DeliveryUrl, 'Bearer invalid')).status, 401)
  assert.equal((await request(`${plainAss}?ApiKey=invalid`, authorization)).status, 401)
  assert.equal(await (await request(ai.DeliveryUrl, authorization)).text(), ass)
  assert.equal((await request(ai.DeliveryUrl, (await login()).authorization)).status, 401)
  assert.equal((await request(`${plain}?X-Emby-Token=${token}`)).status, 401)
  assert.equal((await request(plain, undefined, { headers: { 'X-Emby-Token': token } })).status, 401)
  assert.equal((await request(`${plain}?ApiKey=invalid`)).status, 401)
  assert.equal((await request(`/Users/Me?ApiKey=${signed.searchParams.get('ApiKey')}`)).status, 401)
  assert.equal((await request(subrip.DeliveryUrl.replace(detail.Id, otherSource))).status, 401)
  assert.equal((await request(plain.replace(detail.Id, otherSource), authorization)).status, 404)
  assert.equal((await request(plain.replace(detail.Id, otherSource))).status, 404)
  assert.equal((await request(plain.replace(id, otherId))).status, 404)
  assert.equal((await request(plain.replace(`/Subtitles/${subrip.Index}/`, `/Subtitles/${ai.Index}/`))).status, 404)
  assert.equal((await request(subrip.DeliveryUrl.replace(`/Subtitles/${subrip.Index}/`, `/Subtitles/${ai.Index}/`))).status, 401)
  assert.equal(await (await request(ai.DeliveryUrl, undefined, { headers: crossSite })).text(), ass)
  const browserSubtitle = await request(plainAss, undefined, { headers: { ...crossSite, 'Sec-Fetch-Dest': 'empty' } })
  assert.equal(browserSubtitle.status, 200)
  assert.equal(browserSubtitle.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(browserSubtitle.headers.get('access-control-allow-origin'), null)
  assert.equal(await browserSubtitle.text(), ass)
  const filmlySubtitle = { mode: 'no-cors', headers: { 'Sec-Fetch-Site': 'cross-site' } } satisfies RequestInit
  const filmlyResponse = await request(plainAss, undefined, filmlySubtitle)
  assert.equal(filmlyResponse.status, 200)
  assert.equal(filmlyResponse.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(filmlyResponse.headers.get('access-control-allow-origin'), null)
  assert.equal(await filmlyResponse.text(), ass)
  assert.equal((await request(plainAss, authorization, filmlySubtitle)).status, 200)
  assert.equal((await request(plainAss.replace(detail.Id, otherSource), undefined, filmlySubtitle)).status, 404)
  assert.equal((await request(`${plainAss}?ApiKey=invalid`, undefined, filmlySubtitle)).status, 401)
  assert.equal((await request(plainAss, undefined, { ...filmlySubtitle, method: 'POST' })).status, 403)
  for (const route of [`/Items/${id}`, `/Items/${id}/PlaybackInfo`, `/Items/${id}/File`, `/Videos/${id}/stream`, `/Items/${id}/Images/Primary`, '/Items']) {
    assert.equal((await request(route)).status, 401, route)
    assert.equal((await request(route, undefined, { headers: crossSite })).status, 401, route)
  }
  assert.equal((await request(plainAss, authorization, { method: 'DELETE' })).status, 405)

  fs.writeFileSync(path.join(f.libraryPath, 'movie.en.srt'), 'another track')
  assert.equal(await (await request(subrip.DeliveryUrl)).text(), srt)
  fs.writeFileSync(srtFile, 'updated subtitle')
  assert.equal((await request(subrip.DeliveryUrl)).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden=1 WHERE video_id=? AND library_id=1').run(f.first.videoId)
  assert.equal((await request(ai.DeliveryUrl)).status, 404)
  assert.equal((await request(plainAss)).status, 404)
  assert.equal((await request(plainAss, undefined, filmlySubtitle)).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden=0 WHERE video_id=? AND library_id=1').run(f.first.videoId)
  assert.equal((await request('/Sessions/Logout', authorization, { method: 'POST' })).status, 204)
  assert.equal((await request(ai.DeliveryUrl)).status, 401)
  assert.equal((await request(`${plain}?api_key=${token}`)).status, 401)
  assert.equal(await (await request(plainAss)).text(), ass)
})

test('Infuse home routes return recent movies and empty history for the current user', async t => {
  const f = await fixture(t)
  const { request, login } = await f.launch()
  const { authorization, userId } = await login()
  const library = makeJellyfinId('catalog-test', 'library', 1)
  const setAdded = f.db.prepare('UPDATE library_video_memberships SET added_at = ? WHERE library_id = 1 AND video_id = ?')
  setAdded.run('2025-01-01', f.first.videoId)
  setAdded.run('2025-02-01', f.offline.videoId)
  const recent = `/Items/Latest?UserId=${userId}&ParentId=${library}`
  assert.equal((await request(recent)).status, 401)
  const response = await request(recent + '&Limit=1', authorization)
  assert.equal(response.status, 200)
  assert.deepEqual((await jsonAs<MoviePage['Items']>(response)).map(item => item.Name), ['ZETA'])
  assert.deepEqual(await (await request(recent + '&IsPlayed=true', authorization)).json(), [])
  for (const route of ['/UserItems/Resume', '/Shows/NextUp']) {
    const result = await request(`${route}?UserId=${userId}&StartIndex=3`, authorization)
    assert.equal(result.status, 200, route)
    assert.deepEqual(await result.json(), { Items: [], TotalRecordCount: 0, StartIndex: 3 })
  }
})

test('Jellyfin discovery and JSON profiles use the read-only player contract', async t => {
  const f = await fixture(t)
  const { request, origin } = await f.launch()
  for (const method of ['GET', 'POST']) {
    const ping = await request('/System/Ping', undefined, { method, headers: crossSite })
    assert.equal(ping.status, 200)
    assert.equal(await ping.json(), 'Jellyfin Server')
  }
  assert.deepEqual(await (await request('/Users/Public')).json(), [])
  assert.equal((await request('/System/Info')).status, 401)
  const application = await request('/Users/AuthenticateByName', browser, { method: 'POST',
    headers: { ...crossSite, 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: 'viewer', Pw: password }) })
  assert.equal(application.status, 200)
  assert.equal(application.headers.get('access-control-allow-origin'), null)
  const { AccessToken } = await jsonAs<{ AccessToken: string }>(application)
  const authorization = `${browser}, Token="${AccessToken}"`
  const headers = { ...crossSite, Accept: 'application/json; profile="CamelCase"' }
  const info = await jsonAs<Record<string, unknown>>(await request('/System/Info', authorization, { headers }))
  assert.equal(info.localAddress, origin)
  assert.equal(info.serverName, 'Javdex')
  assert.equal(info.hasPendingRestart, false)
  assert.equal(info.programDataPath, undefined)
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    http.get(origin + '/Items', { headers: { ...crossSite, Authorization: authorization, Host: 'untrusted.test' } }, response => {
      response.resume()
      response.once('end', () => resolve(response.statusCode))
    }).once('error', reject)
  })
  assert.equal(wrongHost, 403)
  const id = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const item = await jsonAs<{ id: string; imageTags: { Primary: string }; userData: { itemId: string } }>(
    await request(`/Items/${id}`, authorization, { headers }))
  assert.equal(item.id, id)
  assert.equal(item.userData.itemId, id)
  assert.ok(item.imageTags.Primary)
})

test('Jellyfin movie search, facets, people and studios honor membership before counting and paging', async t => {
  const f = await fixture(t)
  const db = f.db
  const tag = 'Étiquette'
  const actor = 'Fixture Actor'
  const studio = 'Fixture Studio'
  const tagId = db.prepare('INSERT INTO tags (name) VALUES (?)').run(tag).lastInsertRowid
  const privateTag = db.prepare("INSERT INTO tags (name) VALUES ('Hidden tag')").run().lastInsertRowid
  const actorId = db.prepare('INSERT INTO actresses (main_name) VALUES (?)').run(actor).lastInsertRowid
  const studioId = db.prepare('INSERT INTO organizations (main_name) VALUES (?)').run(studio).lastInsertRowid
  db.prepare('UPDATE videos SET maker_organization_id = ? WHERE id = ?').run(studioId, f.first.videoId)
  db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(f.first.videoId, actorId)
  db.prepare('INSERT INTO video_tag (video_id, tag_id) VALUES (?, ?), (?, ?)').run(f.first.videoId, tagId, f.offline.videoId, tagId)
  db.prepare("INSERT INTO video_tag (video_id, tag_id) SELECT id, ? FROM videos WHERE code = 'HIDDEN'").run(privateTag)
  db.prepare('UPDATE videos SET release_date = ? WHERE id = ?').run('2024-02-01', f.offline.videoId)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const libId = makeJellyfinId('catalog-test', 'library', 1)
  const alpha = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const zeta = makeJellyfinId('catalog-test', 'movie', 1, f.offline.videoId)
  const org = makeJellyfinId('catalog-test', 'studio', Number(studioId))
  const person = makeJellyfinId('catalog-test', 'Actor', Number(actorId))
  const get = async <T,>(route: string, query: Record<string, string> = {}) => {
    const response = await request(`${route}?${new URLSearchParams(query)}`, authorization)
    assert.equal(response.status, 200, await response.clone().text())
    return jsonAs<T>(response)
  }
  assert.equal((await request('/Items/Filters2')).status, 401)
  assert.deepEqual(await get('/Items/Filters', { ParentId: libId }), { Genres: [], Tags: [tag], OfficialRatings: [], Years: [2023, 2024] })
  assert.deepEqual(await get('/Items/Filters2', { ParentId: libId }), { Genres: [], Tags: [tag], AudioLanguages: [], SubtitleLanguages: [] })
  assert.deepEqual(await get('/Items/Filters2', { ParentId: makeJellyfinId('catalog-test', 'library', 3) }),
    { Genres: [], Tags: [], AudioLanguages: [], SubtitleLanguages: [] })
  const counts = await get<{ MovieCount: number; SeriesCount: number }>('/Items/Counts')
  assert.equal(counts.MovieCount, 3)
  assert.equal(counts.SeriesCount, 0)

  const studios = await get<MoviePage>('/Studios', { ParentId: libId, SearchTerm: 'studio' })
  assert.deepEqual(studios.Items.map(({ Id, Name }) => [Id, Name]), [[org, studio]])
  for (const route of [`/Items/${org}`, `/Studios/${encodeURIComponent(studio)}`]) {
    const detail = await get<{ Id: string; Name: string; Type: string }>(route)
    assert.deepEqual([detail.Id, detail.Name, detail.Type], [org, studio, 'Studio'])
  }
  const persons = await get<MoviePage>('/Persons', { ParentId: libId, PersonTypes: 'Actor', Limit: '1' })
  assert.deepEqual(persons.Items.map(({ Id, Name }) => [Id, Name]), [[person, actor]])
  const moviesWithActors = await get<MoviePage>('/Items', { ParentId: libId, PersonTypes: 'Actor' })
  assert.deepEqual(moviesWithActors.Items.map(item => item.Id), [alpha])
  assert.equal((await get<MoviePage>('/Items', { ParentId: libId, PersonTypes: 'Director' })).TotalRecordCount, 0)
  assert.deepEqual(await get('/Genres', { ParentId: libId }), { Items: [], StartIndex: 0, TotalRecordCount: 0 })
  const filtered = await get<MoviePage>('/Items', { ParentId: libId, Tags: tag, StudioIds: org, PersonIds: person, HasOverview: 'true', Limit: '1' })
  assert.deepEqual(filtered.Items.map(item => item.Id), [alpha])
  assert.equal(filtered.TotalRecordCount, 1)
  const newer = await get<MoviePage>('/Items', { ParentId: libId, Tags: tag, MinPremiereDate: '2024-01-01', EnableTotalRecordCount: 'false' })
  assert.deepEqual(newer.Items.map(item => item.Id), [zeta])
  assert.equal(newer.TotalRecordCount, 1)
  const hints = await get<{ SearchHints: { ItemId: string }[]; TotalRecordCount: number }>('/Search/Hints', { ParentId: libId, SearchTerm: actor })
  assert.deepEqual(hints.SearchHints.map(item => item.ItemId), [alpha])
  assert.equal(hints.TotalRecordCount, 1)
  assert.equal((await request('/Search/Hints', authorization)).status, 400)
  assert.deepEqual(await get('/Search/Hints', { SearchTerm: actor, IncludeMedia: 'false' }), { SearchHints: [], TotalRecordCount: 0 })
  assert.deepEqual(await get('/Search/Hints', { SearchTerm: 'HIDDEN' }), { SearchHints: [], TotalRecordCount: 0 })
  const similar = await get<MoviePage>(`/Items/${alpha}/Similar`)
  assert.deepEqual(similar.Items.map(item => item.Id), [zeta])
})

test('Jellyfin detail images and original file endpoint enforce scoped read access', async t => {
  const f = await fixture(t)
  const filepath = 'samples/alpha.png'
  const sample = mediaAssetStore.resolve(filepath)
  fs.mkdirSync(path.dirname(sample), { recursive: true })
  const earlier = 'samples/earlier.png'
  await sharp({ create: { width: 48, height: 72, channels: 3, background: '#223344' } }).png().toFile(mediaAssetStore.resolve(earlier))
  await sharp({ create: { width: 96, height: 72, channels: 3, background: '#abcdef' } }).png().toFile(sample)
  const addSample = f.db.prepare("INSERT INTO video_assets(video_id,type,local_path,width,height) VALUES(?,'sample',?,?,72)")
  addSample.run(f.first.videoId, earlier, 48)
  addSample.run(f.first.videoId, filepath, 96)
  f.db.prepare('UPDATE videos SET poster_path = ? WHERE id = ?').run(filepath, f.first.videoId)
  const { request, login } = await f.launch()
  const { authorization, token } = await login()
  const lib = makeJellyfinId('catalog-test', 'library', 1)
  const id = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const item = `/Items/${id}`
  const parents = await jsonAs<{ Id: string }[]>(await request(`${item}/Ancestors`, authorization))
  assert.deepEqual(parents.map(parent => parent.Id), [lib])
  assert.deepEqual(await (await request(`/UserItems/${id}/UserData`, authorization)).json(),
    { Key: id, ItemId: id, PlayedPercentage: 0, PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false })
  assert.equal((await request(`/UserItems/${id}/UserData`, authorization, { method: 'POST' })).status, 403)
  assert.equal((await request(`${item}/Images`)).status, 401)
  const images = await jsonAs<{ ImageType: string; ImageTag: string; ImageIndex: number; Path: string }[]>(await request(`${item}/Images`, authorization))
  assert.deepEqual(images.map(image => [image.ImageType, image.ImageIndex]), [['Primary', 0], ['Backdrop', 0], ['Screenshot', 0], ['Screenshot', 1]])
  const [primary, backdrop, screenshot, chosen] = images
  const issue = (image: typeof backdrop) => `${image.Path}?tag=${image.ImageTag}`
  const preview = await request(issue(backdrop), undefined, { headers: crossSite })
  assert.equal(preview.status, 200)
  const backdropBytes = await preview.arrayBuffer()
  const dims = await sharp(Buffer.from(backdropBytes)).metadata()
  assert.deepEqual([dims.width, dims.height], [96, 72])
  assert.deepEqual(await (await request(issue(chosen), undefined, { headers: crossSite })).arrayBuffer(), backdropBytes)
  assert.equal((await request(issue(screenshot), undefined, { headers: crossSite })).status, 200)
  assert.equal((await request(`${backdrop.Path}?tag=${primary.ImageTag}`, undefined, { headers: crossSite })).status, 401)
  assert.equal((await request(`${screenshot.Path}?tag=${backdrop.ImageTag}`, undefined, { headers: crossSite })).status, 401)
  f.db.prepare('UPDATE videos SET poster_path = NULL WHERE id = ?').run(f.first.videoId)
  assert.equal((await request(issue(backdrop))).status, 404)
  const fallback = await request(backdrop.Path, authorization)
  assert.equal((await sharp(Buffer.from(await fallback.arrayBuffer())).metadata()).width, 48)
  f.db.prepare('UPDATE videos SET poster_path = ? WHERE id = ?').run(filepath, f.first.videoId)
  const list = await jsonAs<MoviePage>(await request(`/Items?ParentId=${lib}&ImageTypes=Backdrop&EnableImages=false`, authorization))
  assert.equal(list.TotalRecordCount, 1)
  assert.equal(list.Items[0].Id, id)
  assert.equal(list.Items[0].ImageTags, undefined)

  const file = `${item}/File`
  assert.equal((await request(file)).status, 401)
  assert.equal((await request(`${file}?X-Emby-Token=${token}`, undefined, { method: 'HEAD' })).status, 200)
  assert.equal((await request(`${item}/Images?X-Emby-Token=${token}`)).status, 401)
  assert.equal((await request(`${file}?X-Emby-Token=${token}`, undefined, { method: 'HEAD', headers: crossSite })).status, 200)
  const range = await request(file, authorization, { headers: { ...crossSite, Range: 'bytes=2-5' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-disposition'), null)
  assert.equal(await range.text(), '2345')
  assert.equal((await request(file, authorization, { method: 'HEAD' })).headers.get('content-length'), '16')
  assert.equal((await request(file, authorization, { headers: { Range: 'bytes=99-' } })).status, 416)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden=1 WHERE library_id=1 AND video_id=?').run(f.first.videoId)
  assert.equal((await request(file, authorization)).status, 404)
  assert.equal((await request(issue(backdrop), undefined, { headers: crossSite })).status, 404)
  await request('/Sessions/Logout', authorization, { method: 'POST' })
  assert.equal((await request(issue(screenshot), undefined, { headers: crossSite })).status, 401)
})

test('Jellyfin exposes existing actor avatars in movie details and person lists', async t => {
  const f = await fixture(t)
  const name = 'Fixture 演员'
  const asset = 'actresses/avatar.png'
  const avatarPath = mediaAssetStore.resolve(asset)
  fs.mkdirSync(path.dirname(avatarPath), { recursive: true })
  await sharp({ create: { width: 72, height: 96, channels: 3, background: '#22aa77' } }).png().toFile(avatarPath)
  const actor = Number(f.db.prepare('INSERT INTO actresses (main_name, avatar_path) VALUES (?, ?)').run(name, asset).lastInsertRowid)
  f.db.prepare('INSERT INTO video_actress (video_id, actress_id) VALUES (?, ?)').run(f.first.videoId, actor)
  const { request, login } = await f.launch()
  const { authorization, token } = await login()
  const movieId = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const personId = makeJellyfinId('catalog-test', 'Actor', actor)
  const movie = await jsonAs<{ People: { Id: string; PrimaryImageTag?: string }[] }>(await request(`/Items/${movieId}`, authorization))
  const member = movie.People.find(person => person.Id === personId)
  assert.ok(member?.PrimaryImageTag)
  const { Items } = await jsonAs<MoviePage>(await request('/Persons', authorization))
  assert.equal(Items.find(person => person.Id === personId)?.ImageTags.Primary, member.PrimaryImageTag)
  for (const path of [`/Items/${personId}`, `/Persons/${encodeURIComponent(name)}`]) {
    assert.equal((await request(path)).status, 401)
    const detail = await jsonAs<{ Id: string; Name: string; Type: string; ImageTags: { Primary: string } }>(await request(path, authorization))
    assert.deepEqual([detail.Id, detail.Name, detail.Type, detail.ImageTags.Primary], [personId, name, 'Person', member.PrimaryImageTag])
  }
  const noImages = await jsonAs<MoviePage>(await request('/Persons?EnableImages=false', authorization))
  assert.equal(noImages.Items[0].ImageTags, undefined)
  const primary = `/Items/${personId}/Images/Primary`
  const tagged = `${primary}?tag=${member.PrimaryImageTag}`
  assert.equal((await request(primary)).status, 401)
  assert.equal((await request(`${primary}?X-Emby-Token=${token}`)).status, 401)
  const avatar = await request(tagged, undefined, { headers: crossSite })
  assert.equal(avatar.status, 200)
  const bytes = Buffer.from(await avatar.arrayBuffer())
  const dimensions = await sharp(bytes).metadata()
  assert.deepEqual([dimensions.width, dimensions.height], [72, 96])
  const named = await request(`/Persons/${encodeURIComponent(name)}/Images/Primary/0`, authorization, { headers: crossSite })
  assert.equal(named.status, 200)
  assert.deepEqual(Buffer.from(await named.arrayBuffer()), bytes)
  const head = await request(tagged, undefined, { method: 'HEAD', headers: crossSite })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  assert.equal((await request(`/Items/${movieId}/Images/Primary?tag=${member.PrimaryImageTag}`)).status, 401)

  f.db.prepare("UPDATE actresses SET avatar_path = 'actresses/new.png' WHERE id=?").run(actor)
  assert.equal((await request(tagged)).status, 404)
  f.db.prepare('UPDATE actresses SET avatar_path = ? WHERE id=?').run(asset, actor)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden=1 WHERE video_id=?').run(f.first.videoId)
  assert.equal((await request(tagged)).status, 404)
  assert.equal((await request(`/Items/${personId}`, authorization)).status, 404)
  assert.equal((await request(`/Persons/${encodeURIComponent(name)}`, authorization)).status, 404)
  f.db.prepare('UPDATE library_video_memberships SET is_hidden=0 WHERE video_id=?').run(f.first.videoId)
  await request('/Sessions/Logout', authorization, { method: 'POST' })
  assert.equal((await request(tagged)).status, 401)
})

test('Jellyfin accepts the complete 12.4 sort enum and keeps random pages stable', async t => {
  const f = await fixture(t)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const sortKeys = [
    'Default', 'AiredEpisodeOrder', 'Album', 'AlbumArtist', 'Artist', 'DateCreated', 'OfficialRating',
    'DatePlayed', 'PremiereDate', 'StartDate', 'SortName', 'Name', 'Random', 'Runtime', 'CommunityRating',
    'ProductionYear', 'PlayCount', 'CriticRating', 'IsFolder', 'IsUnplayed', 'IsPlayed', 'SeriesSortName',
    'VideoBitRate', 'AirTime', 'Studio', 'IsFavoriteOrLiked', 'DateLastContentAdded', 'SeriesDatePlayed',
    'ParentIndexNumber', 'IndexNumber'
  ]
  for (const key of sortKeys) {
    const response = await request(`/Items?SortBy=${key}&Limit=1`, authorization)
    assert.equal(response.status, 200, key)
    const page = await jsonAs<MoviePage>(response)
    assert.equal(page.TotalRecordCount, 3, key)
    assert.equal(page.Items.length, 1, key)
  }

  const readPage = async (query: string) => jsonAs<MoviePage>(
    await request(`/Items?${query}`, authorization))
  const sort = 'SortBy=Random&SortBy=SortName&SortOrder=Ascending&SortOrder=Descending&Years=2023'
  const all = await readPage(sort)
  assert.equal(all.TotalRecordCount, 2)
  const ids = all.Items.map(item => item.Id)
  const pages = await Promise.all([0, 1].map(start => readPage(`${sort}&Limit=1&StartIndex=${start}`)))
  assert.deepEqual(pages.flatMap(page => page.Items.map(item => item.Id)), ids)
  assert.deepEqual((await readPage(sort.replace('SortOrder=Ascending', 'SortOrder=Descending')))
    .Items.map(item => item.Id), [...ids].reverse())
})

test('Jellyfin accepts critic rating sorts when all critic scores are missing', async t => {
  const f = await fixture(t)
  const score = f.db.prepare("INSERT INTO video_external_stats (video_id, source, rating_average) VALUES (?, 'fixture', ?)")
  score.run(f.offline.videoId, 4.5)
  score.run(f.first.videoId, 2)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const library = makeJellyfinId('catalog-test', 'library', 1)
  const alpha = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const zeta = makeJellyfinId('catalog-test', 'movie', 1, f.offline.videoId)
  const readPage = async (query: string) => {
    const response = await request(`/Items?ParentId=${library}&${query}`, authorization)
    assert.equal(response.status, 200)
    return jsonAs<MoviePage>(response)
  }

  const first = await readPage('SortBy=CriticRating&SortOrder=Descending&Limit=1')
  const second = await readPage('SortBy=CriticRating&SortOrder=Descending&StartIndex=1&Limit=1')
  assert.equal(first.TotalRecordCount, 2)
  assert.equal(second.TotalRecordCount, 2)
  assert.equal(second.StartIndex, 1)
  assert.deepEqual([first.Items[0].Id, second.Items[0].Id], [alpha, zeta])
  const mixed = await readPage('SortBy=CriticRating,CommunityRating&SortOrder=Ascending,Descending')
  const community = await readPage('SortBy=CommunityRating&SortOrder=Descending')
  assert.deepEqual(mixed.Items.map(item => item.Id), [zeta, alpha])
  assert.deepEqual(community.Items.map(item => item.Id), [zeta, alpha])
  assert.deepEqual(community.Items.map(item => item.CommunityRating), [9, 4])
})

test('Jellyfin applies item ID, rating and read-only state filters before pagination', async t => {
  const f = await fixture(t)
  f.db.prepare('UPDATE videos SET rating = 5 WHERE id = ?').run(f.offline.videoId)
  f.db.prepare(`INSERT INTO video_external_stats (video_id, source, is_default, rating_average) VALUES
    (?, 'selected', 1, 4.5), (?, 'other', 0, 2)`).run(f.first.videoId, f.first.videoId)
  const { request, login } = await f.launch()
  const { authorization, userId } = await login()
  const alphaA = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const alphaB = makeJellyfinId('catalog-test', 'movie', 2, f.first.videoId)
  const zeta = makeJellyfinId('catalog-test', 'movie', 1, f.offline.videoId)
  const hidden = f.db.prepare("SELECT id FROM videos WHERE code = 'HIDDEN'").get() as { id: number }
  const hiddenId = makeJellyfinId('catalog-test', 'movie', 1, hidden.id)
  const libraryA = makeJellyfinId('catalog-test', 'library', 1)
  const readPage = async (query: string, route = '/Items') => {
    const response = await request(`${route}?${query}`, authorization)
    assert.equal(response.status, 200, query)
    return jsonAs<MoviePage>(response)
  }

  const filtered = await readPage(`Ids=${alphaA},${hiddenId}&Ids=${alphaB}&Ids=${zeta}&ExcludeItemIds=${alphaA}&MinCommunityRating=8.5&Limit=1`,
    `/Users/${userId}/Items`)
  assert.equal(filtered.TotalRecordCount, 1)
  assert.deepEqual(filtered.Items.map(item => item.Id), [alphaB])
  assert.equal(filtered.Items[0].CommunityRating, 9)
  assert.equal((await readPage(`Ids=${zeta}`)).Items[0].CommunityRating, undefined)
  assert.equal((await readPage(`Ids=${alphaB}&ParentId=${libraryA}`)).TotalRecordCount, 0)
  assert.equal((await readPage(`Ids=${hiddenId}`)).TotalRecordCount, 0)
  assert.equal((await readPage(`ExcludeItemIds=${hiddenId}`)).TotalRecordCount, 3)
  assert.equal((await readPage('MinCommunityRating=9.1')).TotalRecordCount, 0)

  for (const query of ['IsPlayed=true', 'IsFavorite=true', 'Filters=IsFolder', 'Filters=IsPlayed',
    'Filters=IsFavorite', 'Filters=IsResumable', 'Filters=Likes', 'Filters=Dislikes',
    'Filters=IsFavoriteOrLikes', 'MinCriticRating=1']) {
    assert.deepEqual(await readPage(`${query}&StartIndex=1`), { Items: [], TotalRecordCount: 0, StartIndex: 1 })
  }
  assert.equal((await readPage('IsPlayed=false&IsFavorite=false&Filters=IsNotFolder&Filters=IsUnplayed')).TotalRecordCount, 3)
  for (const query of ['Ids=invalid', 'ExcludeItemIds=invalid', 'MinCommunityRating=NaN', 'Filters=unknown']) {
    assert.equal((await request(`/Items?${query}`, authorization)).status, 400, query)
  }
  f.db.prepare('INSERT INTO video_external_stats (video_id, source, rating_average) VALUES (?, ?, ?)')
    .run(f.offline.videoId, 'older import', 7.3)
  f.db.prepare("UPDATE video_external_stats SET rating_average = ? WHERE video_id = ? AND source = 'selected'")
    .run(12345678910, f.first.videoId)
  const legacy = await readPage('MinCommunityRating=6&SortBy=CommunityRating&SortOrder=Descending')
  assert.deepEqual(legacy.Items.map(item => [item.Id, item.CommunityRating]), [[zeta, 7.3]])
  assert.equal((await readPage(`Ids=${alphaA}`)).Items[0].CommunityRating, undefined)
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
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await browserLogin('incorrect password')).status, 401)
    assert.equal((await playerLogin('incorrect password', 'http://other.test')).status, 401)
  }
  assert.equal((await browserLogin(password)).status, 429)
  assert.equal((await playerLogin(password)).status, 429)
})

test('reauthenticating the same player replaces its token and closes its stream after restart', async t => {
  const f = await fixture(t)
  const first = await f.launch()
  const original = await first.login('persisted-player')
  const other = await first.login('second-player')
  const transient = await first.login(null)
  assert.equal(first.server.playerDevices.length, 3)
  const restarted = await f.launch()
  assert.equal(restarted.server.playerDevices.length, 2)
  assert.equal((await restarted.request('/Users/Me', transient.authorization)).status, 401)
  fs.truncateSync(path.join(path.dirname(f.db.name), 'media', 'movie.mp4'), 32 * 1024 * 1024)
  const movie = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const stream = await new Promise<http.IncomingMessage>((resolve, reject) => {
    http.get(`${restarted.origin}/Videos/${movie}/stream`, { headers: { Authorization: original.authorization } }, response => {
      response.pause()
      response.on('error', () => {})
      t.after(() => response.destroy())
      resolve(response)
    }).once('error', reject)
  })
  assert.equal(stream.statusCode, 200)
  const closed = new Promise<void>(resolve => stream.once('close', resolve))
  const replacement = await restarted.login('persisted-player')
  stream.resume()
  await closed
  assert.equal(stream.complete, false)
  assert.notEqual(replacement.sessionId, original.sessionId)
  assert.equal((await restarted.request('/Users/Me', original.authorization)).status, 401)
  assert.equal((await restarted.request('/Users/Me', replacement.authorization)).status, 200)
  assert.equal((await restarted.request('/Users/Me', other.authorization)).status, 200)
  assert.deepEqual(restarted.server.playerDevices.map(device => device.id).sort(), [other.sessionId, replacement.sessionId].sort())
  assert.ok(!fs.readFileSync(f.devicesFile, 'utf8').includes('persisted-player'))
})

test('a malformed Jellyfin device file clears only player authorizations', async t => {
  const f = await fixture(t)
  const first = await f.launch()
  const player = await first.login()
  const login = await first.request('/api/login', undefined, { method: 'POST', headers: {
    Origin: first.origin, 'X-Javdex-Client': 'web', 'Content-Type': 'application/json'
  }, body: JSON.stringify({ username: 'viewer', password, remember: true }) })
  const browserCookie = login.headers.get('set-cookie')!.split(';')[0]
  await first.server.stop()
  fs.writeFileSync(f.devicesFile, '[')
  const restarted = await f.launch()
  assert.deepEqual(JSON.parse(fs.readFileSync(f.devicesFile, 'utf8')), [])
  assert.equal((await restarted.request('/api/session', undefined, { headers: { Cookie: browserCookie } })).status, 200)
  assert.equal((await restarted.request('/Users/Me', player.authorization)).status, 401)
  const replacement = await restarted.login()
  assert.equal((await restarted.request('/Users/Me', replacement.authorization)).status, 200)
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
    ['GET', '/System/Info/Public'], ['GET', '/System/Info'], ['GET', '/System/Ping'], ['POST', '/System/Ping'],
    ['GET', '/Users/Public'], ['POST', '/Users/AuthenticateByName'], ['GET', '/UserViews'],
    ['GET', '/UserViews/GroupingOptions'], ['GET', '/Library/VirtualFolders'], ['GET', '/DisplayPreferences/usersettings'],
    ['GET', '/Items/Latest'], ['GET', '/UserItems/Resume'], ['GET', '/Shows/NextUp'],
    ['GET', '/Items/Filters'], ['GET', '/Items/Filters2'], ['GET', '/Items/Counts'], ['GET', '/Search/Hints'],
    ['GET', '/Genres'], ['GET', '/Studios'], ['GET', '/Persons'], ['GET', `/UserItems/${id}/UserData`],
    ['GET', `/Users/${id}`], ['GET', `/Users/${id}/Views`], ['GET', `/Users/${id}/Items/Resume`],
    ['GET', `/Users/${id}/Items`], ['GET', `/Users/${id}/Items/${id}`],
    ['POST', '/Sessions/Logout'], ['POST', `/Items/${id}/PlaybackInfo`],
    ['POST', '/Sessions/Playing'], ['POST', '/Sessions/Playing/Progress'], ['POST', '/Sessions/Playing/Stopped'],
    ['GET', `/Items/${id}/Images`], ['GET', `/Items/${id}/Ancestors`], ['GET', `/Items/${id}/Similar`],
    ['HEAD', `/Items/${id}/Images/Primary/0`], ['GET', `/Items/${id}/Images/Backdrop`],
    ['HEAD', `/Items/${id}/Images/Screenshot/1`], ['HEAD', '/Persons/An%20Actor/Images/Primary/0'],
    ['HEAD', `/Items/${id}/File`], ['HEAD', `/Videos/${id}/stream.mkv`]
  ]) assert.equal(isBrowserRequest(method, url), true, url)
  for (const [method, url] of [
    ['POST', '/System/Info'], ['POST', '/manage/v1/browser.playerRemove'], ['DELETE', `/Items/${id}`],
    ['POST', '/Library/VirtualFolders'], ['DELETE', '/Library/VirtualFolders'],
    ['POST', '/DisplayPreferences/usersettings'], ['GET', '/DisplayPreferences/other'],
    ['DELETE', `/Users/${id}`], ['POST', `/Users/${id}/Views`], ['GET', '/Sessions/Playing'], ['POST', '/Sessions/Playing/Ping'],
    ['POST', `/Videos/${id}/stream`], ['GET', `/Videos/${id}/master.m3u8`],
    ['GET', '/Videos/catalog-id/stream'], ['POST', `/UserItems/${id}/UserData`], ['GET', `/Items/${id}/Download`],
    ['POST', `/Items/${id}/Images/Backdrop`], ['GET', `/Items/${id}/Images/Chapter/0`], ['GET', `/Items/${id}/Images/Primary/1`],
    ['GET', `/Items/${id}/File/Backdrop`], ['GET', `/Items/invalid/File`],
    ['POST', '/Persons/An%20Actor/Images/Primary'], ['GET', '/Persons/invalid%2Fname/Images/Primary']
  ]) assert.equal(isBrowserRequest(method, url), false, url)
})

test('device queue order, pins and cursor never change the read-only Web or Jellyfin catalog', async t => {
  const f = await fixture(t)
  const web = new WebCatalog(f.db)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const movie = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const publicData = async () => {
    const item = await request('/Items/' + movie, authorization)
    const movies = await request('/Items?IncludeItemTypes=Movie', authorization)
    assert.equal(item.status, 200)
    assert.equal(movies.status, 200)
    return [web.collections(), web.browse(new URLSearchParams()), web.detail(f.first.videoId), await item.json(), await movies.json()]
  }
  const before = await publicData()
  const identity = { mode: 'local' as const, catalogId: 'catalog-test' }
  const file = path.join(path.dirname(f.libraryPath), 'film-queues.json')
  const store = new FilmQueueStore(file)
  store.get(identity).replace([f.offline, f.first].map(row => ({
    libraryId: 1, videoId: row.videoId, resourceId: row.fileId
  })), f.first.videoId)
  store.save(identity)
  assert.equal(new FilmQueueStore(file).get(identity).index, 1)
  assert.deepEqual(await publicData(), before)
  assert.doesNotMatch(JSON.stringify(before), /正在播放|filmQueue|queuePosition|queueCount|is_watch_later/i)
  for (const route of ['/manage/v1/videos.selectionPage', '/manage/v1/videos.selectionCards', '/manage/v1/playlists.saveSelection']) {
    assert.equal(isBrowserRequest('POST', route), false)
  }
})

test('read-only Web and Jellyfin expose no note content, marker counts or note-only labels', async t => {
  const f = await fixture(t)
  const web = new WebCatalog(f.db)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const movie = makeJellyfinId('catalog-test', 'movie', 1, f.first.videoId)
  const get = async (path: string) => {
    const res = await request(path, authorization)
    assert.equal(res.status, 200)
    return res.json()
  }
  const { videoId, fileId } = f.first
  videoNoteService.create({ videoId, body: 'private-film-body' })
  videoNoteService.create({ videoId, resourceId: fileId, startMs: 330, endMs: 1200, title: 'private-marker', tags: ['private-label'] })
  const publicData = [web.browse(new URLSearchParams()), web.detail(videoId),
    await get('/Items/' + movie), await get('/Items/Filters2')]
  assert.match(JSON.stringify(publicData), /Alpha/)
  assert.doesNotMatch(JSON.stringify(publicData), /private-film-body|private-marker|private-label|"(?:notes?|videoNotes|note_?count|noteTags)":/i)
})

test('read-only Web and Jellyfin cannot see private clip collections or serve a screenshot as a film cover', async t => {
  const f = await fixture(t)
  const web = new WebCatalog(f.db)
  const { request, login } = await f.launch()
  const { authorization } = await login()
  const { videoId, fileId } = f.first
  const movie = makeJellyfinId('catalog-test', 'movie', 1, videoId)
  const frame = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#393765' } }).jpeg().toBuffer()
  const imagePath = mediaAssetStore.importNoteScreenshot(frame)
  const playlist = videoNoteService.changePlaylist({ action: 'create', name: 'private-clips' })
  videoNoteService.create({ videoId, resourceId: fileId, startMs: 15, endMs: 230, playlists: [playlist], tags: ['private-tag'] })
  const exposed = [web.collections(), web.detail(videoId), await (await request('/Items/Filters2', authorization)).json()]
  assert.doesNotMatch(JSON.stringify(exposed), /private-clips|private-tag|note_screenshots|clipPlaylist|screenshots/i)
  // A bad imported cover reference must never turn a private image into a public image.
  f.db.prepare('UPDATE videos SET cover_path = ? WHERE id = ?').run(imagePath, videoId)
  await assert.rejects(web.image(videoId, 'cover'), { status: 404 })
  assert.equal((await request('/Items/' + movie + '/Images/Primary', authorization)).status, 404)
})
