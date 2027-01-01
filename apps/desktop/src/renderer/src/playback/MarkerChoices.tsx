import { useNoteMotion } from '../notes/NoteMotion'
import { useState } from 'react'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import TextInput from '../components/TextInput'
import Button from '../components/Button'
import NotePager, { notePageSize } from '../notes/NotePager'
import styles from './PlaybackNotes.module.css'

export default function MarkerChoices({ catalogId, items, select }: { catalogId: string; items: VideoNote[]; select(item: VideoNote): void }) {
  const [text, setText] = useState('')
  const [offset, move] = useState(0)
  const term = text.trim().toLowerCase()
  const filtered = term ? items.filter(item => [item.title, item.body, ...item.tags, noteTimes(item)]
    .some(field => field.toLowerCase().includes(term))) : items
  return <div className={styles.choices}>
    {items.length > 8 && <TextInput aria-label="查找重叠笔记" placeholder={`在 ${items.length} 条笔记中查找…`}
      value={text} onChange={event => { setText(event.target.value); move(0) }} />}
    {filtered.slice(offset, offset + notePageSize).map(item => <MarkerOption key={item.id} item={item} catalogId={catalogId} select={select} />)}
    {!filtered.length && <small>没有匹配的笔记</small>}
    <NotePager total={filtered.length} offset={offset} move={move} />
  </div>
}

function MarkerOption({ catalogId, item, select }: { catalogId: string; item: VideoNote; select(item: VideoNote): void }) {
  const motion = useNoteMotion(catalogId, item.status === 'available' ? item : undefined)
  return <div className={styles.choiceRow}>
    <Button {...motion.hover} className={styles.choice}
      aria-label={'选择 ' + (item.title || item.body.slice(0, 48) || noteTimes(item))} onClick={() => select(item)}>
      <span className={styles.choiceTime}>{noteTimes(item)}</span>
      <span>{item.title || item.tags.join(' · ') || item.body.slice(0, 48) || '标记'}</span>
    </Button>
    {motion.button}
    {motion.overlay}
  </div>
}
