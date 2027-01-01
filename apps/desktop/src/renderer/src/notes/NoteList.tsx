import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
import NoteTrashDialog from './NoteTrashDialog'
import { SavedAttachments } from './NoteAttachments'
import ClipPlaylistPicker from './ClipPlaylistPicker'
import NotePlayback from './NotePlayback'
import NoteThumbnail from './NoteThumbnail'
import ShiftNotes from './ShiftNotes'
import RelinkNote from './RelinkNote'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { Fragment, memo, useState } from 'react'
import NoteEditorModal from './NoteEditorModal'
import { useToast } from '../components/Toast'
import { ClockArrowUp, ListPlus, Pencil, Star, Trash2 } from 'lucide-react'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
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
    <NoteMarkdown catalogId={catalogId} shots={note.screenshots} body={long && !expanded ? excerpt(body, Math.min(150, lines.slice(0, 3).join('\n').length)) : body} />
    {long && <Button className={styles.expand} variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全部'}</Button>}
  </>
})

function sameFilm(a: VideoNote, b: VideoNote) {
  return a.videoId === b.videoId && (a.videoId !== null || (a.code === b.code && a.videoTitle === b.videoTitle))
}

export default function NoteList({ items, catalogId, onFilm, grid, grouped, selection, active, onEdit, inPlayer, attention }: {
  attention?: boolean
  inPlayer?: boolean
  onEdit?(note: VideoNote): void
  active?(note: VideoNote): boolean
  selection?: { selected: ReadonlyMap<string, unknown>; toggle(note: VideoNote, index: number): void }
  items: VideoNote[]; catalogId: string; onFilm?(note: VideoNote): void; grid?: boolean; grouped?: boolean
}) {
  const refresh = useNoteRefresh()
  const toast = useToast()
  const [collect, setCollect] = useState<string>()
  const [shift, setShift] = useState<number>()
  const [relink, setRelink] = useState<VideoNote | null>(null)
  const [editing, setEditing] = useState<VideoNote | null>(null)
  const [deleting, setDeleting] = useState<VideoNote | null>(null)
  async function restore(note: VideoNote) {
    try {
      await api.notes.restore(catalogId, noteVersion(note))
      refresh()
      toast.show(note.status === 'detached' ? '已恢复至「失去关联」' : '笔记已恢复', 'success')
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
  async function toggleFavorite(note: VideoNote) {
    try {
      await api.notes.update(catalogId, noteVersion(note), { favorite: !note.favorite })
      refresh()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    }
  }
  function checkbox(note: VideoNote, index: number) {
    if (attention && (note.deletedAt || note.status !== 'detached')) return null
    return selection && <label className={styles.check}>
      <Checkbox aria-label={'选择 ' + (note.title || noteTimes(note))}
        checked={selection.selected.has(note.id)} onChange={() => selection.toggle(note, index)} />
    </label>
  }
  return <div className={styles.list} data-grid={grid || undefined} data-player={inPlayer || undefined}>
    {items.map((note, i) => <Fragment key={note.id}>
      {grouped && (!i || !sameFilm(note, items[i - 1])) &&
        <h3 className={styles.group}>{note.videoTitle || note.code || '失去关联'}</h3>}
      <article data-motion-row="" aria-current={active?.(note) ? 'time' : undefined} className={styles.note}
        data-selected={selection?.selected.has(note.id) || undefined} data-grid={grid || undefined}>
        {!grid && checkbox(note, i)}
        {grid && <NoteThumbnail key={note.id + ':' + note.revision} note={note} catalogId={catalogId} />}
        <div className={styles.main} data-player={inPlayer || undefined}
          data-range={inPlayer && note.endMs != null && note.status === 'available' || undefined}>
          <div className={styles.meta} data-grid={grid || undefined}>
            {onFilm && <Button className={styles.link} size="sm" variant="ghost" disabled={!note.videoId} onClick={() => onFilm(note)}>
              <span className={styles.film} title={note.videoTitle ?? undefined}>
                {[note.code, note.videoTitle].filter(Boolean).join(' · ') || '未命名影片'}
              </span>
            </Button>}
            {note.startMs !== null && <NotePlayback catalogId={catalogId} note={note} discContext={inPlayer} grid={grid} />}
            {attention && (note.deletedAt || note.status === 'available') && <span className={styles.warning}>
              {note.deletedAt ? '笔记已删除' : '需要补充终点'}
            </span>}
            {note.status !== 'available' && <span className={styles.warning}>
              {note.status === 'missing' ? '来源缺失' : note.status === 'review' ? '位置待确认' : '失去关联'}
            </span>}
          </div>
          {note.title && <strong className={styles.title}>{note.title}</strong>}
          {!note.title && !note.body && note.screenshots?.length ? <strong className={styles.title}>
            截图 · {formatNoteTime(note.screenshots[0].origin.timeMs)}
          </strong> : null}
          <NoteContent note={note} catalogId={catalogId} />
          {!!note.screenshots?.length && <SavedAttachments catalogId={catalogId} note={note} />}
          {!!note.tags.length && <div className={styles.tags}>{note.tags.map(tag => <span key={tag}>#{tag}</span>)}</div>}
        </div>
        <div className={styles.actions} data-grid={grid || undefined} data-player={inPlayer || undefined}>
          {grid && checkbox(note, i)}
          {note.deletedAt ? <>
            <Button size="sm" onClick={() => restore(note)}>恢复笔记</Button>
            <IconButton label="永久删除笔记" tone="danger" icon={<Trash2 size={14} />} onClick={() => setDeleting(note)} />
          </> : <>
            {note.status === 'detached' ? <Button size="sm" onClick={() => setRelink(note)}>重新关联</Button> : <>
              <IconButton label={note.favorite ? '取消收藏' : '收藏笔记'} aria-pressed={note.favorite}
                tone={note.favorite ? 'accent' : 'default'} icon={<Star size={14} fill={note.favorite ? 'currentColor' : 'none'} />}
                onClick={() => toggleFavorite(note)} />
              {note.endMs != null && <IconButton label="管理片段清单" icon={<ListPlus size={15} />}
                onClick={() => setCollect(note.id)} />}
              {note.resourceId && <IconButton label="批量校时" icon={<ClockArrowUp size={14} />}
                onClick={() => setShift(note.resourceId!)} />}
              <IconButton label="编辑笔记" icon={<Pencil size={14} />} onClick={() => onEdit ? onEdit(note) : setEditing(note)} />
            </>}
            <IconButton className={styles.remove} label="删除笔记" icon={<Trash2 size={14} />} onClick={() => setDeleting(note)} />
          </>}
        </div>
      </article>
    </Fragment>)}
    {collect && <ClipPlaylistPicker catalogId={catalogId} ids={[collect]} close={() => setCollect(undefined)} />}
    {shift && <ShiftNotes catalogId={catalogId} resourceId={shift} close={() => setShift(undefined)} />}
    {relink && <RelinkNote catalogId={catalogId} note={relink} close={() => setRelink(null)} />}
    {editing?.videoId && <NoteEditorModal catalogId={catalogId} videoId={editing.videoId} note={editing}
      onCancel={() => setEditing(null)} />}
    {deleting && <NoteTrashDialog ids={[deleting.id]} purge={!!deleting.deletedAt}
      label={deleting.title || noteTimes(deleting)} onCancel={() => setDeleting(null)}
      onConfirm={async () => {
        if (deleting.deletedAt) await api.notes.purge(catalogId, noteVersion(deleting))
        else await api.notes.trash(catalogId, noteVersion(deleting))
        refresh()
        setDeleting(null)
      }} />}
  </div>
}
