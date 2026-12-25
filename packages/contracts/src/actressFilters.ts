import { z } from 'zod'
import { BLOOD_TYPE_OPTIONS, CUP_SIZE_LETTERS, NATIONALITY_OPTIONS, ZODIAC_OPTIONS } from './actressProfileOptions'
import { ALL_ACTRESS_SCRAPE_FIELDS, type ActressScrapeField } from './actressScrapeTypes'

const bound = z.number().int().nonnegative().max(9999999).optional()
const range = z.object({ min: bound, max: bound }).strict()
const choices = (values: string[]) => z.array(z.enum(values.filter(Boolean) as [string, ...string[]])).max(values.length)
const multi = (options: { value: string }[]) => choices(options.map(option => option.value))

export const actressFiltersSchema = z.object({
  age: range.optional(),
  height: range.optional(),
  bust: range.optional(),
  waist: range.optional(),
  hip: range.optional(),
  debutYear: range.optional(),
  works: range.optional(),
  gallery: range.optional(),
  nationality: multi(NATIONALITY_OPTIONS).optional(),
  blood: multi(BLOOD_TYPE_OPTIONS).optional(),
  zodiac: multi(ZODIAC_OPTIONS).optional(),
  cup: choices(CUP_SIZE_LETTERS).optional(),
  missing: z.array(z.enum(ALL_ACTRESS_SCRAPE_FIELDS as [ActressScrapeField, ...ActressScrapeField[]]))
    .max(ALL_ACTRESS_SCRAPE_FIELDS.length).optional()
}).strict()

export type ActressFilters = z.infer<typeof actressFiltersSchema>
export type ActressRange = z.infer<typeof range>
export const femaleProfileField = (field: string) => field === 'cupSize' || field === 'measurements'
