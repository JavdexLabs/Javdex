import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import { useFloatingLayer } from '../hooks/useFloatingLayer'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import DetailIconButton from './DetailIconButton'
import { DetailMenuAnchor, DetailMenuItem, DetailMenuPanel, DetailMenuSeparator } from './DetailMenu'
import { UI_ICON } from './iconDefaults'
import Button from './Button'
import styles from './DetailActionBar.module.css'

export type DetailBarAction = {
  key: string
  label: string
  icon: ReactNode
  onClick: () => void
  title?: string
  disabled?: boolean
  busy?: boolean
}

type DetailBarMenuCommand = {
  key: string
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  hidden?: boolean
}

type DetailBarMenuSeparator = {
  key: string
  type: 'separator'
  hidden?: boolean
}

export type DetailBarMenuItem = DetailBarMenuCommand | DetailBarMenuSeparator

type DetailPrimaryAction = {
  label: string
  icon?: ReactNode
  onClick: () => void
  disabled?: boolean
  busy?: boolean
  variant?: 'primary' | 'default'
}

interface DetailActionBarProps {
  ariaLabel: string
  primary?: DetailPrimaryAction
  actions?: DetailBarAction[]
  menuItems?: DetailBarMenuItem[]
  variant?: 'floating' | 'inline'
  className?: string
}

const isMenuSeparator = (item: DetailBarMenuItem): item is DetailBarMenuSeparator =>
  'type' in item && item.type === 'separator'

export default function DetailActionBar({
  ariaLabel,
  primary,
  actions = [],
  menuItems = [],
  variant = 'floating',
  className = ''
}: DetailActionBarProps): JSX.Element {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreActionsRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const visibleMenuItems = menuItems.filter((item) => !item.hidden)
  const hasMenu = visibleMenuItems.length > 0
  const menuOpen = moreOpen && hasMenu
  const placement = useFloatingLayer({
    open: menuOpen && variant === 'floating',
    anchorRef: moreButtonRef,
    floatingRef: menuRef,
    side: 'bottom',
    align: 'end'
  })
  const layer = useInteractionLayer({
    enabled: menuOpen,
    rootRef: moreActionsRef,
    anchorRef: moreButtonRef,
    onDismiss: () => setMoreOpen(false)
  })

  useLayoutEffect(() => {
    if (menuOpen) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:enabled')
      ?.focus({ preventScroll: variant === 'floating' })
  }, [menuOpen, variant])
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent): void => {
      if (layer.isTop() && !layer.contains(e.target as Node)) {
        setMoreOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [layer, menuOpen])

  const moveMenuFocus = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!menuOpen || event.defaultPrevented || event.nativeEvent.isComposing) return
    const { key, currentTarget } = event
    if (key === 'Tab' && event.shiftKey && event.target !== moreButtonRef.current) {
      event.preventDefault()
      moreButtonRef.current?.focus({ preventScroll: true })
      setMoreOpen(false)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return
    const items = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled'))
    if (!items.length) return
    event.preventDefault()
    const index = items.findIndex((item) => item === document.activeElement)
    const step = key === 'ArrowUp' ? -1 : 1
    const next = key === 'Home' || (key === 'ArrowDown' && index < 0) ? 0
      : key === 'End' || index < 0 ? items.length - 1
      : (index + step + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <div
      className={`${styles.root}${className ? ` ${className}` : ''}`}
      data-variant={variant}
      role="toolbar"
      aria-label={ariaLabel}
    >
      {primary ? (
        <Button
          type="button"
          variant={primary.variant ?? 'primary'}
          className={styles.primary}
          disabled={primary.disabled || primary.busy}
          aria-busy={primary.busy || undefined}
          onClick={primary.onClick}
        >
          {primary.icon}
          <span>{primary.label}</span>
        </Button>
      ) : null}

      {actions.length > 0 ? (
        <div className={styles.actionGroup} role="group" aria-label={ariaLabel}>
          {actions.map((action) => (
            <DetailIconButton
              key={action.key}
              icon={action.icon}
              label={action.label}
              title={action.title ?? action.label}
              disabled={action.disabled || action.busy}
              aria-busy={action.busy || undefined}
              onClick={action.onClick}
            />
          ))}
        </div>
      ) : null}

      {hasMenu ? (
        <DetailMenuAnchor ref={moreActionsRef} onKeyDown={moveMenuFocus} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMoreOpen(false)
        }}>
          <DetailIconButton
            ref={moreButtonRef}
            icon={<Ellipsis {...UI_ICON} />}
            label="更多"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMoreOpen((open) => !open)}
          />
          {menuOpen && (
            <DetailMenuPanel ref={menuRef} above={placement?.side === 'top'}>
              {visibleMenuItems.map((item) => {
                if (isMenuSeparator(item)) {
                  return <DetailMenuSeparator key={item.key} />
                }
                return (
                  <DetailMenuItem
                    key={item.key}
                    danger={item.danger}
                    disabled={item.disabled}
                    tabIndex={-1}
                    onClick={() => {
                      moreButtonRef.current?.focus({ preventScroll: true })
                      setMoreOpen(false)
                      item.onClick()
                    }}
                  >
                    {item.label}
                  </DetailMenuItem>
                )
              })}
            </DetailMenuPanel>
          )}
        </DetailMenuAnchor>
      ) : null}
    </div>
  )
}
