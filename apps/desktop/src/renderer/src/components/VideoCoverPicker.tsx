import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronFirst, ChevronLast, Film, Pause, Play, RotateCcw, RotateCw } from 'lucide-react'
import type { CoverFrame } from '@shared/desktop/playback'
import type { VideoDetail } from '@shared/videoTypes'
import { canPickCover } from '@shared/desktop/playback'
import { groupPlayback, playbackTags, playbackTitle } from '@shared/playbackVersions'
import { api } from '../api'
import { playbackTime } from '../playback/playbackTime'
import { invalidateVideoLibraryQueries } from '../query/invalidateLibraryQueries'
import Button from './Button'
import IconButton from './IconButton'
import Modal from './Modal'
import SelectControl from './SelectControl'
import { useToast } from './Toast'
import { discardFrame, positions, useCoverFrames } from './useCoverFrames'
import { formatVideoQuality } from './videoResourcePresentation'
import styles from './VideoCoverPicker.module.css'

export interface SelectedCover { id: string; image: string }

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000)
  return playbackTime(ms / 1000) + '.' + String(ms % 1000).padStart(3, '0')
}

function Preview({ image, error, retry }: { image?: string; error: boolean; retry: () => void }) {
  return <div className={styles.preview}>
    {error ? <div className={styles.message} role="alert">
      <span>无法读取画面，请检查视频能否访问和跳转。暂不支持 HDR 视频。</span>
      <Button size="sm" onClick={retry}>重试</Button>
    </div> : image ? <img src={image} alt="所选封面预览" draggable={false} /> :
      <span role="status"><Film size={20} /> 正在读取画面…</span>}
  </div>
}

export function coverSources(video: VideoDetail) {
  return groupPlayback(video.resources).flatMap((group, index) =>
    group.filter(canPickCover).map(resource => {
      const part = resource.part_number != null ? '第 ' + resource.part_number + ' 盘' : ''
      const name = resource.display_name || resource.display_locator.split(/[\\/]/).pop()
      const tags = playbackTags(video, resource, formatVideoQuality(resource.quality))
      const label = [playbackTitle(group, index), ...tags, part, name].filter(Boolean).join(' · ')
      return { resource, label }
    }))
}

interface PickerProps {
  sources: ReturnType<typeof coverSources>
  onSelect: (draft: SelectedCover) => void
  onCancel: () => void
}

export function VideoCoverPicker({ sources, onCancel, onSelect }: PickerProps) {
  const [resourceId, setResourceId] = useState(() =>
    (sources.find(item => item.resource.is_primary) ?? sources[0]).resource.id)
  const { resource, label } = sources.find(item => item.resource.id === resourceId) ?? sources[0]
  const { frame, pending, playing, samples, error, cursor, controller, retry } =
    useCoverFrames(resource.library_id, resource.video_id, resource.id)
  const position = cursor ?? frame?.seconds ?? 0
  const duration = frame?.duration ?? 0
  const locked = !frame || error || pending
  const jump = (delta: number) => controller.current?.move(Math.max(0, Math.min(duration, position + delta)))
  const select = async () => {
    if (!controller.current || !frame || locked || playing) return
    const id = await controller.current.pin()
    onSelect({ id, image: frame.image })
  }

  return <Modal title="从视频选取封面" size="lg" confirmText="使用此帧" onConfirm={select}
    confirmDisabled={locked || playing} onCancel={onCancel} actionHint="保存影片资料后生效">
    <div className={styles.picker}>
      {sources.length > 1
        ? <SelectControl aria-label="版本与分盘" value={resource.id} onChange={event => setResourceId(Number(event.target.value))}>
          {sources.map(item => <option key={item.resource.id} value={item.resource.id}>{item.label}</option>)}
        </SelectControl>
        : <div className={styles.source} title={label}>{label}</div>}
      <Preview image={frame?.image} error={error} retry={retry} />
      <div className={styles.controls}>
        <input type="range" className={styles.timeline} aria-label="选帧位置" aria-valuetext={timestamp(position)}
          disabled={!frame || error} min={0} max={duration || 1} step={0.001} value={position}
          onChange={event => controller.current?.move(Number(event.target.value))}
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            if (locked) return
            const next = event.key === 'ArrowRight'
            if (event.shiftKey) jump(next ? 5 : -5)
            else controller.current?.move(next ? 'next' : 'previous')
          }} />
        <div className={styles.transport}>
          <time>{timestamp(position)}</time>
          <div className={styles.buttons}>
            <Button variant="ghost" size="sm" aria-label="后退 5 秒" disabled={locked} onClick={() => jump(-5)}><RotateCcw size={15} />5</Button>
            <IconButton label="上一帧" icon={<ChevronFirst size={17} />} disabled={locked || position <= 0} onClick={() => controller.current?.move('previous')} />
            <IconButton label={playing ? '暂停预览' : '播放预览'} tone="accent" size="control"
              icon={playing ? <Pause size={18} /> : position >= duration && frame ? <RotateCcw size={18} /> : <Play size={18} />} disabled={locked}
              onClick={() => controller.current?.move(playing ? 'pause' : 'play')} />
            <IconButton label="下一帧" icon={<ChevronLast size={17} />} disabled={locked || position >= duration} onClick={() => controller.current?.move('next')} />
            <Button variant="ghost" size="sm" aria-label="前进 5 秒" disabled={locked} onClick={() => jump(5)}><RotateCw size={15} />5</Button>
          </div>
          <time>{playbackTime(duration)}</time>
        </div>
      </div>
      <div className={styles.strip} role="group" aria-label="候选画面">
        {positions.map(percent => {
          const sample = samples[percent]
          const time = sample?.seconds ?? percent / 100 * duration
          return <button key={percent} type="button" disabled={!sample || error} className={styles.sample}
            aria-label={'跳至 ' + timestamp(time)} aria-pressed={!!sample && Math.abs(position - time) < 0.001}
            onClick={() => controller.current?.move(time)}>
            {sample && <img src={sample.image} alt="" draggable={false} />}
            <span>{duration ? playbackTime(time).replace(/^00:/, '') : percent + '%'}</span>
          </button>
        })}
      </div>
    </div>
  </Modal>
}

export function CurrentFrameCover({ sessionId, videoId, onClose }: {
  sessionId: string; videoId: number; onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [attempt, setAttempt] = useState(0)
  const [frame, setFrame] = useState<(CoverFrame & { id: string })>()
  const [error, setError] = useState(false)
  useEffect(() => {
    const id = crypto.randomUUID()
    let disposed = false
    setError(false)
    setFrame(undefined)
    queueMicrotask(() => {
      if (disposed) return
      void api.playback.coverFrame({ id, sessionId, action: 'current' }).then(result => {
        if (disposed) return
        if (result) setFrame({ ...result, id })
        else setError(true)
      }).catch(() => { if (!disposed) setError(true) })
    })
    return () => { disposed = true; discardFrame(id) }
  }, [sessionId, attempt])
  const save = async () => {
    if (!frame) return
    const saved = await api.videos.edit(videoId, { coverFrameId: frame.id }, { V: frame.version })
    if (!saved) throw new Error('封面保存失败')
    invalidateVideoLibraryQueries(queryClient)
    window.dispatchEvent(new CustomEvent('video-cover-changed', { detail: videoId }))
    toast.show('封面已更新', 'success')
    onClose()
  }
  return <Modal title="使用当前画面" size="md" confirmText="设为封面" onConfirm={save} onCancel={onClose}
    confirmDisabled={!frame} hint="确认后将替换这部影片所有版本共用的封面。">
    <Preview image={frame?.image} error={error} retry={() => setAttempt(value => value + 1)} />
  </Modal>
}
