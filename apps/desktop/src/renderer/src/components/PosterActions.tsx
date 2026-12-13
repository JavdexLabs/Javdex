import { forwardRef, type ReactNode } from 'react'
import IconButton, { type IconButtonProps } from './IconButton'
import styles from './PosterCard.module.css'

export function PosterActions({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className={styles.actions} role="group" aria-label={label} title="" onClick={event => event.stopPropagation()}>
      {children}
    </div>
  )
}

export const PosterActionButton = forwardRef<HTMLButtonElement, Omit<IconButtonProps, 'title'>>(
  function PosterActionButton({ className = '', ...props }, ref) {
    return <IconButton {...props} ref={ref} title="" className={`${styles.actionButton} ${className}`} />
  }
)
