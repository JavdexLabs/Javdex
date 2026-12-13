import type { ReactNode } from 'react'
import Modal, { type ModalLayout, type ModalSize } from './Modal'

interface ConfirmModalProps {
  title: string
  children: ReactNode
  actionHint?: ReactNode
  confirmText?: string
  cancelText?: string
  size?: ModalSize
  layout?: ModalLayout
  className?: string
  bodyClassName?: string
  danger?: boolean
  confirmDisabled?: boolean
  busy?: boolean
  dismissible?: boolean
  closeDisabled?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmModal({
  title,
  children,
  actionHint,
  confirmText = '确认',
  cancelText = '取消',
  size,
  layout,
  className,
  bodyClassName,
  danger = false,
  confirmDisabled,
  busy,
  dismissible,
  closeDisabled,
  onConfirm,
  onCancel
}: ConfirmModalProps): JSX.Element {
  return (
    <Modal
      title={title}
      size={size}
      layout={layout}
      className={className}
      bodyClassName={bodyClassName}
      danger={danger}
      actionHint={actionHint}
      confirmText={confirmText}
      cancelText={cancelText}
      confirmDisabled={confirmDisabled}
      busy={busy}
      dismissible={dismissible}
      closeDisabled={closeDisabled}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {children}
    </Modal>
  )
}
