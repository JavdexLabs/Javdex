import { z } from 'zod'

// The canonical studio also appears at the end of normalized date-based IDs.
export const dateStudioNames = new Map([
  ['1PON', '1PON'], ['1PONDO', '1PON'],
  ['10MU', '10MU'], ['10MUSUME', '10MU'],
  ['CARIB', 'CARIB'], ['CARIBBEANCOM', 'CARIB'],
  ['CARIBPR', 'CARIBPR'], ['CARIBBEANPREMIUM', 'CARIBPR'],
  ['PACO', 'PACO'], ['PACOPACOMAMA', 'PACO'],
  ['MURAMURA', 'MURAMURA']
])

export const DEFAULT_UNCENSORED_PREFIXES = [
  ...new Set(dateStudioNames.values()), 'HEYZO', 'TOKYO-HOT', 'SMD', 'SMDV', 'CWP', 'CWPBD'
]

export interface OriginalRecognition {
  enabled: boolean
  prefixes: readonly string[]
}

const studioPrefix = z.string().trim().toUpperCase().min(2, '厂商标识至少需要 2 个字符')
  .max(32, '厂商标识最多 32 个字符')
  .regex(/^(?=.*[A-Z])[A-Z0-9]+(?:-[A-Z0-9]+)*$/, '请填写番号前缀或厂商标识，例如 HEYZO 或 TOKYO-HOT')
  .refine(value => !/-[A-Z]{0,3}\d+[A-Z]?$/.test(value), '请只填写前缀，不要包含番号序号')
  .refine(value => !/^FC2(?:-?PPV)?$/.test(value), 'FC2 不区分原始有码和原始无码，不能加入白名单')
  .transform(value => dateStudioNames.get(value) ?? (value === 'TOKYOHOT' ? 'TOKYO-HOT' : value))

export const uncensoredPrefixesSchema = z.array(studioPrefix).max(128, '原始无码白名单最多 128 个标识')
  .refine(values => new Set(values).size === values.length, '该厂商标识或其别名已在白名单中')

// A marker must be a single token in a filename, never a path or pattern.
export const editionTokenSeparator = /[\s._【】[\]（）()-]+/
const marker = z.string().trim().toUpperCase().min(1, '标记不能为空').max(32, '单个标记最多 32 个字符')
  .refine(value => !editionTokenSeparator.test(value) && !/[,，、/\\:*?"<>|]/.test(value),
    '请使用独立标记，例如 UC，不要包含空格、路径或文件名分隔符')
const markers = z.array(marker).max(64, '每组最多 64 个标记')
  .refine(values => new Set(values).size === values.length, '同一组中不能有重复标记')

export const editionRecognitionSchema = z.object({
  enabled: z.boolean(),
  unmatched: z.enum(['original', 'unmarked']),
  decensoredTags: markers,
  leakedTags: markers
}).strict().superRefine(({ decensoredTags, leakedTags }, ctx) => {
  const duplicate = decensoredTags.find(tag => leakedTags.includes(tag))
  if (duplicate) ctx.addIssue({ code: 'custom', message: '「' + duplicate + '」不能同时用于破解无码和流出' })
})

export type EditionRecognition = z.infer<typeof editionRecognitionSchema>

export const DEFAULT_EDITION_RECOGNITION: EditionRecognition = {
  enabled: true,
  unmatched: 'original',
  decensoredTags: [
    'U', 'UC', 'UMR', 'LTX', 'HACK', 'CRACKED', 'UNCENSORED', '破解', '破解无码', '破解無碼', 'AI去码', 'AI去碼'
  ],
  leakedTags: ['流出', '流出版', '流出无码', '流出無碼', '无码流出', '無碼流出', 'LEAK', 'LEAKED']
}
