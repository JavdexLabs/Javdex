import { forwardRef } from 'react'
import { ChevronDown, Funnel } from 'lucide-react'
import Button from './Button'
import { UI_ICON_SM } from './iconDefaults'
import styles from './FilterTrigger.module.css'

const FilterTrigger = forwardRef<HTMLButtonElement, {
  open: boolean
  active: boolean
  joined?: boolean
  disabled?: boolean
  onClick: () => void
}>(function FilterTrigger({ open, active, joined = false, disabled, onClick }, ref) {
  return <Button ref={ref} type="button" size="sm" variant={joined ? 'ghost' : 'default'}
    className={styles.root} data-joined={joined || undefined} disabled={disabled}
    data-active={active || undefined} aria-expanded={open} aria-haspopup="dialog" onClick={onClick}>
    {joined && <Funnel {...UI_ICON_SM} aria-hidden />}
    <span className={styles.label}>筛选</span>
    {!joined && <ChevronDown {...UI_ICON_SM} className={styles.chevron} aria-hidden />}
  </Button>
})

export default FilterTrigger
