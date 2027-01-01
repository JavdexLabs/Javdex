import assert from 'node:assert/strict'
import { it } from 'node:test'
import { playlistBrowseItemSchema } from './playlistSchemas'
import { MANAGE_OPERATION_INPUTS } from './manage/inputs'

const legacy = { id: 1, name: '我喜欢', description: null, preview_cover_path: 'covers/first.jpg', video_count: 1, contains_video: false }

it('retains cover origin and built-in identity across parsed playlist browse responses', () => {
  for (const system_kind of ['favorites', null]) {
    const input = { ...legacy, system_kind, cover_path: 'playlist_covers/custom.png' }
    assert.deepEqual(playlistBrowseItemSchema.parse(input), input)
  }
  assert.equal(playlistBrowseItemSchema.safeParse({ ...legacy, system_kind: 'unknown' }).success, false)
})

it('supports manual order on every playlist read and retires the shared watch-later switch', () => {
  for (const operation of ['playlists.get', 'playlists.getPage', 'playlists.metadata', 'playlists.videoPage'] as const) {
    assert.ok(MANAGE_OPERATION_INPUTS[operation].safeParse({ playlistId: 2, sortBy: 'manual' }).success)
  }
  assert.equal(MANAGE_OPERATION_INPUTS['playlists.update'].safeParse({ playlistId: 2, name: '旧清单', removeAfterPlay: true }).success, false)
  assert.equal(playlistBrowseItemSchema.safeParse({ ...legacy, system_kind: 'watch_later' }).success, false)
})

it('continues to accept older browse responses without the optional cover fields', () => {
  assert.deepEqual(playlistBrowseItemSchema.parse(legacy), legacy)
})
