import type { ReactNode } from 'react'
import styles from './DialogProgress.module.css'

/** Keep the count visible even when a file or record name cannot wrap. */
export default function DialogProgress({ label, current, total, children }: {
  label: string
  current: number
  total: number
  children: ReactNode
}): JSX.Element {
  return (
    <div className={styles.root}>
      <progress
        className={styles.track}
        aria-label={label}
        max={Math.max(1, total)}
        value={total > 0 ? Math.min(current, total) : undefined}
      />
      <div className={styles.caption}>{children}</div>
    </div>
  )
}

export function ProgressFile({ name }: { name: string }): JSX.Element {
  // Retain the extension and the complete copyable value in the DOM.
  const suffix = name.length > 24 ? Array.from(name).slice(-12).join('') : ''
  return (
    <span className={styles.file} title={name}>
      <span>{name.slice(0, name.length - suffix.length)}</span>{suffix}
    </span>
  )
}
