import { createContext } from 'react'
import SelectionToolbar from '../components/SelectionToolbar'
import { ListStart, Play } from 'lucide-react'
import type { FilmQueueSource, FilmSelection } from '@shared/desktop/filmQueue'
import Button from '../components/Button'
import { UI_ICON_SM } from '../components/iconDefaults'
import { useFilmCommand } from './useFilmCommand'
import styles from './FilmPlayButtons.module.css'

export const FilmSource = createContext<FilmQueueSource | undefined>(undefined)

export function FilmPlayButtons({ selection, filtered, disabled, onStarted }: {
  selection: FilmSelection
  filtered?: boolean
  disabled?: boolean
  onStarted?: () => void
}) {
  const command = useFilmCommand()
  const start = async () => {
    if (await command({ action: 'start', selection })) onStarted?.()
  }
  return <div className={styles.group} role="group" aria-label="影片播放">
    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => start()}>
      <Play {...UI_ICON_SM} fill="currentColor" aria-hidden />
      {selection.selection?.length ? '播放所选' : filtered ? '播放结果' : '全部播放'}
    </Button>
  </div>
}

export function useFilmSelectionActions(source: FilmQueueSource, values: Set<number>, clear: () => void, disabled: boolean) {
  const command = useFilmCommand()
  const run = async (action: 'start' | 'schedule') => {
    const selection = { source, selection: [...values] }
    if (await command({ action, selection })) clear()
  }
  return [
    { key: 'play', label: '播放所选', icon: <Play {...UI_ICON_SM} fill="currentColor" aria-hidden />, disabled, primary: true, onClick: () => run('start') },
    { key: 'next', label: '下一部播放', icon: <ListStart {...UI_ICON_SM} aria-hidden />, disabled, onClick: () => run('schedule') }
  ]
}

export function FilmSelectionBar({ source, values, clear, reading }: {
  source: FilmQueueSource; values: Set<number>; clear: () => void; reading: boolean
}) {
  const actions = useFilmSelectionActions(source, values, clear, reading)
  return <SelectionToolbar countLabel={`已选择 ${values.size} 部影片 · ${reading ? '正在读取范围…' : 'Shift 连选'}`}
    actions={actions} onClear={clear} />
}
