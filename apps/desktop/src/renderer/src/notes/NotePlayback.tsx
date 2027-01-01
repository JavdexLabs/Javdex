import { useNoteMotion } from './NoteMotion'
import { referenceLabel, timeMarkup } from '@shared/noteTimeReference'
import { Copy, Play, Repeat, SquarePlay } from 'lucide-react'
import type { NotePlaybackCommand } from '@shared/desktop/playback'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import { api } from '../api'
import { useToast } from '../components/Toast'
import Button from '../components/Button'
import IconButton from '../components/IconButton'
import { noteVersion } from './noteQueries'
import styles from './NoteList.module.css'

export function usePlayNotes() {
  const toast = useToast()
  return async (command: NotePlaybackCommand) => {
    try {
      const result = await api.playback.playNotes(command)
      if (!result.ok) toast.show(result.error || '无法播放原片段', 'error')
      return result.ok
    } catch (cause) {
      toast.show((cause as Error).message, 'error')
      return false
    }
  }
}

export function useCopyNoteTime() {
  const toast = useToast()
  return async (note: VideoNote) => {
    const { videoId, resourceId, startMs, endMs } = note
    if (!videoId || !resourceId || startMs == null) return
    try {
      const origin = await api.notes.source({ videoId, resourceId })
      if (!origin) throw new Error('无法确认原始资源，请先检查笔记位置')
      const text = [note.title, referenceLabel(origin, noteTimes(note))].filter(Boolean).join(' · ')
      await navigator.clipboard.writeText(timeMarkup({ videoId, resourceId, key: origin.key, startMs, endMs: endMs ?? undefined }, text))
      toast.show('时间引用已复制', 'success')
    } catch (error) { toast.show((error as Error).message, 'error') }
  }
}

export default function NotePlayback({ catalogId, note, close, discContext, grid, markerSessionId }: {
  markerSessionId?: string
  grid?: boolean
  discContext?: boolean
  catalogId: string; note: VideoNote; close?(): void
}) {
  const copyTime = useCopyNoteTime()
  const play = usePlayNotes()
  const motion = useNoteMotion(catalogId, note)
  const disc = note.partNumber ? 'CD' + note.partNumber : ''
  const source = [note.versionLabel, disc].filter(Boolean).join(' · ')
  const label = [source, noteTimes(note)].filter(Boolean).join(' · ')
  const version = !discContext && source && <span className={styles.source} title={source}>
    {note.versionLabel && <span className={styles.film}>{note.versionLabel}</span>}
    {disc && <span>{note.versionLabel && ' · '}{disc}</span>}
  </span>
  const caption = <span className={styles.time} data-player={discContext || undefined}>
    {!grid && version}
    <span>{noteTimes(note)}</span>
  </span>
  if (note.status !== 'available' || note.deletedAt) return <>{grid && version}{caption}</>
  async function start(mode: 'jump' | 'once' | 'loop') {
    if (await play({ catalogId, mode, ...(mode === 'jump' && markerSessionId && { markerSessionId }), notes: [noteVersion(note)] })) close?.()
  }
  return <>
    {grid && version}
    <div className={styles.play}>
      <Button {...motion.hover} className={styles.link} size="sm" variant="ghost" aria-label="从起点播放" title={'从起点播放 · ' + label} onClick={() => start('jump')}>
        <Play className={styles.playIcon} size={13} aria-hidden />{caption}
      </Button>
      {note.endMs !== null && <span className={styles.modes}>
        {discContext ? <>
          <Button size="sm" variant="ghost" aria-label="仅播放此段" onClick={() => start('once')}>仅此段</Button>
          <Button size="sm" variant="ghost" aria-label="循环播放" onClick={() => start('loop')}>循环</Button>
        </> : <>
          <IconButton label="仅播放此段" icon={<SquarePlay size={14} />} onClick={() => start('once')} />
          <IconButton label="循环播放" icon={<Repeat size={14} />} onClick={() => start('loop')} />
        </>}
      </span>}
      {motion.button}
      {motion.overlay}
      {!discContext && <IconButton size="sm" label="复制时间引用" icon={<Copy size={13} />} onClick={() => copyTime(note)} />}
    </div>
  </>
}
