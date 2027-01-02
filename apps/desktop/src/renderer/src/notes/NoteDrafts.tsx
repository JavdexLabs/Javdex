import { useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FilePenLine, Trash2 } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import Modal from '../components/Modal'
import EmptyState from '../components/EmptyState'
import ScrollViewport from '../components/ScrollViewport'
import IconButton from '../components/IconButton'
import Button from '../components/Button'
import { formatFileSize } from '../components/videoResourcePresentation'
import { useToast } from '../components/Toast'
import NoteEditorModal from './NoteEditorModal'
import { readDraft, draftPrefix, discardFrames, editorText, frameDraftKey, fromFrame, type Attachment } from './screenshotDrafts'
import { ShotImage } from './NoteAttachments'
import styles from './ClipPlaylists.module.css'

interface Row {
  key: string
  label: string
  videoId: number
  title?: string
  noteId?: string
  disc?: number
  shots: Attachment[]
  removed: Attachment[]
  updatedAt: number
}

const draftDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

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
      const kind = !draft.disc ? '笔记' : draft.range ? '片段' : '书签'
      const time = [draft.start, draft.end].filter(Boolean).join('–')
      for (const shot of [...shots, ...removed]) used.add(shot.id)
      rows.set(key, { key, videoId, title: draft.title || editorText(draft.body, shots).slice(0, 30), noteId: draft.ref?.id, disc: draft.disc, shots, removed,
        label: time ? `${kind} · ${time}` : kind, updatedAt: Date.parse(draft.updatedAt) })
    } catch { /* Ignore unreadable keys without discarding content. */ }
  }
  for (const frame of frames) {
    if (used.has(frame.id)) continue
    const { videoId, videoTitle } = frame.origin
    const key = frameDraftKey(catalogId, videoId, frame.draftId)
    const existing = rows.get(key)
    const updatedAt = Date.parse(frame.createdAt)
    if (existing) {
      existing.shots.push(fromFrame(frame))
      existing.updatedAt = Math.max(existing.updatedAt, updatedAt)
    } else rows.set(key, { key, videoId, title: videoTitle, label: '笔记 · ' + formatNoteTime(frame.origin.timeMs),
      shots: [fromFrame(frame)], removed: [], updatedAt })
  }
  const sorted = [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  return { rows: sorted, bytes: frames.reduce((sum, frame) => sum + frame.bytes, 0), count: frames.length }
}

export function useNoteDrafts(catalogId: string) {
  return useQuery({
    queryKey: ['videoNotes', catalogId, 'drafts'], queryFn: () => drafts(catalogId), enabled: !!catalogId, gcTime: 0, retry: false
  })
}

export default function NoteDrafts({ catalogId, query }: { catalogId: string; query: ReturnType<typeof useNoteDrafts> }) {
  const { data, error, refetch } = query
  const [editing, edit] = useState<ComponentProps<typeof NoteEditorModal>>()
  const [deleting, discard] = useState<Row>()
  const toast = useToast()
  async function open(row: Row) {
    try {
      const note = row.noteId ? await api.notes.get(row.noteId) : undefined
      edit({ catalogId, videoId: row.videoId, note: note ?? undefined, orphan: note === null,
        range: readDraft(row.key)?.range, resourceId: row.disc,
        storageKey: row.key, initialShots: row.shots, onCancel: () => edit(undefined) })
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  return <>
    <ScrollViewport variant="scroll" role="region" aria-label="未完成草稿" className={styles.drafts}>
      {error ? <div role="alert">{error.message} <Button size="sm" onClick={() => refetch()}>重试</Button></div>
        : !data ? <EmptyState variant="fill" loading description="正在读取本机草稿…" />
        : !data.rows.length ? <EmptyState variant="fill" icon={<FilePenLine size={28} aria-hidden />} title="没有未完成的草稿"
          description="这台电脑上尚未保存的书签、片段和笔记会显示在这里。" />
        : <>
          <div className={styles.header}>仅在本机 · {data.rows.length} 条草稿
            {data.count > 0 && ` · ${data.count} 张截图 · ${formatFileSize(data.bytes)}`}
          </div>
          {data.rows.map(row =>
            <div className={styles.row} key={row.key}>
              {row.shots.length > 0 && <div className={styles.thumb}>
                <ShotImage catalogId={catalogId} shot={row.shots[0]} alt="草稿截图" /></div>}
              <div className={styles.info}>
                <div className={styles.draftTitle} title={row.title}>{row.title || '影片 #' + row.videoId}</div>
                <div className={styles.draftMeta}>
                  {row.label}{row.shots.length > 0 && ` · ${row.shots.length} 张截图`}
                  {' · 编辑于 '}<time dateTime={new Date(row.updatedAt).toISOString()}>{draftDate.format(row.updatedAt)}</time>
                  {row.updatedAt < Date.now() - 30 * 86400000 && ' · 已超过 30 天'}
                </div>
              </div>
              <Button size="sm" aria-label={'继续编辑 ' + row.label} onClick={() => open(row)}>继续编辑</Button>
              <IconButton label={'丢弃草稿 ' + row.label} icon={<Trash2 size={14} />} onClick={() => discard(row)} />
            </div>)}
        </>}
    </ScrollViewport>
    {editing && <NoteEditorModal {...editing} />}
    {deleting && <Modal title="丢弃本机草稿" danger confirmText="丢弃" onCancel={() => discard(undefined)}
      onConfirm={async () => {
        await discardFrames(catalogId, [...deleting.shots, ...deleting.removed])
        localStorage.removeItem(deleting.key)
        localStorage.removeItem(deleting.key + ':attempt')
        discard(undefined)
        await refetch()
      }}>此草稿将从本机删除，无法恢复。</Modal>}
  </>
}
