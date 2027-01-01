// Only used with synthetic media and isolated desktop profiles.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { closeAcceptance, launchAcceptance } from './playback-acceptance-support.mjs'

export async function startNoteServer(host, media) {
  const { startPlaybackRemoteServer } = await import('./playback-remote-server.ts')
  const config = path.join(host, 'server.json')
  fs.writeFileSync(config, JSON.stringify({
    listenHost: '127.0.0.1', port: 0, accessHosts: ['127.0.0.1'], dataDir: path.join(host, 'data'),
    imagesDir: path.join(host, 'images'), staticRoot: path.resolve('out/server/web'),
    mediaMounts: { synthetic: media }, web: { username: 'acceptance' }
  }), { mode: 0o600 })
  return startPlaybackRemoteServer(host, path.resolve('out/server/index.js'), config, path.join(host, 'traffic.json'))
}

export async function launchNoteDesktop({ profile, oneTimeToken, log, cpu, errors, server }) {
  // Keep this synthetic pairing readable across the isolated desktop restart.
  const fixtureKey = server ? randomBytes(32).toString('hex') : undefined
  fs.writeFileSync(path.join(profile, 'this-computer.json'), JSON.stringify({
    mode: server ? 'remote' : 'local', remoteBaseUrl: server?.origin, playbackVolume: 0, networkSeekPreview: true
  }))
  let instance
  async function launch() {
    instance = await launchAcceptance(profile, log, cpu ? ['--javdex-cpu'] : [], fixtureKey)
    const window = await instance.firstWindow()
    window.on('pageerror', error => errors.push(error.message))
    await window.waitForFunction(() => window.api?.desktop && window.api?.notes)
    return window
  }
  try {
    let window = await launch()
    if (server) {
      await window.waitForFunction(async () => (await window.api.desktop.getSession()).session.state === 'claimRequired')
      const claim = await window.evaluate(input => window.api.serverUpdate.control(input),
        { action: 'connect', remoteBaseUrl: server.origin, oneTimeToken })
      assert.ok(claim.paired && claim.connectionRestartRequired)
      await closeAcceptance(instance)
      instance = undefined
      window = await launch()
      await window.waitForFunction(async () => (await window.api.desktop.getSession()).session.state === 'available')
    }
    return { app: instance, page: window }
  } catch (error) {
    if (instance) await closeAcceptance(instance)
    throw error
  }
}
