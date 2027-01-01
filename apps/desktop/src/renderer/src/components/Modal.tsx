import { isStructuredError } from '@shared/protocol/errors'
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import { InteractionLayerOwner, useInteractionLayer } from '../interaction/useInteractionLayer'
import IconButton from './IconButton'
import { UI_ICON_MD } from './iconDefaults'
import Button from './Button'
import styles from './Modal.module.css'

export type ModalSize = 'compact' | 'sm' | 'md' | 'lg' | 'xl'
export type ModalChrome = 'form' | 'shellless'
export type ModalBodyOverflow = 'auto' | 'hidden'
export type ModalLayout = 'content' | 'single-field' | 'short-form' | 'compact-form' | 'impact' | 'picker' | 'form'

interface Props {
  title: string
  subtitle?: ReactNode
  hint?: ReactNode
  children: ReactNode
  confirmText?: string
  cancelText?: string
  className?: string
  bodyClassName?: string
  size?: ModalSize
  chrome?: ModalChrome
  bodyOverflow?: ModalBodyOverflow
  layout?: ModalLayout
  danger?: boolean
  confirmDisabled?: boolean
  busy?: boolean
  dismissible?: boolean
  closeDisabled?: boolean
  hideCancel?: boolean
  hideActions?: boolean
  showClose?: boolean
  onConfirm?: () => void | Promise<unknown>
  onCancel: () => void
  actions?: ReactNode
  actionHint?: ReactNode
  role?: 'dialog' | 'alertdialog'
  returnFocusRef?: RefObject<HTMLElement | null>
  blockShortcut?: (event: KeyboardEvent) => boolean
}

export default function Modal({
  title,
  subtitle,
  hint,
  children,
  confirmText = '确认',
  cancelText = '取消',
  className = '',
  bodyClassName = '',
  size = 'compact',
  chrome = 'form',
  bodyOverflow = 'auto',
  layout = 'content',
  danger,
  confirmDisabled,
  busy = false,
  dismissible = true,
  closeDisabled = false,
  hideCancel,
  hideActions,
  showClose,
  onConfirm,
  onCancel,
  actions,
  actionHint,
  role = 'dialog',
  returnFocusRef,
  blockShortcut
}: Props): JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submissionLock = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const reactId = useId()
  const modalId = `modal-${reactId.replace(/:/g, '')}`
  const titleId = `${modalId}-title`
  const descriptionId = `${modalId}-description`
  const shellless = chrome === 'shellless'
  const effectiveBusy = busy || submitting
  const closeBlocked = effectiveBusy || closeDisabled
  const submit = async (): Promise<void> => {
    if (!onConfirm || confirmDisabled || effectiveBusy || submissionLock.current) return
    submissionLock.current = true
    try {
      const result = onConfirm()
      if (result && typeof result.then === 'function') {
        setSubmitting(true)
        await result
      }
      if (mounted.current) setSubmitError(null)
    } catch (error) {
      if (mounted.current) setSubmitError(error instanceof Error || isStructuredError(error) ? error.message : String(error))
    } finally {
      submissionLock.current = false
      if (mounted.current) setSubmitting(false)
    }
  }

  const requestClose = () => {
    if (closeBlocked || submissionLock.current || !layer.isTop()) return
    onCancel()
  }

  const requestDismiss = () => {
    if (!dismissible) return
    requestClose()
  }

  const layer = useInteractionLayer({ rootRef: dialogRef, anchorRef: returnFocusRef, modal: true, onDismiss: requestDismiss, blockShortcut })

  const modalClass = [
    styles.root,
    shellless ? '' : styles.form,
    shellless ? '' : styles[size],
    layout !== 'content' ? styles.formLayout : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  const showDefaultActions = !hideActions && !actions && onConfirm
  const showCloseButton = (showClose || hideActions) && dismissible

  const content = (
    <InteractionLayerOwner.Provider value={layer.owner}>
    <div
      className={styles.backdrop}
      style={layer.style}
      data-modal-id={modalId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestDismiss()
      }}
    >
      <div
        ref={dialogRef}
        className={modalClass}
        role={role}
        data-modal-layout={layout}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hint ? descriptionId : undefined}
        aria-busy={effectiveBusy || undefined}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header
          data-modal-part="head"
          className={[
            styles.head,
            shellless ? '' : styles.formHead,
            showCloseButton ? styles.headWithClose : ''
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <div className={styles.headMain}>
            <h3 id={titleId}>
              {title}
              {subtitle ? <span className={styles.subtitle}>{subtitle}</span> : null}
            </h3>
            {hint ? (
              <p id={descriptionId} className={styles.lead}>
                {hint}
              </p>
            ) : null}
          </div>
          {showCloseButton ? (
            <IconButton
              className={styles.closeButton}
              label="关闭"
              icon={<X {...UI_ICON_MD} />}
              disabled={closeBlocked}
              onClick={requestClose}
            />
          ) : null}
        </header>
        <div
          data-modal-part="body"
          className={[
            styles.body,
            shellless ? '' : styles.formBody,
            // A retained error adds content beyond fixed-height editors; keep it scrollable.
            bodyOverflow === 'hidden' && !submitError ? styles.bodyHidden : '',
            bodyClassName
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {children}
          {submitError && <div className={styles.error} role="alert">
            <details>
              <summary className={styles.errorSummary}>{effectiveBusy ? '正在重试，上次操作未完成' : '操作未完成，可重试或查看错误详情'}</summary>
              <p className={styles.errorDetails}>{submitError}</p>
            </details>
          </div>}
        </div>
        {!hideActions && (
          <div
            data-modal-part="actions"
            className={`${styles.actions}${shellless ? '' : ` ${styles.formActions}`}`}
          >
            {actionHint && <span className={styles.actionHint}>{actionHint}</span>}
            {actions ?? (
              showDefaultActions ? (
                <>
                  {!hideCancel && (
                    <Button type="button" disabled={closeBlocked} onClick={requestClose}>
                      {cancelText}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant={danger ? 'danger' : 'primary'}
                    disabled={confirmDisabled || effectiveBusy}
                    busy={effectiveBusy}
                    onClick={() => void submit()}
                  >
                    {confirmText}
                  </Button>
                </>
              ) : null
            )}
          </div>
        )}
      </div>
    </div>
    </InteractionLayerOwner.Provider>
  )
  return content
}
