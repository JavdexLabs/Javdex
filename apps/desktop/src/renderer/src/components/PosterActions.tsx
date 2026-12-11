import { createContext, forwardRef, useContext, useEffect, useId, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import IconButton, { type IconButtonProps } from './IconButton'
import styles from './PosterCard.module.css'

const HintContext = createContext<[string | null, Dispatch<SetStateAction<string | null>>]>([null, () => {}])

export function PosterActions({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  const hint = useState<string | null>(null)
  const [activeHint, setActiveHint] = hint
  useEffect(() => {
    if (!activeHint) return
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setActiveHint(null)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [activeHint, setActiveHint])

  return (
    <HintContext.Provider value={hint}>
      <div className={styles.actions} role="group" aria-label={label} onClick={event => event.stopPropagation()}>
        {children}
      </div>
    </HintContext.Provider>
  )
}

export const PosterActionButton = forwardRef<HTMLButtonElement, Omit<IconButtonProps, 'title'> & { hint?: string }>(
  function PosterActionButton({ label, hint = label, className = '', ...props }, ref) {
    const hintId = useId()
    const [activeHint, setActiveHint] = useContext(HintContext)
    const visible = activeHint === hintId && !props['aria-expanded']
    const hide = (): void => setActiveHint(current => current === hintId ? null : current)

    return (
      <span
        className={styles.actionSlot}
        onPointerEnter={event => { if (event.pointerType !== 'touch') setActiveHint(hintId) }}
        onPointerLeave={event => { if (!event.currentTarget.matches(':has(:focus-visible)')) hide() }}
        onFocus={event => { if (event.target.matches(':focus-visible')) setActiveHint(hintId) }}
        onBlur={hide}
      >
        <IconButton {...props} ref={ref} label={label} title=""
          aria-describedby={visible && hint !== label ? hintId : undefined}
          className={`${styles.actionButton} ${className}`} />
        {visible && <span id={hintId} role="tooltip" className={styles.hint}>{hint}</span>}
      </span>
    )
  }
)
