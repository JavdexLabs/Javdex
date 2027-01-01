import { useState } from 'react'
import { Film } from 'lucide-react'
import type { ClipPlaylist } from '@shared/clipPlaylists'
import { assetUrl } from '../api'
import { useTheme } from '../components/ThemeProvider'
import styles from '../components/PlaylistCover.module.css'
import { useStartFrame } from './NoteThumbnail'

export default function ClipPlaylistCover({ item, catalogId, grid }: {
  item: ClipPlaylist; catalogId: string; grid?: boolean
}) {
  const { privacyMode } = useTheme()
  const hidden = privacyMode.privacyModeEnabled
  const [failed, setFailed] = useState<string>()
  const image = !hidden && assetUrl(item.coverPath, grid ? 640 : 320)
  const useImage = image && image !== failed
  const { root, frame } = useStartFrame(catalogId, hidden || useImage ? undefined : item.coverFrame)
  const src = !hidden && (useImage ? image : frame)
  return <div ref={root} className={styles.root} data-variant={grid ? 'card' : 'shortcut'}>
    {src ? <img src={src} alt="片段清单封面" loading="lazy" draggable={false}
      onError={useImage ? () => setFailed(src) : undefined} /> : <Film size={20} aria-hidden />}
  </div>
}
