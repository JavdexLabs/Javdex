import { useState, type ComponentProps } from 'react'
import Modal from '../components/Modal'
import VideoNoteEditor from './VideoNoteEditor'
import { noteTypeLabel } from './noteFilters'
import { useNoteRefresh } from './noteQueries'

export default function NoteEditorModal(props: Omit<ComponentProps<typeof VideoNoteEditor>, 'onSaved'>) {
  const [busy, setBusy] = useState(false)
  const refresh = useNoteRefresh()
  const kind = props.note ? noteTypeLabel(props.note) : !props.resourceId ? '笔记' : props.range || props.initialRange?.endMs != null ? '片段' : '书签'
  return <Modal busy={busy} size="md" layout="form" bodyOverflow="hidden" hideActions title={(props.note ? '编辑' : '新建') + kind} onCancel={props.onCancel}>
    <VideoNoteEditor {...props} onBusyChange={setBusy} onSaved={() => { refresh(); props.onCancel() }} />
  </Modal>
}
