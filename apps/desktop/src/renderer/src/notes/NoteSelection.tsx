import ExportNotes from './ExportNotes'
import RelinkNote from './RelinkNote'
import NoteTrashDialog from './NoteTrashDialog'
import type { ClipQueueEntry } from '@shared/clipPlaylists'
import ClipPlaylistPicker from './ClipPlaylistPicker'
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
  detached?: VideoNote
  interval?: ClipQueueEntry
  bookmark: boolean
}

export function useNoteSelection(catalogId: string, list: string, offset: number, detached: boolean) {
  const [selected, setSelected] = useState(new Map<string, Selected>())
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const play = usePlayNotes()
  const refresh = useNoteRefresh()
  const [dialog, setDialog] = useState<'tags' | 'trash' | 'export' | 'clips' | 'relink' | null>(null)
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
      else {
        const ref = noteVersion(note)
        const { videoId, libraryId, resourceId, startMs, endMs, title, videoTitle } = note
        const interval = endMs == null ? undefined : { ...ref, videoId, libraryId, resourceId, startMs, endMs, title, videoTitle }
        next.set(note.id, { ref, index: offset + index, interval, bookmark: startMs != null && endMs == null, detached: detached ? note : undefined })
      }
      return next
    })
  }
  const intervals = ordered.flatMap(entry => entry.interval ?? [])
  const notes = ordered.map(entry => entry.ref)
  const batch = ordered.flatMap(item => item.detached ?? [])
  const canRelink = batch.length > 1 && !!batch[0].detachedSource && batch.every(item =>
    item.status === 'detached' && item.detachedSource === batch[0].detachedSource)
  const labels = metadataListValues(tags)
  const tagTooLong = labels.some(tag => tag.length > TAG_NAME_MAX)
  const allClips = intervals.length === selected.size
  const tagsDisabled = busy || !allClips || !labels.length || tagTooLong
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
      ...detached ? (batch.length > 1 ? [
        { key: 'relink', label: '批量重新关联', title: canRelink ? '保留每条笔记的原时间' : '请选择原来属于同一来源的笔记',
          disabled: editDisabled || !canRelink, onClick: () => setDialog('relink') }
      ] : []) : [
      { key: 'clips', label: '加入片段清单', disabled: busy || !intervals.length, onClick: () => setDialog('clips') },
      { key: 'queue', label: '片段连播', title: '按列表顺序播放所选的 ' + intervals.length + ' 个片段',
        disabled: !intervals.length || queueLimit || busy, onClick: () => { void play({ mode: 'queue', catalogId, notes: intervals }) } },
      ...allClips ? [{ key: 'tags', label: '标签', onClick: () => setDialog('tags'), disabled: editDisabled }] : [],
      ...ordered.some(item => item.bookmark) ? [] : [
        { key: 'favorite', label: '收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: true }), disabled: editDisabled },
        { key: 'unfavorite', label: '取消收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: false }), disabled: editDisabled }]],
      { key: 'export', label: '导出', onClick: () => setDialog('export'), disabled: busy },
      { key: 'trash', label: '删除', danger: true, onClick: () => setDialog('trash'), disabled: editDisabled }
    ]} />
  const modal = dialog === 'relink' && canRelink ? <RelinkNote catalogId={catalogId} note={batch[0]} batch={batch}
    close={saved => saved ? clear() : close()} /> : dialog === 'clips' ? <ClipPlaylistPicker catalogId={catalogId}
    ids={intervals.map(n => n.id)} close={saved => saved ? clear() : close()} /> : dialog === 'tags' ? <Modal title="批量修改标签" size="md" layout="single-field" onCancel={close} busy={busy} showClose
    actions={<>
      <Button disabled={tagsDisabled} onClick={() => apply({ notes, action: 'removeTags', tags: labels })}>从所选笔记移除</Button>
      <Button variant="primary" disabled={tagsDisabled} onClick={() => apply({ notes, action: 'addTags', tags: labels })}>添加到所选笔记</Button>
    </>}>
    <MetadataListInput id="batch-note-tags" label="标签" value={tags} onChange={setTags} search={searchNoteTags} />
    {tagTooLong && <small role="alert">每个标签最多 {TAG_NAME_MAX} 个字符。</small>}
  </Modal> : dialog === 'export' ? <ExportNotes catalogId={catalogId} selection={notes} close={close} /> : dialog === 'trash' ? <NoteTrashDialog ids={notes.map(n => n.id)} onCancel={close}
    busy={busy} onConfirm={() => apply({ notes, action: 'trash' })} /> : null
  return { selected, toggle, toolbar, modal }
}
