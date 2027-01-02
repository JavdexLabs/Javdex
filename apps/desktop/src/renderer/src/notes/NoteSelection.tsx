import ExportNotes from './ExportNotes'
import RelinkNote from './RelinkNote'
import NoteDeleteDialog from './NoteDeleteDialog'
import type { ClipQueueEntry, ClipRule } from '@shared/clipPlaylists'
import ClipPlaylistPicker from './ClipPlaylistPicker'
import { DIRECT_ID_BATCH_MAX, TAG_NAME_MAX } from '@shared/protocol/limits'
import { useClipHistory } from './clipHistory'
import { usePlayNotes } from './NotePlayback'
import Button from '../components/Button'
import Modal from '../components/Modal'
import MetadataListInput from '../components/MetadataListInput'
import { metadataListValues, type MetadataListDraft } from '../components/metadataListDraft'
import { searchNoteTags } from './VideoNoteEditor'
import { useEffect, useRef, useState } from 'react'
import type { VideoNote, VideoNoteBulk, VideoNoteVersion } from '@shared/videoNotes'
import { api } from '../api'
import { RowActionMenu } from '../components/RowActionMenu'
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

export function useNoteSelection(catalogId: string, list: string, offset: number, detached: boolean, global = false, rule?: ClipRule) {
  const [selected, setSelected] = useState(new Map<string, Selected>())
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const play = usePlayNotes()
  const history = useClipHistory(catalogId, 'temporary')
  const refresh = useNoteRefresh()
  const [dialog, setDialog] = useState<'tags' | 'purge' | 'export' | 'clips' | 'relink' | null>(null)
  const [tags, setTags] = useState<MetadataListDraft>({ input: '', values: [] })
  function close() {
    setDialog(null)
    setTags({ input: '', values: [] })
  }
  const anchor = useRef<{ index: number; id: string }>()
  const generation = useRef(0)
  function clear() {
    generation.current++
    anchor.current = undefined
    setBusy(false)
    setSelected(new Map())
    close()
  }
  useEffect(clear, [list])
  const ordered = [...selected.values()].sort((a, b) => a.index - b.index)
  async function toggle(note: VideoNote, index: number, shift = false) {
    if (busy) return
    const at = offset + index
    const from = anchor.current
    if (shift && from && rule) {
      const ticket = ++generation.current
      setBusy(true)
      try {
        const rows = await api.notes.queue(rule)
        if (generation.current !== ticket) return
        if (rows[from.index]?.id !== from.id || rows[at]?.id !== note.id) throw new Error('片段顺序已变化，请重新选择')
        setSelected(previous => {
          const next = new Map(previous)
          for (let i = Math.min(from.index, at); i <= Math.max(from.index, at); i++) {
            const interval = rows[i]
            next.set(interval.id, { index: i, ref: noteVersion(interval), interval, bookmark: false })
          }
          return next
        })
      } catch (error) {
        if (generation.current === ticket) toast.show((error as Error).message, 'error')
      } finally {
        if (generation.current === ticket) setBusy(false)
      }
      return
    }
    anchor.current = { index: at, id: note.id }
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
  const hint = overLimit ? ` · 单次编辑最多 ${DIRECT_ID_BATCH_MAX} 条` : ''
  const clips = !global && !detached
  const toolbar = !selected.size ? null : <SelectionToolbar countLabel={`已选 ${selected.size} 条${hint}`} onClear={clear}
    more={clips && <RowActionMenu identity="所选片段" items={[
      { label: '取消收藏', disabled: editDisabled, run: () => void apply({ notes, action: 'favorite', favorite: false }) },
      { label: '导出', disabled: busy, run: () => setDialog('export') },
      { label: '删除', disabled: editDisabled, danger: true, run: () => setDialog('purge') }
    ]} />}
    actions={[
      ...detached ? (batch.length > 1 ? [
        { key: 'relink', label: '批量重新关联', title: canRelink ? '保留每条笔记的原时间' : '请选择原来属于同一来源的笔记',
          disabled: editDisabled || !canRelink, onClick: () => setDialog('relink') }
      ] : []) : [
      ...!global && intervals.length ? [
        { key: 'queue', label: '播放所选', primary: true, title: '按列表顺序播放所选片段',
          disabled: busy, onClick: () => { void play({ mode: 'queue', catalogId, notes: intervals, queueMode: history.mode }) } },
        { key: 'clips', label: '加入片段清单', disabled: busy, onClick: () => setDialog('clips') }
      ] : [],
      ...!global && allClips ? [{ key: 'tags', label: '标签', onClick: () => setDialog('tags'), disabled: editDisabled }] : [],
      ...ordered.some(item => item.bookmark) ? [] : [
        { key: 'favorite', label: '收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: true }), disabled: editDisabled },
        ...clips ? [] : [{ key: 'unfavorite', label: '取消收藏', onClick: () => void apply({ notes, action: 'favorite', favorite: false }), disabled: editDisabled }]]],
      ...clips ? [] : [{ key: 'export', label: '导出', onClick: () => setDialog('export'), disabled: busy },
      { key: 'purge', label: '删除', danger: true, onClick: () => setDialog('purge'), disabled: editDisabled }]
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
  </Modal> : dialog === 'export' ? <ExportNotes catalogId={catalogId} selection={notes} close={close} /> : dialog === 'purge' ? <NoteDeleteDialog ids={notes.map(n => n.id)} onCancel={close}
    busy={busy} onConfirm={() => apply({ notes, action: 'purge' })} /> : null
  return { selected, toggle, toolbar, modal }
}
