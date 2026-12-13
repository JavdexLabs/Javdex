import { isLocalTranslationModel } from '@shared/desktop/localModels'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { LOCAL_MODEL_ASSETS } from './runtimeManifest'
import { DEFAULT_LOCAL_MODEL_VARIANTS, LOCAL_MODEL_VARIANTS, localModelAssets, localModelVariant } from './modelCatalog'
import { haasRuntimeTargetSupported } from './runtimeManifest'

test('catalog enumerates curated published assets with immutable provenance and unique precision identities', () => {
  assert.equal(LOCAL_MODEL_VARIANTS.length, 14)
  assert.equal(new Set(LOCAL_MODEL_VARIANTS.map(item => item.id)).size, 14)
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'kotoba').map(item => item.precision).sort(), ['F16', 'Q5_0'])
  assert.equal(LOCAL_MODEL_VARIANTS.filter(item => item.publisher === 'bartowski').length, 3)
  assert.equal(LOCAL_MODEL_VARIANTS.filter(item => item.publisher === 'Qwen').length, 1)
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'hy-mt2-7b').map(item => item.precision), ['Q4_K_M', 'Q6_K', 'Q8_0'])
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'hy-mt3-7b').map(item => item.precision), ['Q4_K_M'])
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'hy-mt3-1.8b').map(item => item.precision), ['Q4_K_M', 'Q8_0'])
  for (const item of LOCAL_MODEL_VARIANTS) {
    assert.match(item.asset.url, /^https:\/\/huggingface\.co\/(?:kotoba-tech|Qwen|bartowski|tencent|sakasegawa)\/[^/]+\/resolve\/[a-f0-9]{40}\/[^/]+$/)
    assert.match(item.asset.sha256, /^[a-f0-9]{64}$/)
    assert.ok(Number.isSafeInteger(item.asset.bytes) && item.asset.bytes > 0)
    assert.equal(path.basename(item.asset.filename), item.asset.filename)
    assert.equal(item.recommended, item.model !== 'hy-mt3-1.8b' && item.id === DEFAULT_LOCAL_MODEL_VARIANTS[item.model])
  }
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'qwen3').map(item => item.id), [
    'qwen3-q4_k_m', 'qwen3-q5_k_m', 'qwen3-q6_k', 'qwen3-official-q8_0'
  ])
  assert.throws(() => localModelVariant('qwen3', 'kotoba-q5_0'), /不匹配/)
})

test('Hy-MT3 selects the pinned Tencent Q4_K_M asset independently of Hy-MT2', () => {
  const selected = localModelAssets(DEFAULT_LOCAL_MODEL_VARIANTS, 'hy-mt3-7b')
  assert.equal(selected.filter(item => item.id === 'translation-model').length, 1)
  const asset = selected.find(item => item.id === 'translation-model')!
  assert.equal(asset.translationModelId, 'hy-mt3-7b')
  assert.equal(asset.model?.family, 'hy-mt3-7b')
  assert.equal(asset.model?.publisher, 'tencent')
  assert.equal(asset.filename, 'Hy-MT3-7B-Q4_K_M.gguf')
  assert.equal(asset.bytes, 5145531232)
  assert.match(asset.url, /\/4447cb3fa166b0a9b7219fe942a7fa979ac46423\//)
  assert.throws(() => localModelVariant('hy-mt3-7b', 'hy-mt3-7b-q8_0'), /不匹配/)
  assert.throws(() => localModelVariant('hy-mt3-7b', 'hy-mt2-7b-q4_k_m'), /不匹配/)
})

test('default weights preserve upstream names and selecting a precision preserves all shared runtime assets', () => {
  for (const id of ['kotoba', 'qwen3'] as const) {
    const original = LOCAL_MODEL_ASSETS.find(item => item.id === (id === 'kotoba' ? 'kotoba' : 'translation-model'))!
    assert.equal(localModelVariant(id).asset.sha256, original.sha256)
    assert.equal(localModelVariant(id).asset.filename, original.filename)
  }
  const selected = localModelAssets({ ...DEFAULT_LOCAL_MODEL_VARIANTS, kotoba: 'kotoba-f16', qwen3: 'qwen3-official-q8_0' }, 'qwen3', { platform: 'win32', arch: 'x64' })
  for (const original of LOCAL_MODEL_ASSETS.filter(item => item.id !== 'kotoba' && item.id !== 'translation-model')) {
    assert.equal(selected.find(item => item.id === original.id), original)
  }
  assert.equal(selected.find(item => item.id === 'translation-model')!.url, localModelVariant('qwen3', 'qwen3-official-q8_0').asset.url)
})

test('HY 7B catalog preserves official filename casing and selects only the chosen translation family', () => {
  const entries = LOCAL_MODEL_VARIANTS.filter(item => item.model === 'hy-mt2-7b')
  assert.deepEqual(entries.map(item => [item.asset.filename, item.asset.bytes]), [
    ['Hy-MT2-7B-Q4_K_M.gguf', 4624648896], ['HY-MT2-7B-Q6_K.gguf', 6164482720], ['HY-MT2-7B-Q8_0.gguf', 7981928896]
  ])
  for (const entry of entries) {
    assert.equal(entry.publisher, 'tencent')
    assert.equal(entry.asset.translationModelId, 'hy-mt2-7b')
    assert.match(entry.asset.url, /\/ab8472660ac61fac25f1af43fac2599d52a8a775\//)
  }
  const selected = localModelAssets({ ...DEFAULT_LOCAL_MODEL_VARIANTS, 'hy-mt2-7b': 'hy-mt2-7b-q6_k' }, 'hy-mt2-7b')
  assert.equal(selected.find(item => item.id === 'translation-model')!.filename, 'HY-MT2-7B-Q6_K.gguf')
  assert.equal(selected.filter(item => item.id === 'translation-model').length, 1)
  assert.throws(() => localModelVariant('qwen3', 'hy-mt2-7b-q6_k'), /不匹配/)
  assert.throws(() => localModelVariant('hy-mt2-7b', 'qwen3-q4_k_m'), /不匹配/)
  assert.throws(() => localModelVariant('hy-mt2-7b', 'hy-mt2-7b-1.25bit'), /不匹配/)
})

test('mirror preserves every pinned model identity and only rewrites Hugging Face downloads', () => {
  for (const variant of LOCAL_MODEL_VARIANTS) {
    const selection = { ...DEFAULT_LOCAL_MODEL_VARIANTS, [variant.model]: variant.id }
    const model = isLocalTranslationModel(variant.model) ? variant.model : 'qwen3'
    const original = localModelAssets(selection, model)
    const mirrored = localModelAssets(selection, model, undefined, 'hf-mirror')
    original.forEach((asset, index) => {
      const expected = asset.url.replace('https://huggingface.co/', 'https://hf-mirror.com/')
      assert.deepEqual(mirrored[index], { ...asset, url: expected })
    })
    assert.deepEqual(localModelAssets(selection, model), original)
  }
})

test('Haas uses the fixed Javdex Runtime release for all supported targets and shares its VAD and weights', () => {
  assert.deepEqual(LOCAL_MODEL_VARIANTS.filter(item => item.model === 'haas-ja-v1.0').map(item => item.precision), ['Q4_K', 'Q8_0'])
  const builds = [
    ['win32', 'x64', 'r1-win32-x64-vulkan'], ['darwin', 'arm64', 'macos-arm64-metal'], ['linux', 'x64', 'linux-x64-cpu'],
    ['win32', 'arm64', null], ['darwin', 'x64', null], ['linux', 'arm64', null]
  ] as const
  for (const [platform, arch, build] of builds) {
    const assets = localModelAssets(DEFAULT_LOCAL_MODEL_VARIANTS, 'qwen3', { platform, arch })
    const speech = assets.find(item => item.id === 'speech-cpp')
    assert.equal(speech?.filename, build ? `speech-0.12.0-${build}.zip` : undefined)
    const vad = assets.find(item => item.id === 'haas-vad')
    assert.equal(!!vad, !!build)
    for (const runtime of [speech, vad]) if (runtime) assert.equal(runtime.url,
      `https://github.com/JavdexLabs/javdex-runtime/releases/download/speech-0.12.0-r1/${runtime.filename}`)
    assert.equal(assets.some(item => item.url.includes('whisper-b5130-r1-win32-x64-vulkan.zip')), false)
    assert.equal(assets.find(item => item.id === 'haas')?.sha256, build ? localModelVariant('haas-ja-v1.0').asset.sha256 : undefined)
  }
  assert.equal(haasRuntimeTargetSupported({ platform: 'darwin', arch: 'arm64' }, '23.6.0'), false)
  assert.equal(haasRuntimeTargetSupported({ platform: 'darwin', arch: 'arm64' }, '24.0.0'), true)
  assert.equal(haasRuntimeTargetSupported({ platform: 'darwin', arch: 'x64' }, '24.0.0'), false)
})
