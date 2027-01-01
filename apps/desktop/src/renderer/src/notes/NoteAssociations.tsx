import { useMemo, useState } from 'react'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { visit } from 'unist-util-visit'
import { parseTimeReference, timeLabel, type TimeReference } from '@shared/noteTimeReference'
import { formatNoteTime } from '@shared/videoNoteTime'
import { TimeLink } from './TimeReference'
import type { Attachment } from './screenshotDrafts'
import styles from './VideoNoteEditor.module.css'

function positions(body: string) {
  const values: TimeReference[] = []
  if (body.includes('javdex-note:')) visit(fromMarkdown(body), 'link', node => {
    const value = parseTimeReference(node.url)
    if (value) values.push(value)
  })
  return values
}

export default function NoteAssociations({ body, shots, catalogId }: {
  body: string; shots: Attachment[]; catalogId: string
}) {
  const [open, toggle] = useState(false)
  const links = useMemo(() => open ? positions(body) : [], [open, body])
  if (!shots.length && !body.includes('javdex-note:')) return null
  return <details className={styles.related} onToggle={event => toggle(event.currentTarget.open)}>
    <summary>关联信息</summary>
    {open && <>
      <strong>正文时间引用 · {links.length}</strong>
      {links.map((value, index) => <div key={index}>
        <TimeLink catalogId={catalogId} value={value}>{timeLabel(value)}</TimeLink>
      </div>)}
      <strong>截图附件 · {shots.length}</strong>
      {shots.map(({ id, origin, caption }) => <div key={id}>
        {[origin.videoTitle, origin.versionLabel, origin.partNumber && 'CD' + origin.partNumber,
          formatNoteTime(origin.timeMs), caption].filter(Boolean).join(' · ')}
      </div>)}
    </>}
  </details>
}
