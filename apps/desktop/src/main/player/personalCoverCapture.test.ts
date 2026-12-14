import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { capturePersonalCover } from './personalCoverCapture'
import { streamAccess } from './streamAccess'

test('local and remote file covers wait for playback and remain cancellable', async () => {
  streamAccess.playback(true)
  try {
    for (const file of [path.resolve('movie.mp4'), 'http://127.0.0.1:12345/' + 'a'.repeat(64) + '/movie.mp4']) {
      const controller = new AbortController()
      const pending = capturePersonalCover(file, controller.signal, 'file')
      controller.abort()
      await assert.rejects(pending, { name: 'AbortError' })
    }
  } finally { streamAccess.playback(false) }
})
