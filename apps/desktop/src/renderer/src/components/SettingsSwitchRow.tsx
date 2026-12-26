import { useId, type ReactNode } from 'react'
import Switch from './Switch'
import styles from './SettingsSwitchRow.module.css'

interface Props {
  title: string
  description?: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

/** Settings list row with label on the left and a switch control on the right. */
export default function SettingsSwitchRow({
  title,
  description,
  checked,
  disabled = false,
  onChange
}: Props): JSX.Element {
  const descriptionId = useId()
  return (
    <label
      className={`${styles.root}${disabled ? ` ${styles.disabled}` : ''}`}
    >
      <span className={styles.copy}>
        <span className={styles.title}>{title}</span>
        {description ? <span id={descriptionId} className={styles.description}>{description}</span> : null}
      </span>
      <Switch
        aria-label={title}
        aria-describedby={description ? descriptionId : undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  )
}
