import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLASSIC_THEMES, type DesktopPalette } from '@shared/desktop/appearance'
import { windowChrome } from './windowChrome'

const palettes: DesktopPalette[] = [...CLASSIC_THEMES, 'glass-day', 'glass-night']

const kinds = ['main', 'unlock', 'helper'] as const

test('each window retains macOS controls in the same position across palettes', () => {
  const positions = { main: { x: 26, y: 22 }, unlock: { x: 16, y: 12 }, helper: { x: 16, y: 16 } }
  for (const palette of palettes) {
    for (const kind of kinds) {
      const options = windowChrome(palette, kind, 'darwin')
      assert.equal(options.titleBarStyle, 'hidden')
      assert.equal(options.titleBarOverlay, true)
      assert.deepEqual(options.trafficLightPosition, positions[kind])
    }
  }
})

for (const platform of ['win32', 'linux'] as const) {
  test(`${platform} keeps the native controls visible with contrasting glyphs on both tones`, () => {
    for (const kind of kinds) {
      const day = windowChrome('glass-day', kind, platform)
      const night = windowChrome('glass-night', kind, platform)
      assert.equal(day.titleBarStyle, 'hidden')
      assert.equal(day.trafficLightPosition, undefined)
      const a = day.titleBarOverlay
      const b = night.titleBarOverlay
      assert.ok(a && b && typeof a === 'object' && typeof b === 'object')
      assert.equal(a.height, kind === 'unlock' ? 38 : 46)
      assert.equal(a.height, b.height)
      assert.equal(a.color, '#00000000')
      assert.notEqual(a.symbolColor, b.symbolColor)
      assert.notEqual(day.backgroundColor, night.backgroundColor)
      assert.deepEqual(a, windowChrome('light', kind, platform).titleBarOverlay)
      assert.deepEqual(b, windowChrome('graphite', kind, platform).titleBarOverlay)
    }
  })
}
