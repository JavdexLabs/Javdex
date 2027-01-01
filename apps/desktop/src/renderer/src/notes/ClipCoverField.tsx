import { useEffect, useState } from 'react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { api } from '../api'
import Button from '../components/Button'
import { useTheme } from '../components/ThemeProvider'
import styles from './VideoNoteEditor.module.css'

interface Props {
  catalogId: string
  videoId: number
  resourceId: number
  startMs: number
  endMs: number
  positionMs?: number | null
  coverMs: number | null
  change(time: number | null): void
}

export default function ClipCoverField({ catalogId, videoId, resourceId, startMs, endMs, positionMs, coverMs, change }: Props) {
  const hidden = useTheme().privacyMode.privacyModeEnabled
  const timeMs = coverMs ?? startMs
  const [image, setImage] = useState<string | null>()
  useEffect(() => {
    setImage(undefined)
    if (hidden) return
    let active = true
    let loading = false
    const requestId = crypto.randomUUID()
    const loadFrame = async () => {
      loading = true
      const frame = await api.playback.notePreview({ action: 'cover', requestId, catalogId, videoId, resourceId, timeMs }).catch(() => null)
      loading = false
      if (active) setImage(frame)
    }
    const timer = setTimeout(() => { void loadFrame() }, 180)
    return () => {
      clearTimeout(timer)
      if (loading) void api.playback.notePreview({ action: 'cancel', requestId }).catch(() => {})
      active = false
    }
  }, [catalogId, videoId, resourceId, timeMs, hidden])
  const inRange = positionMs != null && positionMs >= startMs && positionMs < endMs
  return <div className={styles.cover}>
    <div className={styles.coverImage}>
      {hidden ? '已隐藏' : image ? <img className={styles.coverFrame} alt="片段封面预览" src={image} draggable={false} /> : image === null ? '暂无预览' : '读取中…'}
    </div>
    <div className={styles.coverSettings}>
      <div className={styles.row}>
        <strong className={styles.coverTitle}>片段封面</strong>
        <span>{coverMs == null && '起点 · '}{formatNoteTime(timeMs)}</span>
      </div>
      <input className={styles.coverSlider} type="range" aria-label="片段封面位置" aria-valuetext={formatNoteTime(timeMs)} min={startMs} max={endMs - 1}
        step={1} value={timeMs} onChange={event => change(event.target.valueAsNumber)} />
      <div className={styles.row}>
        {positionMs !== undefined && <Button size="sm" disabled={!inRange}
          title={inRange ? '使用当前画面作为封面' : '请先将播放位置移到片段内'}
          onClick={() => { if (inRange) change(positionMs) }}>用当前画面</Button>}
        <Button size="sm" variant="ghost" disabled={coverMs == null} onClick={() => change(null)}>恢复默认</Button>
      </div>
    </div>
  </div>
}
