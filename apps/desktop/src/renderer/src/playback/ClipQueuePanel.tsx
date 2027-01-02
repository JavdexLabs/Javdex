import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock3, GripVertical, ListMinus, ListPlus, SearchX } from 'lucide-react'
import type { ClipQueueMode, PlaybackClip, PlaybackControl } from '@shared/desktop/playback'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import SelectControl from '../components/SelectControl'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import ContinuousGrid from '../components/ContinuousGrid'
import { QueuePanelHeader, queueListLayout } from '../filmQueue/QueuePanelLayout'
import EmptyState from '../components/EmptyState'
import { useToast } from '../components/Toast'
import { useDebounce } from '../hooks/useDebounce'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import ClipPlaylistDialog from '../notes/ClipPlaylistDialog'
import { clipModes, useClipHistory } from '../notes/clipHistory'
import { QueuePosition } from '../filmQueue/FilmQueuePanel'
import { useQueueDrag } from '../filmQueue/useQueueReorder'
import styles from '../filmQueue/FilmQueuePanel.module.css'

export default function ClipQueuePanel({ catalogId, clip, sessionId, close, docked, fullscreen, phase }: {
  docked: boolean; fullscreen: boolean; phase: string
  catalogId: string; clip: PlaybackClip; sessionId: string; close(): void
}) {
  const panel = useRef<HTMLElement>(null)
  useInteractionLayer({ enabled: docked, rootRef: panel, onDismiss: close })
  const [search, setSearch] = useState('')
  const debounced = useDebounce(search.trim(), 160)
  const term = search.trim() ? debounced : ''
  const [saving, setSaving] = useState(false)
  const [location, locate] = useState(0)
  const index = clip.index ?? 0
  const initial = useRef(Math.max(0, index - 1))
  const total = clip.total ?? 0
  const toast = useToast()
  const history = useClipHistory(catalogId, clip.playlistId ?? 'temporary')
  const queueId = clip.queueId!
  const { data, error } = useQuery({
    queryKey: ['playback-queue', catalogId, queueId], queryFn: () => api.playback.noteQueue(sessionId),
    staleTime: Infinity, gcTime: 0, retry: false
  })
  // Intersect catalog text matches with this round, retaining absolute positions.
  // The queue snapshot and the clock never need the full notes or attachments.
  const matches = useQuery({
    queryKey: ['clip-queue-search', catalogId, term], enabled: !!term, retry: false, gcTime: 0,
    queryFn: async () => new Set((await api.notes.queue({ search: term })).map(row => row.id))
  })
  const rows = useMemo(() => (data?.notes ?? []).map((note, at) => ({ note, at })).filter(({ note }) =>
    !term || matches.data?.has(note.id) || 'title' in note && [note.title, note.videoTitle].some(value =>
      value?.toLocaleLowerCase().includes(term.toLocaleLowerCase()))), [data, matches.data, term])
  async function send(command: Extract<PlaybackControl, { kind: 'clip' }>) {
    try {
      await api.playback.control(sessionId, command)
      if (command.action === 'mode') history.setMode(command.mode)
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  const reorder = useQueueDrag(queueId + ':' + search, !!search, (from, before) => {
    const note = data?.notes[from]
    if (note) void send({ kind: 'clip', action: 'move', queueId, noteId: note.id,
      beforeId: before == null ? null : data?.notes[before]?.id ?? null })
  })
  const failure = error ?? matches.error
  const loading = !data || !!term && matches.isPending
  const layout = queueListLayout(docked, total, 60)
  return <aside ref={panel} data-queue-panel="" className={styles.panel} aria-label="播放队列"
    data-docked={docked || undefined} data-playback-overlay-surface={fullscreen || undefined}
    onKeyDown={event => { if (event.key.startsWith('Arrow')) event.stopPropagation() }}>
    <QueuePanelHeader clips index={index} total={total} matches={term && !loading ? rows.length : undefined}
      search={search} setSearch={setSearch} close={close} locate={() => {
        initial.current = Math.max(0, index - 1)
        locate(n => n + 1)
        setSearch('')
      }}>
      <div className={styles.clipTools}>
        <SelectControl aria-label="片段播放模式" value={clip.queueMode ?? 'sequential'}
          onChange={event => void send({ kind: 'clip', action: 'mode', mode: event.target.value as ClipQueueMode })}>
          {Object.entries(clipModes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </SelectControl>
        {data && !data.playlistId && <Button variant="ghost" size="sm" onClick={() => setSaving(true)}><ListPlus size={16} />保存队列为清单</Button>}
        <span className={styles.remaining}><Clock3 size={13} aria-hidden />剩余 {total - index - 1} 段
          {clip.remainingMs != null && ' · ' + formatNoteTime(clip.remainingMs)}</span>
      </div>
    </QueuePanelHeader>
    <div className={styles.list} style={layout.style} ref={reorder.scroll} {...reorder.handlers}>
      {failure ? <span role="alert">{failure.message}</span> : !rows.length
        ? <EmptyState variant="fill" loading={loading} icon={<SearchX size={16} />}
          title={loading ? '读取中' : '没有匹配的片段'} />
        : <ContinuousGrid scrollRef={reorder.scroll} remember={false} initialIndex={term ? 0 : initial.current}
          scope={JSON.stringify([catalogId, term, location])} label="片段播放顺序" {...layout.grid}
          window={{ total: rows.length, getItem: i => rows[i], findIndex: fn => rows.findIndex(fn),
            onVisibleRange() {}, retry() {}, loading: false, error: null }}
          itemKey={row => row.note.id} renderItem={({ note, at }) => {
            const title = ('title' in note && (note.title || note.videoTitle)) || '片段'
            const source = 'videoTitle' in note && note.videoTitle !== title ? note.videoTitle : null
            const current = at === index
            const reason = clip.failures?.find(item => item.index === at)?.reason
            const last = at === total - 1
            return <div className={styles.row} data-clip="" aria-current={current ? 'step' : undefined}
              data-film-row={at} data-last={last || undefined} data-filtered={!!search || undefined}
              data-drop={reorder.marker === at ? 'before' : last && reorder.marker === null ? 'after' : undefined}>
              <span className={styles.number} aria-hidden>
                <QueuePosition current={current} phase={phase} failure={reason} position={at + 1} />
              </span>
              {!search && <span className={styles.handle} title="拖动调序" aria-hidden onPointerDown={event => reorder.begin(event, at)}>
                <GripVertical size={16} />
              </span>}
              <button type="button" className={styles.play} aria-label={'第 ' + (at + 1) + ' 段 ' + title}
                aria-description={reason || [source, 'startMs' in note && noteTimes(note)].filter(Boolean).join(' · ')}
                onClick={() => send({ kind: 'clip', action: 'pick', queueId, noteId: note.id })}>
                <span className={styles.info}>
                  <span className={styles.title} title={title}><strong>{title}</strong></span>
                  <span className={styles.subtitle}>
                    {reason ? <span className={styles.warning} title={reason}>{reason}</span> : <>
                      {'startMs' in note && <time>{noteTimes(note)}</time>}
                      {source && <span className={styles.version} title={source}>{source}</span>}
                    </>}
                  </span>
                </span>
              </button>
              <IconButton label={'移出第 ' + (at + 1) + ' 段'} title="移出队列" icon={<ListMinus />}
                onClick={() => send({ kind: 'clip', action: 'remove', queueId, noteId: note.id })} />
            </div>
          }} />}
    </div>
    {data && saving && <ClipPlaylistDialog ids={data.originalIds ?? data.notes.map(note => note.id)} catalogId={data.catalogId}
      close={saved => { setSaving(false); if (saved) toast.show('已保存片段清单', 'success') }} />}
  </aside>
}
