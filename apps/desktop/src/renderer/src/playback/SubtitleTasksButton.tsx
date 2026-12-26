import { useState } from 'react'
import type { PlaybackTarget } from '@shared/desktop/playback'
import Button from '../components/Button'
import SubtitleTasksModal from './SubtitleTasksModal'

export default function SubtitleTasksButton({ target, label = '字幕任务', onOpenLocalModels, onOpenSources }: {
  target?: PlaybackTarget
  label?: string
  onOpenSources?: () => void
  onOpenLocalModels?: () => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{label}</Button>
    {open && <SubtitleTasksModal target={target} onClose={() => setOpen(false)}
      onOpenSources={onOpenSources && (() => { setOpen(false); onOpenSources() })}
      onOpenLocalModels={onOpenLocalModels && (() => { setOpen(false); onOpenLocalModels() })} />}
  </>
}
