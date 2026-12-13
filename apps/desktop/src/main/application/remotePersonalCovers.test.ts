import assert from 'node:assert/strict'
import { it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { CatalogBackend } from './catalogBackend'
import { createRemotePersonalCoverQueue } from './remotePersonalCovers'
import { isCoverPlaybackHandle } from '../player/personalCoverSource'

const handle = `http://127.0.0.1:30501/${'a'.repeat(64)}/%E4%B8%80.mp4`

it('accepts only local bridge handles for remote capture', () => {
  assert.ok(isCoverPlaybackHandle(handle))
  for (const invalid of [
    handle + '?x',
    handle + '#x',
    handle.replace('127.0.0.1', 'example.test'),
    'https://server/play/token',
    'http://127.0.0.1:80/status',
    'file:///media.mp4'
  ]) {
    assert.equal(isCoverPlaybackHandle(invalid), false)
  }
})

it('retains interrupted captures, releases grants, resumes on reconnect and never writes a cancelled frame', async () => {
  let reconnect!: () => void
  const calls: string[] = []
  let failRead!: () => void
  let released = 0
  let attempts = 0
  const target = {
    libraryId: 1,
    resourceId: 2,
    videoId: 3,
    locatorRevision: 'revision',
    generation: 1,
    revision: 4
  }
  const backend = {
    session: () => ({ state: 'available', generation: 1 }),
    onSessionChanged(fn: () => void) {
      reconnect = fn
      return () => {}
    },
    queries: {
      getResource: async () => ({ id: 2, video_id: 3, library_id: 1, kind: 'local', locatorRevision: 'revision' })
    },
    libraries: {
      coverTargets: async () => [target],
      fillCover: async (
        input: { source: { kind: string }; automatic: boolean },
        ctx: { expectedVersions: unknown }
      ) => {
        assert.deepEqual(ctx.expectedVersions, { V: { generation: 1, revision: 4 } })
        assert.ok(input.automatic)
        calls.push(input.source.kind)
        return input.source.kind === 'prepare' ? 'capture' : 'skipped'
      }
    },
    assets: {
      grantPlayback: async (_input: unknown, ctx: { onReadError: () => void; sessionBound: boolean }) => {
        assert.ok(ctx.sessionBound)
        failRead = ctx.onReadError
        return { playbackHandle: handle }
      }
    },
    releasePlayback(value: string) {
      assert.equal(value, handle)
      released++
    }
  } as unknown as CatalogBackend
  const queue = createRemotePersonalCoverQueue(backend, {
    busy: () => false,
    changed: () => {},
    async capture(value, signal) {
      assert.equal(value, handle)
      attempts++
      if (attempts === 1) failRead()
      if (attempts === 2) {
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        return Buffer.from('late result')
      }
      return null
    }
  })
  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return
      await delay(10)
    }
    assert.fail('Timed out waiting for capture')
  }
  try {
    await waitFor(() => released === 1)
    assert.deepEqual(calls, ['prepare'])
    reconnect()
    await waitFor(() => attempts === 2)
    await queue.command({ libraryId: 1, action: 'cancel' })
    await waitFor(() => released === 2)
    assert.deepEqual(calls, ['prepare', 'prepare'])
    reconnect()
    await waitFor(() => calls.includes('skip'))
    assert.equal(released, 3)
    assert.deepEqual(calls, ['prepare', 'prepare', 'prepare', 'skip'])
  } finally {
    await queue.stop()
  }
})
