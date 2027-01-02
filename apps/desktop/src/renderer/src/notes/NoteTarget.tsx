import { Bookmark, Check, ChevronLeft, ChevronRight, Scissors, Search } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import { useDebounce } from '../hooks/useDebounce'
import IconButton from '../components/IconButton'
import TextInput from '../components/TextInput'
import styles from './TimeReferenceDialog.module.css'

export interface NoteChoice {
  search: string
  offset: number
  selected?: VideoNote
}

const limit = 12

export function NotePicker({ catalogId, videoId, choice, change }: {
  catalogId: string; videoId: number; choice: NoteChoice; change(value: NoteChoice): void
}) {
  const { search, offset, selected } = choice
  const term = useDebounce(search.trim(), 180)
  const searching = term !== search.trim()
  const { data, error } = useQuery({
    queryKey: ['videoNotes', catalogId, 'target', videoId, term, offset],
    queryFn: () => api.notes.list({ videoId, search: term || undefined, offset, limit, kind: 'clip', status: 'available', sort: 'position' }),
    enabled: !searching, gcTime: 0, retry: false
  })
  const loading = searching || !data && !error
  return <div className={styles.picker}>
    <div className={styles.searchRow}>
      <div className={styles.search}>
        <Search size={15} aria-hidden />
        <TextInput aria-label="查找书签与片段" placeholder="搜索本片的书签、片段或标签" autoFocus
          value={search} onChange={e => change({ search: e.target.value, offset: 0 })} />
      </div>
      {data && data.total > limit && <div className={styles.pages}>
        <IconButton label="上一页" icon={<ChevronLeft size={14} />} disabled={!offset || searching}
          onClick={() => change({ search, offset: offset - limit })} />
        <span>{offset / limit + 1} / {Math.ceil(data.total / limit)}</span>
        <IconButton label="下一页" icon={<ChevronRight size={14} />} disabled={offset + limit >= data.total || searching}
          onClick={() => change({ search, offset: offset + limit })} />
      </div>}
    </div>
    <div className={styles.results} key={term + ':' + offset} role="group" aria-label="本片的书签和片段" aria-busy={loading}>
      {loading ? <div className={styles.empty} role="status">查找中…</div> :
        error ? <div className={styles.empty} role="alert">{error.message}</div> :
        !data?.total ? <div className={styles.empty} role="status">
          <Bookmark size={20} aria-hidden />
          {term ? '本片中没有匹配的书签或片段' : '本片还没有可用的书签或片段'}
        </div> : data.items.map(note => {
          const time = noteTimes(note)
          const title = note.title || note.body.trim()
          const kind = note.endMs == null ? '书签' : '片段'
          const disc = [note.versionLabel, note.partNumber && 'CD' + note.partNumber].filter(Boolean).join(' · ')
          const active = selected?.id === note.id
          const Icon = note.endMs == null ? Bookmark : Scissors
          return <button type="button" className={styles.note} key={note.id} aria-pressed={active}
            aria-label={'选择标记 ' + (title || time)} aria-description={[kind, time, disc].filter(Boolean).join(' · ')}
            onClick={() => change({ ...choice, selected: note })}>
            <Icon size={16} aria-hidden />
            <span className={styles.noteText}>
              <strong title={title || undefined}>{title || kind}</strong>
              <span className={styles.metadata}><span>{time}</span>{disc && <span title={disc}>{disc}</span>}</span>
            </span>
            {active && <Check size={16} aria-hidden />}
          </button>
        })}
    </div>
  </div>
}
