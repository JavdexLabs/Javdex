import type { ReactNode } from 'react'
import styles from './WorkspaceNavigation.module.css'

/** Route links scroll together while workspace actions stay in reach. */
export default function WorkspaceNavigation({ label, children, actions }: {
  label: string
  children: ReactNode
  actions?: ReactNode
}): JSX.Element {
  return (
    <nav className={styles.root} aria-label={label}>
      <div className={styles.links}>{children}</div>
      {actions}
    </nav>
  )
}
