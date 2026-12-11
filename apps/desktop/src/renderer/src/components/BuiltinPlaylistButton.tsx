import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Circle, Heart } from 'lucide-react'
import type { VideoCard } from '@shared/videoTypes'
import { expectedPlaylistVersion } from '@shared/protocol/versions'
import { api } from '../api'
import { publishBuiltinPlaylistMembership } from '../query/updateBuiltinPlaylistMembership'
import { useToast } from './Toast'
import { PosterActionButton } from './PosterActions'
import { UI_ICON } from './iconDefaults'
import styles from './BuiltinPlaylistButton.module.css'

export default function BuiltinPlaylistButton({ video, kind }: { video: VideoCard; kind: 'favorites' | 'watch_later' }): JSX.Element {
  const initial = Boolean(kind === 'favorites' ? video.is_favorite : video.is_watch_later)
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
  const name = kind === 'favorites' ? '收藏' : '稍后观看'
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
      hint={busy ? `正在更新${name}…` : label}
      className={kind === 'favorites' ? styles.favorite : styles.watch}
      aria-pressed={selected}
      aria-disabled={busy}
      aria-busy={busy}
      onClick={toggle}
      icon={kind === 'favorites' ? <Heart {...UI_ICON} className={styles.heart} fill="currentColor" /> : (
        <Circle {...UI_ICON}>
          <path className={styles.hands} d="M12 6v6l4 2" />
          <path className={styles.check} d="m7.5 12 3 3 6-6" pathLength="1" />
        </Circle>
      )}
    />
  )
}
