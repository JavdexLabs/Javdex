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

export function ProgressFile({ name, showTitle = true }: { name: string; showTitle?: boolean }): JSX.Element {
  // Even a short CJK filename can overflow a compact row.
  const suffix = name.length > 24
    ? Array.from(name).slice(-12).join('')
    : name.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? ''
  return (
    <span
      className={styles.file}
      title={showTitle ? name : undefined}
      onCopy={event => {
        // Chromium inserts a newline between the flex items when copying the suffix.
        const selection = window.getSelection()
        if (!selection?.rangeCount || selection.isCollapsed) return
        const range = selection.getRangeAt(0)
        if (!event.currentTarget.contains(range.commonAncestorContainer)) return
        event.clipboardData.setData('text/plain', range.toString())
        event.preventDefault()
      }}
    >
      <span>{name.slice(0, name.length - suffix.length)}</span>{suffix}
    </span>
  )
}
