import type { ReactNode } from 'react'
import styles from './MediaPanel.module.css'

interface Children {
  children: ReactNode
}

export function MediaPanel({ label, children }: Children & { label: string }) {
  return (
    <section className={styles.panel} aria-label={label}>
      {children}
    </section>
  )
}

export function MediaRow({ as: Tag = 'div', children }: Children & { as?: 'div' | 'label' }) {
  return <Tag className={styles.row}>{children}</Tag>
}

export function MediaName({ as: Tag = 'span', children }: Children & { as?: 'span' | 'small' | 'strong' }) {
  return <Tag className={styles.name}>{children}</Tag>
}

export function MediaNote({ children }: Children) {
  return <small className={styles.note}>{children}</small>
}
