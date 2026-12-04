// Run from the repository root with --require ./scripts/register-test-paths.cjs --import tsx. Docker and FFmpeg are required.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { smokeConnection } from './server-smoke-connection.ts'
import { evaluateServerEnvironment, SERVER_ENVIRONMENT_VERSION } from '../packages/contracts/src/serverEnvironment.ts'
import { ServerUpdateClient, uploadServerUpdateBundle } from '../packages/http/src/updateClient.ts'
import { writeUpdateBundle } from '../packages/http/src/updateBundle.ts'

const image = process.argv[2]
const oldImage = process.argv[3]
assert.ok(image, 'Usage: node --require ./scripts/register-test-paths.cjs --import tsx scripts/jellyfin-container-smoke.mjs <server-image> [<old-server-image>]')
const cache = path.resolve('node_modules', '.cache')
fs.mkdirSync(cache, { recursive: true })
const work = fs.mkdtempSync(path.join(cache, 'javdex-jellyfin-image-'))
const dataVolume = `javdex-jellyfin-data-${randomUUID()}`
const programVolume = `javdex-jellyfin-program-${randomUUID()}`
const snapshots = [dataVolume, programVolume].map(volume => `${volume}-backup`)
let mountedVolumes = [dataVolume, programVolume]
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
const crossSite = { Origin: 'https://player.test', 'Sec-Fetch-Site': 'cross-site' }
const subtitleFixtures = {
  srt: '1\n00:00:00,000 --> 00:00:02,000\n简体中文字幕\n',
  ass: '[Script Info]\nScriptType: v4.00+\n[Events]\nDialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,日中\n'
}
const nextBusinessVersion = version => {
  if (version.includes('-')) return `${version}.1`
  const [major, minor, patch] = version.split('.')
  return `${major}.${minor}.${Number(patch) + 1}`
}
const originalPassword = 'synthetic web password 1'
const newPassword = 'synthetic web password 2'
const updateKeys = generateKeyPairSync('ed25519')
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
function runContainer(password, serverImage = image) {
  return docker('run', '-d', '-p', `127.0.0.1:${port}:8096`,
    '-e', `JAVDEX_PUBLIC_URL=${httpsOrigin}`, '-e', `JAVDEX_WEB_PASSWORD=${password}`,
    '-e', 'JAVDEX_UPDATE_KEYS_FILE=/fixture/update-keys.json',
    '-v', `${mountedVolumes[0]}:/data`, '-v', `${mountedVolumes[1]}:/program`,
    '--mount', `type=bind,source=${work},target=/fixture`, serverImage, 'start', '--config', '/fixture/server.json')
}
async function waitForBusinessRoutes() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { if ((await fetch(httpOrigin + '/System/Ping')).ok) return } catch { /* Wait for the selected release. */ }
    await delay(250)
  }
  assert.fail('The selected business release did not publish its HTTP policy')
}

async function browserLogin() {
  const login = await fetch(httpOrigin + '/api/login', { method: 'POST',
    headers: { Origin: httpOrigin, 'X-Javdex-Client': 'web', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'viewer', password: originalPassword, remember: true }) })
  assert.equal(login.status, 200, await login.clone().text())
  return { Cookie: login.headers.get('set-cookie').split(';')[0] }
}

async function browserMovies(headers) {
  const response = await fetch(httpOrigin + '/api/videos?sort=code', { headers })
  assert.equal(response.status, 200, await response.clone().text())
  return (await response.json()).items.map(({ id, code }) => ({ id, code }))
}

async function verifyVersionedRoutes(appVersion, secret, identity, playerToken, baselineImage) {
  const webRoute = '/api/fixture-collections'
  const jellyfinRoute = '/System/Info/Fixture'
  const headers = authHeaders(playerToken)
  assert.equal((await fetch(httpOrigin + webRoute)).status, 403)
  assert.equal((await fetch(httpOrigin + jellyfinRoute, { headers })).status, 403)
  const browserHeaders = await browserLogin()
  assert.equal((await fetch(httpOrigin + '/api/collections', { headers: browserHeaders })).status, 200)
  const baselineCrossSite = (await fetch(httpOrigin + '/Items', { headers: { ...headers, ...crossSite } })).status
  assert.ok(baselineCrossSite === 200 || baselineCrossSite === 403)
  const movies = await fetch(httpOrigin + '/Items?SortBy=SortName', { headers })
  assert.equal(movies.status, 200)
  const { Items: [first, second] } = await movies.json()
  const readSubtitleBaseline = async () => {
    const detail = await fetch(httpOrigin + '/Items/' + first.Id, { headers })
    assert.equal(detail.status, 200)
    const { MediaSources: [source] } = await detail.json()
    const external = source.MediaStreams.find(track => track.IsExternal)
    if (!external) {
      const absent = await fetch(`${httpOrigin}/Videos/${first.Id}/${source.Id}/Subtitles/0/0/Stream.srt`, { headers })
      assert.equal(absent.status, 403)
      return absent.status
    }
    const signed = new URL(external.DeliveryUrl, httpOrigin)
    const authenticated = await fetch(signed)
    assert.equal(authenticated.status, 200)
    assert.equal(await authenticated.text(), subtitleFixtures.srt)
    const plain = await fetch(httpOrigin + signed.pathname.replace('/0/Stream.srt', '/Stream.srt'))
    assert.ok(plain.status === 401 || plain.status === 200)
    if (plain.ok) assert.equal(await plain.text(), subtitleFixtures.srt)
    return plain.status
  }
  const baselineSubtitleStatus = await readSubtitleBaseline()

  docker('stop', container)
  for (const [index, volume] of mountedVolumes.entries()) {
    docker('run', '--rm', '--entrypoint', 'sh', '-v', `${volume}:/source:ro`, '-v', `${snapshots[index]}:/snapshot`, image,
      '-ec', 'tar -C /source -cf /tmp/snapshot.tar . && tar -C /snapshot -xf /tmp/snapshot.tar')
  }
  docker('start', container)
  await waitForBusinessRoutes()

  const futureVersion = nextBusinessVersion(appVersion)
  // Build a synthetic business-only release with two existing read handlers at new paths.
  fs.writeFileSync(path.join(work, 'future.mjs'), `import fs from 'node:fs';
    const read = name => fs.readFileSync('/tmp/future/' + name, 'utf8');
    const write = (name, value) => fs.writeFileSync('/tmp/future/' + name, value);
    let code = read('index.js');
    const policy = JSON.parse(read('browser-routes.json'));
    for (const [original, changed] of ${JSON.stringify([['/api/collections', webRoute], ['/System/Info', jellyfinRoute]])}) {
      const rule = policy.routes.find(route => route.path === original);
      if (!rule || !code.includes(JSON.stringify(original))) throw new Error('Missing regression route: ' + original);
      rule.path = changed;
      code = code.replaceAll(JSON.stringify(original), JSON.stringify(changed));
    }
    write('index.js', code);
    write('browser-routes.json', JSON.stringify(policy));
    write('package.json', JSON.stringify({ ...JSON.parse(read('package.json')), version: ${JSON.stringify(futureVersion)} }));`)
  docker('run', '--rm', '--entrypoint', 'sh', '--mount', `type=bind,source=${work},target=/fixture`, image, '-ec',
    'cp -a /app /tmp/future && node /fixture/future.mjs && node /opt/javdex-manager/package.mjs metadata /tmp/future && node /opt/javdex-manager/package.mjs archive /tmp/future /fixture/future.tar.gz && cp /tmp/future/release.json /fixture/future.json')
  const archive = path.join(work, 'future.tar.gz')
  const descriptor = JSON.parse(fs.readFileSync(path.join(work, 'future.json'), 'utf8'))
  const payload = JSON.stringify({ format: 1, version: futureVersion, build: descriptor.build,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(), platform: descriptor.platform, runtime: descriptor.runtime,
    environmentVersion: SERVER_ENVIRONMENT_VERSION, sourceSchemas: [descriptor.targetSchema], targetSchema: descriptor.targetSchema,
    minUpdaterProtocol: 1, archive: { url: `https://github.com/JavdexLabs/Javdex/releases/download/v${futureVersion}/future.javdex-update`,
      bytes: fs.statSync(archive).size, unpackedBytes: Object.values(descriptor.files).reduce((sum, file) => sum + file.bytes,
        fs.statSync(path.join(work, 'future.json')).size), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex') } })
  const signed = { keyId: 'smoke', payload, signature: sign(null, Buffer.from(payload), updateKeys.privateKey).toString('base64') }
  const bundle = path.join(work, 'future.javdex-update')
  await writeUpdateBundle(archive, bundle, signed)
  const update = new ServerUpdateClient({ protocolVersion: 1, url: httpsOrigin, certificateSha256: connection.certificateSha256,
    token: secret, serverId: identity.serverId, catalogId: identity.catalogId })
  const fd = fs.openSync(bundle, 'r')
  let status
  try { status = await uploadServerUpdateBundle(update, fd, futureVersion) } finally { fs.closeSync(fd) }
  assert.equal(status.job?.phase, 'prepared')
  assert.equal((await fetch(httpOrigin + jellyfinRoute, { headers })).status, 403)
  await update.control('install', status.job.id, { targetVersion: futureVersion })
  for (let attempt = 0; attempt < 120; attempt++) {
    status = await update.control('status')
    if (['complete', 'failed', 'recoveryRequired'].includes(status.job?.phase)) break
    await delay(250)
  }
  assert.equal(status.job?.phase, 'complete', status.job?.message ?? undefined)
  assert.equal(status.currentVersion, futureVersion)
  assert.equal((await fetch(httpOrigin + webRoute)).status, 401)
  assert.equal((await fetch(httpOrigin + webRoute, { headers: browserHeaders })).status, 200)
  assert.equal((await fetch(httpOrigin + jellyfinRoute)).status, 401)
  assert.equal((await fetch(httpOrigin + jellyfinRoute, { headers })).status, 200)
  assert.equal((await fetch(httpOrigin + '/api/collections', { headers: browserHeaders })).status, 403)
  for (const route of ['/manage/v1/handshake.get', '/update/v1/control', '/connect/v1/claim', '/runtime/v1/info']) {
    const method = route.startsWith('/runtime/') ? 'GET' : 'POST'
    assert.equal((await fetch(httpOrigin + route, { method })).status, 403)
  }
  assert.equal((await connection.fetch(httpsOrigin + '/runtime/v1/info')).status, 200)
  assert.equal((await update.control('status')).catalogId, identity.catalogId)

  docker('restart', container)
  await waitForBusinessRoutes()
  assert.equal((await fetch(httpOrigin + webRoute, { headers: browserHeaders })).status, 200)
  assert.equal((await fetch(httpOrigin + jellyfinRoute, { headers })).status, 200)
  if (baselineImage !== image) {
    await verifySubtitle(httpsOrigin, connection.fetch, playerToken, second.Id, 'ass', baselineCrossSite)
    // A business-only update keeps the manager's source rules. Replace the manager with both volumes attached.
    docker('stop', container)
    docker('rm', container)
    container = runContainer(originalPassword, image)
    await waitForBusinessRoutes()
    const installed = await update.control('status')
    assert.equal(installed.currentVersion, futureVersion)
    assert.equal(installed.catalogId, identity.catalogId)
    assert.equal((await (await connection.fetch(httpsOrigin + '/runtime/v1/info')).json()).environmentVersion, SERVER_ENVIRONMENT_VERSION)
    console.log('PASS: replacing the environment 2 image preserved the signed business release and its data')
  }
  await verifySubtitle(httpOrigin, fetch, playerToken, first.Id, 'srt')
  await verifySubtitle(httpsOrigin, connection.fetch, playerToken, second.Id, 'ass')
  for (const [origin, fetcher] of [[httpOrigin, fetch], [httpsOrigin, connection.fetch]]) {
    const crossPlayer = { ...headers, ...crossSite }
    const list = await fetcher(origin + '/Items', { headers: crossPlayer })
    assert.equal(list.status, 200)
    assert.equal(list.headers.get('access-control-allow-origin'), null)
    assert.equal((await fetcher(origin + '/Items', { headers: crossSite })).status, 401)
    assert.equal((await fetcher(origin + jellyfinRoute, { headers: crossPlayer })).status, 200)
    assert.equal((await fetcher(`${origin}/Items/${first.Id}/File`, { method: 'HEAD', headers: crossPlayer })).status, 200)
    assert.equal((await fetcher(`${origin}/Items/${first.Id}/File`, { method: 'HEAD', headers: crossSite })).status, 401)
    assert.equal((await fetcher(`${origin}/Items/${first.Id}/PlaybackInfo`, { method: 'POST', headers: crossPlayer })).status, 200)
    assert.equal((await fetcher(`${origin}/Items/${first.Id}/PlaybackInfo`, { method: 'POST', headers: crossSite })).status, 401)
    assert.equal((await fetcher(origin + webRoute, { headers: { ...browserHeaders, ...crossSite } })).status, 403)
    assert.equal((await fetcher(origin + '/manage/v1/handshake.get', { method: 'POST', headers: crossSite })).status, 403)
    assert.equal((await fetcher(origin + '/update/v1/control', { method: 'POST', headers: crossSite })).status, 403)
  }

  // Restore the matched pre-update data and program snapshots using the same image.
  docker('stop', container)
  docker('rm', container)
  mountedVolumes = snapshots
  container = runContainer(originalPassword, baselineImage)
  await waitForBusinessRoutes()
  assert.equal((await update.control('status')).currentVersion, appVersion)
  assert.equal((await fetch(httpOrigin + webRoute, { headers: browserHeaders })).status, 403)
  assert.equal((await fetch(httpOrigin + jellyfinRoute, { headers })).status, 403)
  assert.equal((await fetch(httpOrigin + '/api/collections', { headers: browserHeaders })).status, 200)
  assert.equal((await fetch(httpOrigin + '/System/Info', { headers })).status, 200)
  assert.equal(await readSubtitleBaseline(), baselineSubtitleStatus)
  assert.equal((await fetch(httpOrigin + '/Items', { headers: { ...headers, ...crossSite } })).status, baselineCrossSite)
  console.log(`PASS: unsigned subtitle download returned ${baselineSubtitleStatus} before update and after rollback, 200 after activation`)
  console.log('PASS: signed business-only Web and Jellyfin routes activated, HTTPS controls stayed protected, full rollback restored the previous allowlist')
}

async function verifySubtitle(origin, fetcher, token, itemId, format, crossSiteStatus = 200) {
  const headers = authHeaders(token)
  const getTracks = async suffix => {
    const response = await fetcher(`${origin}/Items/${itemId}${suffix}`, { headers })
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.json()).MediaSources[0].MediaStreams.filter(stream => stream.IsExternal)
  }
  const tracks = await getTracks('/PlaybackInfo')
  assert.equal(tracks.length, 1)
  const [track] = tracks
  assert.equal(track.Codec, format === 'srt' ? 'subrip' : 'ass')
  assert.equal(track.DeliveryMethod, 'External')
  assert.equal((await getTracks(''))[0].Index, track.Index)
  assert.equal(track.DeliveryUrl.includes(token), false)
  const link = new URL(track.DeliveryUrl, origin)
  const subtitle = await fetcher(link)
  assert.equal(subtitle.status, 200, await subtitle.clone().text())
  assert.equal(subtitle.headers.get('content-type'), format === 'srt' ? 'application/x-subrip' : 'text/x-ssa')
  assert.equal(await subtitle.text(), subtitleFixtures[format])
  const head = await fetcher(link, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(subtitleFixtures[format])))
  link.search = ''
  link.pathname = link.pathname.replace(`/0/Stream.${format}`, `/Stream.${format}`)
  const anonymous = await fetcher(link)
  assert.equal(anonymous.status, 200)
  assert.equal(await anonymous.text(), subtitleFixtures[format])
  const filmly = await fetcher(link, { mode: 'no-cors', headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' } })
  assert.equal(filmly.status, crossSiteStatus)
  if (crossSiteStatus === 200) {
    assert.equal(filmly.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(filmly.headers.get('access-control-allow-origin'), null)
    assert.equal(await filmly.text(), subtitleFixtures[format])
    assert.equal((await fetcher(`${link.href}?ApiKey=invalid`, { headers: crossSite })).status, 401)
  }
  assert.equal((await fetcher(`${link.href}?ApiKey=invalid`)).status, 401)
  assert.equal((await fetcher(`${origin}/Items/${itemId}/File`)).status, 401)
}
async function playerLogin(origin, password) {
  const fetcher = origin === httpsOrigin ? connection.fetch : fetch
  const response = await fetcher(origin + '/Users/AuthenticateByName', {
    method: 'POST', headers: { Authorization: client.replace('DeviceId="smoke"', `DeviceId="${randomUUID()}"`), 'Content-Type': 'application/json' },
    body: JSON.stringify({ Username: 'viewer', Pw: password })
  })
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}
async function verifyRange(origin, fetcher, token, item) {
  const headers = authHeaders(token)
  const itemUrl = origin + '/Items/' + item.Id
  const detail = await fetcher(itemUrl, { headers })
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).ParentId, item.ParentId)
  const ancestors = await fetcher(itemUrl + '/Ancestors', { headers })
  assert.deepEqual((await ancestors.json()).map(ancestor => ancestor.Id), [item.ParentId])
  const imageList = await fetcher(itemUrl + '/Images', { headers })
  assert.ok((await imageList.json()).some(image => image.ImageType === 'Primary' && image.ImageIndex === 0))
  const poster = await fetcher(itemUrl + '/Images/Primary', { headers })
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
  const bytes = Buffer.from(await partial.arrayBuffer())
  assert.equal(bytes.length, 28)
  const original = await fetcher(itemUrl + '/File', { headers: { ...headers, Range: 'bytes=4-31' } })
  assert.equal(original.status, 206)
  assert.equal(original.headers.get('content-disposition'), null)
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes)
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
  fs.writeFileSync(path.join(media, 'JFT-101.zh.srt'), subtitleFixtures.srt)
  fs.writeFileSync(path.join(media, 'JFT-102.zh-ja.ai.ass'), subtitleFixtures.ass)
  fs.writeFileSync(path.join(media, 'JFT-102.cd2.ass'), 'other cut')
  fs.writeFileSync(path.join(work, 'server.json'), JSON.stringify({
    port: 8096, accessHosts: ['127.0.0.1'], dataDir: '/data',
    mediaMounts: { fixture: '/fixture/media' }, web: { username: 'viewer' }
  }))
  fs.writeFileSync(path.join(work, 'update-keys.json'), JSON.stringify({ smoke:
    updateKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }))
  container = runContainer(originalPassword, oldImage ?? image)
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
  const previousEnvironment = oldImage ? await (await connection.fetch(httpsOrigin + '/runtime/v1/info')).json() : undefined
  const baselineImage = previousEnvironment?.environmentVersion === SERVER_ENVIRONMENT_VERSION ? oldImage : image
  if (oldImage && baselineImage === image) {
    const newRelease = JSON.parse(docker('run', '--rm', '--entrypoint', 'node', image, '-p',
      'const { build, version, environmentVersion, targetSchema } = require("/app/release.json"); JSON.stringify({ build, version, environmentVersion, targetSchema })'))
    assert.equal(previousEnvironment.environmentVersion, SERVER_ENVIRONMENT_VERSION - 1)
    assert.equal(newRelease.environmentVersion, SERVER_ENVIRONMENT_VERSION)
    assert.equal(newRelease.version, appVersion, 'the two images deliberately share an app version')
    assert.equal(evaluateServerEnvironment(previousEnvironment).state, 'imageRequired')
    assert.equal((await fetch(httpOrigin + '/System/Ping')).status, 403)
    const browserHeaders = await browserLogin()
    const before = await browserMovies(browserHeaders)
    assert.deepEqual(before.map(movie => movie.code), ['JFT-101', 'JFT-102'])
    const update = new ServerUpdateClient({ protocolVersion: 1, url: httpsOrigin, certificateSha256: connection.certificateSha256,
      token: secret, serverId: identity.serverId, catalogId: identity.catalogId })
    const futureVersion = nextBusinessVersion(appVersion)
    const payload = JSON.stringify({ format: 1, version: futureVersion, build: newRelease.build,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(), platform: previousEnvironment.platform,
      sourceSchemas: [newRelease.targetSchema], targetSchema: newRelease.targetSchema, minUpdaterProtocol: 1,
      runtime: previousEnvironment.runtimeId, environmentVersion: SERVER_ENVIRONMENT_VERSION,
      archive: { url: `https://github.com/JavdexLabs/Javdex/releases/download/v${futureVersion}/fixture.javdex-update`,
        bytes: 1, unpackedBytes: 1, sha256: 'b'.repeat(64) } })
    const signature = sign(null, Buffer.from(payload), updateKeys.privateKey).toString('base64')
    await assert.rejects(update.import({ keyId: 'smoke', payload, signature }, futureVersion),
      { statusCode: 409, code: 'ENVIRONMENT_VERSION_MISMATCH' })
    assert.equal((await update.control('status')).job, null)

    docker('stop', container)
    docker('rm', container)
    container = runContainer(originalPassword)
    await ready()
    assert.equal(evaluateServerEnvironment(await (await connection.fetch(httpsOrigin + '/runtime/v1/info')).json()).state, 'compatible')
    let status
    for (let attempt = 0; attempt < 80; attempt++) {
      status = await update.control('status')
      if (['complete', 'failed', 'recoveryRequired'].includes(status.job?.phase)) break
      await delay(250)
    }
    assert.equal(status.job?.phase, 'complete')
    assert.equal(status.currentVersion, appVersion, 'environment refresh deliberately keeps the same app version')
    assert.equal(status.catalogId, claimed.catalogId)
    assert.equal(status.serverId, claimed.serverId)
    assert.deepEqual(await browserMovies(browserHeaders), before)
    assert.equal((await fetch(httpOrigin + '/System/Ping')).status, 200)
    console.log(`PASS: environment ${previousEnvironment.environmentVersion} rejected the new signed package, rebuilt image preserved catalog, browser session and management pairing`)
  }
  const original = await playerLogin(httpOrigin, originalPassword)
  const httpsPlayer = await playerLogin(httpsOrigin, originalPassword)
  await verifyVersionedRoutes(appVersion, secret, identity, original.AccessToken, baselineImage)
  const ping = await fetch(httpOrigin + '/System/Ping', { method: 'POST' })
  assert.equal(await ping.json(), 'Jellyfin Server')
  assert.equal((await fetch(httpOrigin + '/System/Info')).status, 401)
  const camelHeaders = { ...authHeaders(httpsPlayer.AccessToken), Accept: 'application/json; profile="CamelCase"' }
  const info = await connection.fetch(httpsOrigin + '/System/Info', { headers: camelHeaders })
  assert.equal((await info.json()).serverName, 'Javdex')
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
  const query = new URLSearchParams({ ParentId: libraries[0].Id, SearchTerm: 'JFT-102', IncludeItemTypes: 'Movie' })
  const hints = await connection.fetch(httpsOrigin + '/Search/Hints?' + query, { headers: camelHeaders })
  assert.deepEqual((await hints.json()).searchHints.map(movie => movie.itemId), [movies[1].Id])
  const filters = await fetch(`${httpOrigin}/Items/Filters2?ParentId=${libraries[0].Id}`, { headers: authHeaders(original.AccessToken) })
  assert.deepEqual(await filters.json(), { Genres: [], Tags: [], AudioLanguages: [], SubtitleLanguages: [] })
  const counts = await fetch(httpOrigin + '/Items/Counts', { headers: authHeaders(original.AccessToken) })
  assert.equal((await counts.json()).MovieCount, 2)
  assert.deepEqual(await Promise.all(movies.map(movie => verifyRange(httpOrigin, fetch, original.AccessToken, movie))), ['mp4', 'mkv'])
  assert.deepEqual(await Promise.all(movies.map(movie => verifyRange(httpsOrigin, connection.fetch, httpsPlayer.AccessToken, movie))), ['mp4', 'mkv'])
  if (baselineImage === image) {
    await verifySubtitle(httpOrigin, fetch, original.AccessToken, movies[0].Id, 'srt')
    await verifySubtitle(httpsOrigin, connection.fetch, httpsPlayer.AccessToken, movies[1].Id, 'ass')
  }
  assert.equal((await fetch(httpOrigin + '/manage/v1/browser.status', { headers: authHeaders(original.AccessToken) })).status, 403)
  assert.equal((await fetch(httpOrigin + '/api/session', { headers: authHeaders(original.AccessToken) })).status, 401)
  assert.equal((await (await connection.fetch(httpsOrigin + '/runtime/v1/info')).json()).environmentVersion, SERVER_ENVIRONMENT_VERSION)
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
  container = runContainer(newPassword, baselineImage)
  await ready()
  assert.equal((await fetch(httpOrigin + '/Users/Me', { headers: authHeaders(beforeRotation.AccessToken) })).status, 401)
  await playerLogin(httpOrigin, newPassword)
  console.log('PASS: Container Jellyfin HTTP/HTTPS, real MP4/MKV, posters and SRT/ASS, Range/HEAD/416, restart, isolated credentials and unified stop')
} catch (error) {
  if (container) console.error(docker('logs', '--tail', '35', container))
  throw error
} finally {
  await connection.close()
  if (container) docker('rm', '-f', container)
  for (const volume of [dataVolume, programVolume, ...snapshots]) {
    try { docker('volume', 'rm', volume) } catch { /* The volume may not have been created. */ }
  }
  fs.rmSync(work, { recursive: true, force: true })
}
