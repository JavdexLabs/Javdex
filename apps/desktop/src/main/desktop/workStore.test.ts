import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createThisComputerSettingsStore,
  thisComputerSettingsPath
} from './thisComputerSettingsStore'
import { loadOrCreateLocalCatalogIdentity, localCatalogIdentityPath } from './localCatalogIdentity'
import { openDesktopWorkStore } from './workStore'

let tempRoot: string | null = null

function tempDir(): string {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-s02d-desktop-'))
  return tempRoot
}

afterEach(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
  tempRoot = null
})

describe('this-computer settings store', () => {
  it('defaults to built-in playback and retains that preference across independent settings updates', async () => {
    const file = thisComputerSettingsPath(tempDir())
    const store = createThisComputerSettingsStore(file)
    const defaults = await store.read()
    assert.equal(defaults.mode, 'local')
    assert.equal(defaults.playerPath, null)
    assert.equal(defaults.playerPreference, 'builtin')
    assert.equal(defaults.resumePlayback, true)
    assert.equal(defaults.networkSeekPreview, true)
    assert.equal(defaults.playbackVolume, 50)
    assert.deepEqual(defaults.onlineSubtitleSources, { xunlei: true, subtitlecat: true })
    assert.equal(fs.existsSync(file), false, 'reading defaults does not create settings')
    const withPlayer = await store.write({ playerPath: ' /usr/bin/mpv ' })
    assert.equal(withPlayer.playerPath, '/usr/bin/mpv')
    assert.equal(withPlayer.playerPreference, 'builtin', 'configuring an external program does not change playback mode')
    await store.write({ onlineSubtitleSources: { xunlei: true, subtitlecat: false } })
    const remote = await store.write({
      mode: 'remote',
      remoteBaseUrl: ' https://library.example:8443 '
    })
    assert.deepEqual(remote.onlineSubtitleSources, { xunlei: true, subtitlecat: false })
    assert.equal(remote.mode, 'remote')
    assert.equal(remote.remoteBaseUrl, 'https://library.example:8443')
    const local = await store.write({ mode: 'local' })
    assert.equal(local.mode, 'local')
    assert.equal(local.remoteBaseUrl, 'https://library.example:8443')
    assert.equal((await store.write({ remoteBaseUrl: null })).remoteBaseUrl, null)
    const reloaded = await createThisComputerSettingsStore(file).read()
    assert.equal(reloaded.playerPreference, 'builtin')
    assert.equal(reloaded.playerPath, '/usr/bin/mpv')
    assert.equal(reloaded.resumePlayback, true)
  })
  it('preserves external playback, disabled resume and disabled network previews across independent updates', async () => {
    const file = thisComputerSettingsPath(tempDir())
    const store = createThisComputerSettingsStore(file)
    await store.write({ playerPreference: 'external', playerPath: '/usr/bin/mpv', resumePlayback: false, networkSeekPreview: false })
    await store.write({ theme: 'dark' })
    const reloaded = await createThisComputerSettingsStore(file).read()
    assert.equal(reloaded.playerPreference, 'external')
    assert.equal(reloaded.playerPath, '/usr/bin/mpv')
    assert.equal(reloaded.resumePlayback, false)
    assert.equal(reloaded.networkSeekPreview, false)
  })
  it('enables built-in playback, resume and network previews when saved settings omit those fields', async () => {
    const file = thisComputerSettingsPath(tempDir())
    fs.writeFileSync(file, JSON.stringify({ mode: 'remote', playerPath: '/usr/bin/mpv' }))
    const store = createThisComputerSettingsStore(file)
    const settings = await store.read()
    assert.equal(settings.playerPreference, 'builtin')
    assert.equal(settings.resumePlayback, true)
    assert.equal(settings.networkSeekPreview, true)
    await store.write({ theme: 'dark' })
    const reloaded = await createThisComputerSettingsStore(file).read()
    assert.equal(reloaded.playerPreference, 'builtin')
    assert.equal(reloaded.playerPath, '/usr/bin/mpv')
    assert.equal(reloaded.resumePlayback, true)
    assert.equal(reloaded.networkSeekPreview, true)
  })
})

describe('local catalog identity', () => {
  it('is stable per user-data directory and is not a filesystem path', () => {
    const root = tempDir()
    const file = localCatalogIdentityPath(root)
    const first = loadOrCreateLocalCatalogIdentity(file)
    const second = loadOrCreateLocalCatalogIdentity(file)
    assert.equal(first.mode, 'local')
    assert.equal(first.catalogId, second.catalogId)
    assert.equal(first.catalogId.includes(path.sep), false)
    assert.notEqual(first.catalogId, root)
  })
})

describe('desktop workStore', () => {
  it('stores tasks and keeps copy-prep from becoming ready until marked', async () => {
    const store = openDesktopWorkStore(path.join(tempDir(), 'work.db'))
    try {
      assert.equal(store.prepStatus(), 'idle')
      store.beginCopy()
      assert.equal(store.prepStatus(), 'copying')
      await store.putTask({
        owner: 'desktop',
        taskId: 'task-1',
        catalogId: 'catalog-1',
        kind: 'scan',
        state: 'running',
        taskRevision: 1,
        progressSeq: 0
      })
      assert.equal((await store.getTask('task-1'))?.state, 'running')
      store.putVerification('op-1', 'catalog-1')
      assert.deepEqual(await store.listOpenVerifications(), [
        { operationId: 'op-1', catalogId: 'catalog-1' }
      ])
      store.markReady()
      store.beginCopy()
      assert.equal(store.prepStatus(), 'ready')
    } finally {
      store.close()
    }
  })

  it('reopens copying state after a crash before the ready marker', () => {
    const file = path.join(tempDir(), 'work.db')
    const first = openDesktopWorkStore(file)
    first.beginCopy()
    first.close()
    const second = openDesktopWorkStore(file)
    try {
      assert.equal(second.prepStatus(), 'copying')
    } finally {
      second.close()
    }
  })
})

it('defaults note motion and network hover on while keeping an upgraded network opt-out and device choices', async () => {
  const file = thisComputerSettingsPath(tempDir())
  fs.writeFileSync(file, JSON.stringify({ networkSeekPreview: false }))
  const store = createThisComputerSettingsStore(file)
  const initial = await store.read()
  assert.deepEqual([initial.networkSeekPreview, initial.noteMotion, initial.noteNetworkHover], [false, true, true])
  await store.write({ noteNetworkHover: false, noteMotion: false })
  await store.write({ mode: 'remote' })
  const saved = await createThisComputerSettingsStore(file).read()
  assert.deepEqual([saved.networkSeekPreview, saved.noteMotion, saved.noteNetworkHover], [false, false, false])
})
