import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Cheerio-select 2 and css-select 5 still use DomUtils as an adapter. Version
// 4 moved isTag to domhandler, which domutils itself continues to depend on.
const require = createRequire(import.meta.url)
const file = require.resolve('domutils')
const source = readFileSync(file, 'utf8')
const bridge = 'export { isTag } from "domhandler";\n'
const original = source.startsWith(bridge) ? source.slice(bridge.length) : source
if (createHash('sha256').update(original).digest('hex') !== '8833c2c735d646f1e60989bad8a9fb7fcfc482bafd0333a44b19763b112bc8fa') {
  throw new Error('domutils entry changed. Review Cheerio selector compatibility before upgrading.')
}
if (source === original) writeFileSync(file, bridge + original)
