import type { Ref } from 'react'
import { Files } from 'lucide-react'
import { UI_ICON } from './iconDefaults'
import Checkbox from '../../../../../../packages/ui/src/Checkbox'
import type { VideoResourceFilter } from '@shared/videoTypes'
import { VIDEO_RESOURCE_FILTER_ORDER } from '../listView/listQueryParams'
import { VIDEO_RESOURCE_FILTER_LABELS } from './videoResourcePresentation'
import styles from './VideoResourceFilterFieldset.module.css'

interface VideoResourceFilterFieldsetProps {
  expanded?: boolean
  fieldsetRef?: Ref<HTMLFieldSetElement>
  value: VideoResourceFilter[]
  onChange: (value: VideoResourceFilter[]) => void
}

/** Shared resource-kind OR filter used by library and playlist surfaces. */
export default function VideoResourceFilterFieldset({
  expanded,
  fieldsetRef,
  value,
  onChange
}: VideoResourceFilterFieldsetProps): JSX.Element {
  return (
    <fieldset data-expanded={expanded || undefined} className={styles.root} ref={fieldsetRef}>
      <legend className={styles.label}>
        {expanded && <Files {...UI_ICON} />}资源类型
        {expanded && <span className={styles.inlineHint}>满足任一所选类型</span>}
      </legend>
      <div className={styles.grid}>
        {VIDEO_RESOURCE_FILTER_ORDER.map((kind) => {
          const checked = value.includes(kind)
          return (
            <label key={kind} className={styles.option} data-selected={checked}>
              <Checkbox
                checked={checked}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? VIDEO_RESOURCE_FILTER_ORDER.filter(
                          (candidate) => candidate === kind || value.includes(candidate)
                        )
                      : value.filter((candidate) => candidate !== kind)
                  )
                }
              />
              <span>{VIDEO_RESOURCE_FILTER_LABELS[kind]}</span>
            </label>
          )
        })}
      </div>
      {!expanded && <span className={styles.hint}>多选条件满足任一即可</span>}
    </fieldset>
  )
}
