import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
import CenterNote, { type CenterOptions } from './CenterNote'
import NoteDeleteDialog from './NoteDeleteDialog'
import { SavedAttachments } from './NoteAttachments'
import ClipPlaylistPicker from './ClipPlaylistPicker'
import NotePlayback, { useCopyNoteTime, usePlayNotes } from './NotePlayback'
import { ClipSummary } from './NoteThumbnail'
import ShiftNotes from './ShiftNotes'
import Modal from '../components/Modal'
import TextArea from '../components/TextArea'
import TextInput from '../components/TextInput'
import ExportNotes from './ExportNotes'
import RelinkNote from './RelinkNote'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { Fragment, memo, useState } from 'react'
import NoteEditorModal from './NoteEditorModal'
import { useToast } from '../components/Toast'
import { ClockArrowUp, ListPlus, Pencil, Star, Trash2 } from 'lucide-react'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import { RowActionMenu, type RowMenuItem } from '../components/RowActionMenu'
import { NoteMarkdown } from './VideoNoteEditor'
import { useNoteRefresh, noteVersion } from './noteQueries'
import { formatNoteTime, noteTimes } from '@shared/videoNoteTime'
import type { VideoNote } from '@shared/videoNotes'
import styles from './NoteList.module.css'

function excerpt(body: string, limit: number) {
  // Finish an inline image or link rather than rendering a fragment of its private destination.
  if (body.slice(0, limit).includes('[')) {
    visit(fromMarkdown(body), ['image', 'link'], node => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start != null && end != null && start < limit && end > limit) limit = end
    })
  }
  return body.slice(0, limit) + (limit < body.length ? '…' : '')
}

const NoteContent = memo(function NoteContent({ note, catalogId }: { note: VideoNote; catalogId: string }) {
  const { body } = note
  const [expanded, setExpanded] = useState(false)
  if (!body) return null
  const lines = body.split('\n')
  const long = body.length > 150 || lines.length > 3
  return <>
    {note.startMs != null
      ? <p className={styles.memo}>{long && !expanded ? lines.slice(0, 3).join('\n').slice(0, 150) + '…' : body}</p>
      : <NoteMarkdown catalogId={catalogId} shots={note.screenshots} body={long && !expanded ? excerpt(body, Math.min(150, lines.slice(0, 3).join('\n').length)) : body} />}
    {long && <Button className={styles.expand} variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全部'}</Button>}
  </>
})

function noteLabel(note: VideoNote) {
  return note.title || (note.endMs == null && note.startMs != null && note.body.slice(0, 48)) || noteTimes(note)
}

function sameFilm(a: VideoNote, b: VideoNote) {
  return a.videoId === b.videoId && (a.videoId !== null || (a.code === b.code && a.videoTitle === b.videoTitle))
}

export default function NoteList({ items, catalogId, onFilm, grid, grouped, selection, active, onEdit, inPlayer, attention, center }: {
  center?: CenterOptions
  attention?: boolean
  inPlayer?: boolean
  onEdit?(note: VideoNote): void
  active?(note: VideoNote): boolean
  selection?: { selected: ReadonlyMap<string, unknown>; toggle(note: VideoNote, index: number, shift?: boolean): void }
  items: VideoNote[]; catalogId: string; onFilm?(note: VideoNote): void; grid?: boolean; grouped?: boolean
}) {
  const refresh = useNoteRefresh()
  const copyTime = useCopyNoteTime()
  const play = usePlayNotes()
  const toast = useToast()
  const [exporting, setExporting] = useState<VideoNote>()
  const [collect, setCollect] = useState<string>()
  const [shift, setShift] = useState<number>()
  const [relink, setRelink] = useState<VideoNote | null>(null)
  const [editing, setEditing] = useState<VideoNote | null>(null)
  const [deleting, setDeleting] = useState<VideoNote | null>(null)
  async function toggleFavorite(note: VideoNote) {
    try {
      await api.notes.update(catalogId, noteVersion(note), { favorite: !note.favorite })
      refresh()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    }
  }
  function checkbox(note: VideoNote, index: number) {
    if (attention && note.status !== 'detached') return null
    return selection && <label className={styles.check}>
      <Checkbox aria-label={'选择 ' + (noteLabel(note))}
        checked={selection.selected.has(note.id)} onChange={event => selection.toggle(note, index, (event.nativeEvent as MouseEvent)?.shiftKey)} />
    </label>
  }
  function details(note: VideoNote) {
    const content = <>
      {note.title && <strong className={styles.title}>{note.title}</strong>}
      {!note.title && !note.body && note.screenshots?.length ? <strong className={styles.title}>
        截图 · {formatNoteTime(note.screenshots[0].origin.timeMs)}
      </strong> : null}
      <NoteContent note={note} catalogId={catalogId} />
      {note.startMs == null && !!note.screenshots?.length && <SavedAttachments catalogId={catalogId} note={note} />}
      {!!note.tags.length && <div className={styles.tags}>{note.tags.map(tag => <span key={tag}>#{tag}</span>)}</div>}
    </>
    return note.coverMs != null
      ? <ClipSummary note={note} catalogId={catalogId}>{content}</ClipSummary>
      : content
  }
  function moreActions(note: VideoNote, includeEdit = false) {
    const items: RowMenuItem[] = []
    if (note.status !== 'available') items.push({ label: '导出笔记', run: () => setExporting(note) })
    if (center && note.endMs != null && !center.global) {
      const launch = (mode: 'once' | 'loop' | 'jump') => void play({ catalogId, mode, notes: [noteVersion(note)] })
      if (note.status === 'available') items.push(
        { label: '播放片段', run: () => launch('once') },
        { label: '循环播放此段', run: () => launch('loop') },
        { label: '从起点播放原片', run: () => launch('jump') }
      )
      items.push({ label: '加入片段清单', run: () => setCollect(note.id) },
        { label: '编辑片段', run: () => setEditing(note) })
      if (onFilm && note.videoId) items.push({ label: '查看来源影片', run: () => onFilm(note) })
      if (note.status === 'available') items.push({ label: '复制时间引用', run: () => void copyTime(note) })
      if (note.resourceId && !grid) items.push({ label: '批量校时', run: () => setShift(note.resourceId!) })
      items.push({ label: '删除片段', danger: true, run: () => setDeleting(note) })
      return <RowActionMenu identity={noteLabel(note)} items={items} />
    }
    if (includeEdit) items.push({ label: '编辑笔记', run: () => setEditing(note) })
    if (center && note.endMs != null && note.status === 'available') {
      items.push({ label: '循环播放', run: () => void play({ catalogId, mode: 'loop', notes: [noteVersion(note)] }) })
    }
    if (!center || note.status !== 'available') {
      if (note.startMs == null || note.endMs != null) items.push({ label: note.favorite ? '取消收藏' : '收藏笔记', run: () => void toggleFavorite(note) })
      if (!center?.global && note.endMs != null) items.push({ label: '管理片段清单', run: () => setCollect(note.id) })
    }
    if (note.startMs != null && note.status === 'available') items.push({ label: '复制时间引用', run: () => void copyTime(note) })
    if (note.resourceId) items.push({ label: '批量校时', run: () => setShift(note.resourceId!) })
    items.push({ label: '删除笔记', danger: true, run: () => setDeleting(note) })
    return <RowActionMenu identity={noteLabel(note)} items={items} />
  }
  function actions(note: VideoNote) {
    if (inPlayer && note.status !== 'detached') return <>
      {note.favorite && <Star size={13} fill="currentColor" className={styles.favorite} aria-label="已收藏" />}
      <Button size="sm" variant="ghost" aria-label="编辑笔记" onClick={() => onEdit ? onEdit(note) : setEditing(note)}>编辑</Button>
      {moreActions(note)}
    </>
    if (center && note.status === 'review') return <>
      <Button size="sm" variant="ghost" onClick={() => setEditing(note)}>核对位置</Button>
      {moreActions(note)}
    </>
    if (center && note.status === 'missing' && onFilm && note.videoId) return <>
      <Button size="sm" variant="ghost" onClick={() => onFilm(note)}>查看来源</Button>
      {moreActions(note, true)}
    </>
    const detached = note.status === 'detached'
    const compact = !!center && (!!grid || !!center.start) && note.endMs != null
    return <>
      {detached ? <>
        <Button size="sm" onClick={() => setRelink(note)}>重新关联</Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(note)}>编辑笔记</Button>
      </> : <>
        {(note.startMs == null || note.endMs != null) && <IconButton label={note.favorite ? '取消收藏' : '收藏笔记'} aria-pressed={note.favorite}
          tone={note.favorite ? 'accent' : 'default'} icon={<Star size={14} fill={note.favorite ? 'currentColor' : 'none'} />}
          onClick={() => toggleFavorite(note)} />}
        {!center && note.endMs != null && <IconButton label="管理片段清单" icon={<ListPlus size={15} />}
          onClick={() => setCollect(note.id)} />}
        {!center && note.resourceId && <IconButton label="批量校时" icon={<ClockArrowUp size={14} />}
          onClick={() => setShift(note.resourceId!)} />}
        {!compact && <IconButton label="编辑笔记" icon={<Pencil size={14} />} onClick={() => onEdit ? onEdit(note) : setEditing(note)} />}
      </>}
      {detached && <Button size="sm" variant="ghost" onClick={() => setExporting(note)}>导出笔记</Button>}
      {center && !detached ? moreActions(note, compact) :
        <IconButton className={styles.remove} label="删除笔记" icon={<Trash2 size={14} />} onClick={() => setDeleting(note)} />}
    </>
  }

  return <div className={styles.list} data-grid={grid || undefined} data-player={inPlayer || undefined}>
    {items.map((note, i) => <Fragment key={note.id}>
      {grouped && (!i || !sameFilm(note, items[i - 1])) &&
        <h3 className={styles.group}>{note.videoTitle || note.code || '失去关联'}</h3>}
      {center ? <CenterNote catalogId={catalogId} note={note} options={center} grid={grid} index={i}
        onFilm={onFilm} checkbox={checkbox(note, i)} selected={selection?.selected.has(note.id)}
        selecting={!!selection?.selected.size} select={selection && (shift => selection.toggle(note, i, shift))} actions={actions(note)}>
        <NoteContent note={note} catalogId={catalogId} />
      </CenterNote> : <article data-motion-row="" aria-current={active?.(note) ? 'time' : undefined} className={styles.note}>
        <div className={styles.main} data-player={inPlayer || undefined}>
          <div className={styles.meta}>
            {onFilm && <Button className={styles.link} size="sm" variant="ghost" disabled={!note.videoId} onClick={() => onFilm(note)}>
              <span className={styles.film} title={note.videoTitle ?? undefined}>
                {[note.code, note.videoTitle].filter(Boolean).join(' · ') || '未命名影片'}
              </span>
            </Button>}
            {note.startMs !== null && <NotePlayback catalogId={catalogId} note={note} discContext={inPlayer} />}
            {note.status !== 'available' && <span className={styles.warning}>
              {note.status === 'missing' ? '来源缺失' : note.status === 'review' ? '位置待确认' : '失去关联'}
            </span>}
          </div>
          {details(note)}
        </div>
        <div className={styles.actions} data-player={inPlayer || undefined}>
          {actions(note)}
        </div>
      </article>}
    </Fragment>)}
    {collect && <ClipPlaylistPicker catalogId={catalogId} ids={[collect]} close={() => setCollect(undefined)} />}
    {shift && <ShiftNotes catalogId={catalogId} resourceId={shift} close={() => setShift(undefined)} />}
    {relink && <RelinkNote catalogId={catalogId} note={relink} close={() => setRelink(null)} />}
    {exporting && <ExportNotes catalogId={catalogId} selection={[noteVersion(exporting)]} close={() => setExporting(undefined)} />}
    {editing?.status === 'detached' && <DetachedEditor catalogId={catalogId} note={editing} close={() => setEditing(null)} />}
    {editing?.videoId && editing.status !== 'detached' && <NoteEditorModal catalogId={catalogId} videoId={editing.videoId} note={editing}
      onCancel={() => setEditing(null)} />}
    {deleting && <NoteDeleteDialog ids={[deleting.id]}
      label={noteLabel(deleting)} onCancel={() => setDeleting(null)}
      onConfirm={async () => {
        await api.notes.purge(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(null)
      }} />}
  </div>
}

function DetachedEditor({ catalogId, note, close }: { catalogId: string; note: VideoNote; close(): void }) {
  const [title, setTitle] = useState(note.title)
  const [body, setBody] = useState(note.body)
  const refresh = useNoteRefresh()
  return <Modal title="编辑笔记" layout="form" onCancel={close} confirmText="保存笔记"
    hint="重新关联前可修改文字，保留原时间和附件。"
    confirmDisabled={note.startMs == null && !(title.trim() || body.trim() || note.screenshots?.length)}
    onConfirm={async () => {
      await api.notes.update(catalogId, noteVersion(note), { title, body })
      refresh()
      close()
    }}>
    {(note.startMs == null || note.endMs != null) &&
      <TextInput aria-label="笔记标题" placeholder="标题" value={title} onChange={e => setTitle(e.target.value)} />}
    <TextArea aria-label="笔记正文" placeholder="正文或备注" rows={6} value={body} onChange={e => setBody(e.target.value)} />
  </Modal>
}
