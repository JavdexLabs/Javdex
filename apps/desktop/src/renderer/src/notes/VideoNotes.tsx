import { useState } from 'react'
import { FilePlus2 } from 'lucide-react'
import DetailIconButton from '../components/DetailIconButton'
import { DetailSection, DetailSectionActions, DetailSectionCount, DetailSectionHead } from '../components/DetailSection'
import DetailSectionTitle from '../components/DetailSectionTitle'
import EmptyState from '../components/EmptyState'
import { UI_ICON } from '../components/iconDefaults'
import NoteEditorModal from './NoteEditorModal'
import NoteList from './NoteList'
import NotePager, { notePageSize } from './NotePager'
import { useNotePage } from './noteQueries'

interface Props {
  catalogId: string
  videoId: number
  libraryId: number
}

export default function VideoNotes({ catalogId, videoId, libraryId }: Props) {
  const [writing, setWriting] = useState(false)
  const [offset, setOffset] = useState(0)
  const { data, error } = useNotePage(catalogId, {
    videoId, libraryIds: [libraryId], kind: 'film', offset, limit: notePageSize
  })

  return <DetailSection aria-label="笔记">
    <DetailSectionHead>
      <DetailSectionTitle grow>笔记</DetailSectionTitle>
      <DetailSectionActions>
        {data && <DetailSectionCount>{data.total} 条</DetailSectionCount>}
        <DetailIconButton compact icon={<FilePlus2 {...UI_ICON} />} label="写笔记" onClick={() => setWriting(true)} />
      </DetailSectionActions>
    </DetailSectionHead>
    {error && <div role="alert">{error.message}</div>}
    {data?.total === 0 && <EmptyState
      variant="compact"
      icon={<FilePlus2 {...UI_ICON} aria-hidden />}
      title="暂无笔记"
      description="点击右上角的加号，记录对这部影片的想法。"
    />}
    {!!data?.items.length && <NoteList catalogId={catalogId} items={data.items} />}
    {data && <NotePager total={data.total} offset={offset} move={setOffset} />}
    {writing && <NoteEditorModal catalogId={catalogId} videoId={videoId} onCancel={() => setWriting(false)} />}
  </DetailSection>
}
