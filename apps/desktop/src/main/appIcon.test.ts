import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import sharp from 'sharp'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const code = transpileModule(readFileSync(new URL('./appIcon.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022, esModuleInterop: true }
}).outputText

function iconFixture(platform: NodeJS.Platform, isPackaged: boolean, unreadable?: string) {
  const dock: string[] = []
  const loaded: string[] = []
  const app = { isPackaged, getAppPath: () => root, dock: { setIcon: (icon: { name: string }) => dock.push(icon.name) } }
  const nativeImage = {
    createFromPath(file: string) {
      const name = path.basename(file)
      loaded.push(name)
      return {
        name, isEmpty: () => name === unreadable, template: false,
        setTemplateImage(enabled: boolean) { this.template = enabled },
        resize(size: { width: number; height: number }) { return { ...this, size } }
      }
    }
  }
  const modules: Record<string, unknown> = { electron: { app, nativeImage }, 'node:fs': { existsSync }, 'node:path': path }
  type Image = ReturnType<typeof nativeImage.createFromPath> & { size?: { width: number; height: number } }
  const icons = {} as {
    applyDevelopmentDockIcon(): void
    resolveWindowIcon(): Image | undefined
    resolveTrayIcon(): Image | undefined
  }
  runInNewContext(code, {
    exports: icons, __dirname: path.join(root, 'out/main'),
    process: { platform, resourcesPath: path.join(root, 'resources'), cwd: () => root },
    require: (id: string) => modules[id]
  })
  return { icons, dock, loaded }
}

function iconUsage(platform: NodeJS.Platform, isPackaged: boolean, unreadable?: string) {
  const { icons, dock, loaded } = iconFixture(platform, isPackaged, unreadable)
  icons.applyDevelopmentDockIcon()
  return { dock, loaded, windowIcon: icons.resolveWindowIcon()?.name }
}

test('packaged macOS leaves the app bundle icon in charge of the Dock', () => {
  assert.deepEqual(iconUsage('darwin', true), { dock: [], loaded: [], windowIcon: undefined })
})

test('development macOS uses a framed Dock icon and falls back to the brand mark', () => {
  assert.deepEqual(iconUsage('darwin', false).dock, ['icon-mac-dev.png'])
  assert.deepEqual(iconUsage('darwin', false, 'icon-mac-dev.png').dock, ['icon.png'])
})

test('Windows and Linux keep their existing window icons without touching the Dock', () => {
  for (const packaged of [false, true]) {
    for (const [platform, name] of [['win32', 'icon.ico'], ['linux', 'icon.png']] as const) {
      assert.deepEqual(iconUsage(platform, packaged), { dock: [], loaded: [name], windowIcon: name })
    }
  }
  assert.equal(iconUsage('win32', true, 'icon.ico').windowIcon, 'icon.png')
})

test('only the macOS menu bar uses a monochrome template, independent of the Dock', () => {
  for (const packaged of [false, true]) {
    const { icons, dock } = iconFixture('darwin', packaged)
    const tray = icons.resolveTrayIcon()
    assert.equal(tray?.name, 'trayTemplate.png')
    assert.equal(tray.template, true)
    assert.deepEqual(dock, [])
    assert.equal(iconFixture('win32', packaged).icons.resolveTrayIcon()?.name, 'icon.ico')
    const linux = iconFixture('linux', packaged).icons.resolveTrayIcon()
    assert.deepEqual([linux?.name, linux?.size?.width, linux?.size?.height], ['icon.png', 24, 24])
  }
  assert.equal(iconFixture('darwin', true, 'trayTemplate.png').icons.resolveTrayIcon(), undefined)
})

test('menu bar icons preserve the app facets and cut out the white play mark at both scales', async () => {
  const tones = new Map([['95cbebff', 255], ['5ba7d9ff', 192], ['1880beff', 128], ['ffffffff', 0]])
  const source = readFileSync(path.join(root, 'resources', 'icon.svg'), 'utf8')
  for (const scale of [1, 2]) {
    const image = sharp(path.join(root, 'resources', scale === 1 ? 'trayTemplate.png' : 'trayTemplate@2x.png'))
    const { width, height, density } = await image.metadata()
    assert.deepEqual([width, height, density], [16 * scale, 18 * scale, 72 * scale])
    const alpha = await image.extractChannel('alpha').raw().toBuffer()
    const framed = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="87 8 896 1008">${source}</svg>`
    const logo = await sharp(Buffer.from(framed)).ensureAlpha().raw().toBuffer()
    const seen = new Set<string>()
    for (let i = 0; i < alpha.length; i++) {
      if (logo[i * 4 + 3] === 0) assert.equal(alpha[i], 0)
      const color = logo.toString('hex', i * 4, i * 4 + 4)
      if (!tones.has(color)) continue // Edges blend neighboring facets.
      assert.equal(alpha[i], tones.get(color), `${scale}x pixel ${i} (${color})`)
      seen.add(color)
    }
    assert.equal(seen.size, tones.size)
  }
})
