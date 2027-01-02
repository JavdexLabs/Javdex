import Modal from '../components/Modal'
import Button from '../components/Button'
import { useClipPlaylists } from './noteQueries'

export default function NoteDeleteDialog({ ids, label, kind = '笔记', busy, onCancel, onConfirm }: {
  ids: string[]; label?: string; kind?: string; busy?: boolean; onCancel(): void; onConfirm(): Promise<void>
}) {
  const lists = useClipPlaylists(ids)
  const count = lists.data?.filter(item => item.included?.length).length
  return <Modal title={'永久删除' + kind} danger busy={busy}
    confirmText="永久删除" onCancel={onCancel}
    confirmDisabled={count === undefined || lists.isFetching || !!lists.error} onConfirm={onConfirm}>
    {label ? '「' + label + '」' : ids.length + ' 条笔记'}将从所有设备永久删除，无法恢复。
    {lists.error ? <div role="alert">无法确认清单范围。<Button size="sm" onClick={() => void lists.refetch()}>重试</Button></div> :
      <div>{count == null ? '正在检查清单…' : count ? '影响 ' + count + ' 份片段清单。' + '将从清单中移除这些条目。' : '不影响片段清单。'}</div>}
  </Modal>
}
