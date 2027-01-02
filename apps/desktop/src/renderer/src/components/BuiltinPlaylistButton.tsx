import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ListStart, Heart } from 'lucide-react'
import type { VideoCard } from '@shared/videoTypes'
import { expectedPlaylistVersion } from '@shared/protocol/versions'
import { usePlayNext } from '../filmQueue/useFilmCommand'
import { api } from '../api'
import { publishBuiltinPlaylistMembership } from '../query/updateBuiltinPlaylistMembership'
import { useToast } from './Toast'
import { PosterActionButton } from './PosterActions'
import { UI_ICON } from './iconDefaults'
import styles from './BuiltinPlaylistButton.module.css'

interface Props { video: VideoCard; kind: 'favorites' | 'next'; libraryId?: number }

export default function BuiltinPlaylistButton({ video, kind, libraryId }: Props): JSX.Element {
  return kind === 'favorites' ? <FavoriteButton video={video} /> : <NextButton video={video} libraryId={libraryId} />
}

function NextButton({ video, libraryId }: Pick<Props, 'video' | 'libraryId'>) {
  const playNext = usePlayNext()
  const toast = useToast()
  const [pulse, setPulse] = useState(false)
  return <PosterActionButton label="下一部播放" className={styles.next}
    data-pulse={pulse || undefined} onAnimationEnd={() => setPulse(false)}
    icon={<ListStart {...UI_ICON} />}
    onClick={async event => {
      event.stopPropagation()
      setPulse(true)
      if (await playNext(video.id, libraryId)) {
        const name = video.code || video.title || '影片 #' + video.id
        toast.show(`${name} 已加入播放队列`, 'success', 'poster-play-next')
      }
    }} />
}

function FavoriteButton({ video }: Pick<Props, 'video'>) {
  const kind = 'favorites'
  const initial = Boolean(video.is_favorite)
  const [selected, setSelected] = useState(initial)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const toast = useToast()
  const queryClient = useQueryClient()
  useEffect(() => setSelected(initial), [initial, video.id])
  useEffect(() => {
    const listener = (event: Event): void => {
      const change = (event as CustomEvent<{ videoId: number; kind: string; selected: boolean }>).detail
      if (change.videoId === video.id && change.kind === kind) setSelected(change.selected)
    }
    window.addEventListener('builtin-playlist-changed', listener)
    return () => window.removeEventListener('builtin-playlist-changed', listener)
  }, [kind, video.id])
  const name = '收藏'
  const label = `${selected ? '移出' : '加入'}${name}`
  const toggle = async (event: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    event.stopPropagation()
    if (pending.current) return
    const next = !selected
    pending.current = true
    setBusy(true)
    try {
      const memberships = await api.playlists.listForVideo(video.id)
      const playlist = memberships.find(p => p.system_kind === kind)
      if (!playlist) throw new Error('默认清单不存在，请更新资料库服务后重试')
      // Another card or client may already have performed the action named on this button.
      if (Boolean(playlist.contains_video) !== next) {
        const version = expectedPlaylistVersion(playlist)
        if (next) await api.playlists.addVideo(playlist.id, video.id, version)
        else await api.playlists.removeVideo(playlist.id, video.id, version)
      }
      setSelected(next)
      await publishBuiltinPlaylistMembership(queryClient, video.id, kind, next, playlist.id)
      toast.show(`${video.code} 已${next ? '加入' : '移出'}${name}`, 'success', `poster-playlist-${video.id}`)
    } catch (error) {
      toast.show(`${video.code} 更新${name}失败。${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <PosterActionButton
      label={label}
      className={styles.favorite}
      aria-pressed={selected}
      aria-disabled={busy}
      aria-busy={busy}
      onClick={toggle}
      icon={<Heart {...UI_ICON} className={styles.heart} fill="currentColor" />}
    />
  )
}
