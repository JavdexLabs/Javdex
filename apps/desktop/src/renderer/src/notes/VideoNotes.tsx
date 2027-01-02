import { ExportFilmNotes } from './ExportNotes'
import { unfinishedClips } from './VideoNoteEditor'
import NotePager, { notePageSize } from './NotePager'
import { Plus } from 'lucide-react'
import Button from '../components/Button'
import NoteEditorModal from './NoteEditorModal'
import { useState } from 'react'
import type { VideoResourceDetail } from '@shared/videoTypes'
import { DetailSection, DetailSectionActions, DetailSectionHead } from '../components/DetailSection'
import DetailSectionTitle from '../components/DetailSectionTitle'
import { SegmentedControl, SegmentedOption } from '../components/SegmentedControl'
import { useNotePage } from './noteQueries'
import NoteList from './NoteList'
import styles from './NotesPage.module.css'

interface Props {
  catalogId: string
  videoId: number
  libraryId: number
  resources: VideoResourceDetail[]
}

export default function VideoNotes({ catalogId, videoId, libraryId, resources }: Props) {
  const [exporting, exportNotes] = useState(false)
  const [writing, setWriting] = useState<'range' | true | ReturnType<typeof unfinishedClips>[number] | null>(null)
  const [clips, setClips] = useState(false)
  const [filmOffset, setFilmOffset] = useState(0)
  const [clipOffset, setClipOffset] = useState(0)
  const scope = { videoId, libraryIds: [libraryId], limit: notePageSize }
  const film = useNotePage(catalogId, { ...scope, kind: 'film', offset: filmOffset })
  const markers = useNotePage(catalogId, { ...scope, kind: 'clip', sort: 'position', offset: clipOffset })
  const current = clips ? markers : film
  return <DetailSection>
    <DetailSectionHead>
      <div className={styles.noteTabs}>
        <DetailSectionTitle>笔记</DetailSectionTitle>
        <SegmentedControl aria-label="笔记类型" variant="subtle">
          <SegmentedOption aria-label="全片感想" selected={!clips} onClick={() => setClips(false)}>全片感想 {film.data?.total ?? '…'}</SegmentedOption>
          <SegmentedOption aria-label="书签与片段" selected={clips} onClick={() => setClips(true)}>书签与片段 {markers.data?.total ?? '…'}</SegmentedOption>
        </SegmentedControl>
      </div>
      <DetailSectionActions>
        <Button size="sm" variant="ghost" disabled={!film.data?.total && !markers.data?.total}
          onClick={() => exportNotes(true)}>导出本片笔记</Button>
        {clips && <Button size="sm" disabled={!resources.length} onClick={() => setWriting(true)}>
          <Plus size={14} aria-hidden />添加书签
        </Button>}
        <Button className={styles.write} size="sm" disabled={clips && !resources.length} onClick={() => setWriting(clips ? 'range' : true)}>
          <Plus size={14} aria-hidden />{clips ? '添加片段' : '写全片感想'}
        </Button>
      </DetailSectionActions>
    </DetailSectionHead>
    {clips && !writing && unfinishedClips(catalogId, videoId, resources).map(clip =>
      <Button size="sm" variant="ghost" key={clip.key} onClick={() => setWriting(clip)}>{clip.label}</Button>)}
    {exporting && <ExportFilmNotes catalogId={catalogId} videoId={videoId} resources={resources} close={() => exportNotes(false)} />}
    {writing && <NoteEditorModal catalogId={catalogId} videoId={videoId}
      range={typeof writing === 'object' ? writing.range : writing === 'range'}
      storageKey={typeof writing === 'object' ? writing.key : undefined}
      initialRange={typeof writing === 'object' ? writing.initialRange : undefined}
      resourceId={typeof writing === 'object' ? writing.resourceId : clips ? (resources.find(resource => resource.is_primary) ?? resources[0])?.id : undefined}
      resources={clips ? resources : undefined} onCancel={() => setWriting(null)} />}
    {current.data?.total === 0 && <small className={styles.empty}>{clips ? '还没有书签或片段。添加书签可记住一个位置，选取片段可单独回放。' : '还没有全片感想。写下对整部影片的想法，无需选择播放时间。'}</small>}
    {current.error && <div role="alert">{current.error.message}</div>}
    {current.data && <NoteList catalogId={catalogId} items={current.data.items} />}
    {current.data && <NotePager total={current.data.total} offset={clips ? clipOffset : filmOffset}
      move={clips ? setClipOffset : setFilmOffset} />}
  </DetailSection>
}
