import { useState, type ComponentProps } from 'react'
import Modal from '../components/Modal'
import VideoNoteEditor from './VideoNoteEditor'
import { useNoteRefresh } from './noteQueries'

export default function NoteEditorModal(props: Omit<ComponentProps<typeof VideoNoteEditor>, 'onSaved'>) {
  const [busy, setBusy] = useState(false)
  const refresh = useNoteRefresh()
  const kind = props.resourceId || props.note?.resourceId ? '片段笔记' : '影片笔记'
  return <Modal busy={busy} size="md" layout="form" bodyOverflow="hidden" hideActions title={(props.note ? '编辑' : '写') + kind} onCancel={props.onCancel}>
    <VideoNoteEditor {...props} onBusyChange={setBusy} onSaved={() => { refresh(); props.onCancel() }} />
  </Modal>
}
