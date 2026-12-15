import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PlaybackSource } from '../playbackSource'
import type { AiRuntimePaths } from '../../services/localModels/runtimeInstaller'
import { SubtitleStreamTimeout } from './strmSubtitleSource'
import { probeSubtitleTracks, readAudio, subtitleProbeKey } from './subtitleProbe'

test('inspection and inference reuse complete metadata only within the same source revision and TTL', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const paths = { ffprobe: 'probe-fixture' } as AiRuntimePaths
  let probes = 0
  const audio = { index: 2, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'jpn' } }
  const run = async () => {
    probes++
    return JSON.stringify({ format: { duration: '90', start_time: '3' }, streams: [{ ...audio, start_time: '5', duration: '70' }] })
  }
  const source = { mode: 'local', identityKey: 'catalog', fileIdentity: 'original', revision: '1', resumeKey: 'test' } as PlaybackSource
  const get = (media = source, anchor?: string, signal = new AbortController().signal) =>
    probeSubtitleTracks(run, paths, '/sample', signal, undefined, subtitleProbeKey(media, anchor))
  for (let i = 0; i < 3; i++) {
    const data = await get()
    assert.equal(data.tracks[0].identity, JSON.stringify(audio))
    assert.deepEqual(data.tracks[0].range, { start: 2, end: 72 })
    assert.equal(data.duration, 90)
  }
  assert.equal(probes, 1)
  await assert.rejects(get(source, undefined, AbortSignal.abort()), { name: 'AbortError' })
  await get({ ...source, fileIdentity: 'changed' })
  await get({ ...source, identityKey: 'switched' })
  await get(source, 'other-anchor')
  assert.equal(probes, 4)
  t.mock.timers.tick(61000)
  await get()
  assert.equal(probes, 5)
  assert.equal(subtitleProbeKey({ ...source, mode: 'remote' }), undefined)
  assert.notEqual(subtitleProbeKey({ ...source, mode: 'strm', locator: 'https://one.test' }),
    subtitleProbeKey({ ...source, mode: 'strm', locator: 'https://two.test' }))
})

test('remote grant timeouts allow shorter audio windows without retrying local files or other errors', async () => {
  const signal = new AbortController().signal
  const timeout = new Error('本地模型任务超时')
  const extract = (locator: string, error: Error) => readAudio(async () => { throw error }, 'ffmpeg', locator, () => [], signal, 45000)
  await assert.rejects(extract('http://127.0.0.1/grant', timeout), SubtitleStreamTimeout)
  await assert.rejects(extract('/local.mp4', timeout), error => error === timeout)
  const other = new Error('decoder failed')
  await assert.rejects(extract('http://127.0.0.1/grant', other), error => error === other)
})
