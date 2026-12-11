import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import Button from './Button'
import { COVER_MODE_OPTIONS, COVER_SIZE_OPTIONS } from './coverDisplayOptions'
import { useDisplayMode } from './DisplayModeContext'
import FloatingLayer from './FloatingLayer'
import { AppFormChoiceGroup } from './FormPrimitives'
import { UI_ICON_MD, UI_ICON_SM } from './iconDefaults'
import styles from './LibraryCoverControl.module.css'

function CoverChoices<T extends string>({ label, name, options, value, onChange, initialFocusRef }: {
  label: string
  name: string
  options: ReadonlyArray<{ value: T; label: string; icon?: LucideIcon }>
  value: T
  onChange: (next: T) => void
  initialFocusRef?: RefObject<HTMLInputElement>
}): JSX.Element {
  return (
    <AppFormChoiceGroup label={label}>
      <div className={styles.choices}>
        {options.map(({ value: choice, label: text, icon: Icon }) => (
          <label key={choice} className={styles.choice}>
            <input className={styles.radio} type="radio" name={name} value={choice}
              ref={choice === value ? initialFocusRef : undefined}
              checked={choice === value} onChange={() => onChange(choice)} />
            {Icon && <Icon {...UI_ICON_MD} />}
            {text}
          </label>
        ))}
      </div>
    </AppFormChoiceGroup>
  )
}

export default function LibraryCoverControl({ inline, disabled }: { inline: boolean; disabled: boolean }): JSX.Element {
  const { mode, coverSize, persistCoverMode, persistCoverSize } = useDisplayMode()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const currentRatio = useRef<HTMLInputElement>(null)
  const id = useId()
  const ratioName = `${id}-ratio`
  const sizeName = `${id}-size`
  const ratio = COVER_MODE_OPTIONS.find(option => option.value === mode) ?? COVER_MODE_OPTIONS[0]
  const size = COVER_SIZE_OPTIONS.find(option => option.value === coverSize) ?? COVER_SIZE_OPTIONS[1]
  const RatioIcon = ratio.icon

  useEffect(() => { if (disabled) setOpen(false) }, [disabled])

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || !(event.target instanceof HTMLInputElement)) return
    if (event.target.name === (event.shiftKey ? ratioName : sizeName)) {
      // Continue from the trigger in toolbar order when Tab leaves either end of the portal.
      setOpen(false)
      trigger.current?.focus()
    }
  }

  return (
    <div className={styles.anchor} data-inline={inline || undefined}>
      <Button ref={trigger} size="sm" variant={inline ? 'ghost' : 'default'} className={styles.trigger}
        disabled={disabled} aria-label="封面显示" aria-description={`${ratio.label}，${size.title}`}
        title={`调整封面比例和大小（${ratio.label} · ${size.title}）`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}>
        <RatioIcon {...UI_ICON_MD} />
        <span className={styles.value}>{size.title}</span>
        <ChevronDown {...UI_ICON_SM} />
      </Button>
      <FloatingLayer id={id} open={open && !disabled} anchorRef={trigger} initialFocusRef={currentRatio}
        side="bottom" align="end" role="dialog" ariaLabel="封面显示" className={styles.panel}
        onClose={() => setOpen(false)}>
        <div className={styles.content} onKeyDown={onPanelKeyDown}>
          <CoverChoices label="封面比例" name={ratioName} options={COVER_MODE_OPTIONS}
            value={mode} onChange={persistCoverMode} initialFocusRef={currentRatio} />
          <CoverChoices label="封面大小" name={sizeName} options={COVER_SIZE_OPTIONS}
            value={coverSize} onChange={persistCoverSize} />
          <small className={styles.scope}>所有媒体库共用这两项设置</small>
        </div>
      </FloatingLayer>
    </div>
  )
}
