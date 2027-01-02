import { useState, type ComponentProps } from 'react'
import Modal from '../components/Modal'
import VideoNoteEditor from './VideoNoteEditor'
import { useNoteRefresh } from './noteQueries'

export default function NoteEditorModal(props: Omit<ComponentProps<typeof VideoNoteEditor>, 'onSaved'>) {
  const [busy, setBusy] = useState(false)
  const refresh = useNoteRefresh()
  const kind = props.resourceId || props.note?.resourceId ? (props.note ? props.note.endMs != null : props.range) ? '片段' : '书签' : '全片感想'
  return <Modal busy={busy} size="md" layout="form" bodyOverflow="hidden" hideActions title={(props.note ? '编辑' : '新建') + kind} onCancel={props.onCancel}>
    <VideoNoteEditor {...props} onBusyChange={setBusy} onSaved={() => { refresh(); props.onCancel() }} />
  </Modal>
}
