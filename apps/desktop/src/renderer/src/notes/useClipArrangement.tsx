import Button from '../components/Button'
import { useClipPlaylists } from './noteQueries'
import { useEffect, useRef, useState } from 'react'
import { GripVertical } from 'lucide-react'
import type { ClipPlaylist, ClipPlaylistChange } from '@shared/clipPlaylists'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { api } from '../api'
import Modal from '../components/Modal'
import SelectionToolbar from '../components/SelectionToolbar'
import { useToast } from '../components/Toast'
import { useNoteRefresh } from './noteQueries'
import { playlistRef } from './ClipPlaylistPicker'
import styles from './ClipPlaylists.module.css'

export function useClipArrangement(catalogId: string, item: ClipPlaylist | undefined, list: string, disabled: boolean) {
  const [selected, select] = useState(new Map<string, number>())
  const [busy, setBusy] = useState(false)
  const [transfer, setTransfer] = useState<'move' | 'copy'>()
  const [removing, setRemoving] = useState(false)
  const dragging = useRef<string>()
  const toast = useToast()
  const refresh = useNoteRefresh()
  const ordered = [...selected].sort((a, b) => a[1] - b[1]).map(([id]) => id)
  function clear() {
    select(new Map())
    setTransfer(undefined)
    setRemoving(false)
  }
  useEffect(clear, [list, item?.revision])
  const manual = item && !item.rule
  async function apply(change: ClipPlaylistChange) {
    setBusy(true)
    try {
      await api.notes.changePlaylist(catalogId, change)
      clear()
      refresh()
    } finally { setBusy(false) }
  }
  async function reorder(target: string | null, after: boolean, ids = ordered) {
    if (!manual || disabled || busy || (target && ids.includes(target))) return
    setBusy(true)
    try {
      const removed = new Set(ids)
      const all = await api.notes.queue({ playlistId: item.id })
      const rest = all.map(note => note.id).filter(id => !removed.has(id))
      const index = target ? rest.indexOf(target) + Number(after) : after ? rest.length : 0
      rest.splice(index, 0, ...ids)
      await apply({ action: 'reorder', playlist: playlistRef(item), ids: rest })
    } catch (error) {
      toast.show((error as Error).message, 'error')
    } finally { setBusy(false) }
  }
  const toolbar = manual && ordered.length > 0 && <SelectionToolbar countLabel={`已选 ${ordered.length} 段`}
    onClear={clear} actions={[
      { key: 'top', label: '移至顶部', disabled: busy || disabled, onClick: () => void reorder(null, false) },
      { key: 'bottom', label: '移至底部', disabled: busy || disabled, onClick: () => void reorder(null, true) },
      { key: 'copy', label: '复制到', disabled: busy, onClick: () => setTransfer('copy') },
      { key: 'move', label: '移动到', disabled: busy, onClick: () => setTransfer('move') },
      { key: 'remove', label: '移出清单', disabled: busy, danger: true, onClick: () => setRemoving(true) }
    ]} />
  const modal = manual && transfer ? <Transfer playlist={item} move={transfer === 'move'} ids={ordered}
    close={() => setTransfer(undefined)} apply={apply} /> : manual && removing && <Modal title="移出清单" onCancel={() => setRemoving(false)}
    danger confirmText="确认移出" onConfirm={() => apply({ action: 'remove', playlist: playlistRef(item), ids: ordered })}>
    从「{item.name}」移出选中的 {ordered.length} 个片段。原笔记仍会保留。
  </Modal>
  function handles(id: string, title: string, index: number) {
    if (!manual) return null
    return <>
      {!disabled && <span draggable={!busy} aria-label={'拖动 ' + title} title="拖动排序，或勾选后移至顶部或底部"
        className={styles.handle} onDragStart={event => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', '')
          dragging.current = id
        }} onDragEnd={() => { dragging.current = undefined }}><GripVertical size={14} /></span>}
      <Checkbox aria-label={'选择 ' + title} disabled={busy} checked={selected.has(id)} onChange={() => {
        const next = new Map(selected)
        if (next.has(id)) next.delete(id)
        else next.set(id, index)
        select(next)
      }} />
    </>
  }
  function dropTarget(id: string) {
    if (!manual || disabled) return {}
    return {
      'data-selected': selected.has(id) || undefined,
      onDragOver(event: React.DragEvent) {
        if (dragging.current) event.preventDefault()
      },
      onDrop(event: React.DragEvent) {
        const source = dragging.current
        if (!source) return
        event.preventDefault()
        dragging.current = undefined
        const bounds = event.currentTarget.getBoundingClientRect()
        void reorder(id, event.clientY > bounds.y + bounds.height / 2, selected.has(source) ? ordered : [source])
      }
    }
  }
  return { toolbar, modal, handles, dropTarget }
}

function Transfer({ playlist, move, ids, close, apply }: {
  playlist: ClipPlaylist; move: boolean; ids: string[]; close(): void; apply(change: ClipPlaylistChange): Promise<void>
}) {
  const lists = useClipPlaylists(ids)
  const [target, choose] = useState<ClipPlaylist>()
  const [removeExisting, remove] = useState(false)
  const choices = lists.data?.filter(item => !item.rule && item.id !== playlist.id)
  const duplicates = target?.included?.length ?? 0
  return <Modal title={move ? '移动到其他清单' : '复制到其他清单'} onCancel={close} size="sm"
    confirmText={move ? '确认移动' : '确认复制'} confirmDisabled={!target}
    onConfirm={() => target && apply(move
      ? { action: 'move', playlist: playlistRef(playlist), ids, target: playlistRef(target), removeExisting }
      : { action: 'add', playlist: playlistRef(target), ids })}>
    <div className={styles.lists}>
      {lists.error ? lists.error.message : !choices?.length ? lists.isLoading ? '正在读取…' : '暂无其他手动清单' :
        choices.map(item => <Button key={item.id} aria-pressed={item.id === target?.id}
          variant={item.id === target?.id ? 'primary' : 'default'} onClick={() => { choose(item); remove(false) }}>{item.name}</Button>)}
      {target && <span>目标已收录 {duplicates} 段，保持原位。将追加 {ids.length - duplicates} 段。</span>}
      {move && duplicates > 0 && <label className={styles.row}>
        <Checkbox checked={removeExisting} onChange={event => remove(event.target.checked)} />同时移出来源中已收录的片段
      </label>}
    </div>
  </Modal>
}
