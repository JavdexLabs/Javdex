import type { CoverSizePreset } from '@shared/settingsTypes'
import { SegmentedControl, SegmentedOption } from './SegmentedControl'
import { useDisplayMode } from './DisplayModeContext'
import SelectControl from './SelectControl'
import { COVER_SIZE_OPTIONS } from './coverDisplayOptions'

interface CoverSizeSwitchProps {
  variant?: 'default' | 'toolbar' | 'stretch' | 'subtle' | 'select'
  className?: string
  value?: CoverSizePreset
  onChange?: (next: CoverSizePreset) => void
}

export default function CoverSizeSwitch({
  variant = 'toolbar',
  value,
  className,
  onChange
}: CoverSizeSwitchProps): JSX.Element {
  const { coverSize, persistCoverSize } = useDisplayMode()
  const active = value ?? coverSize
  const selectSize = (next: CoverSizePreset): void => {
    if (next === active) return
    if (onChange) onChange(next)
    else void persistCoverSize(next)
  }

  if (variant === 'select') {
    return (
      <SelectControl className={className} aria-label="封面大小" value={active}
        onChange={event => selectSize(event.target.value as CoverSizePreset)}>
        {COVER_SIZE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.title}</option>)}
      </SelectControl>
    )
  }

  return (
    <SegmentedControl variant={variant} className={className} aria-label="封面大小" title="封面大小">
      {COVER_SIZE_OPTIONS.map((option) => (
        <SegmentedOption
          key={option.value}
          selected={active === option.value}
          title={option.title}
          onClick={() => selectSize(option.value)}
        >
          {option.label}
        </SegmentedOption>
      ))}
    </SegmentedControl>
  )
}
