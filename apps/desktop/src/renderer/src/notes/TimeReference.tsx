import Button from '../components/Button'
import { useState } from 'react'
import type { NotePlaybackCommand } from '@shared/desktop/playback'
import Modal from '../components/Modal'
import { useToast } from '../components/Toast'
import { ChevronDown, Pencil } from 'lucide-react'
import IconButton from '../components/IconButton'
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { sourceLabel, timeLabel, type TimeReference } from '@shared/noteTimeReference'
import { api } from '../api'
import { usePlayNotes } from './NotePlayback'
import styles from './TimeReference.module.css'

export function useNoteSource(catalogId: string, videoId: number, resourceId?: number, key?: string) {
  return useQuery({
    queryKey: ['videoNotes', catalogId, 'source', videoId, resourceId, key],
    queryFn: () => api.notes.source({ videoId, resourceId: resourceId!, key }),
    enabled: !!resourceId, gcTime: 0, retry: false
  })
}

export function useReferencePlayback(catalogId: string, onPlay?: () => void) {
  const play = usePlayNotes()
  const toast = useToast()
  const [pending, setPending] = useState<NotePlaybackCommand>()
  async function open(command: NotePlaybackCommand) {
    if (await play(command)) onPlay?.()
  }
  async function review(reference: TimeReference, mode: 'once' | 'loop' | 'jump' = 'once') {
    try {
      const current = await api.playback.snapshot()
      const command = { catalogId, reference, mode, notes: [] }
      if (current?.clip?.mode === 'queue') setPending(command)
      else await open(command)
    } catch (cause) { toast.show((cause as Error).message, 'error') }
  }
  const confirm = pending && <Modal title="回看将退出当前连播" confirmText="退出连播并回看"
    onCancel={() => setPending(undefined)} onConfirm={async () => {
      setPending(undefined)
      await open({ ...pending, exitQueue: true })
    }}>
    编辑中的内容会保留在本机草稿。回看后可重新打开清单，从上次片段的起点继续。
  </Modal>
  return { review, confirm }
}

export interface ReferenceEdit {
  value: TimeReference
  label: string
  sourceLibrary?: number
  from: number
  to: number
}

export function TimeLink({ catalogId, value, children, edit }: {
  catalogId: string; value: TimeReference; children: ReactNode; edit?(sourceLibrary?: number): void
}) {
  const [options, show] = useState(false)
  const { review, confirm } = useReferencePlayback(catalogId)
  const { data, error } = useNoteSource(catalogId, value.videoId, value.resourceId, value.key)
  const missing = data === null || !!error
  const title = data ? sourceLabel(data) + ' · ' + timeLabel(value)
    : missing ? '无法确认原始资源' : '正在确认原始资源…'
  function start(mode: 'once' | 'loop' | 'jump') {
    show(false)
    void review(value, mode)
  }
  return <><button type="button" className={styles.link} title={title} disabled={!data}
    aria-label={'回看 ' + timeLabel(value)}
    onContextMenu={event => { event.preventDefault(); show(true) }}
    onClick={() => start('once')}>
    {children}{missing && '（不可定位）'}
  </button>
    {data && <button type="button" className={styles.options} aria-label="时间引用选项" aria-haspopup="dialog"
      onClick={() => show(true)}><ChevronDown size={12} /></button>}
    {options && <Modal title="时间引用" size="sm" showClose onCancel={() => show(false)}
      actions={<>
        <Button size="sm" onClick={() => start('jump')}>从这里正常播放</Button>
        {value.endMs != null && <Button size="sm" onClick={() => start('loop')}>循环回看此段</Button>}
        <Button size="sm" variant="primary" onClick={() => start('once')}>临时回看</Button>
      </>}>{title}</Modal>}
    {confirm}
    {edit && <IconButton size="sm" label="修改时间引用" icon={<Pencil size={12} />}
      onClick={() => edit(data?.libraryId)} />}
  </>
}
