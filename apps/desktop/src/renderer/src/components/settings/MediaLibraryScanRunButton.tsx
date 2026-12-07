import SettingsActionLabel from './SettingsActionLabel'
import { Play, Square } from 'lucide-react'
import type { MediaLibrarySummary } from '@shared/mediaLibraryTypes'
import Button from '../Button'
import { UI_ICON_SM } from '../iconDefaults'
import type { MediaLibraryScanController } from '../../hooks/useMediaLibraryScanController'
import { canRunMediaLibraryScan } from '../../mediaLibrarySettingsState'

export default function MediaLibraryScanRunButton({
  scan,
  library,
  formDisabled,
  className
}: {
  scan: Pick<MediaLibraryScanController, 'running' | 'cancelling' | 'activeRunId' | 'start' | 'cancel'>
  library: Pick<MediaLibrarySummary, 'status' | 'activeRootCount' | 'pendingCleanupJobCount'>
  formDisabled: boolean
  className?: string
}): JSX.Element {
  const canRun = canRunMediaLibraryScan(library)
  const cleanupOnly = library.activeRootCount === 0 && library.pendingCleanupJobCount > 0
  return (
    <Button
      className={className}
      type="button"
      variant={scan.running || !canRun ? 'default' : 'primary'}
      disabled={
        scan.running
          ? scan.cancelling || !scan.activeRunId
          : formDisabled || !canRun
      }
      title={
        !scan.running && !canRun
          ? '请先添加或启用来源目录'
          : undefined
      }
      onClick={() => void (scan.running ? scan.cancel() : scan.start())}
    >
      {scan.running ? (
        <Square {...UI_ICON_SM} aria-hidden />
      ) : (
        <Play {...UI_ICON_SM} aria-hidden />
      )}
      <SettingsActionLabel reserve="扫描并导入">{scan.running
        ? scan.cancelling
          ? '正在取消…'
          : '取消扫描'
        : cleanupOnly
          ? '执行待清理'
          : '扫描并导入'}</SettingsActionLabel>
    </Button>
  )
}
