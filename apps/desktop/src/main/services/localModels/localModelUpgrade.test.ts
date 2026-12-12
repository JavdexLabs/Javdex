import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createLocalModelManager } from './localModelManager'

const options = { runtimeSupported: () => false, detectDevices: async () => [] }
const oldModelSettings = JSON.stringify({ schemaVersion: 3, revision: 'published-config', assignments: [
  { workloadId: 'app-default', model: { mode: 'explicit', modelRef: 'existing-translation-model' } }
] })

test('0.8.0 profiles without local-models.json keep application-default translation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-model-upgrade-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  // The cloud document belongs to modelManagement; local models must not parse or rewrite it.
  const cloud = path.join(root, 'ai-configuration.json')
  await fs.writeFile(cloud, oldModelSettings)
  const manager = createLocalModelManager(root, options)
  try {
    assert.equal(await manager.mode(), 'app-default')
    assert.equal((await manager.snapshot()).usage.textTranslation.mode, 'app-default')
    assert.equal(await fs.readFile(cloud, 'utf8'), oldModelSettings)
  } finally { await manager.close() }
  const restarted = createLocalModelManager(root, options)
  try { assert.equal(await restarted.mode(), 'app-default') } finally { await restarted.close() }
})

test('fresh local defaults remain local after cloud settings appear on a later launch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-model-fresh-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const first = createLocalModelManager(root, options)
  try { assert.equal(await first.mode(), 'local') } finally { await first.close() }
  await fs.writeFile(path.join(root, 'ai-configuration.json'), oldModelSettings)
  const second = createLocalModelManager(root, options)
  try { assert.equal(await second.mode(), 'local') } finally { await second.close() }
})

test('an explicitly saved local preference wins over the presence of older cloud settings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-model-explicit-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const first = createLocalModelManager(root, options)
  try {
    const { usage } = await first.snapshot()
    await first.setUsage({ ...usage, textTranslation: { ...usage.textTranslation, model: 'hy-mt3-1.8b', variant: 'hy-mt3-1.8b-q8_0' } })
  } finally { await first.close() }
  const saved = await fs.readFile(path.join(root, 'local-models.json'), 'utf8')
  await fs.writeFile(path.join(root, 'ai-configuration.json'), oldModelSettings)
  const second = createLocalModelManager(root, options)
  try {
    assert.equal(await second.mode(), 'local')
    assert.equal(await fs.readFile(path.join(root, 'local-models.json'), 'utf8'), saved)
  } finally { await second.close() }
})

const previousTextBindings = [
  { mode: 'local', model: 'hy-mt2-7b', variant: 'hy-mt2-7b-q8_0' },
  { mode: 'local', model: 'qwen3', variant: 'qwen3-official-q8_0' }
]
for (const version of [1, 2]) for (const textTranslation of previousTextBindings) {
  test(`version ${version} keeps saved Kotoba, HY-MT2 and ${textTranslation.variant} bindings without weights`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'javdex-model-previous-hy-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const file = path.join(root, 'local-models.json')
    const usage = {
      subtitleRecognition: { model: 'kotoba', variant: 'kotoba-q5_0' },
      subtitleTranslation: { model: 'hy-mt2-7b', variant: 'hy-mt2-7b-q6_k' },
      textTranslation
    }
    const stored = JSON.stringify({
      version, revision: 'previous-installation', directory: path.join(root, 'models'), downloadSource: 'official',
      selected: { kotoba: 'kotoba-q5_0', qwen3: 'qwen3-q4_k_m', 'hy-mt2-7b': 'hy-mt2-7b-q6_k' }, usage,
      ...(version === 2 && { acceleration: { mode: 'cpu' } })
    })
    await fs.writeFile(file, stored)
    const manager = createLocalModelManager(root, options)
    try {
      const snapshot = await manager.snapshot()
      assert.equal(snapshot.configurationError, null)
      assert.deepEqual(snapshot.usage, usage)
      assert.equal(snapshot.models.find(model => model.id === 'hy-mt3-7b')?.selectedVariant, 'hy-mt3-7b-q4_k_m')
      assert.equal(snapshot.models.find(model => model.id === 'hy-mt3-1.8b')?.selectedVariant, 'hy-mt3-1.8b-q4_k_m')
      assert.equal(snapshot.models.some(model => model.id === 'qwen3'), textTranslation.model === 'qwen3')
      for (const id of new Set(Object.values(usage).map(ref => ref.model))) {
        const obsolete = snapshot.models.find(model => model.id === id)
        assert.equal(obsolete?.obsolete, true)
        assert.equal(obsolete?.variants.some(variant => variant.installed), false)
      }
      assert.match(await manager.downloadUrl('kotoba'), /ggml-kotoba-whisper-v2\.0-q5_0\.bin$/)
      assert.match(await manager.downloadUrl('hy-mt2-7b', 'hy-mt2-7b-q6_k'), /HY-MT2-7B-Q6_K\.gguf$/)
      assert.equal(await fs.readFile(file, 'utf8'), stored)
    } finally { await manager.close() }
  })
}
