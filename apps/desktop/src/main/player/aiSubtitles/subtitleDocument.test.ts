import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderedCues, parseWhisperCues, renderSubtitleAss, renderSubtitleSrt, subtitleCues } from './subtitleDocument'

test('chunk context timestamps return to media time and boundary cues belong to one chunk', () => {
  const input = { transcription: [{ offsets: { from: 1000, to: 5000 }, text: '前の台詞' },
    { offsets: { from: 4000, to: 7000 }, text: 'こんにちは' },
    { offsets: { from: 33000, to: 35000 }, text: '次の台詞' }] }
  const first = parseWhisperCues(input, { from: 27 }, 30, 60)
  const second = parseWhisperCues(input, { from: 27 }, 60, 90)
  assert.deepEqual(first, [{ start: 28, end: 32, japanese: '前の台詞' }, { start: 31, end: 34, japanese: 'こんにちは' }])
  assert.deepEqual(second, [{ start: 60, end: 62, japanese: '次の台詞' }])
})

test('valid model text survives absent offsets without changing time anchors or reading past the movie', () => {
  let estimates = 0
  const input = { transcription: [
    { timestamps: { from: '00:00:03,500', to: '00:00:04.000' }, text: '一' },
    { text: '二' }, { text: '[BLANK_AUDIO]' }, { offsets: { from: 5000, to: 5000 }, text: '三' },
    { offsets: { from: 8000, to: 12000 }, text: '四' }
  ] }
  assert.deepEqual(parseWhisperCues(input, { from: 27, mediaEnd: 37 }, 30, 37, () => { estimates++ }), [
    { start: 30.5, end: 31, japanese: '一' }, { start: 31, end: 32, japanese: '二' },
    { start: 32, end: 35, japanese: '三' }, { start: 35, end: 37, japanese: '四' }
  ])
  assert.equal(estimates, 1)
})

test('punctuation with no duration stays with its sentence, never becoming dialogue after the boundary', () => {
  const rows = [
    { start: 0.724, end: 1.604, text: '前' }, { start: 1.604, end: 1.604, text: '。' },
    { start: 8.212, end: 8.372, text: '次' }, { start: 8.372, end: 8.372, text: '！' }
  ]
  assert.deepEqual(subtitleCues(rows, { from: 27 }, 30, 60, () => assert.fail('no estimated speech')),
    [{ start: 27 + 8.212, end: 27 + 8.372, japanese: '次！' }])
})

test('a missing end preserves onset and a second timestamp representation takes priority over guessing', () => {
  const input = { transcription: [
    { offsets: { from: 0, to: 0 }, timestamps: { from: '00:00:04,000', to: '00:00:05,000' }, text: '一' },
    { offsets: { from: 9000 }, text: '二' }
  ] }
  assert.deepEqual(parseWhisperCues(input, { from: 27 }, 30, 60), [
    { start: 31, end: 32, japanese: '一' }, { start: 36, end: 42, japanese: '二' }
  ])
})

test('untimed Haas segments share only the mapped speech region and keep the next valid onset', () => {
  let estimates = 0
  const cues = subtitleCues([
    { start: 1, end: 1, speechEnd: 1.5, text: '前' },
    { start: 4, end: 4, speechEnd: 6, text: '一' }, { start: 4, end: 4, speechEnd: 6, text: '二' },
    { start: 5, end: 5.5, text: '三' }, { start: 9, end: 9, speechEnd: 9.5, text: '四' }
  ], { from: 27, map: (a, b) => [a + 0.5, b + 0.5] }, 30, 60, () => { estimates++ })
  assert.deepEqual(cues, [
    { start: 31.5, end: 32, japanese: '一' }, { start: 32, end: 32.5, japanese: '二' },
    { start: 32.5, end: 33, japanese: '三' }, { start: 36.5, end: 37, japanese: '四' }
  ])
  assert.equal(estimates, 1)
})

test('text with no available interval stays in order on the adjacent sentence', () => {
  let estimates = 0
  const result = parseWhisperCues({ transcription: [
    { text: '一' }, { offsets: { from: 0, to: 1000 }, text: '二' }, { text: '三' }
  ] }, { from: 0 }, 0, 1, () => { estimates++ })
  assert.deepEqual(result, [{ start: 0, end: 1, japanese: '一二三' }])
  assert.equal(estimates, 1)
})

test('invalid Whisper responses are distinguishable from an empty transcript', () => {
  assert.deepEqual(parseWhisperCues({ transcription: [] }, { from: 0 }, 0, 30), [])
  for (const transcription of [null, [null], [{ offsets: { from: 0, to: 2000 } }], Array(1001).fill({ text: '一' })]) {
    assert.throws(() => parseWhisperCues({ transcription }, { from: 0 }, 0, 30), /日语识别结果/)
  }
})

test('SRT export uses media timestamps and the selected bilingual layout', () => {
  const cues = [{ start: 61.125, end: 63.5, japanese: 'こんにちは', chinese: '你好' }]
  assert.equal(renderSubtitleSrt(cues, 'bilingual'), '1\n00:01:01,125 --> 00:01:03,500\n你好\nこんにちは\n')
  assert.ok(!renderSubtitleSrt(cues, 'japanese').includes('你好'))
})
test('model text cannot inject ASS overrides or extra dialogue lines', () => {
  const value = renderSubtitleAss([{ start: 3670.12, end: 3674.5, japanese: '{\\pos(0,0)}日語\nDialogue: 0,evil', chinese: '中文' }], 'bilingual', 42)
  assert.equal(value.match(/^Dialogue:/gm)?.length, 1)
  assert.match(value, /1:01:10\.12,1:01:14\.50/)
  assert.ok(!value.includes('{\\pos'))
  assert.ok(value.includes('中文\\N{\\fs34}'))
})
test('missing translation preserves Japanese and repeated dialogue at different times remains', () => {
  const cues = [{ start: 0, end: 2, japanese: 'はい' }, { start: 0.2, end: 2.2, japanese: 'はい', chinese: '是' }, { start: 5, end: 7, japanese: 'はい' }]
  const merged = orderedCues(cues)
  assert.equal(merged.length, 2); assert.equal(merged[0].chinese, '是'); assert.equal(cues[0].chinese, undefined)
  assert.match(renderSubtitleAss(merged, 'chinese'), /はい/)
  assert.ok(!renderSubtitleAss(merged, 'japanese').includes('是'))
})
