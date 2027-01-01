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

export default function NotePlayback({ catalogId, note, close, discContext }: {
  discContext?: boolean
  catalogId: string; note: VideoNote; close?(): void
}) {
  const play = usePlayNotes()
  const source = [note.versionLabel, note.partNumber && 'CD' + note.partNumber].filter(Boolean).join(' · ')
  const label = [source, noteTimes(note)].filter(Boolean).join(' · ')
  const caption = <span className={styles.time}>
    {!discContext && source && <span className={styles.film}>{source} · </span>}
    <span>{noteTimes(note)}</span>
  </span>
  if (note.status !== 'available' || note.deletedAt) return caption
  async function start(mode: 'jump' | 'once' | 'loop') {
    if (await play({ catalogId, mode, notes: [noteVersion(note)] })) close?.()
  }
  return <div className={styles.play}>
    <Button className={styles.link} size="sm" variant="ghost" aria-label="从起点播放" title={'从起点播放 · ' + label} onClick={() => start('jump')}>
      <Play size={13} aria-hidden />{caption}
    </Button>
    {note.endMs !== null && <span className={styles.modes}>
      <IconButton label="仅播放此段" size="sm" icon={<SquarePlay size={15} />} onClick={() => start('once')} />
      <IconButton label="循环播放" size="sm" icon={<Repeat size={15} />} onClick={() => start('loop')} />
    </span>}
  </div>
}
