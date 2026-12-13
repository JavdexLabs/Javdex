import { useMemo, useRef, useState } from 'react'
import { Layers, SlidersHorizontal, Undo2 } from 'lucide-react'
import {
  ACTRESS_SCRAPE_FIELD_OPTIONS,
  VIDEO_SCRAPE_FIELD_OPTIONS,
  type CompositeScraperInput,
  type ScraperPluginDescriptor
} from '@shared/scrapeTypes'
import Modal from '../Modal'
import Button from '../Button'
import SelectControl from '../SelectControl'
import TextInput from '../TextInput'
import { UI_ICON_COMPACT, UI_ICON_MD } from '../iconDefaults'
import { useSettingsFormGuard } from '../../settings/SettingsLeaveGuard'
import SettingsActionLabel from './SettingsActionLabel'
import type { CompositeEditState, PluginKind } from './PluginConfigModals'
import styles from './CompositeConfigModal.module.css'

export default function CompositeConfigModal({
  state,
  plugins,
  saving = false,
  onSave,
  onCancel
}: {
  state: CompositeEditState
  plugins: ScraperPluginDescriptor[]
  saving?: boolean
  onSave: (kind: PluginKind, originalName: string | null, input: CompositeScraperInput) => void
  onCancel: () => void
}): JSX.Element {
  const { kind, plugin } = state
  const fields = kind === 'video' ? VIDEO_SCRAPE_FIELD_OPTIONS : ACTRESS_SCRAPE_FIELD_OPTIONS
  const sources = plugins.filter((item) => item.kind === kind && item.source !== 'composite')
  const readySources = sources.filter(
    (item) =>
      item.configured !== false && fields.some((field) => item.supportedFields.includes(field.id))
  )
  const initial = useRef({
    name: plugin?.name ?? '',
    description: plugin?.description ?? '',
    fieldPluginMap: { ...plugin?.fieldPluginMap } as Record<string, string>
  }).current
  const [name, setName] = useState(initial.name)
  const [description, setDescription] = useState(initial.description)
  const [mapping, setMapping] = useState(initial.fieldPluginMap)
  const [baseSource, setBaseSource] = useState(
    () =>
      [...readySources].sort((a, b) => b.supportedFields.length - a.supportedFields.length)[0]
        ?.name ?? ''
  )
  const [undo, setUndo] = useState<Record<string, string> | null>(null)
  const [notice, setNotice] = useState('')
  const selected = readySources.find((source) => source.name === baseSource)
  const changes = fields.filter(
    (field) => selected?.supportedFields.includes(field.id) && mapping[field.id] !== baseSource
  )
  const replacements = changes.filter((field) => mapping[field.id]).length
  const assigned = fields.filter((field) => Boolean(mapping[field.id]))
  const sourceCount = new Set(assigned.map((field) => mapping[field.id])).size
  const invalid = assigned.filter(
    (field) =>
      !readySources.some(
        (source) => source.name === mapping[field.id] && source.supportedFields.includes(field.id)
      )
  )
  const duplicate = plugins.some(
    (item) => item.kind === kind && item.name === name.trim() && item.name !== plugin?.name
  )
  const dirty = useMemo(
    () =>
      name !== initial.name ||
      description !== initial.description ||
      fields.some(
        (field) => (mapping[field.id] ?? '') !== (initial.fieldPluginMap[field.id] ?? '')
      ),
    [name, description, fields, mapping, initial]
  )
  const requestLeave = useSettingsFormGuard({
    label: '组合插件',
    dirty,
    busy: saving,
    discard: () => {}
  })
  const problem = duplicate
    ? '组合名称已被使用，请换一个名称'
    : invalid.length
      ? `有 ${invalid.length} 个字段的来源不可用，请重新选择`
      : null
  const canSave = dirty && Boolean(name.trim()) && assigned.length > 0 && !problem && !saving
  function footerHint(): string {
    if (problem) return problem
    if (saving) return '正在保存…'
    if (!name.trim()) return assigned.length ? '请填写组合名称' : '填写名称，并至少分配一个字段'
    return assigned.length ? '保存后可在刮削时选用此组合' : '至少为一个字段选择来源'
  }
  function applyHint(): string {
    if (!readySources.length) return '请先导入或配置可用的刮削插件'
    if (notice) return notice
    if (!selected) return '请选择可用插件'
    if (!changes.length) return '该插件支持的字段均已分配给它'
    if (replacements) return `将更新 ${changes.length} 个字段，其中 ${replacements} 个已有来源`
    return '仅更新所选插件支持的字段，其余保持不变'
  }
  const applySource = (): void => {
    if (!selected || !changes.length || saving) return
    setUndo({ ...mapping })
    setMapping((current) => ({
      ...current,
      ...Object.fromEntries(changes.map((field) => [field.id, selected.name]))
    }))
    setNotice(`已更新 ${changes.length} 个字段的来源`)
  }
  const save = (): void => {
    if (!canSave) return
    onSave(kind, plugin?.name ?? null, {
      name: name.trim(),
      description: description.trim(),
      fieldPluginMap: Object.fromEntries(assigned.map((field) => [field.id, mapping[field.id]]))
    })
  }
  return (
    <Modal
      title={
        plugin
          ? `编辑组合插件：${plugin.name}`
          : `创建${kind === 'video' ? '影片' : '演员'}组合插件`
      }
      hint="每个字段可选择一个来源，刮削时会跳过未分配的字段。"
      size="lg"
      layout="form"
      className={styles.modal}
      bodyClassName={styles.body}
      busy={saving}
      onCancel={() => requestLeave(onCancel)}
      onConfirm={save}
      actions={
        <>
          <span className={styles.footerHint} role={problem ? 'alert' : undefined}>
            {footerHint()}
          </span>
          <Button disabled={saving} onClick={() => requestLeave(onCancel)}>
            取消
          </Button>
          <Button variant="primary" disabled={!canSave} onClick={save}>
            <SettingsActionLabel reserve="保存更改">
              {saving ? '保存中…' : plugin ? '保存更改' : '创建组合'}
            </SettingsActionLabel>
          </Button>
        </>
      }
    >
      <div className={styles.identity}>
        <label className={styles.field}>
          <span>组合名称</span>
          <TextInput
            density="workspace"
            value={name}
            disabled={saving}
            placeholder={kind === 'video' ? '例如：影片信息与封面' : '例如：演员资料与头像'}
            aria-invalid={duplicate || undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span>
            说明 <small>可选</small>
          </span>
          <TextInput
            density="workspace"
            value={description}
            disabled={saving}
            placeholder="记录这个组合的用途"
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
      </div>
      <section className={styles.section} aria-label="批量分配">
        <div className={styles.sectionHead}>
          <h4>
            <Layers {...UI_ICON_COMPACT} />
            批量分配
            <small>可选</small>
          </h4>
          <div className={styles.applyStatus}>
            <span role="status">{applyHint()}</span>
            {undo && (
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setMapping(undo)
                  setUndo(null)
                  setNotice('已撤销上次批量应用')
                }}
              >
                <Undo2 {...UI_ICON_MD} />
                撤销应用
              </Button>
            )}
          </div>
        </div>
        <div className={styles.applyRow}>
          <SelectControl
            aria-label="批量分配来源"
            value={baseSource}
            disabled={saving || readySources.length === 0}
            onChange={(event) => {
              setBaseSource(event.target.value)
              setNotice('')
            }}
          >
            {!selected ? <option value={baseSource}>请选择可用插件</option> : null}
            {sources.map((source) => (
              <option
                key={source.name}
                value={source.name}
                disabled={!readySources.includes(source)}
              >
                {source.name}
                {source.configured === false
                  ? '（待配置）'
                  : `（支持 ${fields.filter((field) => source.supportedFields.includes(field.id)).length} 个字段）`}
              </option>
            ))}
          </SelectControl>
          <Button size="sm" disabled={!changes.length || saving} onClick={applySource}>
            批量应用
          </Button>
        </div>
      </section>
      <section className={styles.section} aria-label="按字段分配">
        <div className={styles.sectionHead}>
          <h4>
            <SlidersHorizontal {...UI_ICON_COMPACT} />
            按字段分配
          </h4>
          <span className={styles.summary}>
            已分配 <strong>{assigned.length}/{fields.length}</strong>
            {sourceCount > 0 && ` · 使用 ${sourceCount} 个插件`}
          </span>
        </div>
        <div className={styles.mapping}>
          {fields.map((field) => {
            const value = mapping[field.id] ?? ''
            const missing = value && !sources.some((source) => source.name === value)
            const unavailable = invalid.some((item) => item.id === field.id)
            return (
              <label
                key={field.id}
                className={styles.mappingRow}
                data-assigned={Boolean(value) || undefined}
              >
                <span>{field.label}</span>
                <SelectControl
                  aria-label={`${field.label}来源`}
                  aria-invalid={unavailable || undefined}
                  variant="inline"
                  buttonClassName={styles.sourceButton}
                  title={value || undefined}
                  menuMinWidth={200}
                  displayLabel={value ? undefined : '不采集'}
                  value={value}
                  disabled={saving}
                  onChange={(event) => {
                    setMapping((current) => ({ ...current, [field.id]: event.target.value }))
                    setUndo(null)
                    setNotice('')
                  }}
                >
                  <option value="">不采集此字段</option>
                  {missing ? (
                    <option value={value} disabled>
                      {value}（已不可用）
                    </option>
                  ) : null}
                  {sources.map((source) => (
                    <option
                      key={source.name}
                      value={source.name}
                      disabled={
                        source.configured === false || !source.supportedFields.includes(field.id)
                      }
                    >
                      {source.name}
                      {source.configured === false
                        ? '（待配置）'
                        : !source.supportedFields.includes(field.id)
                          ? '（不支持）'
                          : ''}
                    </option>
                  ))}
                </SelectControl>
              </label>
            )
          })}
        </div>
      </section>
    </Modal>
  )
}
