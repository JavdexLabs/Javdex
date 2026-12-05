// Model-store UI acceptance only: no real model downloads, inference or license-gate acceptance.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createAcceptanceDirectory, launchAcceptance, closeAcceptance, recordAcceptanceCleanup } from './playback-acceptance-support.mjs'
import { waitForLocalModelSettings, checkLocalModelCatalog, checkLocalModelInstalledFilters } from './local-model-settings-ui.mjs'

const outputRoot = path.resolve('out/playback-acceptance/model-store')
await fs.mkdir(outputRoot, { recursive: true })
const output = await fs.mkdtemp(path.join(outputRoot, 'run-'))
const directory = await fs.realpath(createAcceptanceDirectory('model-store-'))
const report = { status: 'running', checks: [] }
let application
try {
  application = await launchAcceptance(directory, 'model-store-application.log')
  const page = await application.firstWindow(), rendererErrors = []
  page.on('pageerror', cause => rendererErrors.push(cause.message))
  await page.waitForFunction(() => window.api?.settings)
  await page.evaluate(() => { window.location.hash = '/settings/models/local' })
  await waitForLocalModelSettings(page)
  const snapshot = () => page.evaluate(() => window.api.settings.getLocalModels())
  const initial = await snapshot()
  const families = [['qwen3', 4], ['kotoba', 2], ['hy-mt3-7b', 1]]
  const haasAvailable = ['win32', 'linux'].includes(process.platform) && process.arch === 'x64'
    || process.platform === 'darwin' && process.arch === 'arm64' && Number(os.release().split('.')[0]) >= 24
  if (haasAvailable) families.push(['haas-ja-v1.0', 2])
  assert.deepEqual(initial.models.map(model => [model.id, model.variants.length]), families)
  const obsolete = page.getByRole('article', { name: 'HY-MT2 7B 模型文件', exact: true })
  assert.equal(await obsolete.count(), 0)
  const whisper = page.getByRole('region', { name: 'Whisper 语音识别模型', exact: true })
  assert.equal(await whisper.getByRole('article', { name: 'Kotoba Whisper 模型文件', exact: true }).count(), 1)
  const haas = page.getByRole('region', { name: 'Haas 语音识别模型', exact: true })
  if (initial.models.some(model => model.id === 'haas-ja-v1.0')) {
    await haas.getByRole('heading', { name: 'Haas 语音识别模型', exact: true }).waitFor()
    assert.equal(await haas.getByRole('article', { name: 'Haas-ja-v1.0 模型文件', exact: true }).count(), 1)
  } else assert.equal(await haas.count(), 0)
  report.checks.push('speech-model-groups-named-by-engine')
  assert.deepEqual(initial.models.find(model => model.id === 'qwen3').variants.map(variant => variant.id), [
    'qwen3-q4_k_m', 'qwen3-q5_k_m', 'qwen3-q6_k', 'qwen3-official-q8_0'
  ])
  assert.equal(initial.directory, path.join(directory, 'local-ai'))
  assert.equal(initial.defaultDirectory, initial.directory)
  const mt3 = { model: 'hy-mt3-7b', variant: 'hy-mt3-7b-q4_k_m' }
  assert.deepEqual(initial.usage.subtitleRecognition, haasAvailable ? { model: 'haas-ja-v1.0', variant: 'haas-ja-v1.0-q4_k' }
    : { model: 'kotoba', variant: 'kotoba-q5_0' })
  assert.equal(initial.translationModel, mt3.model)
  assert.deepEqual(initial.usage.subtitleTranslation, mt3)
  assert.deepEqual(initial.usage.textTranslation, { ...mt3, mode: 'local' })
  report.checks.push('independent-model-directory-and-platform-model-defaults')
  await checkLocalModelCatalog(page, initial.models)
  assert.deepEqual((await snapshot()).usage, initial.usage)
  report.checks.push('pinned-precisions-and-provenance-without-mutating-usage')
  await checkLocalModelInstalledFilters(page)
  report.checks.push('installed-only-empty-states-by-modality')
  const storage = page.locator('[aria-label="存储与维护"]')
  assert.equal(await storage.getByText(initial.directory, { exact: true }).isVisible(), true)
  const partial = path.join(initial.directory, 'downloads', 'a'.repeat(64)), cache = path.join(directory, 'cache', 'ai-subtitles')
  const weight = path.join(initial.directory, 'models', 'preserved-test-file')
  await fs.mkdir(partial, { recursive: true }); await fs.writeFile(path.join(partial, 'weight.part'), 'resume')
  await fs.mkdir(cache, { recursive: true }); await fs.writeFile(path.join(cache, 'cache-test'), 'cached')
  await fs.mkdir(path.dirname(weight), { recursive: true }); await fs.writeFile(weight, 'keep')
  await page.getByRole('button', { name: '刷新统计', exact: true }).click()
  await page.waitForFunction(() => window.api.settings.getLocalModels().then(value => value.storage?.downloads.files > 0 && value.storage?.cache.files > 0))
  await page.getByRole('button', { name: '清理未完成下载', exact: true }).click()
  await page.getByText('未完成下载已清理', { exact: true }).waitFor()
  await assert.rejects(fs.access(partial)); await fs.access(path.join(cache, 'cache-test'))
  await page.getByRole('button', { name: '清理推理缓存', exact: true }).click()
  await page.getByText('推理缓存已清理', { exact: true }).waitFor()
  await assert.rejects(fs.access(cache)); assert.equal(await fs.readFile(weight, 'utf8'), 'keep')
  report.checks.push('cleanup-buttons-through-product-ipc-preserve-model-files')
  for (const [name, size] of [['wide', { width: 1440, height: 900 }], ['narrow', { width: 1000, height: 640 }]]) {
    await page.setViewportSize(size)
    await whisper.getByRole('heading', { name: 'Whisper 语音识别模型', exact: true }).evaluate(node => node.scrollIntoView({ block: 'start' }))
    for (const group of [whisper, haas]) {
      if (await group.count()) assert.equal(await group.evaluate(node => node.scrollWidth > node.clientWidth), false)
    }
    for (const family of await page.getByRole('article').all()) {
      assert.equal(await family.evaluate(node => node.scrollWidth > node.clientWidth), false)
    }
    await page.screenshot({ path: path.join(output, `model-store-${name}.png`) })
    await page.getByRole('article', { name: 'Qwen3 1.7B 模型文件' }).evaluate(node => node.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: path.join(output, `model-store-qwen-${name}.png`) })
    report.checks.push(`${name}-layout-no-horizontal-overflow`)
  }
  await page.evaluate(() => { window.location.hash = '/settings/models/usage#ai-subtitles' })
  const pickers = [
    ['字幕翻译模型', '#ai-subtitles', 'subtitleTranslation'],
    ['本地文本模型', '#text-translation', 'textTranslation']
  ]
  for (const [title] of pickers) {
    const picker = page.getByRole('button', { name: title, exact: true })
    await picker.click()
    await page.getByRole('option', { name: 'Hy-MT3 7B', exact: true }).waitFor()
    assert.equal(await page.getByRole('option', { name: /HY-MT2/ }).count(), 0)
    await page.keyboard.press('Escape')
  }
  report.checks.push('obsolete-model-hidden-in-fresh-model-store-and-pickers')

  const catalog = JSON.parse(await fs.readFile(new URL('../apps/desktop/src/main/services/localModels/modelCatalogAssets.json', import.meta.url), 'utf8'))
  const legacyAsset = catalog.find(entry => entry.model === 'hy-mt2-7b').assets.find(asset => asset.precision === 'Q4_K_M')
  const legacyPartial = path.join(initial.directory, 'downloads', legacyAsset.sha256, legacyAsset.rfilename + '.part')
  await fs.mkdir(path.dirname(legacyPartial), { recursive: true })
  await fs.writeFile(legacyPartial, 'resume')
  await page.evaluate(() => window.api.settings.localModelCommand({ action: 'detect-devices' }))
  await page.evaluate(() => { window.location.hash = '/settings/models/local' })
  await obsolete.getByText('过时', { exact: true }).waitFor()
  assert.equal(await obsolete.evaluate(node => node.scrollWidth > node.clientWidth), false)
  await obsolete.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: path.join(output, 'model-store-obsolete.png') })
  await page.evaluate(() => { window.location.hash = '/settings/models/usage#ai-subtitles' })
  for (const [title, section, usageKey] of pickers) {
    const picker = page.getByRole('button', { name: title, exact: true })
    await picker.waitFor()
    assert.match(await picker.textContent(), /Hy-MT3 7B/)
    for (const [name, model] of [['HY-MT2 7B（过时）', 'hy-mt2-7b'], ['Hy-MT3 7B', 'hy-mt3-7b']]) {
      await picker.click()
      await page.getByRole('option', { name, exact: true }).click()
      await page.locator(section).getByRole('button', { name: '保存', exact: true }).click()
      await page.waitForFunction(({ usageKey, model }) => window.api.settings.getLocalModels()
        .then(state => state.usage[usageKey].model === model && state.usage[usageKey].variant === model + '-q4_k_m'), { usageKey, model })
      await page.locator(section).getByRole('button', { name: '保存', exact: true }).and(page.locator(':disabled')).waitFor()
    }
  }
  report.checks.push('obsolete-label-in-model-store-and-pickers-with-independent-usage-switching')
  assert.deepEqual(rendererErrors, [])
  report.status = 'pass'
} catch (cause) { report.status = 'failed'; report.failure = cause.stack ?? String(cause); throw cause }
finally {
  if (application) recordAcceptanceCleanup(report, await closeAcceptance(application))
  if (!application || (report.cleanup && !report.cleanup.forced && report.cleanup.code === 0)) {
    assert.equal(path.dirname(directory), await fs.realpath(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('javdex-playback-acceptance-model-store-'))
    assert.equal((await fs.lstat(directory)).isSymbolicLink(), false)
    await fs.rm(directory, { recursive: true, force: true })
  }
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ status: report.status, report: path.join(output, 'report.json') }))
}
