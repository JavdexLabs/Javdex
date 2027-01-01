import Modal from '../components/Modal'
import Button from '../components/Button'
import { useClipPlaylists } from './noteQueries'

export default function NoteTrashDialog({ ids, label, purge, busy, onCancel, onConfirm }: {
  ids: string[]; label?: string; purge?: boolean; busy?: boolean; onCancel(): void; onConfirm(): Promise<void>
}) {
  const lists = useClipPlaylists(ids)
  const count = lists.data?.filter(item => item.included?.length).length
  return <Modal title={purge ? '永久删除笔记' : '删除笔记'} danger busy={busy}
    confirmText={purge ? '永久删除' : '移入回收站'} onCancel={onCancel}
    confirmDisabled={count === undefined || lists.isFetching || !!lists.error} onConfirm={onConfirm}>
    {label ? '「' + label + '」' : ids.length + ' 条笔记'}{purge
      ? '将从所有设备的回收站永久删除，无法恢复。' : '将移入共享回收站，30 天内可以恢复。'}
    {lists.error ? <div role="alert">无法确认清单范围。<Button size="sm" onClick={() => void lists.refetch()}>重试</Button></div> :
      <div>{count == null ? '正在检查清单…' : count ? '影响 ' + count + ' 份片段清单。' +
        (purge ? '将从清单中移除这些条目。' : '手动清单将保留位置，智能清单将在刷新时更新。') : '不影响片段清单。'}</div>}
  </Modal>
}
