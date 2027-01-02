import { useRef, type ReactNode } from 'react'
import { LocateFixed, X } from 'lucide-react'
import DetailIconButton from '../components/DetailIconButton'
import SearchInput from '../components/SearchInput'
import styles from './FilmQueuePanel.module.css'

interface Props {
  clips?: boolean
  index: number
  total: number
  matches?: number
  search: string
  setSearch(value: string): void
  locate(): void
  close(): void
  children: ReactNode
}

// Base the popup on the unfiltered queue so typing never moves the search field.
// Reserve two rows for the empty state. CSS caps longer lists at the viewport.
export function queueListLayout(docked: boolean, total: number, itemHeight: number) {
  const gap = 2
  return {
    grid: { itemHeight, gap },
    style: docked ? { height: Math.max(2, total) * (itemHeight + gap) } : undefined
  }
}

export function QueuePanelHeader({ clips, index, total, matches, search, setSearch, locate, close, children }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const subject = clips ? '片段' : '影片'
  const unit = clips ? '段' : '部'
  return <>
    <div className={styles.header}>
      <strong>{clips ? '片段队列' : '正在播放'}</strong>
      <span className={styles.position}>{index >= 0
        ? (index + 1).toLocaleString('zh-CN') + ' / ' + total.toLocaleString('zh-CN') : total.toLocaleString('zh-CN') + ' ' + unit}</span>
      {matches != null && <span className={styles.matches}>匹配 {matches.toLocaleString('zh-CN')} {unit}</span>}
      <DetailIconButton compact label={'定位当前' + subject} onClick={locate} icon={<LocateFixed />} />
      <DetailIconButton compact label={clips ? '关闭队列' : '关闭正在播放'} onClick={close} icon={<X />} />
    </div>
    <div className={styles.tools}>
      <div className={styles.search}>
        <SearchInput ref={input} aria-label={'搜索队列' + subject} variant="toolbar" fullWidth
          placeholder={clips ? '搜索片段、备注、影片或番号' : '搜索番号或片名'}
          value={search} onChange={event => setSearch(event.target.value)} />
        {search && <DetailIconButton compact label="清空搜索" icon={<X />} onClick={() => {
          setSearch('')
          input.current?.focus()
        }} />}
      </div>
      {children}
    </div>
  </>
}
