import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('./check-installed-overrides.mjs', import.meta.url))
test('installed security gate catches shrinkwrap reinstatement and actual dependency downgrades', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-installed-overrides-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), JSON.stringify(value))
  }
  const agent = 'node_modules/@earendil-works/pi-coding-agent'
  const undici = `${agent}/node_modules/undici/package.json`
  const brace = `${agent}/node_modules/brace-expansion/package.json`
  write('package.json', {
    dependencies: { tar: '8.1.10', semver: '7.8.6' },
    overrides: {
      '@earendil-works/pi-coding-agent': {
        undici: '8.12.2', minimatch: { 'brace-expansion': '5.0.12' }, '@google/genai': { protobufjs: '7.6.6' }
      },
      '@electron/rebuild': { 'node-gyp': '13.2.0' }, 'css-what': '8.1.0', domutils: '4.1.2', parse5: '8.1.1'
    }
  })
  for (const name of ['@earendil-works/pi-ai', '@google/genai', '@electron/rebuild', 'app-builder-lib', 'cheerio', 'cheerio-select', 'css-select']) {
    write(`node_modules/${name}/package.json`, { name })
  }
  const versions = { tar: '8.1.10', semver: '7.8.6', protobufjs: '7.6.6', 'node-gyp': '13.2.0', 'css-what': '8.1.0',
    domutils: '4.1.2', parse5: '8.1.1' }
  for (const [name, version] of Object.entries(versions)) write(`node_modules/${name}/package.json`, { name, version })
  write(`${agent}/package.json`, { name: '@earendil-works/pi-coding-agent', exports: { './sdk': './dist/index.js' } })
  write(`${agent}/dist/index.js`, {})
  for (const [name, version] of [['minimatch', '10.2.5'], ['undici', '8.12.2'], ['brace-expansion', '5.0.12']]) {
    write(`${agent}/node_modules/${name}/package.json`, { name, version, exports: { '.': './index.js' } })
    write(`${agent}/node_modules/${name}/index.js`, {})
  }
  const lock = { packages: { [agent]: {} } }
  write('package-lock.json', lock)
  const run = () => spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
  assert.equal(run().status, 0)
  for (const [owner, name] of [['@google/genai', 'protobufjs'], ['node-gyp', 'tar'], ['app-builder-lib', 'tar'],
    ['css-select', 'css-what'], ['cheerio-select', 'domutils'], ['cheerio', 'parse5']]) {
    const file = `node_modules/${owner}/node_modules/${name}/package.json`
    write(file, { name, version: '0.0.0' })
    assert.match(run().stderr, /differs from the security override/)
    fs.rmSync(path.join(root, file))
  }
  for (const [file, oldVersion, newVersion] of [[undici, '8.9.0', '8.12.2'], [brace, '5.0.9', '5.0.12']]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
    write(file, { ...manifest, version: oldVersion })
    const result = run()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /differs from the security override/)
    write(file, { ...manifest, version: newVersion })
  }
  lock.packages[agent].hasShrinkwrap = true
  write('package-lock.json', lock)
  assert.match(run().stderr, /Pi shrinkwrap must not override/)
  delete lock.packages[agent].hasShrinkwrap
  write('package-lock.json', lock)
  fs.rmSync(path.join(root, undici))
  assert.notEqual(run().status, 0)
})

test('electron-builder can create and unpack file archives with its installed tar', async t => {
  const require = createRequire(import.meta.url)
  const tar = createRequire(require.resolve('app-builder-lib'))('tar')
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-builder-tar-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  fs.mkdirSync(path.join(cwd, 'package'))
  fs.writeFileSync(path.join(cwd, 'package', 'example'), 'example')
  const file = path.join(cwd, 'package.tar.gz')
  await tar.create({ cwd, file, gzip: true }, ['package'])
  await tar.extract({ file, cwd, strip: 1 })
  assert.equal(fs.readFileSync(path.join(cwd, 'example'), 'utf8'), 'example')
})

test('Cheerio can parse, select and read markup with the installed DOM dependencies', async () => {
  const require = createRequire(import.meta.url)
  for (const { load } of [require('cheerio'), await import('cheerio')]) {
    const html = load('<main><a>one</a><a href="/movie"><span>two &amp; three</span></a></main>')
    assert.equal(html('main').find('a[href] > span').text(), 'two & three')
    assert.equal(html('a').filter(':last').attr('href'), '/movie')
    assert.equal(html('a:contains("one") + a').length, 1)
  }
})
