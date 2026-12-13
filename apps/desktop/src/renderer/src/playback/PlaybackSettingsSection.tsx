import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { UI_ICON } from '../components/iconDefaults'
import styles from './PlaybackSettings.module.css'

export default function PlaybackSettingsSection({ icon: Icon, title, label = title, trailing, children }: {
  icon: LucideIcon
  title: string
  label?: string
  trailing?: ReactNode
  children: ReactNode
}): JSX.Element {
  return <section className={styles.section} aria-label={label}>
    <div className={styles.heading}>
      <h3><Icon {...UI_ICON} />{title}</h3>
      {trailing}
    </div>
    {children}
  </section>
}
