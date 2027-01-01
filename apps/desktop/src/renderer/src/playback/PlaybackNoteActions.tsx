import { BookmarkPlus, PenLine, Scissors } from 'lucide-react'
import type { ReactNode } from 'react'
import Button from '../components/Button'
import styles from './PlaybackNotes.module.css'

interface Props {
  enabled: boolean
  bookmark(): void
  writeFilm(): void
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

export default function PlaybackNoteActions({ enabled, bookmark, writeFilm, start, saved, selection }: Props) {
  return <>
    {selection ? <div className={styles.selecting}>
      <div className={styles.feedback}>
        <strong role="status">已设起点 {selection.time}</strong>
        <Button size="sm" variant="ghost" aria-keyshortcuts="Escape" onClick={selection.cancel}>取消选段</Button>
      </div>
      <span>继续播放或拖动进度条，到想结束的位置再设终点。</span>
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
        <Button className={styles.writeFilm} size="sm" variant="ghost" aria-label="写全片感想" disabled={!enabled} onClick={writeFilm}>
          <PenLine size={14} aria-hidden />写全片感想<small>可附截图，不绑定时间</small>
        </Button>
      </div>
    }
    {saved && <div className={styles.feedback}>
      <span role="status">已存书签 {saved.time}</span>
      <Button size="sm" disabled={!enabled} onClick={saved.comment}>添加备注</Button>
      <Button size="sm" variant="ghost" onClick={saved.undo}>撤销</Button>
    </div>}
  </>
}
