import { ContactRound, Ruler, ListChecks } from 'lucide-react'
import type { ActressAvatarFilter, ActressGenderFilter, ActressListStatusFilter } from '@shared/actressTypes'
import { ACTRESS_STATUS_FILTER_LABELS } from '@shared/actressTypes'
import { femaleProfileField, type ActressFilters } from '@shared/actressFilters'
import { choices, ranges, rangeOptions, rangeParam, type ChoiceKey, type RangeKey } from '../listView/actressFilters'
import CatalogFilterDialog, { type FilterDialogProps } from './CatalogFilterDialog'
import SelectControl from './SelectControl'
import TextInput from './TextInput'
import { UI_ICON } from './iconDefaults'
import styles from './CatalogFilterDialog.module.css'

export interface ActressFilterState {
  status: ActressListStatusFilter
  avatar: ActressAvatarFilter
}

interface Props extends FilterDialogProps {
  state: ActressFilterState
  gender: ActressGenderFilter
  filters: ActressFilters
  onChange: (patch: Partial<ActressFilterState>) => void
  onFilter: (values: Record<string, string | null>) => void
  showFaceFilter?: boolean
}

function ChoiceRow({ label, options, selected, onSelect, field }: {
  label: string
  field?: ChoiceKey
  options: { value: string; label: string }[]
  selected: readonly string[]
  onSelect: (value: string) => void
}) {
  return (
    <div className={styles.row} role="group" aria-label={label}>
      <span className={styles.caption}>{label}</span>
      <div className={styles.choices} data-field={field}>
        {options.filter(option => option.value).map(({ value, label }) => (
          <button type="button" key={value} className={styles.choice}
            aria-pressed={selected.includes(value)}
            onClick={() => onSelect(value)}>{label}</button>
        ))}
      </div>
    </div>
  )
}

export default function ActressFilterPopover({
  open, state, gender, filters, onFilter, onChange, showFaceFilter = true, ...dialog
}: Props) {
  if (!open) return null
  const male = gender === 'male'
  const bounds = (key: RangeKey) => {
    const [label, unit] = ranges[key]
    const value = filters[key] ?? {}
    const invalid = value.min != null && value.max != null && value.min > value.max
    const input = (side: 'min' | 'max') => (
      <TextInput
        variant="filter"
        aria-label={label + (side === 'min' ? '下限' : '上限')}
        aria-invalid={invalid}
        inputMode="numeric"
        maxLength={key === 'debutYear' ? 4 : key === 'works' || key === 'gallery' ? 7 : 3}
        placeholder="不限"
        value={value[side] ?? ''}
        onChange={event => {
          const digits = event.target.value.replace(/\D/g, '')
          onFilter({ [key]: rangeParam({ ...value, [side]: digits ? Number(digits) : undefined }) })
        }}
      />
    )
    return (
      <div key={key} className={styles.range} role="group" aria-label={label}
        data-active={value.min != null || value.max != null}>
        <SelectControl
          variant="inline"
          buttonClassName={styles.rangePreset}
          displayLabel={key === 'debutYear' ? label : label + ' (' + unit + ')'}
          aria-label={label + '预设范围'}
          menuMinWidth={144}
          value={rangeParam(value) ?? ''}
          onChange={event => onFilter({ [key]: event.target.value || null })}
        >
          <option value="">不限</option>
          {rangeOptions(key).map(option => <option key={option.value} value={option.value ?? ''}>{option.label}</option>)}
        </SelectControl>
        <div className={styles.bounds}>{input('min')}<span>–</span>{input('max')}</div>
        {invalid && <span className={styles.invalid}>下限不能高于上限</span>}
      </div>
    )
  }
  const multi = (key: ChoiceKey) => {
    const { label, options } = choices[key]
    const selected: string[] = filters[key] ?? []
    return <ChoiceRow field={key} label={label} options={options.filter(o => !male || !femaleProfileField(o.value))}
      selected={selected} onSelect={value => {
        const next = selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value]
        onFilter({ [key]: next.join(',') || null })
      }} />
  }
  return (
    <CatalogFilterDialog {...dialog} title="筛选演员" unit="位演员">
      <section className={styles.group} aria-label="基本资料与作品">
        <div className={styles.heading}><h3><ContactRound {...UI_ICON} />基本资料与作品</h3><span>同一项多选时满足其一即可，不同条件需同时满足</span></div>
        <div className={styles.fields}>
          {bounds('age')}{bounds('height')}{bounds('debutYear')}{bounds('works')}{bounds('gallery')}
        </div>
        {multi('nationality')}{multi('blood')}{multi('zodiac')}
      </section>
      {!male && <section className={styles.group} aria-label="身材资料">
        <div className={styles.heading}><h3><Ruler {...UI_ICON} />身材资料</h3></div>
        <div className={styles.fields}>{bounds('bust')}{bounds('waist')}{bounds('hip')}</div>
        {multi('cup')}
      </section>}
      <section className={styles.group} aria-label="资料维护">
        <div className={styles.heading}><h3><ListChecks {...UI_ICON} />资料维护</h3></div>
        <div className={styles.meta}>
          <ChoiceRow label="刮削状态" selected={[state.status]}
            options={Object.entries(ACTRESS_STATUS_FILTER_LABELS).map(([value, label]) => ({ value, label }))}
            onSelect={status => onChange({ status: status as ActressListStatusFilter })} />
          <ChoiceRow label="头像" selected={[state.avatar]}
            options={[
              { value: 'all', label: '全部' }, { value: 'with', label: '有头像' }, { value: 'without', label: '无头像' },
              ...(showFaceFilter ? [{ value: 'without-face', label: '无人脸' }] : [])
            ]}
            onSelect={avatar => onChange({ avatar: avatar as ActressAvatarFilter })} />
        </div>
        {multi('missing')}
      </section>
    </CatalogFilterDialog>
  )
}
