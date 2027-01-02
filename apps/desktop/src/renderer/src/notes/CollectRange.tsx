import { useState } from 'react'
import type { ClipPlaylistRef } from '@shared/clipPlaylists'
import type { VideoNote } from '@shared/videoNotes'
import { noteTimes } from '@shared/videoNoteTime'
import Button from '../components/Button'
import Modal from '../components/Modal'
import { useDiscMarkers } from '../playback/PlaybackMarkers'
import ClipPlaylistPicker from './ClipPlaylistPicker'
import styles from './ClipPlaylists.module.css'

export default function CollectRange({ catalogId, videoId, disc, startMs, endMs, canReuse, save, reuse, close }: {
  catalogId: string; videoId: number; disc: number; startMs: number; endMs: number; canReuse: boolean
  save(playlists: ClipPlaylistRef[]): Promise<void>; reuse(note: VideoNote): void; close(): void
}) {
  const [choice, choose] = useState<VideoNote | 'new'>()
  const markers = useDiscMarkers(canReuse ? catalogId : null, videoId, disc)
  const same = markers.data?.filter(note => note.startMs === startMs && note.endMs === endMs) ?? []
  if (canReuse && !choice && (same.length || markers.isLoading || markers.error)) {
    return <Modal title="检查相同时间段" onCancel={close} onConfirm={() => choose('new')}
      confirmText="新建片段" confirmDisabled={markers.isLoading}>
      {markers.isLoading ? '正在查找相同时间段的片段…' : markers.error ? markers.error.message :
        <div className={styles.lists}>
          已有 {same.length} 个片段的起止时间相同。可复用已有片段，也可新建片段。
          {same.map(note => <Button key={note.id} onClick={() => choose(note)}>
            复用 {note.title || note.body.slice(0, 40) || noteTimes(note)}
          </Button>)}
        </div>}
    </Modal>
  }
  const source = choice && choice !== 'new' ? choice : undefined
  return <ClipPlaylistPicker catalogId={catalogId} ids={source ? [source.id] : []}
    range={source ? undefined : { resourceId: disc, startMs, endMs }}
    save={source ? undefined : save} close={applied => applied && source ? reuse(source) : close()} />
}
