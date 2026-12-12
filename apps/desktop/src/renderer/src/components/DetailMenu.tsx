import {
  forwardRef, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode
} from 'react'
import styles from './DetailMenu.module.css'

export const DetailMenuAnchor = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function DetailMenuAnchor({ className = '', ...props }, ref) {
    return <div {...props} ref={ref} className={`${styles.anchor}${className ? ` ${className}` : ''}`} />
  }
)

const MENU_GAP = 8

export function DetailMenuPanel({ children }: { children: ReactNode }): JSX.Element {
  const panelRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<{ above: boolean; maxHeight?: number }>({ above: false })

  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = panel?.parentElement
    if (!panel || !anchor) return
    const viewport = anchor.closest('[data-scroll-viewport]')
    const update = (): void => {
      const bounds = viewport?.getBoundingClientRect()
      const rect = anchor.getBoundingClientRect()
      // Leave a gap at both the trigger and the edge of the visible pane.
      const above = rect.top - Math.max(0, bounds?.top ?? 0) - 2 * MENU_GAP
      const bottom = bounds ? Math.min(window.innerHeight, bounds.bottom) : window.innerHeight
      const below = bottom - rect.bottom - 2 * MENU_GAP
      // Measure the full menu even when it is already height-limited.
      const height = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight)
      const openAbove = height > below && above > below
      const available = openAbove ? above : below
      const maxHeight = height > available ? Math.max(0, Math.floor(available)) : undefined
      setPlacement(prev => prev.above === openAbove && prev.maxHeight === maxHeight
        ? prev : { above: openAbove, maxHeight })
    }
    update()
    panel.querySelector<HTMLButtonElement>('[role="menuitem"]:enabled')?.focus({ preventScroll: true })
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    observer.observe(anchor)
    if (viewport) observer.observe(viewport)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [])

  return (
    <div
      ref={panelRef}
      className={styles.panel}
      data-placement={placement.above ? 'top' : 'bottom'}
      style={{ '--detail-menu-gap': `${MENU_GAP}px`, maxHeight: placement.maxHeight } as CSSProperties}
      role="menu"
    >
      {children}
    </div>
  )
}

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
