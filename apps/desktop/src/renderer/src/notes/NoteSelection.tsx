import { DIRECT_ID_BATCH_MAX, TAG_NAME_MAX } from '@shared/protocol/limits'
import { usePlayNotes } from './NotePlayback'
import Button from '../components/Button'
import Modal from '../components/Modal'
import MetadataListInput from '../components/MetadataListInput'
import { metadataListValues, type MetadataListDraft } from '../components/metadataListDraft'
import { searchNoteTags } from './VideoNoteEditor'
import { useEffect, useState } from 'react'
import type { VideoNote, VideoNoteBulk, VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import SelectionToolbar from '../components/SelectionToolbar'
import { useToast } from '../components/Toast'
import { noteVersion, useNoteRefresh } from './noteQueries'

interface Selected {
  ref: VideoNoteVersion
  index: number
  interval: boolean
}

export function useNoteSelection(catalogId: string, list: string, offset: number, detached: boolean) {
  const [selected, setSelected] = useState(new Map<string, Selected>())
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const play = usePlayNotes()
  const refresh = useNoteRefresh()
  const [dialog, setDialog] = useState<'tags' | 'trash' | 'export' | null>(null)
  const [tags, setTags] = useState<MetadataListDraft>({ input: '', values: [] })
  function close() {
    setDialog(null)
    setTags({ input: '', values: [] })
  }
  function clear() {
    setSelected(new Map())
    close()
  }
  useEffect(clear, [list])
  const ordered = [...selected.values()].sort((a, b) => a.index - b.index)
  function toggle(note: VideoNote, index: number) {
    if (busy) return
    setSelected(previous => {
      const next = new Map(previous)
      if (next.has(note.id)) next.delete(note.id)
      else next.set(note.id, { ref: noteVersion(note), index: offset + index, interval: note.endMs != null })
      return next
    })
  }
  const intervals = ordered.filter(entry => entry.interval).map(entry => entry.ref)
  const notes = ordered.map(entry => entry.ref)
  const labels = metadataListValues(tags)
  const tagTooLong = labels.some(tag => tag.length > TAG_NAME_MAX)
  const tagsDisabled = busy || !labels.length || tagTooLong
  async function exportFile(format: 'md' | 'json') {
    setBusy(true)
    try {
      const count = await api.notes.export(catalogId, notes, format)
      toast.show(`已导出 ${count} 条笔记`, 'success', 'video-note-file')
      close()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally { setBusy(false) }
  }
  async function apply(input: VideoNoteBulk) {
    setBusy(true)
    try {
      await api.notes.bulk(catalogId, input)
      clear()
      refresh()
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const overLimit = selected.size > DIRECT_ID_BATCH_MAX
  const editDisabled = busy || overLimit
  const queueLimit = intervals.length > DIRECT_ID_BATCH_MAX
  const hint = overLimit ? ` · 单次${queueLimit ? '编辑和连播' : '编辑'}最多 ${DIRECT_ID_BATCH_MAX} 条` : ''
  const toolbar = !selected.size ? null : <SelectionToolbar countLabel={`已选 ${selected.size} 条${hint}`} onClear={clear}
    actions={[
      ...detached ? [] : [
      { key: 'queue', label: '片段连播', title: '按列表顺序播放所选的 ' + intervals.length + ' 个时间段',
        disabled: !intervals.length || queueLimit || busy, onClick: () => { void play({ mode: 'queue', catalogId, notes: intervals }) } },
      { key: 'tags', label: '标签', onClick: () => setDialog('tags'), disabled: editDisabled },
      { key: 'favorite', label: '收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: true }), disabled: editDisabled },
      { key: 'unfavorite', label: '取消收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: false }), disabled: editDisabled }],
      { key: 'export', label: '导出', onClick: () => setDialog('export'), disabled: busy },
      { key: 'trash', label: '删除', danger: true, onClick: () => setDialog('trash'), disabled: editDisabled }
    ]} />
  const modal = dialog === 'tags' ? <Modal title="批量修改标签" size="md" layout="single-field" onCancel={close} busy={busy} showClose
    actions={<>
      <Button disabled={tagsDisabled} onClick={() => apply({ notes, action: 'removeTags', tags: labels })}>从所选笔记移除</Button>
      <Button variant="primary" disabled={tagsDisabled} onClick={() => apply({ notes, action: 'addTags', tags: labels })}>添加到所选笔记</Button>
    </>}>
    <MetadataListInput id="batch-note-tags" label="标签" value={tags} onChange={setTags} search={searchNoteTags} />
    {tagTooLong && <small role="alert">每个标签最多 {TAG_NAME_MAX} 个字符。</small>}
  </Modal> : dialog === 'export' ? <Modal title="导出笔记" onCancel={close} busy={busy} showClose
    actions={<>
      <Button disabled={busy} onClick={() => exportFile('md')}>导出 Markdown</Button>
      <Button variant="primary" disabled={busy} onClick={() => exportFile('json')}>导出 JSON</Button>
    </>}>
    选中 {notes.length} 条笔记。Markdown 便于阅读，JSON 可以重新导入。
  </Modal> : dialog === 'trash' ? <Modal title="删除笔记" danger onCancel={close} busy={busy}
    confirmText="移入回收站" onConfirm={() => apply({ notes, action: 'trash' })}>
    将 {notes.length} 条笔记移入共享回收站，30 天内可以恢复。
  </Modal> : null
  return { selected, toggle, toolbar, modal }
}
