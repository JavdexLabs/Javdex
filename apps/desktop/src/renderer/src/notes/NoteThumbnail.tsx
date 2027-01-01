import { useNoteMotion } from './NoteMotion'
import { useEffect, useRef, useState } from 'react'
import { Pin, ImageOff, NotebookPen, RefreshCw } from 'lucide-react'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import { api, assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import IconButton from '../components/IconButton'
import { noteVersion } from './noteQueries'
import styles from './NoteList.module.css'

type ThumbnailProps = {
  catalogId: string
  note: VideoNote
  pin?: { label: string; save(source: { frame: string } | { noteId: string; screenshotId: string }): void }
}

export default function NoteThumbnail({ catalogId, note, pin }: ThumbnailProps) {
  const { privacyMode } = useTheme()
  const motion = useNoteMotion(catalogId, note.startMs != null && !note.deletedAt && note.status === 'available' ? note : undefined)
  const [failed, setFailed] = useState<string[]>([])
  const shots = note.screenshots?.filter(item => item.imagePath && !failed.includes(item.imagePath))
  const choice = shots?.find(item => item.display) ?? shots?.[0]
  const path = choice?.imagePath
  const src = !privacyMode.privacyModeEnabled && path && assetUrl(path, 320)
  if (choice && path && src) return <div data-motion-thumb="" {...motion.hover} className={styles.thumbnail}>
    {motion.overlay}
    <img loading="lazy" alt="笔记展示图" className={styles.frame} draggable={false}
      src={src} onError={() => setFailed(paths => [...paths, path])} />
    {pin && <div className={styles.regenerate}>
      <IconButton size="sm" label={pin.label} icon={<Pin size={14} />}
        onClick={() => pin.save({ noteId: note.id, screenshotId: choice.id })} />
    </div>}
  </div>
  if (privacyMode.privacyModeEnabled) return null
  return <StartFrame motion={motion} catalogId={catalogId} note={note} pin={pin} />
}

function StartFrame({ catalogId, note, pin, motion }: ThumbnailProps & { motion: ReturnType<typeof useNoteMotion> }) {
  const hidden = note.status !== 'available' || !!note.deletedAt || note.startMs == null
  const { root, frame, setRefresh } = useStartFrame(catalogId, hidden ? undefined : note)
  if (note.startMs === null) return <div className={styles.thumbnail}>
    <NotebookPen size={28} aria-hidden />
    <span>影片笔记</span>
  </div>
  if (hidden) return null
  return <div data-motion-thumb="" {...motion.hover} className={styles.thumbnail} ref={root}>
    {motion.overlay}
    {frame ? <img alt="" draggable={false} className={styles.frame} src={frame} /> :
      frame === null ? <ImageOff size={20} aria-label="暂无起点缩略图" /> : <span>读取画面…</span>}
    <div className={styles.regenerate}>
      {pin && frame && <IconButton size="sm" label={pin.label} icon={<Pin size={14} />}
        onClick={() => pin.save({ frame })} />}
      <IconButton size="sm" label="重新生成起点缩略图" icon={<RefreshCw size={14} />}
        disabled={frame === undefined} onClick={() => setRefresh(value => value + 1)} />
    </div>
  </div>
}

export function useStartFrame(catalogId: string, note: VideoNoteVersion | undefined) {
  const root = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<string | null>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    setFrame(undefined)
    if (!note) return
    const ref = noteVersion(note)
    let current: string | undefined
    function cancel() {
      if (!current) return
      void api.playback.notePreview({ action: 'cancel', requestId: current }).catch(() => {})
      current = undefined
    }
    function load() {
      if (current) return
      const requestId = current = crypto.randomUUID()
      void api.playback.notePreview({ action: 'read', catalogId, ref, requestId, regenerate: refresh > 0 })
        .catch(() => null).then(data => {
          if (current !== requestId) return
          current = undefined
          observer?.disconnect()
          setFrame(data)
        })
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) load()
      else cancel()
    })
    if (observer && root.current) observer.observe(root.current)
    else load()
    return () => { cancel(); observer?.disconnect() }
  }, [note, catalogId, refresh])
  return { root, frame, setRefresh }
}
