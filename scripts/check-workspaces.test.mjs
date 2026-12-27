import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('./check-workspaces.mjs', import.meta.url))
const directories = ['apps/desktop', 'apps/web', 'apps/server', 'packages/contracts', 'packages/ui', 'packages/library', 'packages/http', 'website']

test('workspace check rejects stale versions, licenses and lock entries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-workspace-check-'))
  const write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value))
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' })
  try {
    const version = '0.8.0-beta.2'
    const license = 'GPL-3.0-or-later'
    const product = { version, license, scripts: { postinstall: 'node scripts/patch-sharp-electron.mjs && node scripts/patch-domutils.mjs' }, workspaces: ['apps/*', 'packages/*', 'website'] }
    const lock = { version, packages: { '': { version, license } } }
    write('package.json', product)
    for (const directory of directories) {
      fs.mkdirSync(path.join(root, directory, 'src'), { recursive: true })
      const manifest = { name: `@javdex/${path.basename(directory)}`, version, license, private: true }
      write(`${directory}/package.json`, manifest)
      lock.packages[directory] = { ...manifest }
    }
    const desktop = { ...lock.packages['apps/desktop'], dependencies: { '@javdex/contracts': version } }
    write('apps/desktop/package.json', desktop)
    lock.packages['apps/desktop'] = structuredClone(desktop)
    write('package-lock.json', lock)
    assert.equal(run().status, 0)

    write('package.json', { ...product, scripts: { postinstall: 'electron-rebuild' } })
    const nativeInstall = run()
    assert.notEqual(nativeInstall.status, 0)
    assert.match(nativeInstall.stderr, /Root install only prepares Sharp and Cheerio/)
    write('package.json', product)

    write('package.json', { ...product, license: 'GPL-3.0-only' })
    const wrongProductLicense = run()
    assert.notEqual(wrongProductLicense.status, 0)
    assert.match(wrongProductLicense.stderr, /Product license must be GPL-3\.0-or-later/)
    write('package.json', product)

    lock.packages[''].license = 'MIT'
    write('package-lock.json', lock)
    const staleRootLicense = run()
    assert.notEqual(staleRootLicense.status, 0)
    assert.match(staleRootLicense.stderr, /Lockfile root license must match/)
    lock.packages[''].license = license
    write('package-lock.json', lock)

    const website = { ...lock.packages.website }
    for (const [field, value, message] of [
      ['version', '0.8.0', /website: version must match/],
      ['license', 'MIT', /website: license must match/]
    ]) {
      write('website/package.json', { ...website, [field]: value })
      const result = run()
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, message)
      write('website/package.json', website)
    }
    for (const [field, value, message] of [
      ['version', '0.8.0', /website: lockfile version must match/],
      ['license', 'MIT', /website: lockfile license must match/]
    ]) {
      lock.packages.website[field] = value
      write('package-lock.json', lock)
      const result = run()
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, message)
      lock.packages.website[field] = website[field]
      write('package-lock.json', lock)
    }

    write('apps/desktop/package.json', { ...desktop, license: 'MIT' })
    const staleWorkspaceLicense = run()
    assert.notEqual(staleWorkspaceLicense.status, 0)
    assert.match(staleWorkspaceLicense.stderr, /apps\/desktop: license must match/)
    write('apps/desktop/package.json', desktop)

    lock.packages['apps/desktop'].license = 'MIT'
    write('package-lock.json', lock)
    const staleLockedLicense = run()
    assert.notEqual(staleLockedLicense.status, 0)
    assert.match(staleLockedLicense.stderr, /apps\/desktop: lockfile license must match/)
    lock.packages['apps/desktop'].license = license
    write('package-lock.json', lock)

    desktop.dependencies['@javdex/contracts'] = '0.8.0-beta.1'
    write('apps/desktop/package.json', desktop)
    const stalePin = run()
    assert.notEqual(stalePin.status, 0)
    assert.match(stalePin.stderr, /contracts must use the current product version/)

    desktop.dependencies['@javdex/contracts'] = version
    write('apps/desktop/package.json', desktop)
    lock.packages['apps/desktop'].dependencies['@javdex/contracts'] = '0.8.0-beta.1'
    write('package-lock.json', lock)
    const staleLock = run()
    assert.notEqual(staleLock.status, 0)
    assert.match(staleLock.stderr, /locked @javdex\/contracts must match/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
