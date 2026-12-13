import { useState } from 'react'
import type { VideoDirectorChoiceRequired } from '@shared/videoScrapeTypes'
import Modal from './Modal'
import { ClassificationChoiceList, ClassificationChoiceRow } from './ClassificationChoices'

interface Props {
  choice: VideoDirectorChoiceRequired
  busy?: boolean
  confirmText?: string
  onCancel: () => void
  onChoose: (directorId: number) => void
}

export default function DirectorScrapeChoiceModal({
  choice,
  busy = false,
  confirmText = '应用所选导演',
  onCancel,
  onChoose
}: Props): JSX.Element {
  const [selectedId, setSelectedId] = useState<number | null>(null)

  return (
    <Modal
      title="选择导演"
      hint={`刮削名称“${choice.scrapedName}”匹配到多个导演。请选择正确资料后继续。`}
      size="sm"
      confirmText={confirmText}
      confirmDisabled={selectedId == null}
      busy={busy}
      onCancel={onCancel}
      onConfirm={() => {
        if (selectedId != null) onChoose(selectedId)
      }}
    >
      <ClassificationChoiceList
        role="radiogroup"
        aria-label="导演候选"
        onKeyDown={event => {
          if (busy || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
            : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
          if (!step && event.key !== 'Home' && event.key !== 'End') return
          const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
          const index = radios.findIndex(radio => radio === event.target)
          if (index < 0) return
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1
            : (index + step + radios.length) % radios.length
          radios[next].focus()
          setSelectedId(choice.candidates[next].id)
        }}
      >
        {choice.candidates.map((candidate, index) => {
          const selected = candidate.id === selectedId
          const aliases = candidate.aliases.length > 0
            ? `别名：${candidate.aliases.join('、')}`
            : '无别名'
          return (
            <ClassificationChoiceRow
              key={candidate.id}
              role="radio"
              selected={selected}
              name={candidate.mainName}
              description={aliases}
              extraDescription={candidate.description}
              autoFocus={index === 0}
              tabIndex={(selectedId == null ? index === 0 : selected) ? 0 : -1}
              disabled={busy}
              onClick={() => setSelectedId(candidate.id)}
            />
          )
        })}
      </ClassificationChoiceList>
    </Modal>
  )
}
