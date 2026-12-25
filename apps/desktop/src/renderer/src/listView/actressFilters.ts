import { femaleProfileField, type ActressFilters, type ActressRange } from '@shared/actressFilters'
import { BLOOD_TYPE_OPTIONS, CUP_SIZE_LETTERS, NATIONALITY_OPTIONS, ZODIAC_OPTIONS } from '@shared/actressProfileOptions'
import { ACTRESS_SCRAPE_FIELD_OPTIONS, expandActressScrapeFields } from '@shared/actressScrapeTypes'
import type { ActressGenderFilter } from '@shared/actressTypes'

export const ranges = {
  age: ['年龄', '岁'], height: ['身高', 'cm'], debutYear: ['出道年份', '年'],
  works: ['作品数', '部'], gallery: ['写真数', '张'],
  bust: ['胸围', 'cm'], waist: ['腰围', 'cm'], hip: ['臀围', 'cm']
} as const
export const choices = {
  nationality: { label: '国籍', options: NATIONALITY_OPTIONS },
  blood: { label: '血型', options: BLOOD_TYPE_OPTIONS },
  zodiac: { label: '星座', options: ZODIAC_OPTIONS },
  cup: { label: '罩杯', options: CUP_SIZE_LETTERS.map(value => ({ value, label: value })) },
  missing: { label: '缺失资料', options: ACTRESS_SCRAPE_FIELD_OPTIONS.map(({ id, label }) => ({ value: id, label })) }
}
export type RangeKey = keyof typeof ranges
export type ChoiceKey = keyof typeof choices
const rangeKeys = Object.keys(ranges) as RangeKey[]
const choiceKeys = Object.keys(choices) as ChoiceKey[]

export function rangeParam(value: ActressRange): string | null {
  return value.min == null && value.max == null ? null : `${value.min ?? ''}-${value.max ?? ''}`
}

const rangeStarts: Record<RangeKey, number[]> = {
  age: [25, 30, 35, 40, 50],
  height: [150, 155, 160, 165, 170, 175],
  debutYear: [1990, 2000, 2010, 2015, 2020, 2025],
  works: [1, 5, 10, 20, 50, 100],
  gallery: [1, 10, 50, 100, 200],
  bust: [80, 85, 90, 95, 100],
  waist: [55, 60, 65, 70],
  hip: [80, 85, 90, 95, 100]
}

export function rangeOptions(key: RangeKey) {
  const starts = rangeStarts[key]
  const unit = ranges[key][1]
  return [undefined, ...starts].map((min, index) => {
    const max = index < starts.length ? starts[index] - 1 : undefined
    const label = min == null ? (max === 0 ? '0' + unit : max + unit + '及以下')
      : max == null ? min + unit + '及以上' : min + '–' + max + unit
    return { value: rangeParam({ min, max }), label }
  })
}

export function readActressFilters(params: URLSearchParams, gender: ActressGenderFilter): ActressFilters {
  const result: ActressFilters = {}
  for (const key of rangeKeys) {
    if (gender === 'male' && ['bust', 'waist', 'hip'].includes(key)) continue
    const match = /^(\d{0,7})-(\d{0,7})$/.exec(params.get(key) ?? '')
    if (match && (match[1] || match[2])) {
      result[key] = { min: match[1] ? Number(match[1]) : undefined, max: match[2] ? Number(match[2]) : undefined }
    }
  }
  for (const key of choiceKeys) {
    if (gender === 'male' && key === 'cup') continue
    const selected = new Set(params.get(key)?.split(','))
    const values = choices[key].options.map(o => o.value).filter(value => value && selected.has(value))
      .filter(value => gender !== 'male' || !femaleProfileField(value))
    if (values.length) {
      if (key === 'missing') result.missing = expandActressScrapeFields(values)
      else result[key] = values
    }
  }
  return result
}

export const clearProfileFilters = Object.fromEntries([...rangeKeys, ...choiceKeys].map(key => [key, null]))

export function maleProfilePatch(filters: ActressFilters) {
  return { bust: null, waist: null, hip: null, cup: null,
    missing: filters.missing?.filter(field => !femaleProfileField(field)).join(',') || null }
}

export function profileChips(filters: ActressFilters, patch: (values: Record<string, string | null>) => void) {
  const chips = []
  for (const key of rangeKeys) {
    const range = filters[key]
    if (!range) continue
    const [label, unit] = ranges[key]
    const { min, max } = range
    const text = min == null ? `≤ ${max}` : max == null ? `≥ ${min}` : min === max ? min : `${min}–${max}`
    chips.push({ key, label: `${label} ${text}${unit}`, onRemove: () => patch({ [key]: null }) })
  }
  for (const key of choiceKeys) {
    const values = filters[key] ?? []
    for (const value of values) {
      const { label, options } = choices[key]
      const title = options.find(o => o.value === value)?.label
      chips.push({ key: key + value, label: `${key === 'missing' ? '缺少' : label} ${title}`,
        onRemove: () => patch({ [key]: values.filter(v => v !== value).join(',') || null }) })
    }
  }
  return chips
}
