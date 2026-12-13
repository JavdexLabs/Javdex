import { useState } from 'react'
import type { PlaybackTarget } from '@shared/desktop/playback'
import Button from '../components/Button'
import SubtitleTasksModal from './SubtitleTasksModal'

export default function SubtitleTasksButton({ target, label = '字幕任务', onOpenLocalModels }: {
  target?: PlaybackTarget
  label?: string
  onOpenLocalModels?: () => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return <>
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{label}</Button>
    {open && <SubtitleTasksModal target={target} onClose={() => setOpen(false)}
      onOpenLocalModels={onOpenLocalModels && (() => { setOpen(false); onOpenLocalModels() })} />}
  </>
}
