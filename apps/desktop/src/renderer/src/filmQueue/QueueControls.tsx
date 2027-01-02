import { useState } from 'react'
import { ArrowDownToLine, ArrowUpToLine, ListMinus, ListPlus, ListStart, Play, Repeat, Repeat1, Shuffle, Trash2, X } from 'lucide-react'
import type { FilmQueueAction, FilmQueueState } from '@shared/desktop/filmQueue'
import type { useFilmSelection } from './useFilmSelection'
import Button from '../components/Button'
import PlaylistVideoPicker from '../components/PlaylistVideoPicker'
import controls from './QueueControls.module.css'
import DetailIconButton from '../components/DetailIconButton'
import Modal from '../components/Modal'
import { UI_ICON } from '../components/iconDefaults'
import { useFilmCommand } from './useFilmCommand'

export function ClearQueueButton({ compact, active = true }: { compact?: boolean; active?: boolean }) {
  const command = useFilmCommand()
  const [confirm, setConfirm] = useState(false)
  return <>
    <DetailIconButton compact={compact} className={controls.remove} icon={<Trash2 {...UI_ICON} />} label="清空队列" onClick={() => setConfirm(true)} />
    {confirm && <Modal title={active ? '清空播放队列并停止播放？' : '清空播放队列？'} danger confirmText="清空队列" onCancel={() => setConfirm(false)}
      onConfirm={async () => { if (await command({ action: 'clear' })) setConfirm(false) }}>
      仅清空此电脑的当前队列。影片、清单和观看记录都会保留。
    </Modal>}
  </>
}

export function QueueControls({ state, selection, active }: {
  active?: boolean
  state: FilmQueueState
  selection: ReturnType<typeof useFilmSelection>
}) {
  const command = useFilmCommand()
  const { values, clear, reading } = selection
  const [saving, setSaving] = useState<number[] | null>(null)
  const videoIds = [...values]
  const save = () => setSaving(videoIds)
  const batch = async (action: FilmQueueAction) => { if (await command(action)) clear() }
  const loop = state.repeat === 'one' ? '单片循环' : state.repeat === 'all' ? '队列循环' : '循环播放'
  return <div className={controls.actions} role="group" aria-label="播放队列操作">
    {values.size ? <>
      <span className={controls.count} role="status">已选择 {values.size} 部</span>
      <DetailIconButton compact icon={<ListStart {...UI_ICON} />} label="下一部播放" disabled={reading}
        onClick={() => batch({ action: 'playNext', videoIds })} />
      <DetailIconButton compact icon={<ArrowUpToLine {...UI_ICON} />} label="移至队首" disabled={reading}
        onClick={() => batch({ action: 'move', videoIds, beforeId: 'start' })} />
      <DetailIconButton compact icon={<ArrowDownToLine {...UI_ICON} />} label="移至队尾" disabled={reading}
        onClick={() => batch({ action: 'move', videoIds, beforeId: null })} />
      <DetailIconButton compact icon={<ListPlus {...UI_ICON} />} label="保存为清单" disabled={reading} onClick={save} />
      <DetailIconButton compact className={controls.remove} icon={<ListMinus {...UI_ICON} />} label="移出队列" disabled={reading}
        onClick={() => batch({ action: 'remove', videoIds })} />
      <DetailIconButton compact icon={<X {...UI_ICON} />} label="取消选择" onClick={clear} />
    </> : <>
      {state.ended && <Button size="sm" variant="ghost" onClick={() => command({ action: 'restart' })}>
        <Play {...UI_ICON} fill="currentColor" aria-hidden />重新播放
      </Button>}
      <DetailIconButton compact icon={<Shuffle {...UI_ICON} />} label="随机播放" aria-pressed={state.shuffle}
        onClick={() => command({ action: 'mode', shuffle: !state.shuffle })} />
      <DetailIconButton compact icon={state.repeat === 'one' ? <Repeat1 {...UI_ICON} /> : <Repeat {...UI_ICON} />}
        label={loop} aria-pressed={state.repeat !== 'off'}
        onClick={() => command({ action: 'mode', repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' })} />
      <div className={controls.manage}>
        {state.ended ? <DetailIconButton compact icon={<ListPlus {...UI_ICON} />} label="保存为清单" onClick={save} />
          : <Button variant="ghost" size="sm" onClick={save}><ListPlus {...UI_ICON} />保存为清单</Button>}
        <ClearQueueButton active={active} compact />
      </div>
    </>}
    {saving && <PlaylistVideoPicker queueCatalogId={state.catalogId} videoIds={saving}
      subtitle={`${saving.length || state.total} 部影片 · 按编排顺序保存，已有影片保留原位置`}
      onCancel={() => setSaving(null)} onChanged={() => { setSaving(null); clear() }} />}
  </div>
}
