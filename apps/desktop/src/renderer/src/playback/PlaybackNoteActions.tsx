import { BookmarkPlus, Scissors } from 'lucide-react'
import type { ReactNode } from 'react'
import Button from '../components/Button'
import styles from './PlaybackNotes.module.css'

interface Props {
  enabled: boolean
  bookmark(): void
  start(): void
  saved?: { time: string; comment(): void; undo(): void }
  selection?: { time: string; canEnd: boolean; cancel(): void; end(): void }
}

function NoteAction({ icon, label, hint, shortcut, disabled, onClick }: {
  icon: ReactNode; label: string; hint: string; shortcut?: string
  disabled?: boolean; onClick(): void
}) {
  return <Button className={styles.action} aria-label={label} aria-description={hint} aria-keyshortcuts={shortcut}
    disabled={disabled} onClick={onClick}>
    <span className={styles.actionCopy}>
      <span>{icon}{label}{shortcut && <kbd className={styles.shortcut}>{shortcut}</kbd>}</span>
      <small>{hint}</small>
    </span>
  </Button>
}

export default function PlaybackNoteActions({ enabled, bookmark, start, saved, selection }: Props) {
  return <>
    {selection ? <div className={styles.selecting}>
      <div className={styles.feedback}>
        <strong role="status">已设起点 {selection.time}</strong>
        <Button size="sm" variant="ghost" aria-keyshortcuts="Escape" onClick={selection.cancel}>取消选段</Button>
      </div>
      <span>拖动标签调整起点，播放或拖动进度条到想结束的位置。</span>
      <div className={styles.selectionActions}>
        <Button size="sm" aria-keyshortcuts="I" disabled={!enabled} onClick={start}>重设起点</Button>
        <Button size="sm" variant="primary" aria-label="设为终点" aria-keyshortcuts="O"
          disabled={!enabled || !selection.canEnd} onClick={selection.end}>设为终点 <kbd className={styles.shortcut}>O</kbd></Button>
      </div>
    </div> :
      <div className={styles.actions}>
        <NoteAction label="记下此刻" shortcut="N" icon={<BookmarkPlus size={15} aria-hidden />}
          hint="保存书签，随时跳回" disabled={!enabled} onClick={bookmark} />
        <NoteAction label="选取片段" shortcut="I" icon={<Scissors size={15} aria-hidden />}
          hint="从这里开始，稍后选终点" disabled={!enabled} onClick={start} />
      </div>
    }
    {saved && <div className={styles.feedback}>
      <span role="status">已存书签 {saved.time}</span>
      <Button size="sm" disabled={!enabled} onClick={saved.comment}>添加备注</Button>
      <Button size="sm" variant="ghost" onClick={saved.undo}>撤销</Button>
    </div>}
  </>
}
