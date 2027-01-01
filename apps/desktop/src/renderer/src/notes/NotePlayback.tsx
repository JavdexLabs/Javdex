import { Play, Repeat, SquarePlay } from 'lucide-react'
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

export default function NotePlayback({ catalogId, note, close, discContext, grid }: {
  grid?: boolean
  discContext?: boolean
  catalogId: string; note: VideoNote; close?(): void
}) {
  const play = usePlayNotes()
  const disc = note.partNumber ? 'CD' + note.partNumber : ''
  const source = [note.versionLabel, disc].filter(Boolean).join(' · ')
  const label = [source, noteTimes(note)].filter(Boolean).join(' · ')
  const version = !discContext && source && <span className={styles.source} title={source}>
    {note.versionLabel && <span className={styles.film}>{note.versionLabel}</span>}
    {disc && <span>{note.versionLabel && ' · '}{disc}</span>}
  </span>
  const caption = <span className={styles.time}>
    {!grid && version}
    <span>{noteTimes(note)}</span>
  </span>
  if (note.status !== 'available' || note.deletedAt) return <>{grid && version}{caption}</>
  async function start(mode: 'jump' | 'once' | 'loop') {
    if (await play({ catalogId, mode, notes: [noteVersion(note)] })) close?.()
  }
  return <>
    {grid && version}
    <div className={styles.play}>
      <Button className={styles.link} size="sm" variant="ghost" aria-label="从起点播放" title={'从起点播放 · ' + label} onClick={() => start('jump')}>
        <Play className={styles.playIcon} size={13} aria-hidden />{caption}
      </Button>
      {note.endMs !== null && <span className={styles.modes}>
        <IconButton label="仅播放此段" icon={<SquarePlay size={14} />} onClick={() => start('once')} />
        <IconButton label="循环播放" icon={<Repeat size={14} />} onClick={() => start('loop')} />
      </span>}
    </div>
  </>
}
