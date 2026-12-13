import type { LibraryScanProgressEvent, LibraryScanSummary, ScanCompletionResult } from '@shared/libraryTypes'
import type { MediaLibrarySummary } from '@shared/mediaLibraryTypes'

export const SCAN_TRIGGER_LABEL: Record<LibraryScanSummary['trigger'], string> = {
  manual: '手动',
  startup: '启动后',
  interval: '定时',
  resume: '唤醒后'
}

export function scanCompletionNotice(
  library: Pick<MediaLibrarySummary, 'name' | 'activeRootCount'>,
  result: Pick<ScanCompletionResult, 'cancelled' | 'failed' | 'offlineFolders' | 'imported'>
): { message: string; tone: 'info' | 'success' } {
  const name = `「${library.name}」`
  if (result.cancelled) return { message: `${name}扫描已取消`, tone: 'info' }
  if (result.failed || result.offlineFolders.length) {
    return { message: `${name}扫描结束，部分文件或目录未能处理，请在任务中心查看扫描明细`, tone: 'info' }
  }
  return {
    message: library.activeRootCount ? `${name}扫描完成，新导入 ${result.imported} 部` : `${name}清理完成`,
    tone: 'success'
  }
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
