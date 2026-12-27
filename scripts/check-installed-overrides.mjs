import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const product = read(path.join(root, 'package.json'))
const lock = read(path.join(root, 'package-lock.json'))
const name = '@earendil-works/pi-coding-agent'
const pinned = product.overrides[name]
// npm 10 reimports the upstream shrinkwrap during ci when this flag is present,
// silently replacing our security overrides even though npm audit reads our lock.
assert.ok(!lock.packages[`node_modules/${name}`].hasShrinkwrap, 'Pi shrinkwrap must not override the product lockfile')
const require = createRequire(path.join(root, 'package.json'))
function installedManifest(loader, dependency) {
  // Inspect metadata without executing ESM-only dependencies or relying on a
  // package.json subpath export; use the owning package's Node lookup paths.
  for (const directory of loader.resolve.paths(dependency) ?? []) {
    const file = path.join(directory, dependency, 'package.json')
    if (existsSync(file)) return file
  }
  throw new Error(`Missing installed manifest for ${dependency}`)
}
const from = (loader, dependency) => createRequire(installedManifest(loader, dependency))
const agentRequire = from(require, name)
const genaiRequire = from(from(agentRequire, '@earendil-works/pi-ai'), '@google/genai')
const builderRequire = from(require, 'app-builder-lib')
const rebuildRequire = from(require, '@electron/rebuild')
const cheerioRequire = from(require, 'cheerio')
const selectorRequire = from(cheerioRequire, 'cheerio-select')
for (const [loader, dependency, expected] of [
  [agentRequire, 'undici', pinned.undici],
  [agentRequire, 'semver', product.dependencies.semver],
  [from(agentRequire, 'minimatch'), 'brace-expansion', pinned.minimatch['brace-expansion']],
  [genaiRequire, 'protobufjs', pinned['@google/genai'].protobufjs],
  [builderRequire, 'semver', product.dependencies.semver],
  [builderRequire, 'tar', product.dependencies.tar],
  [rebuildRequire, 'node-gyp', product.overrides['@electron/rebuild']['node-gyp']],
  [from(rebuildRequire, 'node-gyp'), 'tar', product.dependencies.tar],
  [cheerioRequire, 'parse5', product.overrides.parse5],
  [selectorRequire, 'domutils', product.overrides.domutils],
  [selectorRequire, 'css-what', product.overrides['css-what']],
  [from(selectorRequire, 'css-select'), 'css-what', product.overrides['css-what']]
]) {
  assert.equal(read(installedManifest(loader, dependency)).version, expected,
    `Installed ${dependency} differs from the security override`)
}
console.log('Installed security overrides match the product manifest.')
