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
  const haasAvailable = ['win32', 'linux'].includes(process.platform) && process.arch === 'x64'
    || process.platform === 'darwin' && process.arch === 'arm64' && Number(os.release().split('.')[0]) >= 24
  const textFamilies = [['hy-mt3-7b', 1], ['hy-mt3-1.8b', 2]]
  const families = haasAvailable ? [...textFamilies, ['haas-ja-v1.0', 2]] : [['kotoba', 2], ...textFamilies]
  assert.deepEqual(initial.models.map(model => [model.id, model.variants.length]), families)
  const obsolete = page.getByRole('article', { name: 'HY-MT2 7B 模型文件', exact: true })
  assert.equal(await obsolete.count(), 0)
  const qwen = page.getByRole('article', { name: 'Qwen3 1.7B 模型文件', exact: true })
  const smallMt3 = page.getByRole('article', { name: 'Hy-MT3-1.8B 模型文件', exact: true })
  assert.equal(await qwen.count(), 0)
  const whisper = page.getByRole('region', { name: 'Whisper 语音识别模型', exact: true })
  const kotoba = whisper.getByRole('article', { name: 'Kotoba Whisper 模型文件', exact: true })
  assert.equal(await kotoba.count(), haasAvailable ? 0 : 1)
  const haas = page.getByRole('region', { name: 'Haas 语音识别模型', exact: true })
  if (haasAvailable) {
    assert.deepEqual(await page.getByRole('heading', { name: /^(Haas|Whisper) 语音识别模型$/ }).allTextContents(),
      ['Haas 语音识别模型', 'Whisper 语音识别模型'])
    assert.equal(await haas.getByRole('article', { name: 'Haas-ja-v1.0 模型文件', exact: true }).count(), 1)
  } else assert.equal(await haas.count(), 0)
  report.checks.push('speech-model-groups-named-by-engine')
  assert.deepEqual(initial.models.find(model => model.id === 'hy-mt3-1.8b').variants.map(variant => [variant.id, variant.recommended]), [
    ['hy-mt3-1.8b-q4_k_m', false], ['hy-mt3-1.8b-q8_0', false]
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
  assert.equal(await smallMt3.locator('tr[data-variant]').count(), 2)
  assert.equal(await smallMt3.getByText('推荐', { exact: true }).count(), 0)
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
    await (haasAvailable ? haas : whisper).evaluate(node => node.scrollIntoView({ block: 'start' }))
    for (const group of [whisper, haas]) {
      if (await group.count()) assert.equal(await group.evaluate(node => node.scrollWidth > node.clientWidth), false)
    }
    for (const family of await page.getByRole('article').all()) {
      assert.equal(await family.evaluate(node => node.scrollWidth > node.clientWidth), false)
    }
    await page.screenshot({ path: path.join(output, `model-store-${name}.png`) })
    await smallMt3.evaluate(node => node.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: path.join(output, `model-store-hy-mt3-1.8b-${name}.png`) })
    report.checks.push(`${name}-layout-no-horizontal-overflow`)
  }
  await page.evaluate(() => { window.location.hash = '/settings/models/usage#ai-subtitles' })
  const pickers = [
    ['字幕翻译模型', '#ai-subtitles', 'subtitleTranslation'],
    ['本地文本模型', '#text-translation', 'textTranslation']
  ]
  const speechPicker = page.getByRole('button', { name: '语音识别模型', exact: true })
  await speechPicker.click()
  assert.equal(await page.getByRole('option', { name: /Kotoba Whisper/ }).count(), haasAvailable ? 0 : 1)
  await page.keyboard.press('Escape')
  for (const [title] of pickers) {
    const picker = page.getByRole('button', { name: title, exact: true })
    await picker.click()
    await page.getByRole('option', { name: 'Hy-MT3 7B', exact: true }).waitFor()
    await page.getByRole('option', { name: 'Hy-MT3-1.8B', exact: true }).waitFor()
    assert.equal(await page.getByRole('option', { name: /HY-MT2|Qwen3/ }).count(), 0)
    await page.keyboard.press('Escape')
  }
  report.checks.push('obsolete-model-hidden-in-fresh-model-store-and-pickers')

  const catalog = JSON.parse(await fs.readFile(new URL('../apps/desktop/src/main/services/localModels/modelCatalogAssets.json', import.meta.url), 'utf8'))
  for (const [model, precision] of [['hy-mt2-7b', 'Q4_K_M'], ['kotoba', 'Q5_0'], ['qwen3', 'Q4_K_M']]) {
    const asset = catalog.find(entry => entry.model === model).assets.find(asset => asset.precision === precision)
    const partial = path.join(initial.directory, 'downloads', asset.sha256, asset.rfilename + '.part')
    await fs.mkdir(path.dirname(partial), { recursive: true })
    await fs.writeFile(partial, 'resume')
  }
  await page.evaluate(() => window.api.settings.localModelCommand({ action: 'detect-devices' }))
  await page.evaluate(() => { window.location.hash = '/settings/models/local' })
  await obsolete.getByText('过时', { exact: true }).waitFor()
  await kotoba.getByText('过时', { exact: true }).waitFor()
  await qwen.getByText('过时', { exact: true }).waitFor()
  assert.equal(await obsolete.evaluate(node => node.scrollWidth > node.clientWidth), false)
  await obsolete.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: path.join(output, 'model-store-obsolete.png') })
  await page.evaluate(() => { window.location.hash = '/settings/models/usage#ai-subtitles' })
  await speechPicker.click()
  await page.getByRole('option', { name: 'Kotoba Whisper（过时）', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  for (const [title, section, usageKey] of pickers) {
    const picker = page.getByRole('button', { name: title, exact: true })
    await picker.waitFor()
    assert.match(await picker.textContent(), /Hy-MT3 7B/)
    for (const [name, model] of [
      ['HY-MT2 7B（过时）', 'hy-mt2-7b'], ['Hy-MT3 7B', 'hy-mt3-7b'],
      ['Qwen3 1.7B（过时）', 'qwen3'], ['Hy-MT3-1.8B', 'hy-mt3-1.8b']
    ]) {
      await picker.click()
      await page.getByRole('option', { name, exact: true }).click()
      const useQ8 = model === 'hy-mt3-1.8b' && usageKey === 'textTranslation'
      if (useQ8) {
        await page.getByRole('button', { name: '本地文本精度与发布者', exact: true }).click()
        await page.getByRole('option', { name: /^Q8_0 · tencent/ }).click()
      }
      const variant = model + (useQ8 ? '-q8_0' : '-q4_k_m')
      await page.locator(section).getByRole('button', { name: '保存', exact: true }).click()
      await page.waitForFunction(({ usageKey, model, variant }) => window.api.settings.getLocalModels()
        .then(state => state.usage[usageKey].model === model && state.usage[usageKey].variant === variant), { usageKey, model, variant })
      await page.locator(section).getByRole('button', { name: '保存', exact: true }).and(page.locator(':disabled')).waitFor()
    }
  }
  report.checks.push('obsolete-label-in-model-store-and-pickers-with-independent-usage-switching')
  const { usage } = await snapshot()
  assert.equal(usage.subtitleTranslation.variant, 'hy-mt3-1.8b-q4_k_m')
  assert.equal(usage.textTranslation.variant, 'hy-mt3-1.8b-q8_0')
  report.checks.push('hy-mt3-1.8b-precisions-without-recommendations-and-independent-bindings')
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
