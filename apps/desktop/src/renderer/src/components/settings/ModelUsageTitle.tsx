import type { LucideIcon } from 'lucide-react'
import { UI_ICON_SM } from '../iconDefaults'
import styles from './ModelUsagePanel.module.css'

export default function ModelUsageTitle({ icon: Icon, title, ready, pending = '未就绪' }: {
  icon: LucideIcon
  title: string
  ready: boolean
  pending?: string
}): JSX.Element {
  return (
    <span className={styles.usageTitle}>
      <Icon {...UI_ICON_SM} aria-hidden />
      {title}
      <span className={`${styles.statusBadge} ${ready ? styles.statusBadgeReady : styles.statusBadgeWarning}`}>
        {ready ? '已就绪' : pending}
      </span>
    </span>
  )
}
