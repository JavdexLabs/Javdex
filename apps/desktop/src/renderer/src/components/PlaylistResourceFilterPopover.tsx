import { useEffect, type RefObject } from 'react'
import type { VideoResourceFilter } from '@shared/videoTypes'
import FilterPanelContent from './FilterPanelContent'
import FloatingLayer from './FloatingLayer'
import VideoResourceFilterFieldset from './VideoResourceFilterFieldset'
import styles from './PlaylistResourceFilterPopover.module.css'

interface PlaylistResourceFilterPopoverProps {
  id: string
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  value: VideoResourceFilter[]
  onChange: (value: VideoResourceFilter[]) => void
  onClose: () => void
}

export default function PlaylistResourceFilterPopover({
  id,
  open,
  anchorRef,
  value,
  onChange,
  onClose
}: PlaylistResourceFilterPopoverProps): JSX.Element | null {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      onClose()
      anchorRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [anchorRef, onClose, open])

  const closeAndRestoreFocus = (): void => {
    onClose()
    window.requestAnimationFrame(() => anchorRef.current?.focus())
  }

  return (
    <FloatingLayer
      id={id}
      open={open}
      anchorRef={anchorRef}
      side="bottom"
      align="end"
      offset={8}
      className={styles.popover}
      role="dialog"
      ariaLabel="清单影片资源筛选"
      onClose={closeAndRestoreFocus}
    >
      <FilterPanelContent title="资源筛选" onReset={() => onChange([])} onClose={closeAndRestoreFocus}>
        <VideoResourceFilterFieldset value={value} onChange={onChange} />
      </FilterPanelContent>
    </FloatingLayer>
  )
}
