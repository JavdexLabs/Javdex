import { useLayoutEffect, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import Button from './Button'
import styles from './FilterPanelContent.module.css'

export function FilterPanelAnchor({ children, joined = false }: { children: ReactNode; joined?: boolean }): JSX.Element {
  return <div className={styles.anchor} data-joined={joined || undefined}>{children}</div>
}

export function FilterPanelShell({ panelRef, className, children, ...props }: HTMLAttributes<HTMLDivElement> & {
  panelRef: RefObject<HTMLDivElement>
}): JSX.Element {
  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = panel?.offsetParent
    if (!panel || !anchor) return
    // The workspace ends above the dock, and the toolbar can wrap onto a second row.
    const workspace = panel.closest('main') ?? document.documentElement
    const measure = (): void => {
      const space = workspace.getBoundingClientRect().bottom - anchor.getBoundingClientRect().bottom
      panel.style.setProperty('--filter-space', `${space}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(workspace)
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [panelRef])

  return <div ref={panelRef} className={`${styles.shell}${className ? ` ${className}` : ''}`} {...props}>
    {children}
  </div>
}

export function FilterFields({ children }: { children: ReactNode }): JSX.Element {
  return <div className={styles.fields}>{children}</div>
}

export function FilterFieldLabel({ children }: { children: ReactNode }): JSX.Element {
  return <span className={styles.label}>{children}</span>
}

export function FilterField({ label, wide = false, children }: {
  label: string
  wide?: boolean
  children: ReactNode
}): JSX.Element {
  return <label className={styles.field} data-wide={wide || undefined}>
    <FilterFieldLabel>{label}</FilterFieldLabel>
    {children}
  </label>
}

/** Shared filter-panel chrome; callers retain field state and dismissal policy. */
export default function FilterPanelContent({ children, title = '筛选', paddedEnd = false, onReset, onClose }: {
  children: ReactNode
  title?: string
  paddedEnd?: boolean
  onReset: () => void
  onClose: () => void
}): JSX.Element {
  return <>
    <header className={styles.header}><h3 className={styles.title}>{title}</h3></header>
    <div className={styles.body} data-padded-end={paddedEnd || undefined}>{children}</div>
    <footer className={styles.footer}>
      <Button type="button" variant="ghost" size="sm" onClick={onReset}>重置</Button>
      <Button type="button" variant="primary" size="sm" onClick={onClose}>完成</Button>
    </footer>
  </>
}
