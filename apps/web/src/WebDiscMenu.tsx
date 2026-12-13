import { useEffect, useRef, useState, type RefObject } from 'react'
import { Check, ChevronDown, Maximize, Minimize, X } from 'lucide-react'
import { discDuration, type PlaybackDisc } from '../../../packages/contracts/src/playbackDiscs'
import { WebButton } from './WebButton'
import styles from './WebDiscMenu.module.css'

export default function WebDiscMenu({ discs, current, automatic, toggle, select, shell, fullscreenAvailable, onFullscreenError }: {
  discs: PlaybackDisc[]
  current: PlaybackDisc
  automatic: boolean
  toggle: () => void
  select: (id: number) => void
  shell: RefObject<HTMLDivElement>
  fullscreenAvailable: boolean
  onFullscreenError: () => void
}): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    if (!document.fullscreenEnabled) return
    const changed = (): void => setFullscreen(document.fullscreenElement === shell.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [shell])
  useEffect(() => { if (dialog.current?.open) dialog.current.close() }, [current.id])
  return <div className={styles.controls} data-navigation-group>
    <WebButton aria-haspopup="dialog" aria-label={`切换分盘，当前 CD${current.partNumber}`} onClick={() => {
      dialog.current?.showModal()
      dialog.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
    }}>CD{current.partNumber}<ChevronDown className={styles.icon} aria-hidden="true" /></WebButton>
    {fullscreenAvailable && <WebButton aria-label={fullscreen ? '退出全屏' : '全屏播放'}
      onClick={() => {
        const request = fullscreen ? document.exitFullscreen() : shell.current?.requestFullscreen()
        void request?.catch(onFullscreenError)
      }}>{fullscreen ? <Minimize className={styles.icon} aria-hidden="true" /> : <Maximize className={styles.icon} aria-hidden="true" />}</WebButton>}
    <dialog ref={dialog} className={styles.dialog} aria-label="切换分盘" data-navigation-region="collection"
      onClick={event => { if (event.target === dialog.current) dialog.current.close() }}>
      <div className={styles.heading}>
        <h2>切换分盘</h2>
        <WebButton aria-label="关闭分盘选择" onClick={() => dialog.current?.close()}><X className={styles.icon} aria-hidden="true" /></WebButton>
      </div>
      <div className={styles.list} data-navigation-group>
        {discs.map(disc => <WebButton key={disc.id} disabled={!disc.playable} aria-pressed={current.id === disc.id}
          onClick={() => {
            dialog.current?.close()
            if (current.id !== disc.id) select(disc.id)
          }}>
          <span className={styles.mark}>{current.id === disc.id && <Check className={styles.icon} aria-hidden="true" />}</span>
          CD{disc.partNumber}
          <span className={styles.time}>{disc.playable ? discDuration(disc.durationSeconds) : '不可用'}</span>
        </WebButton>)}
      </div>
      <WebButton className={styles.toggle} role="switch" aria-checked={automatic} onClick={toggle}>
        自动连播<span aria-hidden="true" />
      </WebButton>
    </dialog>
  </div>
}
