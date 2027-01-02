import { SkipBack, SkipForward } from 'lucide-react'
import type { PlaybackClip, PlaybackControl } from '@shared/desktop/playback'
import { noteTimes } from '@shared/videoNoteTime'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import styles from './PlaybackNotes.module.css'

export function SkippedClips({ failures }: Pick<PlaybackClip, 'failures'>) {
  if (!failures?.length) return null
  return <div className={styles.skipped} role="status">
    已跳过 {failures.length} 段 · {failures.map(item => '第 ' + (item.index + 1) + ' 段 ' + item.reason).join('，')}
  </div>
}

export default function ClipControls({ clip, control }: {
  clip: PlaybackClip
  control(command: Extract<PlaybackControl, { kind: 'clip' | 'restart' }>): void
}) {
  const index = clip.index ?? 0
  const total = clip.total ?? 1
  return <div className={styles.clip} aria-label="片段播放" role="group">
    <span>{clip.mode === 'queue' ? `片段连播 · ${index + 1} / ${total}` :
      clip.mode === 'loop' ? '循环播放' : clip.reference ? '时间回看' : '仅播放此段'} · {noteTimes(clip.point ? { startMs: clip.startMs, endMs: null } : clip)}</span>
    {clip.mode === 'queue' && <>
      <IconButton label="上一段" size="sm" icon={<SkipBack size={14} />} disabled={!index && clip.queueMode !== 'all'}
        onClick={() => control({ kind: 'clip', action: 'previous' })} />
      <IconButton label="下一段" title={clip.nextTitle && '下一段 · ' + clip.nextTitle} size="sm" icon={<SkipForward size={14} />} disabled={index >= total - 1 && clip.queueMode !== 'all'}
        onClick={() => control({ kind: 'clip', action: 'next' })} />
    </>}
    {clip.ended && <Button size="sm" onClick={() => control({ kind: 'restart' })}>{clip.point ? '重新回看' : clip.mode === 'queue' ? '重新播放' : '重新播放此段'}</Button>}
    <Button size="sm" variant={clip.ended ? 'primary' : 'default'}
      onClick={() => control({ kind: 'clip', action: 'continue' })}>{clip.reference ? '继续正常播放' : '继续播放影片'}</Button>
    {clip.canReturn && <Button size="sm" onClick={() => control({ kind: 'clip', action: 'return' })}>返回原位置</Button>}
    <Button size="sm" variant="ghost" onClick={() => control({ kind: 'clip', action: 'exit' })}>{clip.reference ? '退出回看' : '退出片段模式'}</Button>
    <SkippedClips failures={clip.failures} />
  </div>
}
