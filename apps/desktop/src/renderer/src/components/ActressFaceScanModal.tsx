import Modal from './Modal'
import DialogProgress, { ProgressFile } from './DialogProgress'
import type { ActressFaceScanProgress, ActressFaceScanSummary } from '../actressFaceFilter/scanQueue'
import { isActressFaceScanFailed } from '../actressFaceFilter/scanQueue'
import Button from './Button'
import styles from './ActressFaceScanModal.module.css'

interface Props {
  progress: ActressFaceScanProgress
  summary: ActressFaceScanSummary | null
  onCancel: () => void
  onDone: () => void
}

export default function ActressFaceScanModal({
  progress,
  summary,
  onCancel,
  onDone
}: Props): JSX.Element {
  const running = progress.status === 'running' || progress.status === 'cancelling'
  const cancelling = progress.status === 'cancelling'
  const completed = progress.status === 'done'
  const failed = summary != null && isActressFaceScanFailed(summary)
  const title = completed ? (failed ? '人脸识别失败' : '人脸识别完成') : '正在识别人脸'
  const hint = completed
    ? summary?.cancelled
      ? '扫描已取消，未应用本次不完整的筛选结果。'
      : failed
        ? '未能完成任何头像的检测，本次未应用无人脸筛选。'
        : `找到 ${summary?.withoutFace ?? 0} 位头像未识别到人脸的演员。`
    : '正在使用本地模型检查所有可用演员头像。'

  return (
    <Modal
      title={title}
      hint={hint}
      size="sm"
      layout="impact"
      dismissible={false}
      onCancel={onDone}
      actions={
        running ? (
          <Button
            type="button"
            variant="ghost"
            busy={cancelling}
            aria-label={cancelling ? '正在取消…' : undefined}
            disabled={cancelling}
            onClick={onCancel}
          >
            取消扫描
          </Button>
        ) : (
          <Button type="button" variant="primary" onClick={onDone}>
            完成
          </Button>
        )
      }
    >
      <div className={styles.root} aria-live="polite">
        <DialogProgress label="人脸识别进度" current={progress.current} total={progress.total}>
          <span>已处理 {progress.current}/{progress.total}</span>
          <span>复用 {progress.reused}</span>
        </DialogProgress>
        <div className={styles.stats}>
          <span>有脸 {progress.hasFace}</span>
          <span>无人脸 {progress.withoutFace}</span>
          <span>识别失败 {progress.failed}</span>
        </div>
        {progress.currentName && !completed ? (
          <p className={styles.hint}>当前：<ProgressFile name={progress.currentName} /></p>
        ) : null}
        {summary && summary.failed > 0 ? (
          <>
            <p className={styles.hint}>有 {summary.failed} 张头像识别失败，将在下次筛选时重试。</p>
            <p className={`${styles.hint} ${styles.error}`}>失败原因：{summary.failures[0]?.message ?? '无法读取头像'}</p>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
