import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { UI_ICON_MD } from './iconDefaults'
import styles from './MediaPanel.module.css'

export function MediaPanel({ label, icon: Icon, hint, actions, children }: {
  label: string
  icon: LucideIcon
  hint: ReactNode
  actions: ReactNode
  children: ReactNode
}) {
  return (
    <section className={styles.panel} aria-label={label}>
      <header className={styles.header}>
        <span className={styles.icon}><Icon {...UI_ICON_MD} /></span>
        <div className={styles.copy}>
          <h4 className={styles.heading}>{label}</h4>
          <div className={styles.hint}>{hint}</div>
        </div>
        <div className={styles.actions}>{actions}</div>
      </header>
      {children}
    </section>
  )
}
