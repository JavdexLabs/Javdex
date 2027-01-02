import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import Button from './Button'
import IconButton from './IconButton'
import { useTheme } from './ThemeProvider'
import { UI_ICON_SM } from './iconDefaults'
import styles from './SelectionToolbar.module.css'

export type SelectionToolbarAction = {
  key: string
  label: string
  icon?: ReactNode
  onClick: () => void
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  title?: string
}

interface SelectionToolbarProps {
  countLabel: string
  actions: SelectionToolbarAction[]
  more?: ReactNode
  clearLabel?: string
  onClear: () => void
}

export default function SelectionToolbar({
  countLabel,
  actions,
  more,
  clearLabel = '\u53d6\u6d88\u9009\u62e9',
  onClear
}: SelectionToolbarProps): JSX.Element {
  const secondary = useTheme().appearance.appearanceMode === 'glass' ? 'ghost' : 'default'
  return (
    <div className={styles.root} role="toolbar" aria-label={'\u591a\u9009\u64cd\u4f5c'}>
      <div className={styles.count} role="status" title={countLabel}>{countLabel}</div>
      <div className={styles.actions}>
        {actions.map((action) => (
          <Button
            key={action.key}
            type="button"
            className={action.danger ? styles.destructive : undefined}
            size="sm"
            variant={action.danger ? 'danger' : action.primary ? 'primary' : secondary}
            disabled={action.disabled}
            title={action.title}
            onClick={action.onClick}
          >
            {action.icon}
            <span>{action.label}</span>
          </Button>
        ))}
        {more}
      </div>
      <IconButton
        className={styles.clear}
        icon={<X {...UI_ICON_SM} />}
        label={clearLabel}
        onClick={onClear}
      />
    </div>
  )
}
