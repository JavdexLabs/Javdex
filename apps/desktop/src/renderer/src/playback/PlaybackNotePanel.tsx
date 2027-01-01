import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { formatNoteTime } from '@shared/videoNoteTime'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { VideoNote } from '@shared/videoNotes'
import type { VideoResourceDetail } from '@shared/videoTypes'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import Button from '../components/Button'
import SettingsSwitchRow from '../components/SettingsSwitchRow'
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

export interface NoteView {
  film: boolean
  resourceId?: number
}

function DiscNotes({ catalogId, state, resource, onEdit, single }: Context & { resource: VideoResourceDetail; single: boolean }) {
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
    else if (!single) root.current.scrollIntoView({ block: 'nearest' })
  }, [active, ready, offset, page, single])
  return <section ref={root} className={styles.disc}>
    {!single && <div className={styles.discHead}>
      <strong>{resource.part_number ? 'CD' + resource.part_number : '单盘'}</strong>
      {active && <span className={styles.activeDisc}>当前盘</span>}
      {ready && <span className={styles.discCount}>{items.length} 条</span>}
    </div>}
    {single && ready && !items.length && <div className={styles.empty}>
      <span>还没有书签或片段</span>
      <span>记下喜欢的画面后，点击这里的时间就能回看。</span>
    </div>}
    {query.error && <div role="alert">{query.error.message}</div>}
    {!!items.length && <NoteList inPlayer catalogId={catalogId} items={items.slice(offset, offset + notePageSize)}
      onEdit={active ? onEdit : undefined} active={note => atPosition(note, positionMs)} />}
    <NotePager total={items.length} offset={offset} move={setPage} />
  </section>
}

function FilmNotes({ catalogId, state, onEdit }: Context) {
  const [offset, move] = useState(0)
  const { data, error } = useNotePage(catalogId, { videoId: state.target.videoId, kind: 'film', offset, limit: notePageSize })
  return <>
    {error && <div role="alert">{error.message}</div>}
    {data?.total === 0 && <div className={styles.empty}>
      <span>还没有全片感想</span>
      <span>写下对整部影片的想法，所有版本都能看到。</span>
    </div>}
    {data && <><NoteList inPlayer onEdit={onEdit} catalogId={catalogId} items={data.items} />
      <NotePager total={data.total} offset={offset} move={move} /></>}
  </>
}

export default function PlaybackNotePanel({ catalogId, state, resources, close, onEdit, showTrack, showSummary, setTrack, setSummary,
  view, setView, part, children, openQueue }: Context & {
  showTrack: boolean; showSummary: boolean; setTrack(show: boolean): void; setSummary(show: boolean): void
  view: NoteView; setView(view: NoteView): void
  part?: number; children: ReactNode; openQueue?(): void
  resources: VideoResourceDetail[]; close(): void
}) {
  const [settings, setSettings] = useState(false)
  const { film, resourceId: selected = state.target.resourceId } = view
  const position = state.position == null ? '' : [part && 'CD' + part, formatNoteTime(Math.floor(state.position) * 1000)].filter(Boolean).join(' · ')
  const versions = useMemo(() => groupPlayback(resources.filter(row =>
    row.video_id === state.target.videoId && row.library_id === state.target.libraryId
  )), [resources, state.target.libraryId, state.target.videoId])
  const version = versions.find(group => group.some(row => row.id === selected))
  const single = versions.length === 1 && version?.length === 1
  return <aside className={styles.panel} aria-label="播放笔记">
    <div className={styles.panelHeader}>
      <strong>笔记</strong>
      <span className={styles.position}>{position}</span>
      <div className={styles.tools}>
        {openQueue && <Button size="sm" variant="ghost" onClick={openQueue}>播放队列</Button>}
        <Button size="sm" variant="ghost" aria-expanded={settings} onClick={() => setSettings(!settings)}>
          显示设置{settings ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
        </Button>
        <IconButton size="control" label="关闭笔记面板" onClick={close} icon={<X size={16} />} />
      </div>
    </div>
    <div className={styles.creation} data-note-actions="">
      {settings && <div className={styles.settings}>
        <SettingsSwitchRow title="在进度条上方显示标记" description="点击短线跳到书签，点击横条跳到片段。"
          checked={showTrack} onChange={setTrack} />
        <SettingsSwitchRow title="播放到标记时提示" description="在画面上短暂显示标题和标签，隐藏正文。"
          checked={showSummary} onChange={setSummary} />
      </div>}
      {children}
    </div>
    <div className={styles.browse}>
      <SegmentedControl aria-label="查看笔记" variant="subtle">
        <SegmentedOption selected={!film} onClick={() => setView({ ...view, film: false })}>书签与片段</SegmentedOption>
        <SegmentedOption selected={film} onClick={() => setView({ ...view, film: true })}>全片感想</SegmentedOption>
      </SegmentedControl>
      {!film && versions.length > 1 && <SelectControl aria-label="笔记播放版本" value={version?.[0].id ?? ''}
        onChange={e => setView({ film, resourceId: Number(e.target.value) })}>
        {versions.map((group, i) => <option value={group[0].id} key={group[0].id}>
          {playbackTitle(group, i)}
        </option>)}
      </SelectControl>}
    </div>
    <div key={film ? 'film' : selected} className={styles.scroll}>
      {film ? <FilmNotes onEdit={onEdit} catalogId={catalogId} state={state} /> :
        version?.map(resource => <DiscNotes onEdit={onEdit} resource={resource} key={resource.id}
          single={single} catalogId={catalogId} state={state} />)}
    </div>
  </aside>
}
