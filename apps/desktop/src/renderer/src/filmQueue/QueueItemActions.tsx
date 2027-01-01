import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Film, Settings2 } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { canPlayBuiltinResource } from '@shared/desktop/playback'
import type { FilmQueueRow } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { navigateToVideoDetail } from '../listView/listNavigation'
import { UI_ICON, UI_ICON_MD } from '../components/iconDefaults'
import { formatVideoQuality } from '../components/videoResourcePresentation'
import Modal from '../components/Modal'
import EmptyState from '../components/EmptyState'
import { useFilmCommand } from './useFilmCommand'
import controls from './QueueControls.module.css'

export interface QueueMenuItem { label: string; run: () => void; danger?: boolean }

export function useQueueItemActions(catalogId: string, showDetail?: (row: FilmQueueRow) => void) {
  const [version, setVersion] = useState<FilmQueueRow>()
  const command = useFilmCommand()
  const navigate = useNavigate()
  const location = useLocation()
  function menu(row: FilmQueueRow): QueueMenuItem[] {
    const videoIds = [row.videoId]
    return [
      { label: '播放', run: () => void command({ action: 'pick', videoId: row.videoId }) },
      { label: '下一部播放', run: () => void command({ action: 'playNext', videoIds }) },
      { label: '查看详情', run: () => showDetail ? showDetail(row)
        : navigateToVideoDetail(navigate, location, row.videoId, { libraryId: row.libraryId ?? undefined }) },
      { label: '更换版本', run: () => setVersion(row) },
      { label: '移至队首', run: () => void command({ action: 'move', videoIds, beforeId: 'start' }) },
      { label: '移至队尾', run: () => void command({ action: 'move', videoIds, beforeId: null }) },
      { label: '移出队列', danger: true, run: () => void command({ action: 'remove', videoIds }) }
    ]
  }
  const dialog = version && <VersionDialog row={version} catalogId={catalogId} close={() => setVersion(undefined)} />
  return { menu, dialog }
}

function VersionDialog({ row, catalogId, close }: { row: FilmQueueRow; catalogId: string; close: () => void }) {
  const { videoId, libraryId } = row
  const command = useFilmCommand()
  const [busy, setBusy] = useState(false)
  const video = useQuery({
    queryKey: ['queue-versions', catalogId, libraryId, videoId],
    queryFn: () => libraryId ? api.videos.get({ kind: 'library', libraryId }, videoId) : null, gcTime: 0
  })
  const groups = groupPlayback(video.data?.resources.filter(canPlayBuiltinResource) ?? [])
  const choose = async (resourceId?: number) => {
    setBusy(true)
    if (await command({ action: 'version', entry: { libraryId, videoId, ...(resourceId && { resourceId }) } })) close()
    else setBusy(false)
  }
  return <Modal title="更换版本" subtitle={row.code || row.title || '当前影片'} size="sm" hideActions closeDisabled={busy} onCancel={close}>
    {video.isPending ? <EmptyState variant="modal" loading /> : !groups.length ? <EmptyState variant="compact"
      title={video.error ? '读取版本失败' : '当前媒体库没有可播放的版本'} /> :
      <div className={controls.versions}>
        <button type="button" disabled={busy} aria-pressed={!row.resourceId} onClick={() => choose()}>
          <Settings2 {...UI_ICON} /><span>跟随默认版本</span>{!row.resourceId && <Check {...UI_ICON_MD} />}
        </button>
        {groups.map((group, index) => {
          const first = group[0]
          const pinned = group.some(item => item.id === row.resourceId)
          const unavailable = !!first.is_missing || (first.part_number ?? 1) !== 1
          const info = [formatVideoQuality(first.quality), group.length > 1 && `${group.length} 盘`, unavailable && '不可用'].filter(Boolean)
          const title = playbackTitle(group, index)
          return <button type="button" key={first.id} aria-pressed={pinned} disabled={busy || unavailable} onClick={() => choose(first.id)}>
            <Film {...UI_ICON} /><span title={title}>{title}</span>
            {!!info.length && <small data-unavailable={unavailable || undefined}>{info.join(' · ')}</small>}
            {pinned && <Check {...UI_ICON_MD} />}
          </button>
        })}
      </div>}
  </Modal>
}
