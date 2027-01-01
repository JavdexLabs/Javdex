import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { closeAcceptance, createAcceptanceDirectory, launchAcceptance, waitForState, waitForValue } from './playback-acceptance-support.mjs'
import { assertOrdinaryAcceptanceExit } from './playback-acceptance-cleanup.mjs'

const queue = page => page.evaluate(() => window.api.filmQueue.state())
const command = async (page, input) => {
  const { catalogId } = await queue(page)
  const result = await page.evaluate(cmd => window.api.filmQueue.command(cmd), { ...input, catalogId })
  assert.ok(result.ok, result.error)
}
const order = async page => {
  const { catalogId } = await queue(page)
  const batch = await page.evaluate(id => window.api.filmQueue.page({ catalogId: id }), catalogId)
  assert.ok(!JSON.stringify(batch).includes('?t='))
  return batch.items.map(row => row.id)
}
const deviceControl = (page, input) => page.evaluate(cmd => window.api.serverUpdate.control(cmd), input)
const ready = (page, state) => waitForValue(() => page.evaluate(() => window.api.desktop.getSession()),
  value => value.session.state === state, 'desktop session ' + state)

export function queueMedia(directory) {
  fs.mkdirSync(directory)
  const files = ['first.mp4', 'next.mp4'].map(name => path.join(directory, name))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=76',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-preset', 'veryfast', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-movflags', '+faststart', files[0]])
  fs.copyFileSync(files[0], files[1])
  return files
}

export async function checkRemoteQueue(page, server, targets, traffic, errors) {
  const ids = targets.map(t => t.videoId)
  const { catalogId } = await queue(page)
  const before = traffic().grantRequests
  const selection = { source: { kind: 'catalog', scope: { kind: 'library', libraryId: 1 },
    query: { sortBy: 'code', sortDir: 'asc' } } }
  await command(page, { action: 'start', selection })
  const playing = target => waitForState(page, s => s?.source === 'remote' && s.phase === 'playing' &&
    s.target.resourceId === target.resourceId && s.position > 0.4, 'remote queue ' + target.resourceId)
  const first = await playing(targets[0])
  await waitForValue(() => queue(page), q => q.total === targets.length && q.index === 0, 'remote complete queue')
  assert.deepEqual(await order(page), ids)
  const matches = await page.evaluate(catalogId => window.api.filmQueue.page({ catalogId, search: 'synthetic video 2' }), catalogId)
  assert.deepEqual(matches.items.map(item => item.id), [ids[1]])
  assert.equal(traffic().grantRequests, before + 1, 'only the first item receives a playback grant')
  await command(page, { action: 'next' })
  const second = await playing(targets[1])
  assert.equal(second.previousFilmSessionId, first.sessionId)
  await waitForValue(() => queue(page), q => q.index === 1, 'second remote film')
  assert.equal(traffic().grantRequests, before + 2)
  await page.evaluate(id => window.api.playback.control(id, { kind: 'stop' }), second.sessionId)
  await command(page, { action: 'mode', shuffle: true })
  const arranged = await order(page)
  const saved = await page.evaluate(catalogId => window.api.filmQueue.save({ catalogId, destination: { name: 'Shared' } }), catalogId)
  assert.equal(saved.added, ids.length)
  const profile = createAcceptanceDirectory('remote-queue-peer-')
  const key = randomBytes(32).toString('hex')
  fs.writeFileSync(path.join(profile, 'this-computer.json'), JSON.stringify({
    mode: 'remote', remoteBaseUrl: server.origin, playerPreference: 'builtin', playbackVolume: 0
  }))
  let peerApp
  const launch = async () => {
    peerApp = await launchAcceptance(profile, 'remote-queue-peer.log', [], key)
    const peer = await peerApp.firstWindow()
    peer.on('pageerror', error => errors.push(error.message))
    await peer.waitForFunction(() => window.api?.desktop && window.api.filmQueue)
    return peer
  }
  try {
    const pairing = await launch()
    await ready(pairing, 'recoveryRequired')
    const claim = await deviceControl(pairing, { action: 'connect', remoteBaseUrl: server.origin, oneTimeToken: server.issuePairingCode() })
    assert.equal(claim.paired, true)
    assertOrdinaryAcceptanceExit(await closeAcceptance(peerApp))
    peerApp = undefined
    const peer = await launch()
    await ready(peer, 'available')
    const empty = await queue(peer)
    assert.equal(empty.catalogId, catalogId)
    assert.equal(empty.total, 0)
    const metadata = await peer.evaluate(id => window.api.playlists.metadata(id), saved.playlistId)
    assert.equal(metadata.default_sort, 'manual')
    const shared = await peer.evaluate(id => window.api.playlists.videoPage(id, { offset: 0, limit: 100 }), saved.playlistId)
    assert.deepEqual(shared.videos.map(v => v.id), ids, 'the shared list uses the original arrangement')
    await command(peer, { action: 'schedule', selection: { source: { kind: 'snapshot', entries: [targets[0]] } } })
    assert.deepEqual(await order(peer), [ids[0]])
    assert.deepEqual(await order(page), arranged)
    assert.equal((await queue(page)).current.videoId, ids[1])
    const stored = path.join(profile, 'film-queues.json')
    const remembered = () => Object.keys(JSON.parse(fs.readFileSync(stored, 'utf8')).catalogs).length
    assert.equal(remembered(), 1)
    const { devices } = await deviceControl(page, { action: 'devices' })
    assert.equal(devices.length, 2)
    const deviceId = devices.find(d => !d.current).id
    await deviceControl(page, { action: 'revokeDevice', deviceId })
    await assert.rejects(deviceControl(peer, { action: 'devices' }))
    await ready(peer, 'authInvalid')
    await waitForValue(() => queue(peer), q => !q.total, 'revoked device queue cleared')
    assert.equal(remembered(), 0)
    assert.deepEqual(await order(page), arranged, 'revoking the peer keeps this queue intact')
    assert.deepEqual(errors, [])
    return { count: ids.length, grants: traffic().grantRequests - before, saved: saved.added, paired: 2, revoked: 1,
      first: first.info.playbackMode, second: second.info.playbackMode }
  } finally {
    if (peerApp) assertOrdinaryAcceptanceExit(await closeAcceptance(peerApp))
    fs.rmSync(profile, { recursive: true, force: true })
  }
}
