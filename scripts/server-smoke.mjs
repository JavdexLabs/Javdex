import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

import { smokeConnection } from './server-smoke-connection.ts'

async function fetchLive(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1_000)
  try {
    return await fetch(url, { signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const requiredBuildFiles = [
  path.join(root, 'out', 'server', 'index.js'),
  path.join(root, 'out', 'server', 'package.json'),
  path.join(root, 'out', 'server', 'web', 'index.html'),
  path.join(root, 'out', 'updater', 'index.js'),
  path.join(root, 'out', 'updater', 'package.mjs')
]
const missingBuildFiles = requiredBuildFiles.filter(file => !fs.existsSync(file))
if (missingBuildFiles.length > 0) {
  process.stderr.write('server:smoke requires complete out/server and out/updater builds. Run npm run server:build first.\n')
  for (const file of missingBuildFiles) process.stderr.write(`missing: ${path.relative(root, file)}\n`)
  process.exit(1)
}
const docker = spawnSync('docker', ['version'], { encoding: 'utf8' })
if (docker.status !== 0) {
  process.stderr.write(
    'server:smoke requires Docker to build the Linux image and run a container with a temporary volume.\n'
  )
  process.stderr.write(docker.stderr || docker.stdout || 'docker is not available\n')
  process.exit(1)
}

const port = Number(process.env.JAVDEX_SMOKE_PORT ?? 8096)
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'invalid JAVDEX_SMOKE_PORT')
const image = 'javdex-server:smoke'
const registry = process.env.JAVDEX_SMOKE_NPM_REGISTRY
const buildArgs = ['build', '-t', image]
if (registry) buildArgs.push('--build-arg', `NPM_CONFIG_REGISTRY=${registry}`)
buildArgs.push('.')
const build = spawnSync('docker', buildArgs, { cwd: root, stdio: 'inherit' })
if (build.status !== 0) process.exit(build.status ?? 1)

const runtime = spawnSync('docker', [
  'run', '--rm', '--network=none', '--user', 'node', '--entrypoint', 'sh', image, '-ec', `
    test "$(id -u):$(id -g)" = 1000:1000
    test -w /data
    for tool in npm npx corepack yarn yarnpkg; do
      if command -v "$tool" >/dev/null; then echo "Unexpected runtime tool: $tool" >&2; exit 1; fi
    done
    for dir in /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-*; do test ! -e "$dir"; done
    node -e "require('sharp'); require('better-sqlite3')(':memory:').close()"
  `
], { stdio: 'inherit' })
assert.equal(runtime.status, 0, 'server runtime must load native modules without package managers')

// A Docker volume keeps SQLite on the container filesystem on every host.
const dataMount = `javdex-server-smoke-${randomUUID()}`
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-server-media-'))
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-server-config-'))
fs.chmodSync(media, 0o755)
fs.chmodSync(configDir, 0o755)
fs.writeFileSync(path.join(media, 'clip.mp4'), Buffer.from('0123456789abcdef'))
fs.writeFileSync(
  path.join(configDir, 'server.json'),
  `${JSON.stringify(
    {
      listenHost: '0.0.0.0',
      port: 8096,
      accessHosts: ['127.0.0.1'],
      dataDir: '/data',
      imagesDir: '/data/media_assets',
      staticRoot: '/app/web',
      mediaMounts: { library: '/media' },
      web: { username: 'viewer' }
    },
    null,
    2
  )}\n`
)

spawnSync('docker', ['rm', '-f', 'javdex-server-smoke'], { stdio: 'ignore' })
const run = spawnSync(
  'docker',
  [
    'run',
    '-d',
    '--name',
    'javdex-server-smoke',
    '-p',
    `127.0.0.1:${port}:8096`,
    '-v',
    `${dataMount}:/data`,
    '-v',
    `${media}:/media`,
    '-v',
    `${configDir}:/config:ro`,
    '-e',
    'JAVDEX_WEB_PASSWORD=correct horse battery',
    '-e',
    `JAVDEX_PUBLIC_URL=https://127.0.0.1:${port}`,
    image,
    'start',
    '--config',
    '/config/server.json'
  ],
  { encoding: 'utf8' }
)
if (run.status !== 0) {
  process.stderr.write(run.stderr)
  spawnSync('docker', ['volume', 'rm', dataMount], { stdio: 'ignore' })
  for (const directory of [media, configDir]) fs.rmSync(directory, { recursive: true, force: true })
  process.exit(run.status ?? 1)
}

const base = `https://127.0.0.1:${port}`
const connection = smokeConnection(base)
const fetch = connection.fetch
async function waitForReady() {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    try {
      if ((await fetchLive(`${base}/ready`)).ok) return
    } catch { /* Wait for the business process and the gateway policy to activate. */ }
    await delay(250)
  }
  const logs = spawnSync('docker', ['logs', 'javdex-server-smoke'], { encoding: 'utf8' })
  assert.fail(`container /ready did not become ready: ${logs.stdout}${logs.stderr}`)
}
try {
  await waitForReady()
  assert.deepEqual(await (await fetchLive(`${base}/live`)).json(), { status: 'live' })
  const webHttp = `http://127.0.0.1:${port}`
  assert.equal((await globalThis.fetch(webHttp)).status, 200, 'the same public port must also serve HTTP Web')
  for (const route of ['/manage/v1/handshake.get', '/connect/v1/claim', '/update/v1/control', '/runtime/v1/info', '/play/v1/file', '/live', '/ready']) {
    assert.equal((await globalThis.fetch(`${webHttp}${route}`, { headers: { 'X-Forwarded-Proto': 'https', 'X-Javdex-Gateway-Protocol': 'https' } })).status, 403, `HTTP must not expose ${route}`)
  }

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: {
      Origin: base,
      'Content-Type': 'application/json',
      'X-Javdex-Client': 'web'
    },
    body: JSON.stringify({ username: 'viewer', password: 'correct horse battery', remember: true })
  })
  assert.equal(login.status, 200)
  assert.doesNotMatch(login.headers.get('set-cookie') ?? '', /;\s*Secure(?:;|$)/i)
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''
  assert.equal((await globalThis.fetch(`${webHttp}/api/session`, { headers: { Cookie: cookie } })).status, 200, 'HTTPS login must also authorize the HTTP Web surface')
  assert.equal((await fetch(`${base}/api/collections`, { headers: { Cookie: cookie } })).status, 503)

  const handshake = await fetch(`${base}/manage/v1/handshake.get`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: {} })
  })
  assert.equal(handshake.status, 200)
  const hello = await handshake.json()
  assert.equal(hello.ready, 'notBound')
  assert.equal(typeof hello.identity.serverId, 'string')
  assert.equal(typeof hello.identity.catalogId, 'string')

  const bind = spawnSync(
    'docker',
    ['exec', 'javdex-server-smoke', 'node', '/opt/javdex-manager/index.js', 'token', '--config', '/config/server.json'],
    { encoding: 'utf8' }
  )
  assert.equal(bind.status, 0, bind.stderr + bind.stdout)
  const issued = bind.stdout.trim()
  assert.match(issued, /^[a-f0-9]{64}$/)
  const appVersion = JSON.parse(fs.readFileSync(path.join(root, 'out', 'server', 'package.json'), 'utf8')).version
  const secret = randomBytes(32).toString('hex')
  const claimed = await connection.claim(issued, appVersion, secret)
  assert.equal(claimed.serverId, hello.identity.serverId)
  assert.equal(claimed.catalogId, hello.identity.catalogId)
  assert.equal((await fetch(`${base}/api/collections`, { headers: { Cookie: cookie } })).status, 200)
  assert.equal((await globalThis.fetch(`${webHttp}/api/collections`, { headers: { Cookie: cookie } })).status, 200)

  spawnSync('docker', ['restart', 'javdex-server-smoke'], { stdio: 'inherit' })
  await waitForReady()
  assert.equal((await fetch(`${base}/api/session`, { headers: { Cookie: cookie } })).status, 200)
  const dataCheck = spawnSync('docker', [
    'exec', 'javdex-server-smoke', 'node', '-e',
    "process.exit(require('node:fs').existsSync('/data/library.db') ? 0 : 1)"
  ], { encoding: 'utf8' })
  assert.equal(dataCheck.status, 0, dataCheck.stderr)
  console.log('PASS: Docker image, volume SQLite, same-port HTTP Web / HTTPS client gate, shared session restart')
} finally {
  await connection.close()
  spawnSync('docker', ['rm', '-f', 'javdex-server-smoke'], { stdio: 'ignore' })
  spawnSync('docker', ['volume', 'rm', dataMount], { stdio: 'ignore' })
  fs.rmSync(media, { recursive: true, force: true })
  fs.rmSync(configDir, { recursive: true, force: true })
}
