import type { ReactNode } from 'react'
import Button from './Button'
import styles from './ClassificationDeleteNotice.module.css'

export function ClassificationDeleteError({ children }: { children: ReactNode }): JSX.Element {
  return <p className={styles.error} role="alert">{children}</p>
}

export default function ClassificationDeleteNotice({
  pending,
  onRetry,
  error,
  children
}: {
  pending: boolean
  onRetry?: () => void
  error: string | null
  children: ReactNode
}): JSX.Element {
  return (
    <div className={styles.root}>
      {pending && !error ? <p>正在检查影响范围…</p> : null}
      {children}
      {error ? <ClassificationDeleteError>{error}</ClassificationDeleteError> : null}
      {pending && error && onRetry ? <Button size="sm" onClick={onRetry}>重新检查影响范围</Button> : null}
    </div>
  )
}
