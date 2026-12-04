// Run from the repository root after building the server image. Docker and FFmpeg are required.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { smokeConnection } from './server-smoke-connection.ts'

const image = process.argv[2]
assert.ok(image, 'Usage: node --import tsx scripts/jellyfin-container-smoke.mjs <server-image>')
const cache = path.resolve('node_modules', '.cache')
fs.mkdirSync(cache, { recursive: true })
const work = fs.mkdtempSync(path.join(cache, 'javdex-jellyfin-image-'))
const dataVolume = `javdex-jellyfin-data-${randomUUID()}`
const programVolume = `javdex-jellyfin-program-${randomUUID()}`
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const reservation = net.createServer()
await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve))
const { port } = reservation.address()
await new Promise(resolve => reservation.close(resolve))
const httpOrigin = `http://127.0.0.1:${port}`
const httpsOrigin = `https://127.0.0.1:${port}`
const connection = smokeConnection(httpsOrigin)
const client = 'MediaBrowser Client="JavdexSmoke", Device="Container fixture", DeviceId="smoke", Version="1"'
const authHeaders = token => ({ Authorization: `${client}, Token="${token}"` })
const originalPassword = 'synthetic web password 1'
const newPassword = 'synthetic web password 2'
let container

async function ready() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await connection.fetch(httpsOrigin + '/ready', { signal: AbortSignal.timeout(1500) })
      if (response.ok) return
    } catch { /* Wait for the local gateway. */ }
    await delay(250)
  }
  assert.fail('Container did not become ready')
}
function runContainer(password) {
  return docker('run', '-d', '-p', `127.0.0.1:${port}:8096`,
    '-e', `JAVDEX_PUBLIC_URL=${httpsOrigin}`, '-e', `JAVDEX_WEB_PASSWORD=${password}`,
    '-v', `${dataVolume}:/data`, '-v', `${programVolume}:/program`,
    '--mount', `type=bind,source=${work},target=/fixture`, image, 'start', '--config', '/fixture/server.json')
}
async function playerLogin(origin, password) {
  const fetcher = origin === httpsOrigin ? connection.fetch : fetch
  const response = await fetcher(origin + '/Users/AuthenticateByName', {
    method: 'POST', headers: { Authorization: client, 'Content-Type': 'application/json' },
    body: JSON.stringify({ Username: 'viewer', Pw: password })
  })
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}
async function verifyRange(origin, fetcher, token, item) {
  const headers = authHeaders(token)
  const detail = await fetcher(origin + '/Items/' + item.Id, { headers })
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).ParentId, item.ParentId)
  const poster = await fetcher(origin + '/Items/' + item.Id + '/Images/Primary', { headers })
  assert.equal(poster.status, 200)
  assert.match(poster.headers.get('content-type'), /^image\//)
  const crossSitePoster = await fetcher(origin + '/Items/' + item.Id + '/Images/Primary', {
    headers: { ...headers, Origin: 'https://player.test', 'Sec-Fetch-Site': 'cross-site' }
  })
  assert.equal(crossSitePoster.status, 200)
  assert.match(crossSitePoster.headers.get('content-type'), /^image\//)
  assert.ok((await crossSitePoster.arrayBuffer()).byteLength > 0)
  const playback = await fetcher(origin + '/Items/' + item.Id + '/PlaybackInfo',
    origin === httpsOrigin ? { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ EnableDirectPlay: true, EnableTranscoding: false }) } : { headers })
  assert.equal(playback.status, 200, await playback.clone().text())
  const source = (await playback.json()).MediaSources[0]
  assert.ok(source.RunTimeTicks > 0)
  assert.ok(source.Size > 1024)
  assert.ok(source.MediaStreams.some(stream => stream.Type === 'Video' && stream.Codec === 'h264'), JSON.stringify(source.MediaStreams))
  assert.ok(source.MediaStreams.some(stream => stream.Type === 'Audio' && stream.Codec === 'aac'), JSON.stringify(source.MediaStreams))
  assert.ok(!source.Path.includes('/fixture') && !source.Path.includes(token))
  const filmlyUrl = new URL(source.Path, origin)
  assert.deepEqual([...filmlyUrl.searchParams.keys()].sort(), ['MediaSourceId', 'Static'])
  const partial = await fetcher(origin + source.Path, { headers: { ...headers, Range: 'bytes=4-31' } })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), `bytes 4-31/${source.Size}`)
  assert.equal((await partial.arrayBuffer()).byteLength, 28)
  filmlyUrl.searchParams.set('X-Emby-Token', token)
  const filmly = await fetcher(filmlyUrl.href, { headers: { Range: 'bytes=4-31' } })
  assert.equal(filmly.status, 206)
  assert.equal((await filmly.arrayBuffer()).byteLength, 28)
  const head = await fetcher(origin + '/Videos/' + item.Id + '/stream?Static=true', {
    method: 'HEAD', headers: { ...headers, Range: 'bytes=-16' }
  })
  assert.equal(head.status, 206)
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  const invalid = await fetcher(origin + source.Path, { headers: { ...headers, Range: `bytes=${source.Size}-` } })
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('content-range'), `bytes */${source.Size}`)
  return source.Container
}

try {
  const media = path.join(work, 'media')
  fs.chmodSync(work, 0o755)
  fs.mkdirSync(media)
  // The server writes its root identity marker into the synthetic media mount.
  fs.chmodSync(media, 0o777)
  for (const [code, extension, color] of [['JFT-101', 'mp4', 'blue'], ['JFT-102', 'mkv', 'green']]) {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=${color}:s=160x120:r=10`,
      '-f', 'lavfi', '-i', 'sine=frequency=470:sample_rate=44100', '-t', '3', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(media, `${code}.${extension}`)])
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=${color}:s=160x200`,
      '-frames:v', '1', '-threads', '1', path.join(media, `${code}-poster.jpg`)])
    fs.writeFileSync(path.join(media, `${code}.nfo`),
      `<movie><num>${code}</num><title>Fixture ${code}</title><thumb aspect="poster">${code}-poster.jpg</thumb></movie>`)
  }
  fs.writeFileSync(path.join(work, 'server.json'), JSON.stringify({
    port: 8096, accessHosts: ['127.0.0.1'], dataDir: '/data',
    mediaMounts: { fixture: '/fixture/media' }, web: { username: 'viewer' }
  }))
  container = runContainer(originalPassword)
  await ready()
  const token = docker('exec', container, 'node', '/opt/javdex-manager/index.js', 'token', '--config', '/fixture/server.json')
  const appVersion = docker('exec', container, 'node', '-p', "require('/app/package.json').version")
  const secret = randomBytes(32).toString('hex')
  const claimed = await connection.claim(token, appVersion, secret)
  const handshake = await connection.fetch(httpsOrigin + '/manage/v1/handshake.get', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: httpsOrigin },
    body: JSON.stringify({ input: {} })
  })
  assert.equal(handshake.status, 200)
  const hello = await handshake.json()
  assert.equal(hello.identity.catalogId, claimed.catalogId)
  assert.ok(Number.isSafeInteger(hello.writerEpoch))
  const identity = { ...hello.identity, writerEpoch: hello.writerEpoch }
  const manage = async (operation, input, expectedVersions) => {
    const result = await connection.fetch(httpsOrigin + '/manage/v1/' + operation, {
      method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'X-Javdex-App-Version': appVersion },
      body: JSON.stringify({ serverId: identity.serverId, catalogId: identity.catalogId, writerEpoch: identity.writerEpoch,
        ...(expectedVersions ? { operationId: randomUUID(), expectedVersions } : {}), input })
    })
    assert.equal(result.status, 200, `${operation}: ${await result.clone().text()}`)
    return result.json()
  }
  const versions = library => ({ L: { generation: 1, revision: library.revision },
    C: { generation: 1, revision: library.config.revision }, G: { generation: 1, revision: 1 } })
  const settings = { libraryId: 1 }
  let library = await manage('libraries.get', settings)
  await manage('libraries.updateConfig', { ...settings, patch: { minImportDurationMinutes: 0, autoImportLocalNfo: true } }, versions(library))
  library = await manage('libraries.get', settings)
  await manage('libraries.addRoot', { ...settings, root: { mountSelectionId: 'fixture' } }, versions(library))
  library = await manage('libraries.get', settings)
  const { taskId } = await manage('scans.run', settings, versions(library))
  let task
  for (let attempt = 0; attempt < 80; attempt++) {
    task = await manage('tasks.get', { taskId })
    if (['succeeded', 'failed', 'cancelled', 'needsInspection'].includes(task.state)) break
    await delay(250)
  }
  assert.equal(task?.state, 'succeeded', JSON.stringify(task))
  const original = await playerLogin(httpOrigin, originalPassword)
  const httpsPlayer = await playerLogin(httpsOrigin, originalPassword)
  const views = await fetch(httpOrigin + '/UserViews', { headers: authHeaders(original.AccessToken) })
  assert.equal(views.status, 200)
  const { Items: libraries } = await views.json()
  assert.equal(libraries.length, 1)
  assert.equal(libraries[0].CollectionType, 'movies')
  const response = await fetch(httpOrigin + '/Items?sortBy=SortName&includeItemTypes=Movie', { headers: authHeaders(original.AccessToken) })
  assert.equal(response.status, 200, await response.clone().text())
  const movies = (await response.json()).Items
  assert.equal(movies.length, 2)
  assert.ok(movies.every(movie => movie.ParentId === libraries[0].Id))
  assert.deepEqual(await Promise.all(movies.map(movie => verifyRange(httpOrigin, fetch, original.AccessToken, movie))), ['mp4', 'mkv'])
  assert.deepEqual(await Promise.all(movies.map(movie => verifyRange(httpsOrigin, connection.fetch, httpsPlayer.AccessToken, movie))), ['mp4', 'mkv'])
  assert.equal((await fetch(httpOrigin + '/manage/v1/browser.status', { headers: authHeaders(original.AccessToken) })).status, 403)
  assert.equal((await fetch(httpOrigin + '/api/session', { headers: authHeaders(original.AccessToken) })).status, 401)
  assert.equal((await (await connection.fetch(httpsOrigin + '/runtime/v1/info')).json()).environmentVersion, 2)
  docker('restart', container)
  await ready()
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(original.AccessToken) })).status, 200)
  await manage('browser.playerRemove', { deviceId: original.SessionInfo.Id }, {})
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(original.AccessToken) })).status, 401)
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(httpsPlayer.AccessToken) })).status, 200)
  await manage('browser.setEnabled', { enabled: false }, {})
  assert.equal((await fetch(httpOrigin + '/System/Info/Public')).status, 404)
  assert.equal((await connection.fetch(httpsOrigin + '/System/Info/Public')).status, 404)
  await manage('browser.setEnabled', { enabled: true }, {})
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(httpsPlayer.AccessToken) })).status, 401)
  const beforeRotation = await playerLogin(httpOrigin, originalPassword)
  docker('rm', '-f', container)
  container = runContainer(newPassword)
  await ready()
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(beforeRotation.AccessToken) })).status, 401)
  await playerLogin(httpOrigin, newPassword)
  console.log('PASS: Container Jellyfin HTTP/HTTPS, real MP4/MKV and posters, Range/HEAD/416, restart, isolated credentials and unified stop')
} catch (error) {
  if (container) console.error(docker('logs', '--tail', '35', container))
  throw error
} finally {
  await connection.close()
  if (container) docker('rm', '-f', container)
  for (const volume of [dataVolume, programVolume]) {
    try { docker('volume', 'rm', volume) } catch { /* The volume may not have been created. */ }
  }
  fs.rmSync(work, { recursive: true, force: true })
}
