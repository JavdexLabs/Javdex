import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectServerImage } from './check-server-image.mjs'

function report(arch) {
  return {
    Metadata: { ImageID: 'sha256:fixture', ImageConfig: { os: 'linux', architecture: arch } },
    Results: [
      { Type: 'debian', Packages: [{ Name: 'libc6' }], Vulnerabilities: [{ Severity: 'CRITICAL' }] },
      { Type: 'node-pkg', Packages: ['sharp', 'better-sqlite3'].map(Name => ({ Name, FilePath: `app/node_modules/${Name}/package.json` })) }
    ]
  }
}

test('image scan requires the requested platform and both package inventories', () => {
  for (const arch of ['amd64', 'arm64']) {
    const image = report(arch)
    assert.equal(inspectServerImage(image, arch).node, 2)
    assert.throws(() => inspectServerImage(image, arch === 'arm64' ? 'amd64' : 'arm64'))
    for (const result of image.Results) {
      assert.throws(() => inspectServerImage({ ...image, Results: [result] }, arch), /Missing/)
    }
    image.Results[1].Packages.push({ Name: 'npm', FilePath: 'usr/local/lib/node_modules/npm/package.json' })
    assert.throws(() => inspectServerImage(image, arch), /Unexpected package manager/)
  }
})

test('release logs unfixed findings and blocks fixed high or critical findings in either layer', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-image-scan-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'report.json')
  const script = fileURLToPath(new URL('./check-server-image.mjs', import.meta.url))
  const image = report('arm64')
  const run = () => {
    fs.writeFileSync(file, JSON.stringify(image))
    return spawnSync(process.execPath, [script, file, 'arm64'], { encoding: 'utf8' })
  }
  image.Results[1].Vulnerabilities = [{ Severity: 'MEDIUM', FixedVersion: '1.2.3' }]
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /1 critical\/high findings, 0 with a fix/)
  for (const [index, Severity] of ['CRITICAL', 'HIGH'].entries()) {
    const list = image.Results[index].Vulnerabilities
    list.push({ Severity, FixedVersion: '1.2.3' })
    const blocked = run()
    assert.equal(blocked.status, 1)
    assert.match(blocked.stdout, /2 critical\/high findings, 1 with a fix/)
    list.pop()
  }
})
