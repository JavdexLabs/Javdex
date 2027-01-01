import { useEffect, useState } from 'react'
import { Play, RotateCcw, Shuffle, X } from 'lucide-react'
import IconButton from '../components/IconButton'
import type { FilmQueueRow, FilmQueueState } from '@shared/desktop/filmQueue'
import { api } from '../api'
import { UI_ICON_SM } from '../components/iconDefaults'
import Button from '../components/Button'
import { ClearQueueButton } from './QueueControls'
import { FilmInfo } from './FilmQueuePanel'
import { useFilmCommand } from './useFilmCommand'
import styles from './FilmFeedback.module.css'

function UpNext({ catalogId, countdown }: { catalogId: string; countdown: NonNullable<FilmQueueState['countdown']> }) {
  const command = useFilmCommand()
  const { videoId, resourceId, libraryId } = countdown.target
  const [row, setRow] = useState<FilmQueueRow>()
  useEffect(() => {
    let active = true
    void api.filmQueue.page({ catalogId, videoId }).then(result => {
      if (active) setRow(result.items[0])
    }).catch(() => {})
    return () => { active = false }
  }, [catalogId, videoId, resourceId, libraryId])
  return <>
    <div className={styles.timer}>
      <strong>{countdown.seconds} 秒后播放下一部</strong>
      <progress aria-hidden="true" max={5} value={countdown.seconds} />
    </div>
    <div className={styles.preview}>{row && <FilmInfo row={row} preview />}</div>
    <div className={styles.actions}>
      <Button size="sm" variant="primary" onClick={() => command({ action: 'playNow' })}><Play {...UI_ICON_SM} fill="currentColor" />立即播放</Button>
      <Button size="sm" variant="ghost" onClick={() => command({ action: 'cancelCountdown' })}>取消连播</Button>
    </div>
  </>
}

export function FilmFeedback({ state, docked, fullscreen, panel }: {
  state: FilmQueueState; docked: boolean; fullscreen: boolean; panel: boolean
}) {
  const { countdown } = state
  const command = useFilmCommand()
  const [dismissed, dismiss] = useState<number>()
  const notice = (state.failures.length || state.blocked) && dismissed !== state.revision
  if (!countdown && !state.ended && !notice) return null
  return <div className={styles.card} data-docked={docked || undefined} data-panel={panel || undefined}
    data-playback-overlay-surface={fullscreen || undefined} role="group" aria-label="影片连播">
    {!!notice && <div className={styles.notice}>
      <div>
        {state.blocked && <strong role="status">连播已暂停</strong>}
        {state.blockedReason && <span>{state.blockedReason}</span>}
        {!!state.failures.length && <details>
          <summary className={styles.summary}>已跳过 {state.failures.length} 部影片</summary>
          <ol className={styles.skipped}>{state.failures.map(item => <li key={item.videoId}>影片 #{item.videoId} · {item.reason}</li>)}</ol>
        </details>}
      </div>
      <IconButton icon={<X {...UI_ICON_SM} />} label="关闭连播提示" onClick={() => dismiss(state.revision)} />
    </div>}
    {countdown ? <UpNext key={JSON.stringify(countdown.target)} countdown={countdown} catalogId={state.catalogId} /> : state.ended && <>
      <strong role="status">播放完毕</strong>
      <div className={styles.actions}>
        <Button size="sm" variant="primary" onClick={() => command({ action: 'restart' })}><RotateCcw {...UI_ICON_SM} />重新播放</Button>
        <Button size="sm" variant="ghost" onClick={() => command({ action: 'random' })}><Shuffle {...UI_ICON_SM} />随机播放</Button>
        <ClearQueueButton />
      </div>
    </>}
  </div>
}

export function QueueProgress({ build }: { build: NonNullable<FilmQueueState['build']> }) {
  const command = useFilmCommand()
  return <div className={styles.progress} data-interaction-preserve-surface="" role="group" aria-label="正在建立播放队列">
    <div><span role="status">正在建立播放队列 · {build.done} / {build.total}</span>
      <progress aria-label="选片进度" max={build.total} value={build.done} />
    </div>
    <Button size="sm" variant="ghost" onClick={() => command({ action: 'cancelBuild' })}>取消建立</Button>
  </div>
}
