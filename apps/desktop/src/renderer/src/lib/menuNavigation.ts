import type { KeyboardEvent } from 'react'

export function moveMenuItemFocus(event: KeyboardEvent<HTMLElement>): void {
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
  items[next].focus()
}
