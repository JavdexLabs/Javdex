import { useState } from 'react'
import type { NoteImportPreview } from '@shared/videoNoteTransfer'
import { api } from '../api'
import Button from '../components/Button'
import Modal from '../components/Modal'
import SelectControl from '../components/SelectControl'
import { useToast } from '../components/Toast'
import { useNoteRefresh } from './noteQueries'

export default function ImportNotes({ catalogId }: { catalogId: string }) {
  const [preview, setPreview] = useState<NoteImportPreview | null>(null)
  const [conflict, setConflict] = useState<'skip' | 'copy'>('skip')
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const refresh = useNoteRefresh()
  async function open() {
    setBusy(true)
    try {
      setConflict('skip')
      setPreview(await api.notes.previewImport(catalogId))
    } catch (error) { toast.show((error as Error).message, 'error') }
    finally { setBusy(false) }
  }
  async function commit() {
    if (!preview) return
    try {
      const result = await api.notes.import(catalogId, preview.token, conflict)
      toast.show(`已导入 ${result.changed} 条，跳过 ${result.skipped} 条`, 'success', 'video-note-file')
    } catch (error) { toast.show((error as Error).message, 'error') }
    finally {
      setPreview(null)
      refresh()
    }
  }
  const counts = preview?.counts
  return <>
    <Button size="sm" busy={busy} onClick={open}>导入笔记</Button>
    {counts && <Modal title="导入视频笔记" size="sm" onCancel={() => setPreview(null)} onConfirm={commit}
      confirmText="确认导入" confirmDisabled={!counts.added && !(counts.conflict && conflict === 'copy')}>
      <p>新增 {counts.added} · 重复 {counts.duplicate} · 冲突 {counts.conflict} · 无法关联 {counts.unmatched}</p>
      <p>重复项将跳过。无法关联的笔记导入后可在「失去关联」中指定影片和分盘。</p>
      {!!counts.conflict && <SelectControl aria-label="冲突处理" value={conflict}
        onChange={e => setConflict(e.target.value === 'copy' ? 'copy' : 'skip')}>
        <option value="skip">跳过冲突，保留现有笔记</option>
        <option value="copy">将冲突项另存为新笔记</option>
      </SelectControl>}
    </Modal>}
  </>
}
