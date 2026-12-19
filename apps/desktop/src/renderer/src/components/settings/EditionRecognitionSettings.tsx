import { useId, useState } from 'react'
import {
  DEFAULT_EDITION_RECOGNITION, DEFAULT_UNCENSORED_PREFIXES, editionRecognitionSchema,
  uncensoredPrefixesSchema, type EditionRecognition
} from '@shared/editionRecognition'
import type { MediaLibraryConfigValues } from '@shared/mediaLibraryTypes'
import AliasTagEditor from '../AliasTagEditor'
import Button from '../Button'
import SelectControl from '../SelectControl'
import SettingsSwitchRow from '../SettingsSwitchRow'
import { SettingsDisclosure, SettingsRow } from './SettingsPrimitives'
import styles from './EditionRecognitionSettings.module.css'

const markerKeys = ['decensoredTags', 'leakedTags'] as const
type RuleKey = 'uncensoredPrefixes' | typeof markerKeys[number]
type RuleInfo = {
  title: string
  itemLabel: string
  method: string
  description: string
  defaults: string[]
}

const ruleInfo: Record<RuleKey, RuleInfo> = {
  uncensoredPrefixes: {
    title: '无码番号白名单', itemLabel: '厂商标识',
    method: '匹配完整番号前缀', defaults: DEFAULT_UNCENSORED_PREFIXES,
    description: '番号前缀不区分大小写。ABC 可匹配 ABC-123，不能匹配 ABCD-123。日期番号请填写厂商标识，如 1PON。'
  },
  decensoredTags: {
    title: '破解无码标记', itemLabel: '破解无码标记',
    method: '匹配独立标记', defaults: DEFAULT_EDITION_RECOGNITION.decensoredTags,
    description: '文件名或资源显示名中的标记须独立出现，不区分大小写。UC 可匹配 ABC-123-UC.mp4，不能匹配 ABC-123-UCC.mp4。'
  },
  leakedTags: {
    title: '流出标记', itemLabel: '流出标记',
    method: '匹配独立标记', defaults: DEFAULT_EDITION_RECOGNITION.leakedTags,
    description: '文件名或资源显示名中的标记须独立出现，不区分大小写。LEAK 可匹配 ABC-123-LEAK.mp4，不能匹配 ABC-123-LEAKS.mp4。'
  }
}

interface Props {
  config: MediaLibraryConfigValues
  mode?: 'settings' | 'create'
  disabled: boolean
  saving?: boolean
  onChangeOriginal: (enabled: boolean) => void
  onChangeRules: (rules: EditionRecognition) => void
  onChangePrefixes: (prefixes: string[]) => void
}

function RuleEditor({ rule, items, rules, disabled, saving, mode, onChange }: {
  rule: RuleKey
  items: string[]
  rules: EditionRecognition
  disabled: boolean
  saving: boolean
  mode: Props['mode']
  onChange: (items: string[]) => void
}) {
  const info = ruleInfo[rule]
  const id = useId()
  const [reset, setReset] = useState(0)
  const isDefault = items.length === info.defaults.length && items.every((item, i) => item === info.defaults[i])
  const validate = (next: string[]) => {
    const result = rule === 'uncensoredPrefixes'
      ? uncensoredPrefixesSchema.safeParse(next)
      : editionRecognitionSchema.safeParse({ ...rules, [rule]: next })
    return result.success ? undefined : result.error.issues[0].message
  }
  // A default marker can have been explicitly moved to the other list.
  const resetConflict = !isDefault && validate(info.defaults)
  return (
    <SettingsDisclosure revealOnOpen className={styles.disclosure}
      title={<><strong>{info.title}</strong> · {items.length} 项 · {info.method}</>}>
      <p id={id + '-description'}>{info.description}</p>
      <AliasTagEditor
        key={reset}
        id={id}
        itemLabel={info.itemLabel}
        disabled={disabled && !saving}
        saving={saving}
        aliases={items}
        aria-describedby={`${id}-description ${id}-help`}
        validateAddition={validate}
        onChange={next => onChange(rule === 'uncensoredPrefixes'
          ? uncensoredPrefixesSchema.parse(next) : next.map(item => item.toUpperCase()))}
      />
      <div className={styles.editorActions}>
        <span id={id + '-help'}>{disabled && !saving
          ? '当前规则暂不可编辑。'
          : mode === 'create'
            ? '按回车添加，用逗号批量输入。点击 × 移除，建库时保存。'
            : '按回车添加，用逗号批量输入。点击 × 移除，修改后立即保存。'}</span>
        <Button size="sm" variant="ghost" aria-label={`恢复${info.title}的默认规则`}
          disabled={disabled || isDefault || !!resetConflict}
          onClick={() => {
            setReset(n => n + 1)
            onChange([...info.defaults])
          }}>恢复默认规则</Button>
      </div>
      {resetConflict && <p className={styles.warning}>{resetConflict}。请先从另一组移除冲突标记，再恢复默认规则。</p>}
    </SettingsDisclosure>
  )
}

const originalTitle = '自动判断原片是否有码'
const editionTitle = '自动识别文件版本'

export default function EditionRecognitionSettings({
  config, mode = 'settings', disabled, saving = false, onChangeOriginal, onChangeRules, onChangePrefixes
}: Props) {
  const originalEnabled = config.originalRecognitionEnabled ?? true
  const rules = config.editionRecognition ?? DEFAULT_EDITION_RECOGNITION
  const prefixes = config.uncensoredPrefixes ?? DEFAULT_UNCENSORED_PREFIXES
  const editorProps = { rules, disabled, saving, mode }
  const originalDescription = originalEnabled
    ? '番号在白名单内的影片标为无码，其余标为有码。FC2 不标注。'
    : mode === 'create'
      ? '新影片默认不标注是否有码。'
      : '新影片不再自动标注是否有码。已有标注和白名单均保留。'
  const editionDescription = !rules.enabled
    ? mode === 'create'
      ? '不按文件名识别版本。原片无码时固定为原版。'
      : '已保留本库的版本标记和默认设置，重新开启后继续使用。'
    : originalEnabled
      ? '原片有码时，按文件名区分原版、破解无码和流出。原片无码时固定为原版。'
      : '仅识别已标为原始有码的影片。未标注的影片会跳过。'
  return (
    <div className={styles.rules}>
      <section aria-label={originalTitle} className={styles.group}>
        <SettingsSwitchRow
          title={originalTitle}
          description={originalDescription}
          checked={originalEnabled}
          disabled={disabled}
          onChange={onChangeOriginal}
        />
        {originalEnabled && <RuleEditor {...editorProps} rule="uncensoredPrefixes" items={prefixes}
          onChange={onChangePrefixes} />}
      </section>

      <section aria-label={editionTitle} className={styles.group}>
        <SettingsSwitchRow
          title={editionTitle}
          description={editionDescription}
          checked={rules.enabled}
          disabled={disabled}
          onChange={enabled => onChangeRules({ ...rules, enabled })}
        />
        {rules.enabled && <div className={styles.options}>
          <SettingsRow title="未找到版本标记时">
            <SelectControl className={styles.fallback} aria-label="未找到版本标记时"
              value={rules.unmatched} disabled={disabled}
              onChange={e => onChangeRules({ ...rules, unmatched: e.target.value === 'original' ? 'original' : 'unmarked' })}>
              <option value="original">原版</option>
              <option value="unmarked">未标注</option>
            </SelectControl>
          </SettingsRow>
          {markerKeys.map(rule => (
            <RuleEditor key={rule} {...editorProps} rule={rule} items={rules[rule]}
              onChange={items => onChangeRules({ ...rules, [rule]: items })} />
          ))}
        </div>}
      </section>
    </div>
  )
}
