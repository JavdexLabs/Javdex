import NoteTarget from './NoteTarget'
import { useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import Modal from '../components/Modal'
import IconButton from '../components/IconButton'
import Button from '../components/Button'
import { formatFileSize } from '../components/videoResourcePresentation'
import { useToast } from '../components/Toast'
import NoteEditorModal from './NoteEditorModal'
import { readDraft, draftPrefix, discardFrames, frameDraftKey, fromFrame, fromSaved, type Attachment } from './screenshotDrafts'
import { ShotImage } from './NoteAttachments'
import styles from './ClipPlaylists.module.css'

interface Row {
  key: string
  label: string
  videoId: number
  title?: string
  noteId?: string
  disc?: number
  timeMs?: number
  shots: Attachment[]
  removed: Attachment[]
  stale: boolean
}

async function drafts(catalogId: string) {
  const frames = await api.notes.draftShots(catalogId)
  const rows = new Map<string, Row>()
  const used = new Set<string>()
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(draftPrefix) || key.endsWith(':attempt')) continue
    const draft = readDraft(key)
    if (!draft) continue
    try {
      const [id, videoId] = JSON.parse(key.slice(draftPrefix.length))
      if (id !== catalogId || !Number.isSafeInteger(videoId)) continue
      const { shots, removed } = draft
      for (const shot of [...shots, ...removed]) used.add(shot.id)
      rows.set(key, { key, videoId, title: draft.title || draft.body.slice(0, 30), noteId: draft.ref?.id, disc: draft.disc, shots, removed,
        label: [draft.start, draft.end].filter(Boolean).join('–') || '影片笔记',
        stale: Date.parse(draft.updatedAt) < Date.now() - 30 * 86400000 })
    } catch { /* Ignore unreadable keys without discarding content. */ }
  }
  for (const frame of frames) {
    if (used.has(frame.id)) continue
    const { videoId, resourceId, videoTitle } = frame.origin
    const timeMs = frame.selectionStartMs ?? frame.origin.timeMs
    const key = frameDraftKey(catalogId, videoId, frame.draftId)
    const existing = rows.get(key)
    if (existing) existing.shots.push(fromFrame(frame))
    else rows.set(key, { key, videoId, disc: resourceId, title: videoTitle, label: formatNoteTime(timeMs), timeMs,
      shots: [fromFrame(frame)], removed: [], stale: Date.parse(frame.createdAt) < Date.now() - 30 * 86400000 })
  }
  return { rows: [...rows.values()], bytes: frames.reduce((sum, frame) => sum + frame.bytes, 0), count: frames.length }
}

export default function NoteDrafts({ catalogId, close }: { catalogId: string; close(): void }) {
  const { data, error, refetch } = useQuery({
    queryKey: ['videoNotes', catalogId, 'drafts'], queryFn: () => drafts(catalogId), gcTime: 0, retry: false
  })
  const [editing, edit] = useState<ComponentProps<typeof NoteEditorModal>>()
  const [target, pick] = useState<Row>()
  const [deleting, discard] = useState<Row>()
  const toast = useToast()
  async function open(row: Row, film = false) {
    try {
      const note = row.noteId ? await api.notes.get(row.noteId) : undefined
      if (note === null) throw new Error('原笔记已删除，请先检查回收站')
      edit({ catalogId, videoId: row.videoId, note, resourceId: film ? undefined : row.disc,
        storageKey: row.key, initialShots: row.shots, onCancel: close,
        initialRange: !film && row.timeMs !== undefined ? { startMs: row.timeMs } : undefined })
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  if (editing) return <NoteEditorModal {...editing} />
  return <>
    <Modal title="未完成草稿" size="lg" onCancel={close} hideActions showClose
      hint={data && `仅在本机 · ${data.rows.length} 条草稿 · ${data.count} 张截图 · ${formatFileSize(data.bytes)}`}>
      {error ? error.message : !data ? '正在读取…' : !data.rows.length ? '没有未完成的草稿' : data.rows.map(row =>
        <div className={styles.row} key={row.key}>
          {row.shots.length > 0 && <div className={styles.thumb}>
            <ShotImage catalogId={catalogId} shot={row.shots[0]} alt="草稿截图" /></div>}
          <div className={styles.info}>
            <div className={styles.draftTitle} title={row.title}>{row.title || '影片 #' + row.videoId}</div>
            <div className={styles.draftMeta}>{row.label} · {row.shots.length} 张{row.stale && ' · 已超过 30 天'}</div>
          </div>
          <Button size="sm" aria-label={'继续编辑 ' + row.label} onClick={() => open(row)}>继续编辑</Button>
          {row.timeMs !== undefined && <Button size="sm" variant="ghost" aria-label={'存为影片笔记 ' + row.label}
            onClick={() => open(row, true)}>存为影片笔记</Button>}
          {row.timeMs !== undefined && <Button size="sm" variant="ghost" aria-label={'更换截图目标 ' + row.label}
            onClick={() => pick(row)}>更换目标</Button>}
          <IconButton label={'丢弃草稿 ' + row.label} icon={<Trash2 size={14} />} onClick={() => discard(row)} />
        </div>)}
    </Modal>
    {target && <NoteTarget catalogId={catalogId} close={() => pick(undefined)} choose={note => {
      if (note.videoId) edit({ catalogId, videoId: note.videoId, note, initialShots: [...fromSaved(note), ...target.shots],
        storageKey: frameDraftKey(catalogId, note.videoId, target.shots[0].draftId!), onCancel: close })
    }} />}
    {deleting && <Modal title="丢弃本机草稿" danger confirmText="丢弃" onCancel={() => discard(undefined)}
      onConfirm={async () => {
        await discardFrames(catalogId, [...deleting.shots, ...deleting.removed])
        localStorage.removeItem(deleting.key)
        localStorage.removeItem(deleting.key + ':attempt')
        discard(undefined)
        await refetch()
      }}>草稿中未保存的文字和截图将从本机删除。</Modal>}
  </>
}
