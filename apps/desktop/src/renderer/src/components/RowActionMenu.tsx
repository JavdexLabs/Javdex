import { useId, useRef, useState } from 'react'
import { Ellipsis } from 'lucide-react'
import IconButton from './IconButton'
import FloatingLayer from './FloatingLayer'
import { UI_ICON } from './iconDefaults'
import { moveMenuItemFocus } from '../lib/menuNavigation'
import poster from './PosterCard.module.css'

export interface RowMenuItem { label: string; run: () => void; danger?: boolean; disabled?: boolean; separate?: boolean }

export function RowActionMenu({ identity, items }: { identity: string; items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  const id = useId()
  const close = () => setOpen(false)
  const firstActive = items.findIndex(item => !item.disabled)
  return <>
    <IconButton ref={anchor} label={identity + ' 更多操作'} icon={<Ellipsis {...UI_ICON} />}
      aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} />
    {open && <FloatingLayer open anchorRef={anchor} side="bottom" align="end" offset={4} initialFocusRef={first}
      onClose={close} className={poster.actionMenu}>
      <div role="menu" aria-label={identity + ' 更多操作'} id={id} onKeyDown={event => {
        if (event.key === 'Tab') {
          anchor.current?.focus({ preventScroll: true })
          if (event.shiftKey) event.preventDefault()
          close()
        } else moveMenuItemFocus(event)
        if (event.defaultPrevented) event.stopPropagation()
      }}>
        {items.map((item, index) => <button type="button" key={item.label} role="menuitem" tabIndex={-1} disabled={item.disabled}
          style={item.separate ? { borderTop: '1px solid var(--border-subtle)' } : undefined}
          ref={index === firstActive ? first : undefined} data-danger={item.danger}
          onClick={() => { anchor.current?.focus({ preventScroll: true }); close(); item.run() }}>
          {item.label}
        </button>)}
      </div>
    </FloatingLayer>}
  </>
}
