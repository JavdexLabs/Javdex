import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X, ChartNoAxesGantt, MessageSquareText } from 'lucide-react'
import type { VideoNote } from '@shared/videoNotes'
import type { VideoResourceDetail } from '@shared/videoTypes'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import SelectControl from '../components/SelectControl'
import IconButton from '../components/IconButton'
import NotePager, { notePageSize } from '../notes/NotePager'
import { useNotePage } from '../notes/noteQueries'
import NoteList from '../notes/NoteList'
import { useDiscMarkers, atPosition } from './PlaybackMarkers'
import styles from './PlaybackNotes.module.css'

interface Context {
  catalogId: string
  state: PlaybackSnapshot
  onEdit?(note: VideoNote): void
}

function DiscNotes({ catalogId, state, resource, onEdit }: Context & { resource: VideoResourceDetail }) {
  const query = useDiscMarkers(catalogId, state.target.videoId, resource.id)
  const active = resource.id === state.target.resourceId
  const positionMs = active ? Math.round((state.position ?? -1) * 1000) : -1
  const [page, setPage] = useState<number>()
  const items = query.data ?? []
  const first = active ? items.findIndex(note => atPosition(note, positionMs)) : -1
  const offset = page ?? Math.max(0, Math.floor(first / notePageSize)) * notePageSize
  const root = useRef<HTMLElement>(null)
  const ready = query.isSuccess
  useLayoutEffect(() => {
    if (!active || !ready || page !== undefined || !root.current) return
    const hit = root.current.querySelector('article[aria-current="time"]')
    if (hit) hit.scrollIntoView({ block: 'center' })
    else root.current.scrollIntoView({ block: 'nearest' })
  }, [active, ready, offset, page])
  return <section ref={root} className={styles.disc}>
    <div className={styles.discHead}>
      <strong>{resource.part_number ? 'CD' + resource.part_number : '单盘'}</strong>
      {active && <span className={styles.activeDisc}>当前盘</span>}
      {ready && <span className={styles.discCount}>{items.length ? items.length + ' 条' : '暂无片段笔记'}</span>}
    </div>
    {query.error && <div role="alert">{query.error.message}</div>}
    {!!items.length && <NoteList inPlayer catalogId={catalogId} items={items.slice(offset, offset + notePageSize)}
      onEdit={active ? onEdit : undefined} active={note => atPosition(note, positionMs)} />}
    <NotePager total={items.length} offset={offset} move={setPage} />
  </section>
}

function FilmNotes({ catalogId, state }: Context) {
  const [offset, move] = useState(0)
  const { data, error } = useNotePage(catalogId, { videoId: state.target.videoId, kind: 'film', offset, limit: notePageSize })
  return <>
    {error && <div role="alert">{error.message}</div>}
    {data?.total === 0 && <span className={styles.empty}>暂无影片笔记</span>}
    {data && <><NoteList inPlayer catalogId={catalogId} items={data.items} />
      <NotePager total={data.total} offset={offset} move={move} /></>}
  </>
}

export default function PlaybackNotePanel({ catalogId, state, resources, close, onEdit, showTrack, showSummary, toggleTrack, toggleSummary }: Context & {
  showTrack: boolean; showSummary: boolean; toggleTrack(): void; toggleSummary(): void
  resources: VideoResourceDetail[]; close(): void
}) {
  const [film, setFilm] = useState(false)
  const [selected, setSelected] = useState(state.target.resourceId)
  const versions = useMemo(() => groupPlayback(resources.filter(row =>
    row.video_id === state.target.videoId && row.library_id === state.target.libraryId
  )), [resources, state.target.libraryId, state.target.videoId])
  const version = versions.find(group => group.some(row => row.id === selected))
  return <aside className={styles.panel} aria-label="播放笔记">
    <div className={styles.panelHeader}>
      <SegmentedControl aria-label="笔记类型">
        <SegmentedOption selected={!film} onClick={() => setFilm(false)}>片段笔记</SegmentedOption>
        <SegmentedOption selected={film} onClick={() => setFilm(true)}>影片笔记</SegmentedOption>
      </SegmentedControl>
      <div className={styles.tools}>
        <IconButton size="control" label="显示标记轨" tone={showTrack ? 'accent' : 'default'} aria-pressed={showTrack}
          onClick={toggleTrack} icon={<ChartNoAxesGantt size={16} />} />
        <IconButton size="control" label="显示画面提示" tone={showSummary ? 'accent' : 'default'} aria-pressed={showSummary}
          onClick={toggleSummary} icon={<MessageSquareText size={16} />} />
        <IconButton size="control" label="关闭笔记面板" onClick={close} icon={<X size={16} />} />
      </div>
    </div>
    {film ? <div className={styles.scroll}><FilmNotes catalogId={catalogId} state={state} /></div> : <>
      <SelectControl aria-label="笔记播放版本" value={version?.[0].id ?? ''} onChange={e => setSelected(Number(e.target.value))}>
        {versions.map((group, i) => <option value={group[0].id} key={group[0].id}>
          {playbackTitle(group, i)}
        </option>)}
      </SelectControl>
      <div className={styles.scroll}>
        {version?.map(resource => <DiscNotes onEdit={onEdit} resource={resource} key={resource.id} catalogId={catalogId} state={state} />)}
      </div>
    </>}
  </aside>
}
