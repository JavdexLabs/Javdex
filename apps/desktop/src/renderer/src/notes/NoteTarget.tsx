import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import { useDebounce } from '../hooks/useDebounce'
import Button from '../components/Button'
import Modal from '../components/Modal'
import TextInput from '../components/TextInput'
import styles from './ClipPlaylists.module.css'

export function NotePicker({ catalogId, choose, timed }: { catalogId: string; timed?: boolean; choose(note: VideoNote): void }) {
  const [text, search] = useState('')
  const [offset, page] = useState(0)
  const term = useDebounce(text.trim(), 180)
  const limit = 12
  const { data, error } = useQuery({
    queryKey: ['videoNotes', catalogId, 'target', term, offset, timed],
    queryFn: () => api.notes.list({ search: term || undefined, offset, limit, ...(timed && { kind: 'clip', status: 'available' }) }),
    gcTime: 0, retry: false
  })
  return <>
    <TextInput variant="filter" aria-label="查找已有笔记" placeholder="搜索笔记、影片或标签" autoFocus
      value={text} onChange={e => { search(e.target.value); page(0) }} />
    {error ? <span role="alert">{error.message}</span> : term !== text.trim() || !data ? '查找中…' :
      !data.total ? '没有匹配的笔记' : data.items.map(note => {
        const title = note.title || note.body.slice(0, 36) || noteTimes(note) || '影片笔记'
        return <div className={styles.row} key={note.id}>
          <div className={styles.info}>
            <div>{title}</div>
            <div>{[note.code, note.videoTitle, note.versionLabel, note.partNumber && 'CD' + note.partNumber,
              noteTimes(note)].filter(Boolean).join(' · ')}</div>
          </div>
          <Button size="sm" aria-label={'选择笔记 ' + title} disabled={!note.videoId} onClick={() => choose(note)}>选择</Button>
        </div>
      })}
    {data && data.total > limit && <div className={styles.row}>
      <Button size="sm" disabled={!offset} onClick={() => page(offset - limit)}>上一页</Button>
      {offset + 1}–{offset + data.items.length} / {data.total}
      <Button size="sm" disabled={offset + limit >= data.total} onClick={() => page(offset + limit)}>下一页</Button>
    </div>}
  </>
}

export default function NoteTarget({ catalogId, choose, film, close, continuous }: {
  catalogId: string; choose(note: VideoNote): void; film?(): void; continuous?: boolean; close(): void
}) {
  return <Modal title="更换截图目标" onCancel={close} size="md" hideActions showClose>
    {film && <div className={styles.row}>
      <span className={styles.info}>{continuous ? '仅对后续截图生效，之前的截图保留在本机草稿中。' : '编辑后保存，原图来源和时间不变。'}</span>
      <Button size="sm" onClick={film}>新建当前影片笔记</Button>
    </div>}
    <NotePicker catalogId={catalogId} choose={choose} />
  </Modal>
}
