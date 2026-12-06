import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import styles from './DetailPane.module.css'

export const WindowTitleHost = createContext<HTMLDivElement | null | undefined>(undefined)

export default function DetailPane({ stacked = false, titleAccessory, children }: {
  stacked?: boolean
  titleAccessory?: ReactNode
  children: ReactNode
}): JSX.Element {
  const host = useContext(WindowTitleHost)
  // Parent panes stay mounted under their overlays. Only the visible pane owns the title bar.
  const accessory = stacked ? null : titleAccessory
  return (
    <div className={styles.root} data-detail-pane data-stacked={stacked || undefined}>
      {host === undefined ? accessory : host && accessory && createPortal(accessory, host)}
      {children}
    </div>
  )
}

export function DetailTitleInfo({ name, total, matched, photoCount, children }: {
  name: string
  total: number | null
  matched?: number
  photoCount?: number
  children?: ReactNode
}): JSX.Element {
  return (
    <div className={styles.info} data-detail-title>
      <span className={styles.name} title={name}>{name}</span>
      <span className={styles.count} aria-live="polite" aria-atomic="true">
        {total !== null && (matched === undefined ? `共 ${total} 部` : `匹配 ${matched} / 共 ${total} 部`)}
        {photoCount ? `${total !== null ? ' · ' : ''}${photoCount} 张写真` : null}
      </span>
      {children && <div className={styles.controls}>{children}</div>}
    </div>
  )
}

export function DetailPaneOverlay({ children }: { children: ReactNode }): JSX.Element {
  return <div className={styles.overlay} data-detail-pane-overlay>{children}</div>
}
