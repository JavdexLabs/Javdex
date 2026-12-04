import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'out', 'server')
const webSource = path.join(root, 'out', 'web')
const product = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const alias = {
  '@shared': path.join(root, 'packages', 'contracts', 'src'),
  '@library': path.join(root, 'packages', 'library', 'src'),
  '@http': path.join(root, 'packages', 'http', 'src')
}

function forbidDesktopPlugin() {
  return {
    name: 'forbid-desktop',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^(electron|playwright|playwright-core)(\/|$)/ }, (args) => ({
        errors: [{ text: `server bundle must not import ${args.path}` }]
      }))
      buildApi.onResolve({ filter: /apps\/desktop/ }, (args) => ({
        errors: [{ text: `server bundle must not import desktop (${args.path})` }]
      }))
    }
  }
}

async function bundle(entry, outfile) {
  await build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['better-sqlite3', 'sharp'],
    alias,
    plugins: [forbidDesktopPlugin()],
    // Bundled CJS (undici via video maintenance HTTP) calls require("node:assert").
    banner: {
      js: `import { createRequire as __javdexCreateRequire } from 'node:module';
const require = __javdexCreateRequire(import.meta.url);
`
    }
  })
}

async function main() {
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  await bundle(path.join(root, 'apps/server/src/index.ts'), path.join(outDir, 'index.js'))
  await bundle(path.join(root, 'apps/server/src/webCatalogWorker.ts'), path.join(outDir, 'webCatalogWorker.js'))
  const { outputFiles: [policy] } = await build({ absWorkingDir: root, entryPoints: ['packages/http/src/browserRoutes.ts'],
    bundle: true, write: false, platform: 'node', format: 'esm' })
  const { browserRoutesManifest } = await import(`data:text/javascript;base64,${Buffer.from(policy.contents).toString('base64')}`)
  fs.writeFileSync(path.join(outDir, 'browser-routes.json'), `${JSON.stringify(browserRoutesManifest)}\n`)

  if (!fs.existsSync(path.join(webSource, 'index.html'))) {
    throw new Error('server:build requires out/web/index.html; run npm run web:build first')
  }
  fs.cpSync(webSource, path.join(outDir, 'web'), { recursive: true })
  for (const file of ['LICENSE', 'NOTICE', 'LICENSES']) {
    fs.cpSync(path.join(root, file), path.join(outDir, file), { recursive: true })
  }
  fs.mkdirSync(path.join(outDir, 'docs'), { recursive: true })
  fs.copyFileSync(path.join(root, 'docs/THIRD_PARTY_NOTICES.md'), path.join(outDir, 'docs/THIRD_PARTY_NOTICES.md'))

  for (const file of ['index.js', 'webCatalogWorker.js']) {
    const source = fs.readFileSync(path.join(outDir, file), 'utf8')
    if (/\brequire\(["']electron["']\)|\bfrom ["']electron["']/.test(source)) {
      throw new Error(`${file} unexpectedly references electron`)
    }
  }

  const production = {
    name: 'javdex-server',
    version: product.version,
    private: true,
    license: product.license,
    type: 'module',
    description: 'Production closure for the Javdex Node server. Native modules only; sources are bundled.',
    dependencies: {
      'better-sqlite3': product.dependencies['better-sqlite3'],
      sharp: product.dependencies.sharp
    }
  }
  fs.writeFileSync(path.join(outDir, 'package.json'), `${JSON.stringify(production, null, 2)}\n`)
  const schema = Number(fs.readFileSync(path.join(root, 'packages/library/src/db/migrations.ts'), 'utf8').match(/export const CURRENT_SCHEMA_VERSION = (\d+)/)?.[1])
  const commit = process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  if (!Number.isInteger(schema) || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Missing production build identity')
  fs.writeFileSync(path.join(outDir, 'build-info.json'), `${JSON.stringify({ format: 1, build: commit, targetSchema: schema })}\n`)
  fs.writeFileSync(
    path.join(outDir, 'closure.json'),
    `${JSON.stringify(
      {
        bundled: ['apps/server', 'packages/library', 'packages/http', 'packages/contracts'],
        native: ['better-sqlite3', 'sharp'],
        excluded: ['electron', 'playwright', 'playwright-core', '@earendil-works/pi-coding-agent', 'apps/desktop']
      },
      null,
      2
    )}\n`
  )
  console.log(`server build written to ${outDir}`)
  await import('./updater-build.mjs')
}

await main()
