import { useNoteMotion } from './NoteMotion'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pin, ImageOff, Play, RefreshCw } from 'lucide-react'
import type { VideoNote, VideoNoteVersion } from '@shared/videoNotes'
import { api, assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import IconButton from '../components/IconButton'
import { noteVersion } from './noteQueries'
import styles from './NoteList.module.css'

type ThumbnailProps = {
  catalogId: string
  note: VideoNote
  playLabel?: string
  onPlay?(): void
  openShot?(index: number): void
  pin?: { label: string; save(source: { frame: string }): void }
}

export default function NoteThumbnail({ catalogId, note, pin, playLabel, onPlay, openShot }: ThumbnailProps) {
  const { privacyMode } = useTheme()
  const motion = useNoteMotion(catalogId, note.startMs != null && note.status === 'available' ? note : undefined)
  const [failed, setFailed] = useState<string[]>([])
  const shots = note.startMs == null ? note.screenshots?.filter(item => item.imagePath && !failed.includes(item.imagePath)) : undefined
  const choice = shots?.find(item => item.display) ?? shots?.[0]
  const path = choice?.imagePath
  const src = !privacyMode.privacyModeEnabled && path && assetUrl(path, 320)
  if (choice && path && src) return <div data-motion-thumb="" {...motion.hover} className={styles.thumbnail}>
    {motion.overlay}
    <img loading="lazy" alt="笔记展示图" className={styles.frame} draggable={false}
      src={src} onError={() => setFailed(paths => [...paths, path])} />
    {openShot && <button type="button" aria-label="打开笔记展示图" className={styles.openShot}
      onClick={() => openShot(note.screenshots!.indexOf(choice))} />}
  </div>
  if (privacyMode.privacyModeEnabled) return null
  return <NoteFrame motion={motion} catalogId={catalogId} note={note} pin={pin} playLabel={playLabel} onPlay={onPlay} />
}

function NoteFrame({ catalogId, note, pin, motion, onPlay, playLabel }: ThumbnailProps & { motion: ReturnType<typeof useNoteMotion> }) {
  const hidden = note.status !== 'available' || note.startMs == null
  const { root, frame, setRefresh } = useNoteFrame(catalogId, hidden ? undefined : note)
  if (note.startMs === null) return <div className={styles.thumbnail}>
    <ImageOff size={20} aria-hidden />
    <span>截图缺失</span>
  </div>
  if (hidden) return null
  return <div data-motion-thumb="" {...motion.hover} className={styles.thumbnail} ref={root}>
    {motion.overlay}
    {frame ? <img alt={note.endMs != null ? '片段封面' : '书签画面'} draggable={false} className={styles.frame} src={frame} /> :
      frame === null ? <ImageOff size={20} aria-label={note.coverMs != null ? '暂无片段封面' : '暂无起点缩略图'} /> : <span>读取画面…</span>}
    {onPlay && <button className={styles.playCover} type="button" title={playLabel ?? (note.endMs != null ? '仅播放此段' : '跳到书签')}
      aria-label={playLabel ?? (note.endMs != null ? '仅播放此段' : '跳到书签')} onClick={onPlay}>
      <Play size={20} fill="currentColor" aria-hidden />
    </button>}
    <div className={styles.regenerate} data-cover={onPlay ? '' : undefined}>
      {pin && frame && <IconButton size="sm" label={pin.label} icon={<Pin size={14} />}
        onClick={() => pin.save({ frame })} />}
      <IconButton size="sm" label={note.coverMs != null ? '重新读取片段封面' : '重新生成起点缩略图'} icon={<RefreshCw size={14} />}
        disabled={frame === undefined} onClick={() => setRefresh(value => value + 1)} />
    </div>
  </div>
}

export function ClipSummary({ catalogId, note, children }: ThumbnailProps & { children: ReactNode }) {
  const hidden = useTheme().privacyMode.privacyModeEnabled || note.status !== 'available'
  const { root, frame } = useNoteFrame(catalogId, hidden ? undefined : note)
  if (hidden) return <>{children}</>
  return <div className={styles.clipSummary} ref={root}>
    {frame && <img alt="片段封面" className={styles.clipCover} draggable={false} src={frame} />}
    <div className={styles.main}>{children}</div>
  </div>
}

export function useNoteFrame(catalogId: string, note: VideoNoteVersion | undefined) {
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
