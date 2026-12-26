import { useState } from 'react'
import { Search } from 'lucide-react'
import type { PlaybackTarget } from '@shared/desktop/playback'
import Button from '../components/Button'
import { UI_ICON_MD } from '../components/iconDefaults'
import SubtitleTasksModal from './SubtitleTasksModal'

export default function SubtitleTasksButton({ target, label = '字幕任务', onlineShortcut, onOpenLocalModels, onOpenSources }: {
  target?: PlaybackTarget
  label?: string
  onlineShortcut?: boolean
  onOpenSources?: () => void
  onOpenLocalModels?: () => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return <>
    {onlineShortcut ? (
      <Button size="sm" aria-haspopup="dialog" title="在线搜索字幕" onClick={() => setOpen(true)}>
        <Search {...UI_ICON_MD} />在线字幕
      </Button>
    ) : <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>{label}</Button>}
    {open && <SubtitleTasksModal target={target} startOnline={onlineShortcut} onClose={() => setOpen(false)}
      onOpenSources={onOpenSources && (() => { setOpen(false); onOpenSources() })}
      onOpenLocalModels={onOpenLocalModels && (() => { setOpen(false); onOpenLocalModels() })} />}
  </>
}
