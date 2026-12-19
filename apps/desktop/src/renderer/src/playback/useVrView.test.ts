import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialVrView } from '@shared/desktop/playback'
import { panVrView } from './useVrView'

test('360° pans wrap in both directions without changing the eye layout', () => {
  const start = { ...initialVrView('vr360'), yaw: 179 }
  assert.equal(panVrView(start, -100, 0, 1000, 500).yaw, -172)
  assert.deepEqual(panVrView({ ...start, yaw: -172 }, 100, 0, 1000, 500), start)
})

test('180° pans stay inside the source hemisphere including the tilted corners', () => {
  const start = initialVrView('vr180')
  const side = panVrView(start, 800, 0, 1000, 500)
  assert.ok(Math.abs(side.yaw + 45) < .001)
  const tilted = panVrView(side, 0, 200, 1000, 500)
  assert.ok(tilted.pitch > 0 && tilted.yaw > side.yaw)
  const top = panVrView(tilted, 0, 2000, 1000, 500)
  assert.ok(top.pitch < 64 && Math.abs(top.yaw) < 2)
  assert.equal(panVrView(start, 30, 40, 0, 0), start)
})
