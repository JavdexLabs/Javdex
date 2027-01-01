import Button from '../components/Button'
import ClipPlaylistDialog from '../notes/ClipPlaylistDialog'
import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import type { PlaybackClip } from '@shared/desktop/playback'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import IconButton from '../components/IconButton'
import { useToast } from '../components/Toast'
import NotePager, { notePageSize } from '../notes/NotePager'
import { clipModes } from '../notes/clipHistory'
import styles from './PlaybackNotes.module.css'

export default function ClipQueuePanel({ clip, sessionId, close }: {
  clip: PlaybackClip; sessionId: string; close(): void
}) {
  const { data, error } = useQuery({
    queryKey: ['playback-queue', clip.queueId ?? sessionId], queryFn: () => api.playback.noteQueue(sessionId),
    staleTime: Infinity, gcTime: 0, retry: false
  })
  const [saving, setSaving] = useState(false)
  const [page, move] = useState<number>()
  const index = clip.index ?? 0
  const total = clip.total ?? 0
  const ref = useRef<HTMLDivElement>(null)
  const toast = useToast()
  useLayoutEffect(() => move(undefined), [index])
  useLayoutEffect(() => {
    if (page === undefined) ref.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'center' })
  }, [data, index, page])
  const offset = page ?? Math.floor(index / notePageSize) * notePageSize
  function pick(position: number) {
    void api.playback.control(sessionId, { kind: 'clip', action: 'pick', index: position })
      .catch(cause => toast.show(cause.message, 'error'))
  }
  return <aside aria-label="播放队列" className={styles.panel}>
    <div className={styles.panelHeader}>
      <strong>{clipModes[clip.queueMode ?? 'sequential']} · {index + 1} / {total}</strong>
      <IconButton label="关闭队列" onClick={close} icon={<X size={16} />} />
    </div>
    <span className={styles.queueSummary}>剩余 {total - index - 1} 段
      {clip.remainingMs != null && ' · ' + formatNoteTime(clip.remainingMs)}</span>
    <div className={styles.scroll} ref={ref}>
      {error && <span role="alert">{error.message}</span>}
      {data?.notes.slice(offset, offset + notePageSize).map((note, i) => {
        const at = offset + i
        const title = ('title' in note && (note.title || note.videoTitle)) || '片段'
        return <button key={at} className={styles.entry} type="button" aria-current={at === index ? 'step' : undefined}
          aria-label={`第 ${at + 1} 段 ${title}`} onClick={() => pick(at)}>
          <span>{at + 1}</span><span>{title}{'startMs' in note && <small>{noteTimes(note)}</small>}</span>
        </button>
      })}
    </div>
    <NotePager total={total} offset={offset} move={move} />
    {data && !data.playlistId && <Button size="sm" onClick={() => setSaving(true)}>保存队列为清单</Button>}
    {data && saving && <ClipPlaylistDialog ids={data.notes.map(note => note.id)} catalogId={data.catalogId}
      close={saved => { setSaving(false); if (saved) toast.show('已保存片段清单', 'success') }} />}
  </aside>
}
