import NoteThumbnail from './NoteThumbnail'
import ScreenshotViewer from './ScreenshotViewer'
import { useToast } from '../components/Toast'
import type { VideoNote } from '@shared/videoNotes'
import { noteVersion, useNoteRefresh } from './noteQueries'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Images, GripVertical, ImageOff, ImagePlus, Star, Trash2 } from 'lucide-react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api, assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import { detachImage, fromSaved, type Attachment } from './screenshotDrafts'
import IconButton from '../components/IconButton'
import Button from '../components/Button'
import Modal from '../components/Modal'
import TextInput from '../components/TextInput'
import styles from './NoteAttachments.module.css'

export function ShotImage({ catalogId, shot, alt }: { catalogId: string; shot: Attachment; alt: string }) {
  const { privacyMode } = useTheme()
  const hidden = privacyMode.privacyModeEnabled
  const [failed, setFailed] = useState<string>()
  const draft = useQuery({
    queryKey: ['draft-image', catalogId, shot.id],
    queryFn: () => api.notes.draftImage(catalogId, shot.id),
    enabled: !!shot.draftId && !hidden, staleTime: Infinity, retry: false, gcTime: 0
  })
  if (hidden) return null
  const src = shot.draftId ? draft.data : assetUrl(shot.imagePath, 320)
  if (src && failed !== shot.id) return <img className={styles.image} alt={alt} src={src} loading="lazy"
    draggable={false} onError={() => setFailed(shot.id)} />
  const label = draft.isLoading ? '读取截图…' : '截图缺失'
  return <span className={styles.missing} role="img" aria-label={label} title={label}>
    <ImageOff size={16} aria-hidden />{label}
  </span>
}

interface Props {
  videoId: number
  catalogId: string
  shots: Attachment[]
  setShots(value: Attachment[]): void
  body: string
  setBody(text: string): void
  insert(shot: Attachment): void
  remove(shot: Attachment): void
}

export default function NoteAttachments({ videoId, catalogId, shots, body, setBody, setShots, insert, remove }: Props) {
  const { privacyMode } = useTheme()
  const [viewer, view] = useState<number>()
  const [deleting, confirm] = useState<Attachment>()
  const [undo, setUndo] = useState<{ shots: Attachment[]; before: string; after: string }>()
  const dragging = useRef<number>()
  if (!shots.length && !undo) return null
  const detached = deleting && detachImage(body, deleting.id)
  function move(from: number, to: number) {
    const ordered = [...shots]
    ordered.splice(to, 0, ...ordered.splice(from, 1))
    setShots(ordered)
  }
  function drop(shot: Attachment) {
    const { text } = detachImage(body, shot.id)
    setUndo({ shots, before: body, after: text })
    const rest = shots.filter(item => item.id !== shot.id)
    const next = shots.indexOf(shot) % rest.length
    setShots(!shot.display ? rest : rest.map((item, i) => ({ ...item, display: i === next })))
    setBody(text)
    remove(shot)
    confirm(undefined)
  }
  return <details className={styles.attachments} open>
    <summary>截图附件 · {shots.length}</summary>
    {undo && <Button size="sm" variant="ghost" onClick={() => {
      const restored = undo.shots.find(shot => shots.every(current => current.id !== shot.id))
      if (restored) {
        const next = [...shots]
        next.splice(undo.shots.indexOf(restored), 0, restored)
        setShots(restored.display ? next.map(item => ({ ...item, display: item.id === restored.id })) : next)
      }
      if (body === undo.after) setBody(undo.before)
      setUndo(undefined)
    }}>撤销移除</Button>}
    <div className={styles.strip}>
      {shots.map((shot, i) => <div key={shot.id} className={styles.tile} onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault()
          if (dragging.current !== undefined) move(dragging.current, i)
          dragging.current = undefined
        }}>
        <span draggable className={styles.drag} aria-label={'拖动截图 ' + (i + 1)}
          onDragStart={event => { event.dataTransfer.setData('text/plain', ''); dragging.current = i }}
          onDragEnd={() => { dragging.current = undefined }}>
          <GripVertical size={13} />{formatNoteTime(shot.origin.timeMs)}
        </span>
        {shot.origin.videoId !== videoId && <span className={styles.source} title={shot.origin.videoTitle}>
          来自其他影片 · {shot.origin.code || shot.origin.videoTitle}
        </span>}
        {!privacyMode.privacyModeEnabled && <button className={styles.open} aria-label={'查看截图 ' + (i + 1)}
          onClick={() => view(i)} type="button"><ShotImage shot={shot} catalogId={catalogId} alt={'截图 ' + (i + 1)} /></button>}
        <TextInput aria-label={'截图说明 ' + (i + 1)} placeholder="添加说明" value={shot.caption}
          onChange={event => setShots(shots.map(item => item === shot ? { ...item, caption: event.target.value } : item))} />
        <div className={styles.actions}>
          <IconButton size="sm" label={'前移截图 ' + (i + 1)} icon={<ArrowLeft size={13} />} disabled={!i}
            onClick={() => move(i, i - 1)} />
          <IconButton size="sm" label={'后移截图 ' + (i + 1)} icon={<ArrowRight size={13} />} disabled={i === shots.length - 1}
            onClick={() => move(i, i + 1)} />
          <IconButton size="sm" label={'插入截图 ' + (i + 1)} icon={<ImagePlus size={14} />} onClick={() => insert(shot)} />
          <IconButton size="sm" label={'设为展示图 ' + (i + 1)} icon={<Star size={14} fill={shot.display ? 'currentColor' : 'none'} />}
            tone={shot.display ? 'accent' : 'default'} aria-pressed={!!shot.display}
            onClick={() => setShots(shots.map(item => ({ ...item, display: item === shot && !item.display })))} />
          <IconButton size="sm" tone="danger" label={'移除截图 ' + (i + 1)} icon={<Trash2 size={13} />} onClick={() => confirm(shot)} />
        </div>
      </div>)}
    </div>
    {viewer !== undefined && <ScreenshotViewer catalogId={catalogId} shots={shots} initial={viewer} close={() => view(undefined)}
      display={index => setShots(shots.map((item, i) => ({ ...item, display: i === index })))} />}
    {deleting && <Modal title="移除截图" danger confirmText="确认移除" onCancel={() => confirm(undefined)}
      onConfirm={() => drop(deleting)}>
      正文中有 {detached?.count} 处展示，将一并移除。保存前可撤销。
    </Modal>}
  </details>
}

export function SavedAttachments({ catalogId, note, mode }: { catalogId: string; note: VideoNote; mode?: 'cover' | 'count' }) {
  const { privacyMode } = useTheme()
  const toast = useToast()
  const refresh = useNoteRefresh()
  const [viewer, view] = useState<number>()
  if (!note.screenshots?.length || privacyMode.privacyModeEnabled) return null
  const shots = fromSaved(note)
  async function display(index: number) {
    try {
      const screenshots = shots.map(({ id, caption }, i) => ({ id, caption, display: index === i, fromNoteId: note.id }))
      await api.notes.update(catalogId, noteVersion(note), { screenshots })
      refresh()
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
  return <>
    {mode === 'cover' ? <NoteThumbnail catalogId={catalogId} note={note} openShot={view} /> :
      mode === 'count' ? <button className={styles.count} type="button" aria-label={'查看 ' + shots.length + ' 张截图'}
      onClick={() => view(Math.max(0, shots.findIndex(shot => shot.display)))}>
      <Images size={14} aria-hidden />{shots.length} 张
    </button> : <div className={styles.strip}>
      {shots.map((shot, i) => <button className={styles.open} aria-label={'查看截图 ' + (i + 1)} type="button"
        key={shot.id} title={[shot.origin.videoId !== note.videoId && '来自其他影片 · ' + shot.origin.videoTitle,
          shot.caption, formatNoteTime(shot.origin.timeMs)].filter(Boolean).join(' · ')} onClick={() => view(i)}>
        <ShotImage shot={shot} catalogId={catalogId} alt={shot.caption || '截图 ' + (i + 1)} />
      </button>)}
    </div>}
    {viewer !== undefined && <ScreenshotViewer catalogId={catalogId} shots={shots} initial={viewer} close={() => view(undefined)}
      display={display} />}
  </>
}

export function AttachmentPicker({ catalogId, shots, choose, close }: {
  catalogId: string; shots: Attachment[]; choose(shot: Attachment): void; close(): void
}) {
  return <Modal title="插入截图附件" size="md" hideActions onCancel={close}>
    <div className={styles.picker}>
      {shots.map((shot, index) => <button type="button" key={shot.id} onClick={() => choose(shot)}
        aria-label={`插入第 ${index + 1} 张截图`} title={shot.caption || shot.origin.videoTitle}>
        <ShotImage shot={shot} alt={'截图 ' + (index + 1)} catalogId={catalogId} />
        <span>{[formatNoteTime(shot.origin.timeMs), shot.caption].filter(Boolean).join(' · ')}</span>
      </button>)}
    </div>
  </Modal>
}
