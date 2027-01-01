import { useEffect, useRef, useState } from 'react'
import { ImageOff, NotebookPen, RefreshCw } from 'lucide-react'
import type { VideoNote } from '@shared/videoNotes'
import { api } from '../api'
import { useTheme } from '../components/ThemeProvider'
import IconButton from '../components/IconButton'
import { noteVersion } from './noteQueries'
import styles from './NoteList.module.css'

export default function NoteThumbnail({ catalogId, note }: { catalogId: string; note: VideoNote }) {
  const { privacyMode } = useTheme()
  const hidden = privacyMode.privacyModeEnabled || note.status !== 'available' || !!note.deletedAt || note.startMs == null
  const root = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<string | null>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    setFrame(undefined)
    if (hidden) return
    let current: string | undefined
    function cancel() {
      if (!current) return
      void api.playback.notePreview({ action: 'cancel', requestId: current }).catch(() => {})
      current = undefined
    }
    function load() {
      if (current) return
      const requestId = current = crypto.randomUUID()
      void api.playback.notePreview({ action: 'read', catalogId, ref: noteVersion(note), requestId, regenerate: refresh > 0 })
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
  }, [hidden, note, catalogId, refresh])
  if (note.startMs === null) return <div className={styles.thumbnail}>
    <NotebookPen size={28} aria-hidden />
    <span>影片笔记</span>
  </div>
  if (hidden) return null
  return <div className={styles.thumbnail} ref={root}>
    {frame ? <img alt="" draggable={false} className={styles.frame} src={frame} /> :
      frame === null ? <ImageOff size={20} aria-label="暂无起点缩略图" /> : <span>读取画面…</span>}
    <div className={styles.regenerate}>
      <IconButton size="sm" label="重新生成起点缩略图" icon={<RefreshCw size={14} />}
        disabled={frame === undefined} onClick={() => setRefresh(value => value + 1)} />
    </div>
  </div>
}
