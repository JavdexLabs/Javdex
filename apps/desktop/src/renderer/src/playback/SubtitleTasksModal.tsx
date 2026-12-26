import { lazy, Suspense, useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { PlaybackTarget } from '@shared/desktop/playback'
import { useDesktopSession } from '../desktop/DesktopSessionContext'

const SubtitleTasksDialog = lazy(() => import('./SubtitleTasksDialog'))

export default function SubtitleTasksModal({ target, startOnline, onClose, onOpenLocalModels, onOpenSources }: {
  target?: PlaybackTarget
  startOnline?: boolean
  onClose(): void
  onOpenSources?: () => void
  onOpenLocalModels?: () => void
}): JSX.Element {
  const libraryId = target?.libraryId, videoId = target?.videoId, resourceId = target?.resourceId
  const stableTarget = useMemo(() => libraryId != null && videoId != null && resourceId != null
    ? { libraryId, videoId, resourceId } : undefined, [libraryId, videoId, resourceId])
  const { session } = useDesktopSession()
  const scope = stableTarget ? `${session.mode}:${session.catalogId}:${session.generation}:${libraryId}:${videoId}:${resourceId}` : undefined
  return createPortal(
    <Suspense fallback={<span role="status">{target ? '正在打开字幕管理…' : '正在打开字幕任务…'}</span>}>
      <SubtitleTasksDialog key={scope} target={stableTarget} startOnline={startOnline} onClose={onClose}
        onOpenSources={onOpenSources} onOpenLocalModels={onOpenLocalModels} />
    </Suspense>,
    document.body
  )
}
