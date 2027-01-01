import { useState } from 'react'
import type { ClipPlaylistQuery, ClipPlaylistRef } from '@shared/clipPlaylists'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import { api } from '../api'
import Button from '../components/Button'
import Modal from '../components/Modal'
import ClipPlaylistDialog from './ClipPlaylistDialog'
import { useClipPlaylists } from './noteQueries'
import { useNoteRefresh } from './noteQueries'
import styles from './ClipPlaylists.module.css'

export function playlistRef({ id, revision }: ClipPlaylistRef) {
  return { id, revision }
}

export default function ClipPlaylistPicker({ catalogId, ids, close, save, range }: {
  range?: ClipPlaylistQuery['range']
  catalogId: string; ids: string[]; close(saved?: boolean): void; save?(playlists: ClipPlaylistRef[]): Promise<void>
}) {
  const lists = useClipPlaylists(ids, true, range)
  const manual = lists.data?.filter(item => !item.rule) ?? []
  const [creating, create] = useState(false)
  const [choices, setChoices] = useState<Record<string, boolean>>({})
  const refresh = useNoteRefresh()
  const changes = manual.filter(item => choices[item.id] !== undefined &&
    (choices[item.id] ? !ids.length || item.included?.length !== ids.length : !!item.included?.length))
    .map(item => ({ playlist: playlistRef(item), remove: !choices[item.id] }))
  const done = !changes.length && ids.length > 0 && manual.some(item => item.included?.length === ids.length)
  async function apply() {
    if (save) return save(changes.map(row => row.playlist))
    if (!done) await api.notes.changePlaylist(catalogId, { action: 'collect', ids, changes })
    refresh()
    close(true)
  }
  return <>
    <Modal title="加入片段清单" subtitle={save ? '选定清单后一起保存，取消会保留草稿。' : `已选 ${ids.length} 段 · 取消勾选可移出，已收录的片段保持原位`}
      size="sm" onCancel={() => close()} onConfirm={apply} confirmText={save ? '保存并加入' : done ? '完成' : '应用'}
      confirmDisabled={(!changes.length && !done) || lists.isFetching}
      actionHint={<Button size="sm" variant="ghost" onClick={() => create(true)}>新建清单</Button>}>
      {lists.error ? <span role="alert">{lists.error.message}</span> : !manual.length ?
        (lists.isLoading ? '正在读取…' : '还没有手动清单') :
        manual.map(item => {
          const count = item.included?.length ?? 0
          return <label className={styles.row} key={item.id}>
            <Checkbox aria-label={item.name} checked={choices[item.id] ?? (ids.length > 0 && count === ids.length)}
              indeterminate={choices[item.id] === undefined && count > 0 && count < ids.length}
              onChange={event => setChoices({ ...choices, [item.id]: event.target.checked })} />
            <span className={styles.info}>{item.name}
              {item.sameRange && <div>相同时间段的不同笔记会分别收录</div>}
            </span>
            {count ? `已收录 ${count}/${ids.length}` : item.total + ' 段'}
          </label>
        })}
    </Modal>
    {creating && <ClipPlaylistDialog catalogId={catalogId} close={created => {
      create(false)
      if (created) setChoices({ ...choices, [created.id]: true })
    }} />}
  </>
}
