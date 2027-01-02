import { groupPlayback, playbackTitle } from '@shared/playbackVersions'
import { formatNoteTime } from '@shared/videoNoteTime'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import type { VideoNote } from '@shared/videoNotes'
import type { VideoResourceDetail } from '@shared/videoTypes'
import type { PlaybackSnapshot } from '@shared/desktop/playback'
import Switch from '../components/Switch'
import SelectControl from '../components/SelectControl'
import IconButton from '../components/IconButton'
import NotePager, { notePageSize } from '../notes/NotePager'
import NoteList from '../notes/NoteList'
import { NoteCards } from './MarkerChoices'
import { useDiscMarkers, atPosition } from './PlaybackMarkers'
import styles from './PlaybackNotes.module.css'

interface Context {
  catalogId: string
  state: PlaybackSnapshot
  onEdit?(note: VideoNote): void
}

export interface NoteView {
  resourceId?: number
  detail?: Pick<VideoNote, 'id' | 'resourceId' | 'endMs' | 'partNumber'>
}

interface Navigation {
  detail?: NoteView['detail']
  open(note: VideoNote): void
  back(): void
}

function NoteDetail({ catalogId, note, onEdit, back }: Pick<Context, 'catalogId' | 'onEdit'> & {
  note?: VideoNote; back(): void
}) {
  // Read from the live list so edits are reflected and a deleted note closes.
  useEffect(() => { if (!note) back() }, [note, back])
  return note && <NoteList inPlayer catalogId={catalogId} items={[note]} onEdit={onEdit} />
}

function DiscNotes({ catalogId, state, resource, onEdit, single, detail, open, back }: Context & Navigation & {
  resource: VideoResourceDetail; single: boolean
}) {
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
    const hit = root.current.querySelector('[aria-current="time"]')
    if (hit) hit.scrollIntoView({ block: 'center' })
    else if (!single) root.current.scrollIntoView({ block: 'nearest' })
  }, [active, ready, offset, page, single])
  if (detail) {
    if (detail.resourceId !== resource.id) return null
    if (query.error) return <div role="alert">{query.error.message}</div>
    return ready && <NoteDetail catalogId={catalogId} note={items.find(note => note.id === detail.id)}
      onEdit={active ? onEdit : undefined} back={back} />
  }
  return <section ref={root} className={styles.disc}>
    {!single && <div className={styles.discHead}>
      <strong>{resource.part_number ? 'CD' + resource.part_number : '单盘'}</strong>
      {active && <span className={styles.activeDisc}>当前盘</span>}
      {ready && <span className={styles.discCount}>{items.length} 条</span>}
    </div>}
    {single && ready && !items.length && <div className={styles.empty}>
      <span>还没有书签或片段</span>
      <span>记下喜欢的画面后，点开卡片就能查看和回放。</span>
    </div>}
    {query.error && <div role="alert">{query.error.message}</div>}
    {!!items.length && <NoteCards items={items.slice(offset, offset + notePageSize)}
      open={note => { setPage(offset); open(note) }} active={note => atPosition(note, positionMs)} />}
    <NotePager total={items.length} offset={offset} move={setPage} />
  </section>
}

const markerHint = '书签面板关闭时，在进度条上方显示书签和片段标记。'

export default function PlaybackNotePanel({ catalogId, state, resources, close, onEdit, keepMarkers, setKeepMarkers, hidden,
  view, setView, part, children }: Context & {
  hidden: boolean
  keepMarkers: boolean; setKeepMarkers(keep: boolean): void
  view: NoteView; setView(view: NoteView): void
  part?: number; children: ReactNode
  resources: VideoResourceDetail[]; close(): void
}) {
  const { detail, resourceId: selected = state.target.resourceId } = view
  const scroll = useRef<HTMLDivElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const origin = useRef<{ id: string; top: number }>()
  const back = () => setView({ ...view, detail: undefined })
  function open({ id, resourceId, partNumber, endMs }: VideoNote) {
    origin.current = { id, top: scroll.current?.scrollTop ?? 0 }
    setView({ ...view, detail: { id, resourceId, partNumber, endMs } })
  }
  useLayoutEffect(() => {
    if (hidden || !scroll.current) return
    if (detail) {
      scroll.current.scrollTop = 0
      backButton.current?.focus({ preventScroll: true })
    } else if (origin.current) {
      scroll.current.scrollTop = origin.current.top
      scroll.current.querySelector<HTMLButtonElement>('[data-note-id="' + origin.current.id + '"]')?.focus({ preventScroll: true })
      origin.current = undefined
    }
  }, [detail, hidden])
  const position = state.position == null ? '' : [part && 'CD' + part, formatNoteTime(Math.floor(state.position) * 1000)].filter(Boolean).join(' · ')
  const versions = useMemo(() => groupPlayback(resources.filter(row =>
    row.video_id === state.target.videoId && row.library_id === state.target.libraryId
  )), [resources, state.target.libraryId, state.target.videoId])
  const version = versions.find(group => group.some(row => row.id === selected))
  const single = versions.length === 1 && version?.length === 1
  const navigation = { catalogId, state, onEdit, detail, open, back }
  return <div className={styles.panelPage} hidden={hidden}>
    <div className={styles.panelHeader}>
      {detail && <IconButton ref={backButton} label="返回书签列表" icon={<ArrowLeft size={16} />} onClick={back} />}
      <strong>{!detail ? '书签' : detail.endMs == null ? '书签详情' : '片段详情'}</strong>
      <span className={styles.position}>{detail ? !single && detail.partNumber && 'CD' + detail.partNumber : position}</span>
      <label className={styles.keepMarkers} title={markerHint}>
        收起后仍显示标记
        <Switch aria-label="收起后仍显示标记" aria-description={markerHint}
          checked={keepMarkers} onChange={event => setKeepMarkers(event.target.checked)} />
      </label>
      <IconButton size="control" label="关闭书签面板" onClick={close} icon={<X size={16} />} />
    </div>
    {!detail && <div className={styles.creation} data-note-actions="">
      {children}
    </div>}
    {!detail && versions.length > 1 && <div className={styles.browse}>
      <SelectControl aria-label="书签播放版本" value={version?.[0].id ?? ''}
        onChange={e => setView({ resourceId: Number(e.target.value) })}>
        {versions.map((group, i) => <option value={group[0].id} key={group[0].id}>
          {playbackTitle(group, i)}
        </option>)}
      </SelectControl>
    </div>}
    <div ref={scroll} key={selected} className={styles.scroll} data-detail={!!detail || undefined}>
      {version?.map(resource =>
        <DiscNotes {...navigation} resource={resource} key={resource.id} single={single} />)}
    </div>
  </div>
}
