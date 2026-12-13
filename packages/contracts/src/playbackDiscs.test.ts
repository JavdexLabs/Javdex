import { it } from 'node:test'
import assert from 'node:assert/strict'
import { adjacentDisc } from './playbackDiscs'

it('distinguishes a missing first disc from the beginning and end of a version', () => {
  const discs = [2, 3].map(partNumber => ({ id: partNumber, partNumber, durationSeconds: 60, playable: true }))
  assert.equal(adjacentDisc(discs, 2, -1), '缺少 CD1，已停止连播')
  assert.equal(adjacentDisc(discs, 3, -1), discs[0])
  assert.equal(adjacentDisc(discs, 3, 1), null)
  assert.equal(adjacentDisc([{ ...discs[0], partNumber: 1 }], 2, -1), null)
})
