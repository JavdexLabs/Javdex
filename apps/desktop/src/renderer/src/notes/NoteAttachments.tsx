import NoteThumbnail from './NoteThumbnail'
import ScreenshotViewer from './ScreenshotViewer'
import { useToast } from '../components/Toast'
import type { VideoNote } from '@shared/videoNotes'
import { noteVersion, useNoteRefresh } from './noteQueries'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Images, ImageOff } from 'lucide-react'
import { api, assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import { fromSaved, type Attachment } from './screenshotDrafts'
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

export function FrameViewer({ catalogId, shots, note, initial, close, display }: {
  catalogId: string; shots: Attachment[]; note?: VideoNote; initial: number; close(): void; display?(index: number): void
}) {
  const toast = useToast()
  const refresh = useNoteRefresh()
  async function setDisplay(index: number) {
    if (!note) return
    try {
      const screenshots = shots.map(({ id, caption }, i) => ({ id, caption, display: index === i, fromNoteId: note.id }))
      await api.notes.update(catalogId, noteVersion(note), { screenshots })
      refresh()
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
  return <ScreenshotViewer catalogId={catalogId} shots={shots} initial={initial} close={close}
    display={note ? setDisplay : display} />
}

export function SavedAttachments({ catalogId, note, mode }: { catalogId: string; note: VideoNote; mode: 'cover' | 'count' }) {
  const { privacyMode } = useTheme()
  const [viewer, view] = useState<number>()
  if (!note.screenshots?.length || privacyMode.privacyModeEnabled) return null
  const shots = fromSaved(note)
  return <>
    {mode === 'cover' ? <NoteThumbnail catalogId={catalogId} note={note} openShot={view} /> :
      <button className={styles.count} type="button" aria-label={'查看 ' + shots.length + ' 张截图'}
        onClick={() => view(Math.max(0, shots.findIndex(shot => shot.display)))}>
        <Images size={14} aria-hidden />{shots.length} 张
      </button>}
    {viewer !== undefined && <FrameViewer catalogId={catalogId} note={note} shots={shots} initial={viewer} close={() => view(undefined)} />}
  </>
}
