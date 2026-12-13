import { useRef, type RefObject } from 'react'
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
  const firstOption = useRef<HTMLInputElement | null>(null)

  return (
    <FloatingLayer
      id={id}
      open={open}
      anchorRef={anchorRef}
      initialFocusRef={firstOption}
      side="bottom"
      align="end"
      offset={8}
      className={styles.popover}
      role="dialog"
      ariaLabel="清单影片资源筛选"
      onClose={onClose}
    >
      <FilterPanelContent title="资源筛选" onReset={() => onChange([])} onClose={onClose}>
        <VideoResourceFilterFieldset
          fieldsetRef={fieldset => { firstOption.current = fieldset?.querySelector('input[type="checkbox"]') ?? null }}
          value={value}
          onChange={onChange}
        />
      </FilterPanelContent>
    </FloatingLayer>
  )
}
