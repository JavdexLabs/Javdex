import { X } from 'lucide-react'
import { UI_ICON_SM } from './iconDefaults'
import IconButton from './IconButton'
import Button from './Button'
import { useTheme } from './ThemeProvider'
import styles from './ListMaintenanceBanner.module.css'

export default function ListMaintenanceBanner({
  title,
  detail,
  primaryLabel,
  secondaryLabel,
  onPrimary,
  onSecondary,
  onDismiss,
  primaryDisabled = false,
  primaryDisabledReason,
  secondaryDisabled = false,
  busy = false,
  className = ''
}: {
  title: string
  detail?: string
  primaryLabel: string
  secondaryLabel: string
  onPrimary: () => void
  onSecondary: () => void
  onDismiss?: () => void
  primaryDisabled?: boolean
  primaryDisabledReason?: string
  secondaryDisabled?: boolean
  busy?: boolean
  className?: string
}): JSX.Element {
  const inline = useTheme().appearance.appearanceMode === 'glass'
  return (
    <div className={`${styles.root}${className ? ` ${className}` : ''}`} role="status"
      data-inline={inline || undefined} data-busy={busy || undefined}>
      <div className={styles.copy}>
        <strong>{title}</strong>
        {detail ? <span>{detail}</span> : null}
      </div>
      <div className={styles.actions}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={secondaryDisabled}
          onClick={onSecondary}
        >
          {secondaryLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={inline ? 'ghost' : 'default'}
          disabled={primaryDisabled}
          title={primaryDisabled ? primaryDisabledReason : undefined}
          onClick={onPrimary}
        >
          {primaryLabel}
        </Button>
        {onDismiss ? (
          <IconButton
            className={styles.dismiss}
            icon={<X {...UI_ICON_SM} />}
            label="关闭提示"
            onClick={onDismiss}
          />
        ) : null}
      </div>
    </div>
  )
}
