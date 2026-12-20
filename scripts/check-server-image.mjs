import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function inspectServerImage({ Metadata: metadata, Results: results }, arch) {
  assert.ok(['amd64', 'arm64'].includes(arch), 'Unexpected server architecture')
  assert.equal(metadata.ImageConfig.os, 'linux')
  assert.equal(metadata.ImageConfig.architecture, arch)
  assert.ok(metadata.ImageID, 'Missing image identity')
  const packages = type => results.filter(result => result.Type === type).flatMap(result => result.Packages ?? [])
  const debian = packages('debian')
  const node = packages('node-pkg')
  assert.ok(debian.length, 'Missing Debian inventory')
  for (const name of ['sharp', 'better-sqlite3']) {
    assert.ok(node.some(pkg => pkg.FilePath === `app/node_modules/${name}/package.json`), `Missing ${name} in Node inventory`)
  }
  for (const pkg of node) {
    assert.ok(!['npm', 'npx', 'yarn', 'corepack'].includes(pkg.Name), `Unexpected package manager: ${pkg.FilePath}`)
  }
  const findings = results.flatMap(result => result.Vulnerabilities ?? [])
    .filter(item => ['CRITICAL', 'HIGH'].includes(item.Severity))
  const fixable = findings.filter(item => item.FixedVersion?.trim())
  return { debian: debian.length, node: node.length, findings, fixable }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const arch = process.argv[3]
  const { debian, node, findings, fixable } = inspectServerImage(report, arch)
  console.log(`linux/${arch} ${report.Metadata.ImageID} — ${debian} Debian and ${node} Node packages`)
  for (const item of findings) {
    console.log(item.Severity, item.VulnerabilityID, item.PkgName, item.InstalledVersion, '→', item.FixedVersion || 'no fix published')
  }
  console.log(`${findings.length} critical/high findings, ${fixable.length} with a fix`)
  if (fixable.length) process.exitCode = 1
}
