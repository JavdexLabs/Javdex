import { Bookmark, Scissors } from 'lucide-react'
import { memo, useState } from 'react'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import TextInput from '../components/TextInput'
import Button from '../components/Button'
import NotePager, { notePageSize } from '../notes/NotePager'
import styles from './PlaybackNotes.module.css'

export const MarkerContent = memo(function MarkerContent({ item, details = false, compact = false }: {
  item: VideoNote; details?: boolean; compact?: boolean
}) {
  const clip = item.endMs != null
  const Icon = clip ? Scissors : Bookmark
  const text = item.body
  const body = compact && text.length > 80 ? text.slice(0, 80) + '…' : text
  const showTags = item.tags.length > 0 && (!compact || !item.title && !body)
  return <span className={styles.markerContent} data-details={details || undefined} data-compact={compact || undefined}>
    {!details && <span className={styles.markerTime}>
      <Icon size={13} aria-hidden />{clip ? '片段' : '书签'}
      <span>{noteTimes(item)}</span>
    </span>}
    {item.title && <strong>{item.title}</strong>}
    {body && <span className={styles.markerMemo}>{body}</span>}
    {showTags && <span className={styles.markerTags}>{item.tags.map(tag => '#' + tag).join('  ')}</span>}
    {!item.title && !body && !showTags && <span className={styles.markerHint}>
      未添加备注
    </span>}
    {item.status !== 'available' && <span className={styles.markerHint}>{item.status === 'review' ? '位置待确认' : '来源不可用'}</span>}
  </span>
})

export function NoteCards({ items, open, active }: {
  items: VideoNote[]; open(note: VideoNote): void; active?(note: VideoNote): boolean
}) {
  return <div className={styles.choices}>
    {items.map(item => <Button key={item.id} className={styles.choice} data-note-id={item.id}
      aria-current={active?.(item) ? 'time' : undefined} aria-description="查看详情" onClick={() => open(item)}>
      <MarkerContent item={item} compact />
    </Button>)}
  </div>
}

export default function MarkerChoices({ items, select }: { items: VideoNote[]; select(item: VideoNote): void }) {
  const [text, setText] = useState('')
  const [offset, move] = useState(0)
  const term = text.trim().toLowerCase()
  const filtered = term ? items.filter(item => [item.title, item.body, ...item.tags, noteTimes(item)]
    .some(field => field.toLowerCase().includes(term))) : items
  return <div className={styles.choices}>
    {items.length > 8 && <TextInput aria-label="查找重叠标记" placeholder={`在 ${items.length} 条标记中查找…`}
      value={text} onChange={event => { setText(event.target.value); move(0) }} />}
    {filtered.slice(offset, offset + notePageSize).map(item =>
      <Button key={item.id} className={styles.choice}
        aria-label={'选择 ' + (item.title || item.body.slice(0, 48) || noteTimes(item))} onClick={() => select(item)}>
        <MarkerContent item={item} />
      </Button>)}
    {!filtered.length && <small>没有匹配的标记</small>}
    <NotePager total={filtered.length} offset={offset} move={move} />
  </div>
}
