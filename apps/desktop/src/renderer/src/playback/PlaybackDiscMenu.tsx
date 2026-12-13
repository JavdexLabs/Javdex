import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { discDuration, type PlaybackDisc } from '@shared/playbackDiscs'
import type { PlaybackControl, PlaybackSnapshot } from '@shared/desktop/playback'
import Button from '../components/Button'
import Switch from '../components/Switch'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import styles from './PlaybackDiscMenu.module.css'

export default function PlaybackDiscMenu({ discs, playback, control }: {
  discs: PlaybackDisc[]
  playback: PlaybackSnapshot
  control: (command: Extract<PlaybackControl, { kind: 'disc' | 'autoAdvance' }>) => void
}): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const current = discs.find(d => d.id === playback.target.resourceId)
  const layer = useInteractionLayer({ enabled: open, rootRef: panel, anchorRef: anchor, onDismiss: () => setOpen(false) })
  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
    const dismiss = (event: Event): void => {
      if (layer.isTop() && !layer.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('focusin', dismiss)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('focusin', dismiss)
    }
  }, [open, layer])
  if (!current || discs.length < 2) return null
  return <div className={styles.root}>
    <Button ref={anchor} size="sm" className={styles.trigger} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} aria-label={`切换分盘，当前 CD${current.partNumber}`}
      disabled={playback.phase === 'opening' || playback.switchingDisc} onClick={() => setOpen(value => !value)}>
      CD{current.partNumber}<ChevronDown className={styles.arrow} data-open={open} aria-hidden size={14} />
    </Button>
    {open && <div ref={panel} id={id} role="dialog" aria-label="切换分盘" className={styles.panel}
      style={layer.style} data-playback-overlay-surface onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled')]
        const at = items.indexOf(event.target as HTMLElement)
        event.preventDefault()
        items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }}>
      <div className={styles.list}>
        {discs.map(disc => <Button key={disc.id} size="sm" variant="ghost" className={styles.row}
          disabled={!disc.playable} aria-pressed={disc.id === current.id} onClick={() => {
            setOpen(false)
            if (disc.id !== current.id) control({ kind: 'disc', resourceId: disc.id })
          }}>
          <span className={styles.mark}>{disc.id === current.id && <Check aria-hidden size={14} />}</span>
          CD{disc.partNumber}
          <span className={styles.time}>{disc.playable ? discDuration(disc.durationSeconds) : '不可用'}</span>
        </Button>)}
      </div>
      <label className={styles.footer}>自动连播
        <Switch checked={playback.autoAdvance !== false} aria-label="自动连播"
          onChange={event => control({ kind: 'autoAdvance', enabled: event.target.checked })} />
      </label>
    </div>}
  </div>
}
