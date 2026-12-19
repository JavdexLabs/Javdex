import type { ReactNode } from 'react'
import { ListVideo } from 'lucide-react'
import { UI_ICON } from './iconDefaults'
import GridImage from './GridImage'
import { playlistCoverSource, type PlaylistCoverData } from './playlistCoverSource'
import styles from './PlaylistCover.module.css'

export default function PlaylistCover({ variant, playlist, placeholder = <ListVideo {...UI_ICON} aria-hidden />, children }: {
  variant: 'card' | 'detail' | 'pick' | 'shortcut' | 'option'
  playlist: PlaylistCoverData & { name: string }
  placeholder?: ReactNode
  children?: ReactNode
}): JSX.Element {
  const cover = playlistCoverSource(playlist, variant === 'pick' || variant === 'shortcut' || variant === 'option' ? 320 : variant === 'card' ? 640 : undefined)
  return <div className={styles.root} data-variant={variant} data-builtin={cover.kind === 'builtin' || undefined}>
    {cover.url ? <GridImage src={cover.url} alt="" draggable={false} /> : placeholder}
    {children}
  </div>
}
