// Windows x64 acceptance with the pinned Haas files and a public Japanese WAV.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { DEFAULT_LOCAL_MODEL_VARIANTS, localModelAssets } from '../apps/desktop/src/main/services/localModels/modelCatalog.ts'
import { runtimeAssetDirectory } from '../apps/desktop/src/main/services/localModels/modelStorage.ts'
import { createAiRuntimeInstaller } from '../apps/desktop/src/main/services/localModels/runtimeInstaller.ts'
import { createAcceptanceDirectory, seedAcceptanceCatalog, launchAcceptance, waitForValue, waitForState,
  captureAcceptanceFrame, closeAcceptance, recordAcceptanceCleanup, output } from './playback-acceptance-support.mjs'

assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
function arg(name) {
  const index = process.argv.indexOf('--' + name)
  assert.ok(index >= 0 && process.argv[index + 1], 'Missing --' + name)
  return path.resolve(process.argv[index + 1])
}
const files = { 'speech-cpp': arg('archive'), 'haas-vad': arg('vad'), haas: arg('weights') }
const source = arg('runtime-root'), ffmpeg = arg('ffmpeg'), audio = arg('audio')
const profile = createAcceptanceDirectory('haas-subtitles-')
const artifacts = fs.mkdtempSync(path.join(output, 'haas-subtitles-'))
const report = { status: 'running', checks: {} }
let application
try {
  const store = path.join(profile, 'local-ai')
  const target = { platform: 'win32', arch: 'x64' }
  // Copy existing audio/text tools and hard-link the exact text weights in this isolated profile.
  for (const id of ['ffmpeg', 'translator', 'cuda']) for (const backend of id === 'ffmpeg' ? ['cpu'] : ['cpu', 'cuda', 'vulkan']) {
    const installed = runtimeAssetDirectory(source, id, target, backend)
    if (fs.existsSync(installed)) fs.cpSync(installed, runtimeAssetDirectory(store, id, target, backend), { recursive: true })
  }
  const assets = localModelAssets(DEFAULT_LOCAL_MODEL_VARIANTS, 'hy-mt2-7b')
  const translation = assets.find(item => item.id === 'translation-model')
  assert.ok(translation)
  const sourceWeight = createAiRuntimeInstaller(source, fetch, assets).modelFile(translation)
  const installer = createAiRuntimeInstaller(store, async url => {
    const id = assets.find(asset => asset.url === url)?.id
    assert.ok(id && files[id], 'Only pinned Haas fixtures may be used by this acceptance installer')
    return new Response(Readable.toWeb(fs.createReadStream(files[id])))
  }, assets)
  const weight = installer.modelFile(translation)
  fs.mkdirSync(path.dirname(weight), { recursive: true })
  try { fs.linkSync(sourceWeight, weight) } catch { fs.copyFileSync(sourceWeight, weight) }
  await installer.install(new AbortController().signal, () => {}, ['speech-cpp', 'haas-vad', 'haas'])
  assert.equal(await installer.assetsInstalled(['speech-cpp', 'haas-vad', 'haas', 'translation-model', 'translator', 'ffmpeg']), true)
  assert.equal(installer.paths().haas?.loaderDirectory, undefined)
  // This acceptance pins the existing MT2 test weights, regardless of fresh-profile defaults.
  const translationRef = { model: 'hy-mt2-7b', variant: DEFAULT_LOCAL_MODEL_VARIANTS['hy-mt2-7b'] }
  fs.writeFileSync(path.join(profile, 'local-models.json'), JSON.stringify({
    version: 1, directory: store, revision: 'haas-subtitle-acceptance', downloadSource: 'official', selected: DEFAULT_LOCAL_MODEL_VARIANTS,
    usage: { subtitleRecognition: { model: 'kotoba', variant: DEFAULT_LOCAL_MODEL_VARIANTS.kotoba },
      subtitleTranslation: translationRef, textTranslation: { ...translationRef, mode: 'local' } }
  }))
  report.checks.install = true
  const media = path.join(profile, 'media')
  fs.mkdirSync(media)
  const videos = ['playback', 'batch-one', 'batch-two'].map(name => path.join(media, name + '.mkv'))
  for (const [index, video] of videos.entries()) {
    const encoded = spawnSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x132943:s=960x540:r=24',
      '-stream_loop', '-1', '-i', audio, '-t', index === 0 ? '96' : '15', '-map', '0:v', '-map', '1:a',
      '-c:v', 'mpeg4', '-q:v', '3', '-c:a', 'pcm_s16le', '-metadata:s:a:0', 'language=jpn', '-y', video],
    { windowsHide: true, timeout: 45000, encoding: 'utf8' })
    assert.equal(encoded.status, 0, encoded.stderr)
  }
  const [playback, ...batch] = seedAcceptanceCatalog(profile, videos)
  application = await launchAcceptance(profile, 'haas-subtitle-application.log')
  const page = await application.firstWindow()
  await page.waitForFunction(() => window.api?.playback)
  const models = () => page.evaluate(() => window.api.settings.getLocalModels())
  const initial = await models()
  assert.equal(initial.usage.subtitleRecognition.model, 'kotoba')
  assert.equal(initial.models.find(item => item.id === 'haas-ja-v1.0')?.installed, true)
  await page.evaluate(() => { location.hash = '/settings/models/local' })
  const haasGroup = page.getByRole('region', { name: 'Haas 语音识别模型', exact: true })
  await haasGroup.getByRole('button', { name: 'Haas-ja-v1.0 精度列表' }).waitFor()
  assert.equal(await page.getByRole('region', { name: 'Whisper 语音识别模型', exact: true }).getByRole('button', { name: 'Haas-ja-v1.0 精度列表' }).count(), 0)
  await haasGroup.evaluate(element => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: path.join(artifacts, 'haas-speech.png') })
  const window = await application.browserWindow(page)
  await window.evaluate(native => { native.unmaximize(); native.setContentSize(1000, 760) })
  await haasGroup.evaluate(element => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: path.join(artifacts, 'haas-speech-narrow.png') })
  await page.evaluate(() => { location.hash = '/settings/models/usage#ai-subtitles' })
  const choice = page.getByRole('button', { name: '语音识别模型', exact: true })
  assert.match(await choice.textContent(), /Kotoba Whisper/)
  await choice.click()
  await page.getByRole('option', { name: 'Haas-ja-v1.0', exact: true }).click()
  await page.locator('#ai-subtitles').getByRole('button', { name: '保存', exact: true }).click()
  const chosen = await waitForValue(models, value => value.usage.subtitleRecognition.model === 'haas-ja-v1.0', 'Haas selected via UI')
  assert.equal(chosen.usage.subtitleRecognition.variant, 'haas-ja-v1.0-q4_k')
  report.checks.modelPage = true
  await window.evaluate(native => native.maximize())
  await page.evaluate(() => { location.hash = '/' })

  // Hold the first real request after PCM reaches the worker. This makes the
  // seek deterministic and exercises the native cancellation reply over stdin.
  await application.evaluate(() => {
    const cp = process.getBuiltinModule('node:child_process')
    const spawn = cp.spawn
    const events = []
    globalThis.haasAcceptanceEvents = events
    cp.spawn = function (executable, args, options) {
      if (!/speech\.exe$/i.test(executable) || args[0] !== 'worker') {
        return spawn.call(this, executable, args, options)
      }
      const child = spawn.call(this, executable, args, options)
      const pid = child.pid
      events.push({ phase: 'spawn', pid, device: args[args.indexOf('--device') + 1] })
      let output = '', realAudio = false
      child.stdout.setEncoding('utf8').on('data', text => {
        const lines = (output + text).split('\n')
        output = lines.pop()
        for (const line of lines) {
          const value = JSON.parse(line)
          if (value.type === 'ready' || value.type === 'cancelled' || value.type === 'end') {
            events.push({ phase: value.type, pid, id: value.id })
          }
        }
      })
      const write = child.stdin.write
      child.stdin.write = function (line, ...args) {
        const value = JSON.parse(String(line))
        if (value.type === 'chunk' && value.seq === 0) realAudio = value.pcm.length > 30000
        if (value.type === 'transcribe' && realAudio && !events.some(event => event.phase === 'held')) {
          events.push({ phase: 'held', pid, id: value.id })
          return true
        }
        if (['cancel', 'transcribe'].includes(value.type)) {
          events.push({ phase: value.type, pid, id: value.id })
        }
        return write.call(this, line, ...args)
      }
      child.once('close', () => events.push({ phase: 'close', pid }))
      return child
    }
  })
  const history = () => application.evaluate(() => globalThis.haasAcceptanceEvents)
  const open = await page.evaluate(target => window.api.playback.open(target), playback)
  assert.equal(open.ok, true, JSON.stringify(open))
  const playing = await waitForState(page, value => value?.phase === 'playing' && value.seekable, 'playback starts')
  const id = playing.sessionId
  const control = command => page.evaluate(({ id, command }) => window.api.playback.control(id, command), { id, command })
  const ai = command => page.evaluate(({ id, command }) => window.api.playback.aiSubtitleCommand(id, command), { id, command })
  const snapshot = () => page.evaluate(() => window.api.playback.aiSubtitleSnapshot())
  await ai({ action: 'start' })
  const next = await waitForValue(history, items => items.some(item => item.phase === 'held'), 'real Haas worker receives audio', 45000)
  const first = next.find(item => item.phase === 'held')
  assert.equal((await snapshot()).activeStart, 0, 'first production ASR is working on the starting chunk')
  await control({ kind: 'seek', seconds: 77 })
  const cancelled = await waitForValue(history, items => items.some(item => item.pid === first.pid && item.id === first.id && item.phase === 'cancel')
    && items.some(item => item.pid === first.pid && item.id === first.id && item.phase === 'cancelled'), 'seek cancels the pending worker request', 15000)
  await waitForValue(snapshot, value => value.recognizedUntil >= 90 && !value.error, 'destination chunk is recognized', 90000)
  const afterSeek = await waitForState(page, value => !value.seeking && value.position >= 77, 'seek completes')
  const taskId = (await snapshot()).taskId
  assert.ok(taskId, 'playback must subscribe to the durable subtitle task')
  const checkpoints = path.join(profile, 'subtitle-tasks', taskId, 'chunks')
  const [cacheKey] = fs.readdirSync(checkpoints, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  assert.ok(cacheKey, 'recognition must persist its result')
  const { cues } = JSON.parse(fs.readFileSync(path.join(checkpoints, cacheKey, '2.json'), 'utf8'))
  const dialogue = cues.find(cue => cue.start >= 60 && cue.end <= 90 && cue.end - cue.start >= 1)
  assert.ok(dialogue, 'destination chunk must contain Japanese dialogue')
  const dialoguePosition = (dialogue.start + dialogue.end) / 2
  await control({ kind: 'pause', paused: true })
  await control({ kind: 'seek', seconds: dialoguePosition })
  await waitForState(page, value => !value.seeking && Math.abs(value.position - dialoguePosition) < 0.25, 'pause on destination dialogue')
  await ai({ action: 'display', value: 'japanese' })
  await delay(250)
  const frame = await captureAcceptanceFrame(application, artifacts, 'haas-playback', { whiteBounds: true })
  assert.ok((frame.whiteBounds?.pixels ?? frame.whitePixels ?? 0) > 50, 'rendered subtitle pixels required')
  await waitForValue(snapshot, value => value.translatedUntil >= 90 && !value.error, 'destination chunk is translated', 120000)
  await ai({ action: 'display', value: 'bilingual' })
  await delay(250)
  const bilingual = await captureAcceptanceFrame(application, artifacts, 'haas-playback-bilingual', { whiteBounds: true })
  assert.notEqual(bilingual.sha256, frame.sha256, 'translated content changes the video overlay')
  const displayed = await snapshot()
  report.checks.playback = { seekPosition: afterSeek.position, recognizedUntil: displayed.recognizedUntil,
    translatedUntil: displayed.translatedUntil, frame, bilingual }
  report.checks.seekCancellation = cancelled.filter(item => item.pid === first.pid)
  await ai({ action: 'stop' })
  await control({ kind: 'stop' })
  await waitForState(page, value => value === null, 'playback closed before background batch')

  const result = await page.evaluate(async items => {
    const player = window.api.playback
    const context = await player.batchSubtitleContext()
    const entries = []
    for (const { libraryId, videoId, resourceId } of items) {
      const row = await player.batchSubtitlePreview(context, libraryId, videoId, resourceId)
      if (row.error || row.suggestedAudio == null) throw new Error(JSON.stringify(row))
      entries.push({ videoId, resourceId, signature: row.signature, audioIndex: row.suggestedAudio })
    }
    return player.batchSubtitleSubmit(context, items[0].libraryId, 'japanese', entries)
  }, batch)
  assert.deepEqual(result.map(item => item.outcome), ['queued', 'queued'])
  const submitted = new Set(batch.map(target => target.videoId))
  const tasks = await waitForValue(() => page.evaluate(() => window.api.playback.subtitleTasks()), value =>
    value.tasks.filter(task => submitted.has(task.target.videoId) && task.status === 'completed').length === 2,
  'two batch files are saved', 120000)
  const outputs = videos.slice(1).map(video => video.replace(/\.mkv$/, '.ja.ai.ass'))
  for (const filename of outputs) assert.match(fs.readFileSync(filename, 'utf8'), /^Dialogue: .*\p{Script=Hiragana}/mu)
  report.checks.batch = tasks.tasks.filter(task => submitted.has(task.target.videoId))
  const workerEvents = (await history()).slice(next.findIndex(item => item.phase === 'held'))
  assert.ok(workerEvents.filter(item => item.pid === first.pid && item.phase === 'end').length >= 3)
  assert.ok(workerEvents.every(item => item.pid === first.pid), 'playback and both background jobs reuse one worker')
  report.checks.resident = { pid: first.pid, device: next.find(item => item.phase === 'spawn' && item.pid === first.pid).device,
    completed: workerEvents.filter(item => item.phase === 'end').length }
  await waitForValue(models, value => !value.models.find(item => item.id === 'haas-ja-v1.0').inUse, 'subtitle leases released')
  await page.evaluate(() => window.api.settings.localModelCommand({ action: 'acceleration', policy: { mode: 'cpu' } }))
  const stopped = await waitForValue(history, items => items.some(item => item.pid === first.pid && item.phase === 'close'),
    'changing device reaps the old worker', 15000)
  report.checks.workerClosed = stopped.some(item => item.pid === first.pid && item.phase === 'close')
  report.status = 'pass'
} catch (error) {
  report.status = 'failed'; report.failure = error.stack ?? String(error)
  if (application) report.processes = await application.evaluate(() => globalThis.haasAcceptanceEvents).catch(() => null)
  throw error
} finally {
  if (application) recordAcceptanceCleanup(report, await closeAcceptance(application))
  fs.writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ report: path.join(artifacts, 'report.json'), status: report.status }))
}
