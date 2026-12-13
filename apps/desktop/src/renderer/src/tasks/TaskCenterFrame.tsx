import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import IconButton from '../components/IconButton'
import WorkspaceNavigation from '../components/WorkspaceNavigation'
import { TASK_LABELS, TASK_TABS, taskCenterPath, type TaskTab } from './taskCenterRoutes'
import styles from './TaskCenter.module.css'

export default function TaskCenterFrame({ tab, children, onRefresh, refreshing = false }: {
  tab: TaskTab; children: ReactNode; onRefresh?: () => void; refreshing?: boolean
}): JSX.Element {
  return <div className={styles.page}>
    <header className={styles.header}>
      <h1 className={styles.heading}>任务中心</h1>
      <WorkspaceNavigation label="任务分类" actions={onRefresh && (
        <IconButton label="刷新任务" icon={<RefreshCw size={18} />} disabled={refreshing} onClick={onRefresh} />
      )}>
        {TASK_TABS.map(value => (
          <Link draggable={false} key={value} to={taskCenterPath(value)}
            data-active={tab === value} aria-current={tab === value ? 'page' : undefined}>
            {TASK_LABELS[value]}
          </Link>
        ))}
      </WorkspaceNavigation>
    </header>
    {children}
  </div>
}
