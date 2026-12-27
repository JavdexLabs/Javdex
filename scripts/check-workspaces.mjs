import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { isBuiltin } from 'node:module'
import { importsOf, sourceFiles } from './lib/import-boundary-check.mjs'

const root = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const patterns = Array.isArray(root.workspaces) ? root.workspaces : root.workspaces?.packages
assert.ok(Array.isArray(patterns) && patterns.length > 0, 'Root must declare its workspaces')
const workspaces = [...new Set(patterns.flatMap(pattern => {
  assert.ok(typeof pattern === 'string' && /^(?:[\w.-]+\/)*[\w.-]+(?:\/\*)?$/.test(pattern), `Unsupported workspace pattern: ${pattern}`)
  if (!pattern.endsWith('/*')) return [pattern]
  const directory = pattern.slice(0, -2)
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(`${directory}/${entry.name}/package.json`))
    .map(entry => `${directory}/${entry.name}`)
}))].sort()
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'))
assert.equal(lock.version, root.version, 'Lockfile version must match the product version')
assert.equal(lock.packages[''].version, root.version, 'Lockfile root version must match the product version')
assert.equal(root.license, 'GPL-3.0-or-later', 'Product license must be GPL-3.0-or-later')
assert.equal(lock.packages[''].license, root.license, 'Lockfile root license must match the product license')
const internalNames = new Set(workspaces.map(directory => JSON.parse(fs.readFileSync(`${directory}/package.json`, 'utf8')).name))
for (const directory of workspaces) {
  const manifest = JSON.parse(fs.readFileSync(`${directory}/package.json`, 'utf8'))
  assert.equal(manifest.version, root.version, `${directory}: version must match the product version`)
  assert.equal(manifest.private, true, `${directory}: internal workspace must be private`)
  assert.equal(manifest.license, root.license, `${directory}: license must match the product license`)
  assert.equal(lock.packages[directory]?.version, root.version, `${directory}: lockfile version must match`)
  assert.equal(lock.packages[directory]?.license, manifest.license, `${directory}: lockfile license must match`)
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, version] of Object.entries(manifest[section] ?? {})) {
      if (!internalNames.has(name)) continue
      assert.equal(version, root.version, `${directory}: ${name} must use the current product version`)
      assert.equal(lock.packages[directory]?.[section]?.[name], version, `${directory}: locked ${name} must match its manifest`)
    }
  }
}
assert.equal(root.scripts.postinstall, 'node scripts/patch-sharp-electron.mjs && node scripts/patch-domutils.mjs', 'Root install only prepares Sharp and Cheerio; no Electron native rebuild')
const violations = []
for (const directory of ['apps/web/src', 'packages/contracts/src', 'packages/ui/src']) {
  for (const file of sourceFiles(directory)) {
    if (/\.test\.[cm]?[jt]sx?$/.test(file)) continue
    for (const specifier of importsOf(file)) {
      const resolved = specifier.startsWith('.') ? path.resolve(path.dirname(file), specifier).replaceAll('\\', '/') : specifier
      const forbidden = /(?:^|\/)apps\/desktop\//.test(resolved)
        || /(?:^|\/)packages\/(?:library|http)\//.test(resolved)
        || isBuiltin(specifier)
        || /^(?:@library|@renderer)\//.test(specifier)
        || /^(?:electron(?:\/|$)|node:|better-sqlite3(?:\/|$)|sharp(?:\/|$)|playwright(?:-core)?(?:\/|$)|@javdex\/(?:desktop|server|library|http)(?:\/|$))/.test(specifier)
      if (forbidden) violations.push(`${file}: browser/shared code imports ${specifier}`)
    }
  }
}
assert.equal(violations.length, 0, violations.join('\n'))
console.log('Workspace versions, licenses and browser/shared dependency boundaries passed.')
console.log('library currently owns catalog db, image store, public-image HTTP, scan helpers/orchestration/scheduler, scan-audit read, classification query/maintenance/images, actress query/conflict/gallery/maintenance, tag queries, playlist and media-library maintenance, video maintenance/lifecycle, asset migration, NFO, maintenance gate, path cleanup, scrape confirm/candidate apply, playlist applyImport, named target lists, agent metadata findReady/apply/discard, play grants, manage-image reads, and catalog backup/restore; Electron NFO cover export and desktop collection/deliver remain in desktop. packages/http owns LAN browser HTTP, play Range streams, and manage upload/asset and chunked backup transfer; apps/server hosts the independent Node process. This check does not claim a finished management API or remote desktop backend.')
