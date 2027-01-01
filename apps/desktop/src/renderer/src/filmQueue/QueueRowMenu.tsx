import { useId, useRef, useState } from 'react'
import { Ellipsis } from 'lucide-react'
import IconButton from '../components/IconButton'
import FloatingLayer from '../components/FloatingLayer'
import { UI_ICON } from '../components/iconDefaults'
import { moveMenuItemFocus } from '../lib/menuNavigation'
import type { QueueMenuItem } from './QueueItemActions'
import poster from '../components/PosterCard.module.css'

export function QueueRowMenu({ identity, items }: { identity: string; items: QueueMenuItem[] }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  const id = useId()
  const close = () => setOpen(false)
  return <>
    <IconButton ref={anchor} size="sm" label={identity + ' 更多操作'} icon={<Ellipsis {...UI_ICON} />}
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
        {items.map((item, index) => <button type="button" key={item.label} role="menuitem" tabIndex={-1}
          ref={index === 0 ? first : undefined} data-danger={item.danger}
          onClick={() => { anchor.current?.focus({ preventScroll: true }); close(); item.run() }}>
          {item.label}
        </button>)}
      </div>
    </FloatingLayer>}
  </>
}
