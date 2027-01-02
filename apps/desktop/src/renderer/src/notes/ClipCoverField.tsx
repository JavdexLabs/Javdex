import { useRef, type CSSProperties, type RefObject } from 'react'
import { formatNoteTime } from '@shared/videoNoteTime'
import { useFramePreview } from './noteSources'
import Button from '../components/Button'
import { useTheme } from '../components/ThemeProvider'
import { PreviewBubble, useRangePreview } from '../playback/SeekPreview'
import { clipTime } from '../playback/playbackTime'
import playerStyles from '../playback/PlaybackPanel.module.css'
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

// A preview update must not re-render the controlled input before React handles its change.
function CoverPreview({ slider, source, image, hidden }: {
  slider: RefObject<HTMLInputElement>; source: Props; image?: string | null; hidden: boolean
}) {
  const preview = useRangePreview(slider, 'cover', source.resourceId, hidden)
  const hoverMs = preview.point?.ms
  const selected = hoverMs === (source.coverMs ?? source.startMs)
  const otherFrame = useFramePreview(source, hidden || preview.useSession || selected ? undefined : hoverMs)
  const frame = preview.useSession ? preview.image : selected ? image : otherFrame
  return preview.point && <PreviewBubble point={preview.point} image={hidden ? null : frame} />
}

export default function ClipCoverField(props: Props) {
  const { startMs, endMs, positionMs, coverMs, change } = props
  const hidden = useTheme().privacyMode.privacyModeEnabled
  const timeMs = coverMs ?? startMs
  const label = positionMs === undefined ? formatNoteTime(timeMs) : clipTime(timeMs)
  const slider = useRef<HTMLInputElement>(null)
  const image = useFramePreview(props, hidden ? undefined : timeMs)
  const fill = (timeMs - startMs) * 100 / Math.max(1, endMs - 1 - startMs)
  const inRange = positionMs != null && positionMs >= startMs && positionMs < endMs
  return <div className={styles.cover}>
    <div className={styles.coverImage}>
      {hidden ? '已隐藏' : image ? <img className={styles.coverFrame} alt="片段封面预览" src={image} draggable={false} /> : image === null ? '暂无预览' : '读取中…'}
    </div>
    <div className={styles.coverSettings}>
      <div className={styles.row}>
        <strong className={styles.coverTitle}>片段封面</strong>
        <span>{coverMs == null && '起点 · '}{label}</span>
      </div>
      <input ref={slider} className={`${styles.coverSlider} ${playerStyles.range}`} type="range" aria-label="片段封面位置"
        aria-valuetext={label} min={startMs} max={endMs - 1} step={1} value={timeMs}
        style={{ '--playback-fill': fill + '%' } as CSSProperties} onChange={event => change(event.target.valueAsNumber)} />
      <CoverPreview slider={slider} source={props} image={image} hidden={hidden} />
      <div className={styles.row}>
        {positionMs !== undefined && <Button size="sm" disabled={!inRange}
          title={inRange ? '使用当前画面作为封面' : '请先将播放位置移到片段内'}
          onClick={() => { if (inRange) change(positionMs) }}>用当前画面</Button>}
        <Button size="sm" variant="ghost" disabled={coverMs == null} onClick={() => change(null)}>恢复默认</Button>
      </div>
    </div>
  </div>
}
