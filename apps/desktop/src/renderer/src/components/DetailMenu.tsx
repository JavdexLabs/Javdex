import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import styles from './DetailMenu.module.css'

export const DetailMenuAnchor = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function DetailMenuAnchor({ className = '', ...props }, ref) {
    return <div {...props} ref={ref} className={`${styles.anchor}${className ? ` ${className}` : ''}`} />
  }
)

export const DetailMenuPanel = forwardRef<HTMLDivElement, { children: ReactNode; above?: boolean }>(
  function DetailMenuPanel({ children, above }, ref) {
    return <div ref={ref} className={styles.panel} data-placement={above ? 'top' : 'bottom'} role="menu">{children}</div>
  }
)

export const DetailMenuItem = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }>(function DetailMenuItem({
  danger = false,
  className = '',
  type = 'button',
  tabIndex = -1,
  ...props
}, ref): JSX.Element {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      tabIndex={tabIndex}
      role="menuitem"
      className={`${styles.item}${danger ? ` ${styles.danger}` : ''}${className ? ` ${className}` : ''}`}
    />
  )
})

export function DetailMenuSeparator(): JSX.Element {
  return <div className={styles.separator} role="separator" />
}
