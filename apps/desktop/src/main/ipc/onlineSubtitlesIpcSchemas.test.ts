import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { IPC } from '@shared/ipc-channels'
import { appIpcSchemas } from './ipcCommandSchemas'

test('online subtitle IPC accepts scoped choices only, never renderer-supplied destinations or overwrite', () => {
  const scope = randomUUID(), file = randomUUID()
  const target = { libraryId: 1, videoId: 2, resourceId: 3 }
  const open = appIpcSchemas[IPC.SUBTITLE_ONLINE_OPEN]
  assert.ok(open.safeParse([target]).success)
  assert.ok(!open.safeParse([{ ...target, locator: '/unrelated.mp4' }]).success)
  const search = appIpcSchemas[IPC.SUBTITLE_ONLINE_SEARCH]
  assert.deepEqual(search.parse([scope, 'xunlei', ' ABC-123 ']), [scope, 'xunlei', 'ABC-123'])
  assert.ok(!search.safeParse([scope, 'subtitlecat', ' ']).success)
  assert.ok(!search.safeParse([scope, 'subtitlecat', 'a'.repeat(161)]).success)
  assert.ok(!search.safeParse([scope, 'unknown', 'ABC-123']).success)
  const save = appIpcSchemas[IPC.SUBTITLE_ONLINE_SAVE]
  for (const action of ['download', 'keep-both', 'save-as', 'verify']) {
    assert.ok(save.safeParse([scope, file, action]).success)
    assert.ok(!save.safeParse([scope, file, action, '/other.srt']).success)
    assert.ok(!save.safeParse([scope, 'https://example.invalid/file.srt', action]).success)
  }
  assert.ok(!save.safeParse([scope, file, 'overwrite']).success)
  assert.ok(!appIpcSchemas[IPC.SUBTITLE_ONLINE_USE].safeParse([scope, file]).success)
})
