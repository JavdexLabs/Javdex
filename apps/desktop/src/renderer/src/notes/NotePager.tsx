import { useEffect } from 'react'
import Button from '../components/Button'
import styles from './NotesPage.module.css'

export const notePageSize = 50

export default function NotePager({ total, offset, move }: {
  total: number; offset: number; move(offset: number): void
}) {
  useEffect(() => {
    if (offset > 0 && offset >= total) move(Math.max(0, Math.ceil(total / notePageSize) - 1) * notePageSize)
  }, [offset, total, move])
  if (total <= notePageSize) return null
  return <div className={styles.pager}>
    <Button size="sm" disabled={!offset} onClick={() => move(Math.max(0, offset - notePageSize))}>上一页</Button>
    <span>{Math.floor(offset / notePageSize) + 1} / {Math.ceil(total / notePageSize)}</span>
    <Button size="sm" disabled={offset + notePageSize >= total} onClick={() => move(offset + notePageSize)}>下一页</Button>
  </div>
}
