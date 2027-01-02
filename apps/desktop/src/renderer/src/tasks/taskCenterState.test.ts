import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SubtitleTaskView } from '@shared/desktop/subtitleTasks'
import { matchesSubtitleFilter, subtitleCoverage, subtitleIsRunning, subtitleNeedsAttention, subtitleProgress } from './taskCenterState'
import { parseScanTaskLibrary, parseTaskTab, scanAuditPendingCenterPath, scanTaskDetailPath, taskCenterPath } from './taskCenterRoutes'

test('task categories preserve pending deep links and normalize unknown category values', () => {
  assert.equal(taskCenterPath('pending'), '/pending')
  assert.equal(taskCenterPath(), '/tasks')
  assert.equal(taskCenterPath('subtitles', 'attention'), '/tasks?tab=subtitles&status=attention')
  assert.equal(parseTaskTab('?tab=subtitles&status=attention'), 'subtitles')
  assert.equal(taskCenterPath('notes'), '/tasks?tab=notes')
  assert.equal(taskCenterPath('notes', 'drafts'), '/tasks?tab=notes&status=drafts')
  assert.equal(parseTaskTab('?tab=notes&status=review'), 'notes')
  assert.equal(parseTaskTab('?tab=unknown'), 'overview')
})

test('attention and running totals exclude user-paused and queued subtitle jobs', () => {
  const statuses = ['running', 'queued', 'paused', 'failed', 'awaiting-save', 'partial', 'saving', 'completed'] as const
  const tasks = statuses.map(status => ({ status }))
  assert.deepEqual(tasks.filter(subtitleNeedsAttention).map(task => task.status), ['failed', 'awaiting-save', 'partial'])
  assert.deepEqual(tasks.filter(subtitleIsRunning).map(task => task.status), ['running', 'saving'])
  assert.deepEqual(tasks.filter(task => matchesSubtitleFilter(task, 'active')).map(task => task.status), ['running', 'queued', 'paused', 'saving'])
  assert.deepEqual(tasks.filter(task => matchesSubtitleFilter(task, 'finished')).map(task => task.status), ['completed'])
})

test('bilingual progress does not claim recognition alone completes the subtitle', () => {
  const task = { duration: 100, recognizedSeconds: 100, translatedSeconds: 42, output: 'bilingual' } as SubtitleTaskView
  assert.equal(subtitleProgress(task), 42)
  assert.equal(subtitleProgress({ ...task, output: 'japanese' }), 100)
  assert.equal(subtitleProgress({ ...task, duration: 0 }), null)
  assert.equal(subtitleProgress({ ...task, translatedSeconds: 200, recognizedSeconds: 200 }), 100)
})

test('accepting missing audio completes the task without changing coverage', () => {
  const task = { status: 'partial', audioWarning: '有缺段', duration: 1832, recognizedSeconds: 1802,
    translatedSeconds: 1802, output: 'bilingual' } as SubtitleTaskView
  assert.equal(subtitleProgress(task), 98)
  const accepted = { ...task, status: 'completed' as const }
  assert.equal(subtitleProgress(accepted), 100)
  assert.equal(subtitleCoverage(accepted), 98)
  assert.equal(subtitleProgress({ ...accepted, status: 'awaiting-save' }), 98)
})

test('scan details and pending links use the selected library only for scans', () => {
  assert.equal(scanTaskDetailPath(7), '/tasks?tab=scan&library=7')
  assert.equal(parseScanTaskLibrary('?tab=scan&library=7'), 7)
  for (const value of ['', '0', '-1', '1.5', '1e2', '9007199254740992']) {
    assert.equal(parseScanTaskLibrary(`?tab=scan&library=${value}`), null)
  }
  assert.equal(parseScanTaskLibrary('?tab=scrape&library=7'), null)
  assert.equal(scanAuditPendingCenterPath(7, { domain: 'scan', id: '4' }),
    '/pending?type=scan&item=scan%3A4&lib=7')
  assert.equal(scanAuditPendingCenterPath(7, { domain: 'scrape', id: '8' }),
    '/pending?type=scrape&item=scrape%3A8')
})
