import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { GripVertical, ListMinus, LocateFixed, X } from 'lucide-react'
import type { ClipQueueMode, PlaybackClip, PlaybackControl } from '@shared/desktop/playback'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import SelectControl from '../components/SelectControl'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import ContinuousGrid from '../components/ContinuousGrid'
import SearchInput from '../components/SearchInput'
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
  return <aside ref={panel} data-queue-panel="" className={styles.panel} aria-label="播放队列"
    data-docked={docked || undefined} data-playback-overlay-surface={fullscreen || undefined}
    onKeyDown={event => { if (event.key.startsWith('Arrow')) event.stopPropagation() }}>
    <div className={styles.header}>
      <strong>片段队列</strong>
      <span>{index + 1} / {total}</span>
      {term && <span>匹配 {rows.length} 段</span>}
      {search && <IconButton label="清空搜索" icon={<X />} onClick={() => setSearch('')} />}
      <IconButton label="定位当前片段" icon={<LocateFixed />} onClick={() => {
        initial.current = Math.max(0, index - 1)
        locate(n => n + 1)
        setSearch('')
      }} />
      <IconButton label="关闭队列" onClick={close} icon={<X />} />
    </div>
    <div className={styles.tools}>
      <SearchInput aria-label="搜索队列片段" placeholder="搜索片段、备注、影片或番号" variant="toolbar" fullWidth
        value={search} onChange={event => setSearch(event.target.value)} />
      <div className={styles.clipTools}>
        <SelectControl aria-label="片段播放模式" value={clip.queueMode ?? 'sequential'}
          onChange={event => void send({ kind: 'clip', action: 'mode', mode: event.target.value as ClipQueueMode })}>
          {Object.entries(clipModes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </SelectControl>
        {data && !data.playlistId && <Button variant="ghost" size="sm" onClick={() => setSaving(true)}>保存队列为清单</Button>}
      </div>
      <span className={styles.subtitle}>剩余 {total - index - 1} 段
        {clip.remainingMs != null && ' · ' + formatNoteTime(clip.remainingMs)}</span>
    </div>
    <div className={styles.list} ref={reorder.scroll} {...reorder.handlers}>
      {failure ? <span role="alert">{failure.message}</span> : !rows.length
        ? <EmptyState variant="fill" loading={loading} title={loading ? '读取中' : '没有匹配的片段'} />
        : <ContinuousGrid scrollRef={reorder.scroll} remember={false} initialIndex={term ? 0 : initial.current}
          scope={JSON.stringify([catalogId, term, location])} label="片段播放顺序" itemHeight={60} gap={2}
          window={{ total: rows.length, getItem: i => rows[i], findIndex: fn => rows.findIndex(fn),
            onVisibleRange() {}, retry() {}, loading: false, error: null }}
          itemKey={row => row.note.id} renderItem={({ note, at }) => {
            const title = ('title' in note && (note.title || note.videoTitle)) || '片段'
            const current = at === index
            const reason = clip.failures?.find(item => item.index === at)?.reason
            const last = at === total - 1
            return <div className={styles.row} aria-current={current ? 'step' : undefined}
              data-film-row={at} data-last={last || undefined} data-filtered={!!search || undefined}
              data-drop={reorder.marker === at ? 'before' : last && reorder.marker === null ? 'after' : undefined}>
              <span className={styles.number} aria-hidden>
                <QueuePosition current={current} phase={phase} failure={reason} position={at + 1} />
              </span>
              {!search && <span className={styles.handle} title="拖动调序" aria-hidden onPointerDown={event => reorder.begin(event, at)}>
                <GripVertical size={16} />
              </span>}
              <button type="button" className={styles.play} aria-label={'第 ' + (at + 1) + ' 段 ' + title}
                onClick={() => send({ kind: 'clip', action: 'pick', queueId, noteId: note.id })}>
                <span className={styles.info}>
                  <span className={styles.title}><strong>{title}</strong></span>
                  <span className={styles.subtitle}>{reason || ('startMs' in note && noteTimes(note))}</span>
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
