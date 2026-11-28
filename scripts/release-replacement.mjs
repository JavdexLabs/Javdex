import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
export const replacementBaseline = JSON.parse(fs.readFileSync(new URL('../build/replacement-0.9.0.json', import.meta.url), 'utf8'))
const betaReplacementBaseline = JSON.parse(fs.readFileSync(new URL('../build/replacement-0.9.4-beta.1.json', import.meta.url), 'utf8'))

export function isReplacementRequested(env = process.env) {
  return env.RELEASE_REPLACE_090 === 'true' || Boolean(env.RELEASE_REPLACEMENT_SOURCE)
}

export function assertOriginalPublication(observed, source, expected = replacementBaseline) {
  assert.match(source || '', /^[a-f0-9]{40}$/, 'Expected full replacement source SHA')
  assert.notEqual(source, expected.sourceCommit, 'Replacement must use a different source')
  const changed = 'The original publication has changed; stop before any replacement write'
  assert.equal(expected.formatVersion, 1)
  assert.ok([replacementBaseline, betaReplacementBaseline].includes(expected), 'Unknown replacement authorization')
  const release = observed?.release
  assert.ok(release && typeof release === 'object', changed)
  for (const [key, value] of Object.entries({ id: expected.releaseId, tag_name: expected.tag,
    target_commitish: expected.targetCommitish ?? expected.sourceCommit, draft: false,
    prerelease: expected.prerelease ?? false, immutable: false })) assert.equal(release[key], value, changed)
  assert.equal(typeof release.body, 'string', changed)
  assert.equal(createHash('sha256').update(release.body).digest('hex'), expected.bodySha256, changed)
  assert.ok(Array.isArray(release.assets), changed)
  const projection = assets => assets.map(({ id, name, size, digest }) => ({ id, name, size, digest })).sort((a, b) => a.name.localeCompare(b.name))
  assert.deepEqual(projection(release.assets), projection(expected.assets), changed)
  assert.equal(observed.tag?.type, expected.tagType ?? 'commit', changed)
  assert.equal(observed.tag.sha, expected.tagObject, changed)
  assert.equal(observed.imageDigest, expected.imageDigest, changed)
  return { releaseId: expected.releaseId, oldSource: expected.sourceCommit, source, oldImage: expected.imageDigest }
}

/** All slow builds and uploads precede this short, recoverable cutover. */
export async function replacePublication(port, source, baseline = replacementBaseline) {
  assertOriginalPublication(await port.observeOriginal(), source, baseline)
  await port.stage()
  await port.backup()
  assertOriginalPublication(await port.observeOriginal(), source, baseline)
  try {
    await port.archiveOriginal()
    await port.moveTag()
    await port.moveImage()
    await port.publish()
    await port.verify()
  } catch (cause) {
    try { await port.rollback() }
    catch (rollback) { throw new AggregateError([cause, rollback], 'Replacement failed and recovery requires attention; retained backups must not be deleted') }
    throw cause
  }
}

export function replacementContext(env = process.env) {
  assert.equal(env.GITHUB_REPOSITORY, 'JavdexLabs/Javdex', 'Replacement repository mismatch')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'Replacement requires manual dispatch')
  assert.ok(isReplacementRequested(env), 'Replacement is not enabled')
  const baseline = env.RELEASE_REPLACE_090 === 'true' ? replacementBaseline : betaReplacementBaseline
  const prerelease = baseline.prerelease ?? false
  assert.equal(env.RELEASE_TAG, baseline.tag, 'Replacement tag mismatch')
  if (prerelease) assert.equal(env.GITHUB_REF, 'refs/heads/codex/republish-v0.9.4-beta.1', 'Replacement ref mismatch')
  assert.notEqual(env.RELEASE_VERIFY_ONLY, 'true', 'Replacement requires complete Release CI')
  assert.equal(env.RELEASE_PRERELEASE === 'true', prerelease, 'Replacement must retain the original release channel')
  assert.match(env.GITHUB_SHA || '', /^[a-f0-9]{40}$/)
  assert.equal(env.RELEASE_REPLACEMENT_SOURCE, env.GITHUB_SHA, 'Explicit replacement source must match this checkout')
  assert.notEqual(env.GITHUB_SHA, baseline.sourceCommit)
  for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) assert.match(env[key] || '', /^[1-9]\d*$/)
  const run = `${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`
  return { baseline, prerelease, source: env.GITHUB_SHA, imageTag: `staged-${run}`,
    stagingTag: `staged/${baseline.version}/${run}`,
    archiveTag: `archive/${baseline.version}/original-${baseline.sourceCommit}`,
    archiveImageTag: `archive-${baseline.version}-${baseline.sourceCommit}` }
}
