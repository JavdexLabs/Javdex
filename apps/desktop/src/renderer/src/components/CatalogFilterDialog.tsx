import type { ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ListFilter, RotateCcw } from 'lucide-react'
import Button from './Button'
import Modal from './Modal'
import { UI_ICON, UI_ICON_MD } from './iconDefaults'
import styles from './CatalogFilterDialog.module.css'

export interface FilterDialogProps {
  open: boolean
  onClose: () => void
  onReset: () => void
  anchorRef: RefObject<HTMLElement | null>
  total?: number
  failed?: boolean
}

export default function CatalogFilterDialog({
  title, unit, children, anchorRef, onClose, onReset, total, failed
}: Omit<FilterDialogProps, 'open'> & { title: string; unit: string; children: ReactNode }) {
  const dialog = (
    <Modal
      title={title}
      className={styles.dialog}
      bodyClassName={styles.body}
      returnFocusRef={anchorRef}
      showClose
      onCancel={onClose}
      actionHint={<span className={styles.count} role="status">
        <ListFilter {...UI_ICON} />
        {failed ? '读取失败' : total == null ? '正在统计…' : <>匹配 <strong>{total.toLocaleString()}</strong> {unit}</>}
      </span>}
      actions={<>
        <Button variant="ghost" className={styles.reset} onClick={onReset}><RotateCcw {...UI_ICON_MD} />重置</Button>
        <Button variant="primary" onClick={onClose}>查看结果</Button>
      </>}
    >
      {children}
    </Modal>
  )
  return typeof document !== 'undefined' && document.body?.nodeType === 1 ? createPortal(dialog, document.body) : dialog
}
