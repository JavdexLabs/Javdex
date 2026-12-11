import { AppFormChoiceGroup } from './FormPrimitives'
import MergePreview from './MergePreview'
import styles from './VideoMergeChoice.module.css'

interface Props {
  currentId: number
  otherId: number
  retainedId: number | null
  busy: boolean
  onSelect: (id: number) => void
}

export default function VideoMergeChoice({ currentId, otherId, retainedId, busy, onSelect }: Props): JSX.Element {
  return (
    <div className={styles.root}>
      <AppFormChoiceGroup label="保留影片" disabled={busy}>
        <div className={styles.options}>
          {[currentId, otherId].map(id => (
            <label key={id}>
              <input
                type="radio"
                name="merge-retained-video"
                value={id}
                checked={retainedId === id}
                onChange={() => onSelect(id)}
              />
              保留{id === currentId ? '当前影片' : '另一部影片'} ID {id}
            </label>
          ))}
        </div>
      </AppFormChoiceGroup>
      {retainedId != null && (
        <MergePreview
          label="影片合并方向"
          source={{ name: `影片 #${retainedId === currentId ? otherId : currentId}` }}
          target={{ name: `影片 #${retainedId}` }}
        />
      )}
    </div>
  )
}
