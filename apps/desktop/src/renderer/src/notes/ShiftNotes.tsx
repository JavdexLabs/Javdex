import { useState } from 'react'
import type { NoteShiftPreview } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import { AppFormField } from '../components/FormPrimitives'
import TextInput from '../components/TextInput'
import Modal from '../components/Modal'
import { useToast } from '../components/Toast'
import { useNoteRefresh } from './noteQueries'
import styles from './NoteList.module.css'

export default function ShiftNotes({ catalogId, resourceId, close }: {
  catalogId: string; resourceId: number; close(): void
}) {
  const [seconds, setSeconds] = useState('')
  const [preview, setPreview] = useState<NoteShiftPreview>()
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const refresh = useNoteRefresh()
  const offsetMs = Math.round(Number(seconds) * 1000)
  const valid = preview?.items.filter(row => !row.outOfBounds).length ?? 0
  return <Modal title="批量校时" size="md" layout="picker" onCancel={close}
    hint="将本盘全部片段统一平移，正数后移，负数前移。越界的笔记保留原时间。"
    confirmText={preview ? `调整 ${valid} 条` : '预览校时'} busy={busy}
    confirmDisabled={!offsetMs || !Number.isSafeInteger(offsetMs) || (!!preview && valid === 0)}
    onConfirm={async () => {
      setBusy(true)
      try {
        if (!preview) {
          setPreview(await api.notes.previewShift({ resourceId, offsetMs }))
          return
        }
        const result = await api.notes.shift(catalogId, { resourceId, offsetMs, token: preview.token })
        toast.show(`已调整 ${result.changed} 条，跳过 ${result.skipped} 条`, 'success')
        refresh()
        close()
      } catch (error) {
        setPreview(undefined)
        throw error
      } finally { setBusy(false) }
    }}>
    <AppFormField label="偏移秒数">
      <TextInput type="number" aria-label="偏移秒数" step="0.1" value={seconds} placeholder="例如 30 或 -1.5"
        disabled={busy} onChange={e => { setPreview(undefined); setSeconds(e.target.value) }} />
    </AppFormField>
    {preview && <>
      {!preview.durationMs && <p>片长未知，无法检查是否超过片尾。</p>}
      <div className={styles.shiftSummary}>{valid} 条可以调整，{preview.items.length - valid} 条越界</div>
      <div className={styles.shift} data-heading>
        <span>原时间</span><span /><span>调整后</span>
      </div>
      {preview.items.map(row => <div key={row.id} className={styles.shift}>
        <span>{noteTimes(row)}</span><span>→</span>
        <span>{noteTimes({ startMs: row.nextStartMs, endMs: row.nextEndMs })}</span>
        {row.outOfBounds && <span className={styles.warning}>越界</span>}
      </div>)}
    </>}
  </Modal>
}
