import { Captions, FolderOpen, Minus, Plus, RefreshCw, RotateCcw } from 'lucide-react'
import type { PlaybackControl, PlaybackSnapshot } from '@shared/desktop/playback'
import { api } from '../api'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import SelectControl from '../components/SelectControl'
import { useToast } from '../components/Toast'
import { UI_ICON_MD } from '../components/iconDefaults'
import SubtitleTasksButton from './SubtitleTasksButton'
import PlaybackSettingsSection from './PlaybackSettingsSection'
import styles from './PlaybackSettings.module.css'

export default function SubtitleTrackSettings({ playback, selector, control, disabled, onOpenLocalModels, onOpenSources }: {
  playback: PlaybackSnapshot
  selector: JSX.Element
  control: (command: PlaybackControl) => void
  disabled: boolean
  onOpenSources?: () => void
  onOpenLocalModels: () => void
}): JSX.Element {
  const toast = useToast()
  const { sessionId, subtitleDelay, subtitleSize, subtitleNotice, source } = playback
  const subtitle = playback.tracks.find(track => track.type === 'sub' && track.selected)
  const codec = subtitle?.codec
  const sizeSupported = codec && ['subrip', 'srt', 'webvtt', 'text', 'mov_text'].includes(codec)
  const sizeLabel = !subtitle ? '未选择字幕' : sizeSupported ? undefined
    : codec === 'ass' || codec === 'ssa' ? '自带样式' : '保持原样'
  const sizes = [...new Set([30, 40, 55, 70, 85, ...(subtitleSize == null ? [] : [subtitleSize])])].sort((a, b) => a - b)
  const delayDisabled = disabled || !subtitle || subtitleDelay == null
  const setDelay = (seconds: number): void => control({ kind: 'subtitle-delay', seconds: Math.max(-60, Math.min(60, seconds)) })
  const showError = (error: Error): void => toast.show(error.message, 'error')
  const management = source !== 'direct' ? { target: playback.target, onOpenSources, onOpenLocalModels } : null

  return <PlaybackSettingsSection icon={Captions} title="字幕轨道" trailing={
    management && <SubtitleTasksButton {...management} label="字幕管理" />
  }>
    {selector}
    {subtitleNotice && <p className={styles.status} role="status">{subtitleNotice}</p>}
    <div className={styles.actions}>
      {management && <SubtitleTasksButton {...management} onlineShortcut />}
      <Button size="sm" aria-label="选择本机外挂字幕" title="选择本机外挂字幕"
        onClick={() => void api.playback.subtitle(sessionId).catch(showError)}>
        <FolderOpen {...UI_ICON_MD} />加载外挂
      </Button>
      {management && <IconButton size="control" className={styles.refresh} label="刷新同目录字幕" icon={<RefreshCw {...UI_ICON_MD} />}
        onClick={() => void api.playback.refreshSubtitles(sessionId)
          .then(notice => { if (notice) toast.show(notice, 'error') }).catch(showError)} />}
    </div>
    <label className={styles.row} title="仅纯文本字幕支持调整字号，ASS 和图像字幕保持原样">
      字幕字号
      <SelectControl aria-label="字幕字号" value={subtitleSize ?? ''} displayLabel={sizeLabel}
        disabled={disabled || !sizeSupported || subtitleSize == null}
        onChange={event => control({ kind: 'subtitle-size', value: Number(event.target.value) })}>
        {subtitleSize == null && <option value="">未知</option>}
        {sizes.map(value => <option key={value} value={value}>{value}</option>)}
      </SelectControl>
    </label>
    <div className={styles.row} role="group" aria-label="字幕延迟">
      <span>字幕延迟</span>
      <div className={styles.delay}>
        <div className={styles.stepper}>
          <IconButton label="提前 0.5 秒" icon={<Minus {...UI_ICON_MD} />} size="sm"
            disabled={delayDisabled || subtitleDelay <= -60} onClick={() => setDelay((subtitleDelay ?? 0) - 0.5)} />
          <output>{subtitleDelay == null ? '未知' : `${subtitleDelay.toFixed(1)} 秒`}</output>
          <IconButton label="延后 0.5 秒" icon={<Plus {...UI_ICON_MD} />} size="sm"
            disabled={delayDisabled || subtitleDelay >= 60} onClick={() => setDelay((subtitleDelay ?? 0) + 0.5)} />
        </div>
        <IconButton label="重置延迟" icon={<RotateCcw {...UI_ICON_MD} />} size="sm"
          disabled={delayDisabled || subtitleDelay === 0} onClick={() => setDelay(0)} />
      </div>
    </div>
  </PlaybackSettingsSection>
}
