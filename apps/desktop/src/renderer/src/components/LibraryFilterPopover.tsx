import { Film, Tags } from 'lucide-react'
import type { VideoPendingScrapeFilter, VideoQuery, VideoResourceFilter } from '@shared/videoTypes'
import type { ScrapedStatus } from '@shared/commonTypes'
import CatalogFilterDialog, { type FilterDialogProps } from './CatalogFilterDialog'
import layout from './CatalogFilterDialog.module.css'
import { libraryPlaybackFields, playbackFilterLabels } from '../listView/listQueryParams'
import SelectControl from './SelectControl'
import TextInput from './TextInput'
import TagFilter from './TagFilter'
import { FilterField } from './FilterPanelContent'
import { UI_ICON } from './iconDefaults'
import VideoResourceFilterFieldset from './VideoResourceFilterFieldset'
import styles from './CatalogFilterColumns.module.css'

export interface LibraryFilterState {
  censorship?: VideoQuery['censorship'] | 'all'
  edition?: VideoQuery['edition'] | 'all'
  playback?: VideoQuery['playback'] | 'all'
  status: ScrapedStatus | 'all'
  pendingScrape: VideoPendingScrapeFilter
  notes?: 'yes' | 'no' | 'all'
  year: number | 'all'
  codePrefix: string
  sortBy: NonNullable<VideoQuery['sortBy']>
  sortDir: NonNullable<VideoQuery['sortDir']>
  tagIds: number[]
  resourceKinds: VideoResourceFilter[]
}

interface Props extends FilterDialogProps {
  personal?: boolean
  libraryId?: number
  years: number[]
  state: LibraryFilterState
  onChange: (patch: Partial<LibraryFilterState>) => void
}

export default function LibraryFilterPopover({
  personal, libraryId, open, years, state, onChange, ...dialog
}: Props): JSX.Element | null {
  if (!open) return null
  return (
    <CatalogFilterDialog {...dialog} title="筛选影片" unit="部影片">
      <div className={styles.columns}>
        <section className={styles.criteria} aria-label="影片条件">
          <div className={layout.heading}><h3><Film {...UI_ICON} />影片信息</h3></div>
          <div className={styles.fields}>
            {libraryPlaybackFields.map(({ key, label, options }) => {
              if (personal && key !== 'playback') return null
              return (
                <FilterField key={key} label={label}>
                  <SelectControl
                    aria-label={label}
                    variant="filter"
                    value={state[key] ?? 'all'}
                    onChange={(event) => onChange({ [key]: event.target.value })}
                  >
                    <option value="all">全部</option>
                    {options.map(value => (
                      <option key={value} value={value}>{playbackFilterLabels[value]}</option>
                    ))}
                  </SelectControl>
                </FilterField>
              )
            })}
            <FilterField label="笔记">
              <SelectControl aria-label="笔记" variant="filter" value={state.notes ?? 'all'}
                onChange={e => onChange({ notes: e.target.value as LibraryFilterState['notes'] })}>
                <option value="all">全部</option>
                <option value="yes">有笔记</option>
                <option value="no">无笔记</option>
              </SelectControl>
            </FilterField>
            <FilterField label="年份">
              <SelectControl
                variant="filter"
                value={String(state.year)}
                onChange={(e) => onChange({ year: e.target.value === 'all' ? 'all' : Number(e.target.value) })}
              >
                <option value="all">全部</option>
                {years.map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </SelectControl>
            </FilterField>
            {!personal && <>
              <FilterField label="刮削状态">
                <SelectControl
                  variant="filter"
                  value={String(state.status)}
                  onChange={(e) =>
                    onChange({
                      status:
                        e.target.value === 'all' ? 'all' : (Number(e.target.value) as ScrapedStatus)
                    })
                  }
                >
                  <option value="all">全部</option>
                  <option value="1">已刮削</option>
                  <option value="0">未刮削</option>
                  <option value="2">刮削失败</option>
                </SelectControl>
              </FilterField>

              <FilterField label="待确认刮削">
                <SelectControl
                  variant="filter"
                  value={state.pendingScrape}
                  onChange={(event) =>
                    onChange({ pendingScrape: event.target.value as VideoPendingScrapeFilter })
                  }
                >
                  <option value="all">全部</option>
                  <option value="pending">仅待确认</option>
                  <option value="none">排除待确认</option>
                </SelectControl>
              </FilterField>

              <FilterField label="番号系列" wide>
                <TextInput
                  variant="filter"
                  placeholder="输入系列前缀"
                  value={state.codePrefix}
                  onChange={(e) => onChange({ codePrefix: e.target.value.toUpperCase() })}
                />
              </FilterField>
            </>}
          </div>

          <VideoResourceFilterFieldset expanded
            value={state.resourceKinds}
            onChange={(resourceKinds) => onChange({ resourceKinds })}
          />
        </section>
        <section className={styles.tags} aria-label="影片标签">
          <div className={layout.heading}>
            <h3><Tags {...UI_ICON} />标签{state.tagIds.length > 0 && <span className={styles.tagCount}>已选 {state.tagIds.length}</span>}</h3>
            <span>同时包含所选标签</span>
          </div>
          <TagFilter
            selected={state.tagIds}
            onChange={(tagIds) => onChange({ tagIds })}
            libraryId={libraryId}
            variant="popover"
          />
        </section>
      </div>
    </CatalogFilterDialog>
  )
}
