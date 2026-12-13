import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { ActressDeleteImpact, ActressDeleteResult } from '@shared/actressIpcContract'
import { api } from '../api'
import Modal from './Modal'
import {
  actressDeleteConfirmationCopy,
  actressDeleteModeForAction,
  type ActressDeleteConfirmationAction
} from './actressDeleteConfirmation'
import Button from './Button'
import { UI_ICON_SM } from './iconDefaults'
import NoticeBanner, { NoticeBannerCopy } from './NoticeBanner'
import styles from './ActressDeleteModal.module.css'

interface ActressDeleteModalProps {
  ids: number[]
  subjectLabel: string
  onCancel: () => void
  onDeleted: (result: ActressDeleteResult) => void
}

export default function ActressDeleteModal({
  ids,
  subjectLabel,
  onCancel,
  onDeleted
}: ActressDeleteModalProps): JSX.Element {
  const [impact, setImpact] = useState<ActressDeleteImpact | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const requestSequence = useRef(0)
  const idsKey = ids.join(',')
  const requestIds = useMemo(
    () => idsKey.split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0),
    [idsKey]
  )

  const loadImpact = useCallback(async (clearError = true): Promise<void> => {
    const sequence = requestSequence.current + 1
    requestSequence.current = sequence
    setImpact(null)
    if (clearError) setError(null)
    try {
      const nextImpact = await api.actresses.deletePreview(requestIds)
      if (requestSequence.current === sequence) setImpact(nextImpact)
    } catch (loadError) {
      if (requestSequence.current === sequence) {
        setError(String((loadError as Error).message ?? loadError))
      }
    }
  }, [requestIds])

  useEffect(() => {
    void loadImpact()
  }, [loadImpact])

  const execute = async (action: ActressDeleteConfirmationAction): Promise<void> => {
    if (!impact || deleting) return
    const mode = actressDeleteModeForAction(impact, action)
    if (!mode) return
    setDeleting(true)
    setError(null)
    try {
      const result = requestIds.length === 1
        ? await api.actresses.remove(requestIds[0], mode)
        : await api.actresses.removeBatch(requestIds, mode)
      onDeleted(result)
    } catch (deleteError) {
      setError(String((deleteError as Error).message ?? deleteError))
      await loadImpact(false)
    } finally {
      setDeleting(false)
    }
  }

  const copy = impact ? actressDeleteConfirmationCopy(impact, subjectLabel) : null

  return (
    <Modal
      title={requestIds.length === 1 ? '删除演员' : '批量删除演员'}
      layout="short-form"
      size="sm"
      danger
      busy={deleting}
      closeDisabled={deleting}
      onCancel={onCancel}
      actions={
        <>
          <Button type="button" disabled={deleting} onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            variant="danger"
            busy={deleting}
            disabled={!impact || deleting}
            onClick={() =>
              void execute(copy?.highRisk ? 'acknowledge-risk' : 'ordinary-confirm')
            }
          >
            {copy?.confirmText ?? '删除'}
          </Button>
        </>
      }
    >
      <div className={`${styles.confirmation} selectable-text`}>
        {!impact && !error ? <p>正在检查影片关联…</p> : null}
        {copy ? <p>{copy.description}</p> : null}
        {copy?.warningTitle && copy.warningBody ? (
          <NoticeBanner tone="warning" className={styles.notice} role="status">
            <AlertTriangle {...UI_ICON_SM} className={styles.noticeIcon} aria-hidden />
            <NoticeBannerCopy title={copy.warningTitle} body={copy.warningBody} className={styles.noticeCopy} />
          </NoticeBanner>
        ) : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {!impact && error && !deleting ? (
          <Button size="sm" onClick={() => void loadImpact()}>重新检查影响范围</Button>
        ) : null}
      </div>
    </Modal>
  )
}
