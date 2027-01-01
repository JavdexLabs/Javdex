import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import { moveMenuItemFocus } from '../lib/menuNavigation'
import { useInteractionLayer } from '../interaction/useInteractionLayer'
import DetailIconButton from './DetailIconButton'
import { DetailMenuAnchor, DetailMenuItem, DetailMenuPanel, DetailMenuSeparator } from './DetailMenu'
import FloatingLayer from './FloatingLayer'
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
  hint?: ReactNode
  onClick: () => void
  disabled?: boolean
  busy?: boolean
  variant?: 'primary' | 'default'
}

interface DetailActionBarProps {
  ariaLabel: string
  children?: ReactNode
  primary?: DetailPrimaryAction
  actions?: DetailBarAction[]
  menuItems?: DetailBarMenuItem[]
  variant?: 'floating' | 'inline'
  className?: string
}

const isMenuSeparator = (item: DetailBarMenuItem): item is DetailBarMenuSeparator =>
  'type' in item && item.type === 'separator'

function PrimaryButton({ action, menuOpen }: { action: DetailPrimaryAction; menuOpen: boolean }) {
  const { hint } = action
  const hintId = useId()
  const anchor = useRef<HTMLSpanElement>(null)
  const timer = useRef<number>()
  const [open, setOpen] = useState(false)
  const hide = useCallback(() => {
    window.clearTimeout(timer.current)
    setOpen(false)
  }, [])

  const enabled = !!hint && !menuOpen
  useEffect(() => {
    if (!enabled) {
      setOpen(false)
      return
    }
    window.addEventListener('scroll', hide, true)
    window.addEventListener('blur', hide)
    return () => {
      window.clearTimeout(timer.current)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('blur', hide)
    }
  }, [enabled, hide])

  const button = (
    <Button
      type="button"
      variant={action.variant ?? 'primary'}
      className={styles.primary}
      disabled={action.disabled || action.busy}
      aria-busy={action.busy || undefined}
      aria-describedby={hint ? hintId : undefined}
      onPointerDown={hint ? hide : undefined}
      onClick={() => {
        if (hint) hide()
        action.onClick()
      }}
    >
      {action.icon}
      <span>{action.label}</span>
    </Button>
  )
  if (!hint) return button

  return (
    <span
      ref={anchor}
      className={styles.primaryAnchor}
      onPointerEnter={event => {
        if (!enabled || event.pointerType === 'touch' || event.buttons) return
        window.clearTimeout(timer.current)
        if (!open) timer.current = window.setTimeout(() => setOpen(true), 300)
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer.current)
        // Allow crossing the gap to read or copy the name in the portaled hint.
        if (open) timer.current = window.setTimeout(hide, 120)
      }}
      onFocus={event => {
        if (enabled && event.target.matches(':focus-visible')) setOpen(true)
      }}
      onBlur={event => {
        // Starting a text selection in the portaled hint blurs the keyboard-focused button.
        if (!event.relatedTarget && document.getElementById(hintId)?.matches(':hover')) return
        hide()
      }}
    >
      {button}
      {open && enabled ? (
        <FloatingLayer open id={hintId} role="tooltip" anchorRef={anchor} side="bottom" align="start"
          className={styles.hint} onClose={hide}>
          {hint}
        </FloatingLayer>
      ) : (
        <span hidden id={hintId}>{hint}</span>
      )}
    </span>
  )
}

export default function DetailActionBar({
  ariaLabel,
  children,
  primary,
  actions = [],
  menuItems = [],
  variant = 'floating',
  className = ''
}: DetailActionBarProps): JSX.Element {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreActionsRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const visibleMenuItems = menuItems.filter((item) => !item.hidden)
  const hasMenu = visibleMenuItems.length > 0
  const menuOpen = moreOpen && hasMenu
  const layer = useInteractionLayer({
    enabled: menuOpen,
    rootRef: moreActionsRef,
    anchorRef: moreButtonRef,
    onDismiss: () => setMoreOpen(false)
  })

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
    if (event.key === 'Tab' && event.shiftKey && event.target !== moreButtonRef.current) {
      event.preventDefault()
      moreButtonRef.current?.focus({ preventScroll: true })
      setMoreOpen(false)
      return
    }
    moveMenuItemFocus(event)
  }

  return (
    <div
      className={`${styles.root}${className ? ` ${className}` : ''}`}
      data-variant={variant}
      role="toolbar"
      aria-label={ariaLabel}
    >
      {primary && <PrimaryButton action={primary} menuOpen={menuOpen} />}
      {children}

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
            <DetailMenuPanel>
              {visibleMenuItems.map((item) => {
                if (isMenuSeparator(item)) {
                  return <DetailMenuSeparator key={item.key} />
                }
                return (
                  <DetailMenuItem
                    key={item.key}
                    danger={item.danger}
                    disabled={item.disabled}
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
