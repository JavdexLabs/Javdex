import type { LibraryScanProgressEvent, LibraryScanSummary } from '@shared/libraryTypes'

export const SCAN_TRIGGER_LABEL: Record<LibraryScanSummary['trigger'], string> = {
  manual: '手动',
  startup: '启动后',
  interval: '定时',
  resume: '唤醒后'
}

export function formatScanTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false })
}

/** Strict event gate shared by scan subscriptions and contract tests. */
export function matchesMediaLibraryScanRun(
  libraryId: number,
  activeRunId: string | null,
  event: Pick<LibraryScanProgressEvent, 'libraryId' | 'runId'>
): boolean {
  return (
    event.libraryId === libraryId &&
    (activeRunId == null || event.runId === activeRunId)
  )
}
