import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import type { ScraperPluginKind, ScraperPluginPackage } from '@shared/scraperPluginTypes'
import {
  builtInDescriptor,
  createCompositeScraper,
  exportScraperPluginPackage,
  importScraperPluginPackage,
  installScraperPluginPackage,
  listBundledPluginDescriptors,
  listCompositePluginDescriptors,
  listMergedPluginDescriptors,
  listUserPluginDescriptors,
  loadUserActressScrapers,
  loadUserVideoScrapers,
  migrateUserPluginsAwayFromBuiltInNames,
  readScraperPluginPackage,
  readScraperPluginPackageForExport,
  updateScraperPluginConfig
} from './scraperPluginService'
import { normalizeVideoScrapeResult } from './scraperResultValidation'
import { getSettings, resetSettingsCacheForTests, updateSettings } from '../settings/settingsStore'

let tempRoot: string | null = null
let oldUserData: string | null = null
let oldBundledRoot: string | null = null

beforeEach(() => {
  oldUserData = process.env.JAVDEX_TEST_USER_DATA ?? null
  oldBundledRoot = process.env.JAVDEX_BUNDLED_PLUGINS_ROOT ?? null
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-scraper-plugins-'))
  process.env.JAVDEX_TEST_USER_DATA = tempRoot
  process.env.JAVDEX_BUNDLED_PLUGINS_ROOT = path.join(process.cwd(), 'apps/desktop/src/main/bundled-plugins')
  resetSettingsCacheForTests()
})

afterEach(() => {
  resetSettingsCacheForTests()
  if (oldUserData) {
    process.env.JAVDEX_TEST_USER_DATA = oldUserData
    oldUserData = null
  } else {
    delete process.env.JAVDEX_TEST_USER_DATA
  }
  if (oldBundledRoot) {
    process.env.JAVDEX_BUNDLED_PLUGINS_ROOT = oldBundledRoot
    oldBundledRoot = null
  } else {
    delete process.env.JAVDEX_BUNDLED_PLUGINS_ROOT
  }
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

/** Simulate a pre-ban install that reused a built-in plugin name. */
function writeLegacyBuiltInOverride(
  kind: ScraperPluginKind,
  name: string,
  code = kind === 'video'
    ? "module.exports = { async parseVideo(ctx) { return { code: ctx.code, title: 'Legacy Override' } } }"
    : "module.exports = { async parseActress(ctx) { return { mainName: ctx.mainName, nameEn: 'Legacy' } } }"
): void {
  const dir = path.join(tempRoot!, 'scraper_plugins', kind, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        kind,
        name,
        version: '1.0.0',
        description: 'Legacy override',
        supportedFields: [],
        entry: 'index.cjs'
      },
      null,
      2
    ),
    'utf-8'
  )
  fs.writeFileSync(path.join(dir, 'index.cjs'), code, 'utf-8')
}

function writePackage(pkg: ScraperPluginPackage): string {
  const name = pkg.name?.replace(/[^\w.-]+/g, '_') || 'plugin'
  const filePath = path.join(tempRoot!, `${name}.avscraper.json`)
  fs.writeFileSync(filePath, JSON.stringify(pkg), 'utf-8')
  return filePath
}

function pluginPackage(
  kind: ScraperPluginKind,
  name: string,
  code = kind === 'video'
    ? "module.exports = { async parseVideo(ctx) { return { code: ctx.code, title: 'Plugin Title' } } }"
    : "module.exports = { async parseActress(ctx) { return { mainName: ctx.mainName, nameEn: 'Alice Example' } } }"
): ScraperPluginPackage {
  return {
    schemaVersion: 1,
    kind,
    name,
    version: '1.0.0',
    description: 'Test plugin',
    code
  }
}

describe('scraperPluginService', () => {
  it('describes bundled video scraper fields from shipped manifests', () => {
    const javdb = builtInDescriptor('video', 'JavDB')
    assert.equal(javdb.exportable, true)
    assert.equal(javdb.supportedFields.includes('samples'), true)

    const javLibrary = builtInDescriptor('video', 'JavLibrary')
    assert.equal(javLibrary.supportedFields.includes('rating'), true)
    assert.equal(javLibrary.supportedFields.includes('source'), true)
  })

  it('describes bundled actress scraper fields from shipped manifests', () => {
    const xslist = builtInDescriptor('actress', 'Xslist')
    assert.equal(xslist.supportedFields.includes('gallery'), true)
    assert.equal(xslist.supportedFields.includes('profileSummary'), true)
    assert.equal(xslist.supportedFields.includes('heightCm'), true)
    assert.equal(xslist.supportedFields.includes('measurements'), true)
    assert.equal(xslist.supportedFields.includes('profile' as never), false)
    assert.equal(xslist.supportedFields.includes('bustCm' as never), false)
    const gfriends = builtInDescriptor('actress', 'Gfriends')
    assert.deepEqual(gfriends.supportedFields, ['avatar'])
    assert.deepEqual(gfriends.delay, { minMs: 0, maxMs: 0 })
    assert.equal(gfriends.debuggable, false)
    assert.equal(builtInDescriptor('actress', 'Xslist').debuggable, true)
  })

  it('exposes pre-login only for website scrapers with a usable homepage', () => {
    assert.equal(builtInDescriptor('video', 'JavDB').preLoginAvailable, true)
    assert.equal(builtInDescriptor('video', 'JavLibrary').preLoginAvailable, true)
    assert.equal(builtInDescriptor('video', 'MetaTube').preLoginAvailable, false)
    assert.equal(builtInDescriptor('actress', 'Xslist').preLoginAvailable, true)
    assert.equal(builtInDescriptor('actress', 'Gfriends').preLoginAvailable, false)
    assert.throws(
      () => updateScraperPluginConfig('video', 'MetaTube', { preLogin: true }),
      /网站主页/
    )
  })

  it('defaults only bundled JavDB to pre-login and remembers an explicit opt-out across restarts', () => {
    assert.equal(builtInDescriptor('video', 'JavDB').preLogin, true)
    assert.equal(builtInDescriptor('video', 'JavLibrary').preLogin, false)
    assert.equal(builtInDescriptor('actress', 'Xslist').preLogin, false)
    assert.equal(getSettings().scraperPluginPreLogin.video.JavDB, undefined)

    updateScraperPluginConfig('video', 'JavDB', { preLogin: false })
    updateScraperPluginConfig('video', 'JavDB', { delay: { minMs: 1000, maxMs: 2000 } })
    resetSettingsCacheForTests()
    assert.equal(builtInDescriptor('video', 'JavDB').preLogin, false)
    updateScraperPluginConfig('video', 'JavDB', { preLogin: true })
    resetSettingsCacheForTests()
    assert.equal(builtInDescriptor('video', 'JavDB').preLogin, true)
  })

  it('does not enable pre-login for a custom copy of JavDB with the same homepage', async () => {
    const copy = await installScraperPluginPackage({
      ...readScraperPluginPackage('video', 'JavDB'),
      name: 'JavDB-custom'
    })
    assert.equal(copy.preLoginAvailable, true)
    assert.equal(copy.preLogin, false)
  })

  it('drops unknown actress supported field ids from packages', async () => {
    await importScraperPluginPackage(
      writePackage({
        ...pluginPackage('actress', 'Filtered Actress'),
        supportedFields: ['avatar', 'profile', 'measurements'] as unknown as ScraperPluginPackage['supportedFields']
      })
    )
    const plugin = listUserPluginDescriptors('actress').find((item) => item.name === 'Filtered Actress')
    assert.deepEqual(plugin?.supportedFields.sort(), ['avatar', 'measurements'].sort())
  })

  it('lists bundled plugins shipped with the app', () => {
    assert.deepEqual(
      listBundledPluginDescriptors('video').map((item) => item.name).sort(),
      ['JavDB', 'JavLibrary', 'MetaTube']
    )
    assert.deepEqual(
      listBundledPluginDescriptors('actress').map((item) => item.name).sort(),
      ['Gfriends', 'Xslist']
    )
  })

  it('reads bundled plugin packages for export and AI debug', () => {
    const pkg = readScraperPluginPackage('video', 'JavDB')
    assert.equal(pkg.name, 'JavDB')
    assert.match(pkg.code, /parseVideo/)
    const exportPath = path.join(tempRoot!, 'bundled-export.avscraper.json')
    exportScraperPluginPackage('video', 'JavDB', exportPath)
    const exported = JSON.parse(fs.readFileSync(exportPath, 'utf-8')) as Record<string, unknown>
    assert.equal(exported.kind, 'video')
    assert.equal(exported.name, 'JavDB')
  })

  it('keeps MetaTube visible but unavailable until configured', () => {
    const metaTube = builtInDescriptor('video', 'MetaTube')
    assert.equal(metaTube.requiresConfiguration, true)
    assert.equal(metaTube.configured, false)
    assert.equal(metaTube.configurationLabel, '待配置')
    assert.equal(metaTube.exportable, false)
    assert.equal(metaTube.editable, false)
    assert.equal(metaTube.debuggable, false)
    assert.throws(
      () => readScraperPluginPackage('video', 'MetaTube'),
      /不可导出、读取代码或进行 AI 调试/
    )
  })

  it('rejects a user package that tries to declare a trusted service binding', async () => {
    await assert.rejects(
      importScraperPluginPackage(
        writePackage({
          ...pluginPackage('video', 'Forged Binding'),
          serviceBinding: 'metatube'
        } as ScraperPluginPackage)
      ),
      /不能声明受信服务绑定/
    )
  })

  it('does not assign a standalone delay to composite scrapers', () => {
    createCompositeScraper('video', {
      name: 'Mixed Fields',
      fieldPluginMap: { title: 'JavDB', maker: 'JavLibrary' }
    })
    const composite = listCompositePluginDescriptors('video').find((item) => item.name === 'Mixed Fields')
    assert.equal(composite?.delay, undefined)
  })

  it('imports and executes a custom video plugin through the BaseScraper adapter', async () => {
    await importScraperPluginPackage(writePackage(pluginPackage('video', 'Example Video')))
    const scrapers = loadUserVideoScrapers()
    assert.equal(scrapers.length, 1)
    const result = await scrapers[0]!.parseTask('ABC-123')
    assert.deepEqual(result, { code: 'ABC-123', title: 'Plugin Title' })
  })

  it('normalizes video ratings to valid 5-point records only', () => {
    assert.deepEqual(
      normalizeVideoScrapeResult({ code: 'ABC-123', ratingAverage: 4.46, ratingCount: 12 }, 'ABC-123'),
      { code: 'ABC-123', ratingAverage: 4.5, ratingCount: 12 }
    )
    assert.deepEqual(
      normalizeVideoScrapeResult({ code: 'ABC-123', ratingAverage: 0, ratingCount: 12 }, 'ABC-123'),
      { code: 'ABC-123' }
    )
    assert.deepEqual(
      normalizeVideoScrapeResult({ code: 'ABC-123', ratingAverage: 9.2, ratingCount: 12 }, 'ABC-123'),
      { code: 'ABC-123' }
    )
  })

  it('reads an installed custom plugin package for AI debugging', async () => {
    const pkg = pluginPackage('video', 'Debug Video')
    await importScraperPluginPackage(writePackage(pkg))
    const loaded = readScraperPluginPackage('video', 'Debug Video')
    assert.equal(loaded.name, 'Debug Video')
    assert.equal(loaded.kind, 'video')
  })

  it('imports and executes a custom actress plugin through the BaseActressScraper adapter', async () => {
    await importScraperPluginPackage(writePackage(pluginPackage('actress', 'Example Actress')))
    const scrapers = loadUserActressScrapers()
    assert.equal(scrapers.length, 1)
    const result = await scrapers[0]!.parseTask('Alice', [])
    assert.deepEqual(result, { mainName: 'Alice', nameEn: 'Alice Example' })
  })

  it('rejects custom plugins that reuse a built-in name', async () => {
    await assert.rejects(
      importScraperPluginPackage(writePackage(pluginPackage('video', 'JavDB'))),
      /不能与内置插件同名/
    )
    assert.equal(
      loadUserVideoScrapers().some((item) => item.scraperName === 'JavDB'),
      false
    )
    await assert.rejects(
      importScraperPluginPackage(writePackage(pluginPackage('video', 'JAV8'))),
      /不能与内置插件同名/
    )
  })

  it('renames legacy user plugins that override built-in names to -custom', () => {
    writeLegacyBuiltInOverride('video', 'JavDB')
    writeLegacyBuiltInOverride('actress', 'Xslist')
    updateSettings({
      defaultScraper: 'JavDB',
      defaultActressScraper: 'Xslist',
      scraperPluginDelays: {
        video: { JavDB: { minMs: 1000, maxMs: 2000 } },
        actress: { Xslist: { minMs: 500, maxMs: 800 } }
      },
      scraperPluginPreLogin: {
        video: { JavDB: true },
        actress: { Xslist: true }
      },
      compositeScrapers: {
        video: [
          {
            kind: 'video',
            name: 'Combo',
            fieldPluginMap: { title: 'JavDB', cover: 'JAV8' }
          }
        ],
        actress: [
          {
            kind: 'actress',
            name: 'Actress Combo',
            fieldPluginMap: { avatar: 'Xslist' }
          }
        ]
      }
    })

    migrateUserPluginsAwayFromBuiltInNames()

    const userVideo = listUserPluginDescriptors('video')
    assert.equal(userVideo.some((item) => item.name === 'JavDB'), false)
    assert.equal(userVideo.some((item) => item.name === 'JavDB-custom'), true)
    assert.equal(
      loadUserVideoScrapers().some((item) => item.scraperName === 'JavDB-custom'),
      true
    )

    const userActress = listUserPluginDescriptors('actress')
    assert.equal(userActress.some((item) => item.name === 'Xslist'), false)
    assert.equal(userActress.some((item) => item.name === 'Xslist-custom'), true)

    const settings = getSettings()
    assert.equal(settings.defaultScraper, 'JavDB-custom')
    assert.equal(settings.defaultActressScraper, 'Xslist-custom')
    assert.deepEqual(settings.scraperPluginDelays.video['JavDB-custom'], {
      minMs: 1000,
      maxMs: 2000
    })
    assert.equal(settings.scraperPluginDelays.video.JavDB, undefined)
    assert.equal(settings.scraperPluginPreLogin.video['JavDB-custom'], true)
    assert.equal(settings.scraperPluginPreLogin.video.JavDB, undefined)
    assert.equal(settings.scraperPluginPreLogin.actress['Xslist-custom'], true)
    assert.equal(settings.compositeScrapers.video[0]?.fieldPluginMap.title, 'JavDB-custom')
    assert.equal(settings.compositeScrapers.video[0]?.fieldPluginMap.cover, 'JavDB')
    assert.equal(settings.compositeScrapers.actress[0]?.fieldPluginMap.avatar, 'Xslist-custom')

    const merged = listMergedPluginDescriptors('video').filter((item) => item.name === 'JavDB')
    assert.equal(merged.length, 1)
    assert.equal(merged[0]?.source, 'builtin')
  })

  it('preserves settings for a legacy user plugin named after retired JAV8', () => {
    writeLegacyBuiltInOverride('video', 'JAV8')
    updateSettings({
      defaultScraper: 'JAV8',
      scraperPluginDelays: {
        video: { JAV8: { minMs: 1200, maxMs: 2400 } },
        actress: {}
      },
      compositeScrapers: {
        video: [
          {
            kind: 'video',
            name: 'Legacy JAV8 Combo',
            fieldPluginMap: { title: 'JAV8' }
          }
        ],
        actress: []
      }
    })

    migrateUserPluginsAwayFromBuiltInNames()

    const settings = getSettings()
    assert.equal(settings.defaultScraper, 'JAV8-custom')
    assert.deepEqual(settings.scraperPluginDelays.video['JAV8-custom'], {
      minMs: 1200,
      maxMs: 2400
    })
    assert.equal(
      settings.compositeScrapers.video[0]?.fieldPluginMap.title,
      'JAV8-custom'
    )
  })

  it('uses -custom-2 when -custom is already taken', () => {
    writeLegacyBuiltInOverride('video', 'JavDB')
    writeLegacyBuiltInOverride('video', 'JavDB-custom')

    migrateUserPluginsAwayFromBuiltInNames()

    const names = listUserPluginDescriptors('video').map((item) => item.name).sort()
    assert.deepEqual(names, ['JavDB-custom', 'JavDB-custom-2'])
  })

  it('keeps bundled plugins visible after rejecting a same-name custom install', async () => {
    const before = listMergedPluginDescriptors('video').filter((item) => item.name === 'JavDB')
    assert.equal(before.some((item) => item.source === 'builtin'), true)

    await assert.rejects(
      importScraperPluginPackage(writePackage(pluginPackage('video', 'JavDB'))),
      /不能与内置插件同名/
    )

    const after = listMergedPluginDescriptors('video').filter((item) => item.name === 'JavDB')
    assert.equal(after.length, 1)
    assert.equal(after[0]?.source, 'builtin')
  })

  it('rejects duplicate custom plugin names', async () => {
    await importScraperPluginPackage(writePackage(pluginPackage('video', 'Example Video')))

    await assert.rejects(
      importScraperPluginPackage(writePackage(pluginPackage('video', 'Example Video'))),
      /同名自定义插件/
    )
  })

  it('atomically replaces a user plugin without leaving staging or backup directories', async () => {
    const original = pluginPackage('video', 'Atomic Video')
    await installScraperPluginPackage(original)
    const updated = pluginPackage(
      'video',
      'Atomic Video',
      "module.exports = { async parseVideo(ctx) { return { code: ctx.code, title: 'Updated' } } }"
    )

    await installScraperPluginPackage(updated, { overwriteUser: true })

    assert.match(readScraperPluginPackage('video', 'Atomic Video').code, /Updated/)
    const parent = path.join(tempRoot!, 'scraper_plugins', 'video')
    assert.equal(
      fs.readdirSync(parent).some((name) => name.includes('.install-') || name.includes('.backup-')),
      false
    )
  })

  it('rejects plugin names that collide after filename sanitization', async () => {
    await importScraperPluginPackage(writePackage(pluginPackage('video', 'Example/Video')))

    await assert.rejects(
      importScraperPluginPackage(writePackage(pluginPackage('video', 'Example:Video'))),
      /安装目录相同/
    )
  })

  it('rejects packages without kind', async () => {
    const { kind: _kind, ...withoutKind } = pluginPackage('video', 'No Kind Field')
    await assert.rejects(importScraperPluginPackage(writePackage(withoutKind as ScraperPluginPackage)), /kind/)
  })

  it('exports packages with kind', async () => {
    await importScraperPluginPackage(writePackage(pluginPackage('video', 'Export Me')))
    const exportPath = path.join(tempRoot!, 'export.avscraper.json')
    exportScraperPluginPackage('video', 'Export Me', exportPath)
    const exported = JSON.parse(fs.readFileSync(exportPath, 'utf-8')) as Record<string, unknown>
    assert.equal(exported.kind, 'video')
    assert.equal(exported.name, 'Export Me')
    assert.equal(typeof exported.code, 'string')
    assert.deepEqual(readScraperPluginPackageForExport('video', 'Export Me'), exported)
  })
})
