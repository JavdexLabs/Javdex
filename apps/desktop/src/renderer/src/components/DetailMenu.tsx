import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import styles from './DetailMenu.module.css'

export function moveDetailMenuFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const { key, currentTarget } = event
  if (event.defaultPrevented || event.nativeEvent.isComposing || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
  const items = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'))
  if (!items.length) return
  event.preventDefault()
  const index = items.findIndex(item => item === document.activeElement)
  const step = key === 'ArrowUp' ? -1 : 1
  const next = key === 'Home' || (key === 'ArrowDown' && index < 0) ? 0
    : key === 'End' || index < 0 ? items.length - 1
    : (index + step + items.length) % items.length
  items[next]?.focus()
}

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
