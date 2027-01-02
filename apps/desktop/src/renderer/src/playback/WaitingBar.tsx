import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import { Film, ListVideo, Maximize, Play, RotateCcw, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { FilmQueueRow, FilmQueueState } from '@shared/desktop/filmQueue'
import { api, assetUrl } from '../api'
import IconButton from '../components/IconButton'
import GridImage from '../components/GridImage'
import Button from '../components/Button'
import { ClearQueueButton } from '../filmQueue/QueueControls'
import { useFilmCommand } from '../filmQueue/useFilmCommand'
import { mediaLibraryVideoDetailPath } from '../listView/mediaLibraryRoutes'
import { libraryVideoDetailPath } from '../listView/libraryRoutes'
import { playbackTime } from './playbackTime'
import styles from './PlaybackPanel.module.css'

export function QueueButton({ total, index, open, toggle, disabled, clips }: {
  total: number; index: number; open: boolean; toggle(): void; disabled?: boolean; clips?: boolean
}) {
  const label = clips ? '播放队列' : '正在播放'
  return <IconButton size="control" className={styles.queueButton} data-queue-toggle=""
    icon={<><ListVideo size={18} /><span className={styles.queueCount}>{total.toLocaleString('zh-CN')}</span></>}
    label={label} title={label + ' · 第 ' + (index + 1) + ' / ' + total + (clips ? ' 段' : ' 部') + ' (P)'}
    aria-expanded={open} aria-pressed={open} disabled={disabled} tone={open ? 'accent' : 'default'} onClick={toggle} />
}

function useFilmLabel({ catalogId, serverId, revision, index, offline }: FilmQueueState, target?: number | 'next') {
  const [label, setLabel] = useState('')
  useEffect(() => {
    if (offline || target == null) return
    let active = true
    const query = target === 'next' ? { next: true } : { videoId: target }
    void api.filmQueue.page({ catalogId, ...query }).then(({ items: [row] }) => {
      if (active && row) setLabel([row.code, row.title].filter(Boolean).join(' · '))
    }).catch(() => { /* Labels are optional when a catalog read fails. */ })
    return () => { active = false; setLabel('') }
  }, [catalogId, serverId, revision, index, target, offline])
  return label
}

export function NextFilmButton({ queue, disabled, onClick }: {
  queue: FilmQueueState; disabled: boolean; onClick(): void
}) {
  const [hover, setHover] = useState(false)
  const target = useFilmLabel(queue, hover && !disabled ? 'next' : undefined)
  return <IconButton size="control" icon={<SkipForward size={17} />} label="下一部" disabled={disabled}
    title={target ? '下一部 · ' + target : '下一部 (Shift + N)'} onClick={onClick}
    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    onFocus={() => setHover(true)} onBlur={() => setHover(false)} />
}

// Retain only the current catalog's idle view while it fades. Never retain a playback session.
export function useWaitingDock(films: FilmQueueState | null, idle: boolean) {
  const [entering, setEntering] = useState(false)
  const [previous, setPrevious] = useState<FilmQueueState | null>(null)
  const waiting = idle && films?.current ? films : null
  const sameCatalog = previous && previous.catalogId === films?.catalogId && previous.serverId === films.serverId
  const leaving = idle && sameCatalog && !!previous.total && !films.total &&
    window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
  useLayoutEffect(() => {
    if (!leaving) {
      if (waiting && sameCatalog && !previous.total) setEntering(true)
      if (!waiting) setEntering(false)
      setPrevious(idle ? films : null)
      return
    }
    // A background window can suppress animationend.
    const timeout = setTimeout(() => setPrevious(null), 400)
    return () => clearTimeout(timeout)
  }, [films, idle, leaving, previous, sameCatalog, waiting])
  return {
    queue: leaving ? previous : waiting, leaving: !!leaving, entering,
    finish() {
      if (leaving) setPrevious(null)
      setEntering(false)
    }
  }
}

export function WaitingBar({ queue, open, toggle }: {
  queue: FilmQueueState; open: boolean; toggle(): void
}) {
  const command = useFilmCommand()
  const { catalogId, revision, offline, current, ended, total, index, repeat, manualFailure, allUnavailable } = queue
  const videoId = current!.videoId
  const [row, setRow] = useState<FilmQueueRow>()
  const [error, setError] = useState('')
  const [broken, setBroken] = useState<string>()
  const [attempt, retry] = useState(0)
  const [audio, setAudio] = useState(queue.audio ?? { volume: 50, muted: false })
  useEffect(() => {
    if (offline) return
    let active = true
    setError('')
    void api.filmQueue.page({ catalogId, videoId, waiting: true }).then(page => {
      if (!active) return
      setRow(page.items[0])
      if (!page.items.length) setError('影片不可用')
    }).catch(() => { if (active) setError('无法读取待播影片') })
    return () => { active = false }
  }, [catalogId, videoId, revision, attempt, offline])
  const item = row?.videoId === videoId && row.resourceId === current?.resourceId ? row : undefined
  const cover = assetUrl(item?.cover_path || item?.posterPath, 320)
  const title = [item?.code, item?.title].filter(Boolean).join(' · ') || '影片 #' + videoId
  const failedId = !allUnavailable && manualFailure?.videoId !== videoId ? manualFailure?.videoId : undefined
  const failedTitle = useFilmLabel(queue, failedId)
  const reason = failedId ? (failedTitle || '影片 #' + failedId) + ' · ' + manualFailure?.reason : manualFailure?.reason
  const message = offline ? '资料库连接异常' : allUnavailable ? '当前队列暂无可播放影片' : error || reason || item?.unavailable
  const position = ended ? 0 : item?.resumeSeconds ?? 0
  const duration = item?.durationSeconds
  const start = (presentation: 'expanded' | 'docked') => command(ended
    ? { action: 'restart', presentation } : { action: 'pick', videoId, presentation })
  const update = (volume: number, muted: boolean) => {
    setAudio({ volume, muted })
    void command({ action: 'audio', volume, muted })
  }
  const disabled = !!(offline || allUnavailable || item?.unavailable || error)
  const path = current?.libraryId ? mediaLibraryVideoDetailPath(current.libraryId, videoId) : libraryVideoDetailPath(videoId)
  return <>
    <div className={styles.middle}>
      <button className={styles.video} data-waiting-cover="" aria-label="展开播放" disabled={disabled} onClick={() => start('expanded')}>
        {cover && cover !== broken ? <GridImage src={cover} alt="" onError={() => setBroken(cover)} /> : <Film size={22} />}
        <Maximize className={styles.expandHint} aria-hidden />
      </button>
    </div>
    <div className={styles.controls + ' ' + styles.dockControls}>
      <div className={styles.progress} data-waiting="">
        <span className={styles.currentTime}>{playbackTime(position)}</span>
        <div className={styles.timeline}>
          <input className={styles.range} type="range" aria-label="播放进度" disabled min={0} max={duration || 1} value={position}
            style={{ '--playback-fill': (duration ? Math.min(100, position / duration * 100) : 0) + '%' } as CSSProperties} />
        </div>
        <span className={styles.time}>{duration == null ? '--:--' : playbackTime(duration)}</span>
      </div>
      <div className={styles.transport} aria-label="播放控制">
        <div className={styles.dockMeta}>
          <Link className={styles.title + ' ' + styles.titleLink} draggable={false} to={path} title={title}>{title}</Link>
          {message ? <>
            <span role="status" className={styles.issue} title={message}>{message}</span>
            {!offline && (allUnavailable ? <><Button size="sm" onClick={() => command({ action: 'recheck' })}>重新检查</Button><ClearQueueButton compact active={false} /></>
              : <Button size="sm" onClick={() => manualFailure ? command({ action: 'pick', videoId: manualFailure.videoId }) : retry(n => n + 1)}>重试</Button>)}
          </> : ended && <span className={styles.status} role="status">播放完毕</span>}
        </div>
        {total > 1 && <IconButton size="control" icon={<SkipBack size={17} />} label="上一部"
          disabled={offline || index <= 0 && repeat !== 'all'} onClick={() => command({ action: 'previous' })} />}
        <IconButton className={styles.mainButton} size="control" tone="accent" icon={ended ? <RotateCcw size={18} /> : <Play size={18} fill="currentColor" />}
          label={ended ? '重新播放' : '播放'} disabled={disabled} onClick={() => start('docked')} />
        {total > 1 && <NextFilmButton queue={queue}
          disabled={!!offline || index >= total - 1 && repeat !== 'all'} onClick={() => command({ action: 'next' })} />}
        <div className={styles.volumeGroup}>
          <IconButton size="control" icon={audio.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            label={audio.muted ? '取消静音' : '静音'} disabled={offline} onClick={() => update(audio.volume, !audio.muted)} />
          <input className={styles.range + ' ' + styles.volume} aria-label="音量" disabled={offline} type="range" min={0} max={100}
            style={{ '--playback-fill': audio.volume + '%' } as CSSProperties} value={audio.volume}
            onChange={event => update(Number(event.target.value), audio.muted)} aria-valuetext={audio.volume + '%'} />
          <span className={styles.volumeValue}>{audio.volume}%</span>
        </div>
        <QueueButton total={total} index={index} open={open} toggle={toggle} disabled={offline} />
      </div>
    </div>
  </>
}
