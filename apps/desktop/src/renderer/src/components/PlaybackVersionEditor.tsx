import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CircleHelp, FileVideo, LoaderCircle, ScanSearch, Split } from 'lucide-react'
import type { PlaybackPlan, PlaybackVersion } from '@shared/playbackVersions'
import Button from './Button'
import DetailIconButton from './DetailIconButton'
import FloatingLayer from './FloatingLayer'
import SelectControl from './SelectControl'
import TextInput from './TextInput'
import { UI_ICON_MD } from './iconDefaults'
import { formatVideoQuality } from './videoResourcePresentation'
import selectStyles from './SelectControl.module.css'
import styles from './PlaybackVersionEditor.module.css'

const hints = {
  原始发行状态: '按影片首次发行时的状态选择，所有版本共用。即使收藏了破解或流出版本，原片有码时仍选「原始有码」。改回「未标注」会清空各版本的内容标记。',
  版本名称: '给这套文件起一个便于区分的名称，例如「完整版」或「剪辑版」。留空时按顺序显示「版本 1」「版本 2」等，不会改动文件名。',
  版本内容: '原始无码时自动选中「原版」并锁定，列表显示「无码」。原始有码时，选「原版」显示「有码」，选「破解无码」或「流出」显示同名标签。未标注时不显示内容标签。',
  画面格式: '普通视频选「平面」。前方半球选「VR 180°」，全景选「VR 360°」。确定是 VR 但不清楚角度时，选「VR（角度未知）」。',
  资源文件: '当前版本包含的文件或链接。整理只更改媒体库里的分组和标记，不会移动、重命名或合并磁盘上的文件。',
  盘号: '按播放顺序填写 1 到 999 之间的整数，例如上集填 1、下集填 2。同一版本内盘号不能重复，缺盘时可保留原来的编号。',
  清晰度: '点击选择常用清晰度，也可以直接输入其他分辨率，例如 1440P。每个分盘可单独设置，不确定时可以留空。',
  探测清晰度: '读取视频原始分辨率并填入清晰度。STRM 和外部链接会由本机直接访问，需指向可播放的视频。可继续修改，点击「保存整理」后生效。',
  所属版本: '选择另一个版本可将此文件移到该版本末尾。选「独立版本」可将此文件单独拆出。保存前可以继续调整盘号。'
}

type FieldName = keyof typeof hints
type FieldProps = { id: string; 'aria-label': FieldName; 'aria-describedby': string }

function Field({ name, children, className = '' }: {
  name: FieldName
  children: (props: FieldProps) => ReactNode
  className?: string
}) {
  const id = useId()
  const description = id + '-hint'
  return (
    <div className={`${styles.field} ${className}`} data-version-field={name}>
      <label className={styles.label} htmlFor={id}>{name}<CircleHelp {...UI_ICON_MD} /></label>
      {children({ id, 'aria-label': name, 'aria-describedby': description })}
      <span id={description} hidden>{hints[name]}</span>
    </div>
  )
}

// Keep one hint for the whole editor, even while tabbing between many discs.
function EditorFields({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLElement | null>(null)
  const timer = useRef<number>()
  const [field, setField] = useState<FieldName>()
  function hide() {
    window.clearTimeout(timer.current)
    anchor.current = null
    setField(undefined)
  }
  function show(editor: HTMLElement, target: Element, delay: number) {
    const next = target.closest<HTMLElement>('[data-version-field]')
    if (!next || next === anchor.current || editor.querySelector('[aria-expanded="true"]')) return
    hide()
    anchor.current = next
    timer.current = window.setTimeout(() => setField(next.dataset.versionField as FieldName), delay)
  }
  useEffect(() => {
    window.addEventListener('scroll', hide, true)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.clearTimeout(timer.current)
    }
  }, [])
  return (
    <div
      className={styles.editor}
      onPointerOver={event => {
        if (event.pointerType !== 'touch' && !event.buttons) show(event.currentTarget, event.target as Element, 350)
      }}
      onPointerOut={event => {
        if (!(event.relatedTarget instanceof Node && anchor.current?.contains(event.relatedTarget))) hide()
      }}
      onFocus={event => { if (event.target.matches(':focus-visible')) show(event.currentTarget, event.target, 0) }}
      onBlur={hide}
      onPointerDown={hide}
      onClick={hide}
      onKeyDown={hide}
    >
      {children}
      {field && (
        <FloatingLayer open anchorRef={anchor} role="tooltip" side="top" align="start"
          className={styles.tooltip} onClose={hide}>
          {hints[field]}
        </FloatingLayer>
      )}
    </div>
  )
}

const qualityPresets = ['480p', '720p', '1080p', '2K', '4K'].map(value => ({ value, label: formatVideoQuality(value) }))

interface QualityProbe {
  pending: boolean
  disabled: boolean
  run: () => void
}

function QualityField({ quality, onChange, probe }: {
  quality: string
  onChange: (value: string) => void
  probe?: QualityProbe
}) {
  const input = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState<{ width: number; active: number } | null>(null)
  const label = formatVideoQuality(quality)
  const selected = qualityPresets.findIndex(preset => preset.label === label)
  const close = () => setMenu(null)
  function choose(value: string) {
    onChange(value)
    close()
  }

  return (
    <Field name="清晰度" className={styles.qualityField}>
      {props => {
        const listId = props.id + '-options'
        return (
          <>
            {probe && (
              <DetailIconButton compact label={probe.pending ? '正在探测清晰度' : '探测清晰度'}
                data-version-field="探测清晰度" title="" disabled={probe.disabled}
                aria-busy={probe.pending} onClick={probe.run}
                icon={probe.pending ? <LoaderCircle {...UI_ICON_MD} /> : <ScanSearch {...UI_ICON_MD} />} />
            )}
            <div className={styles.qualityControl}>
              <TextInput {...props} ref={input} disabled={probe?.pending} maxLength={30} placeholder="选择或输入" value={quality}
                role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={!!menu}
                aria-controls={menu ? listId : undefined}
                aria-activedescendant={menu && menu.active >= 0 ? listId + '-' + menu.active : undefined}
                onChange={event => choose(event.target.value)}
                onBlur={close}
                onClick={event => setMenu(menu ? null : { width: event.currentTarget.offsetWidth, active: selected })}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.shiftKey) return
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    const step = event.key === 'ArrowDown' ? 1 : -1
                    const current = menu?.active ?? selected
                    const count = qualityPresets.length
                    const active = current < 0 ? (step === 1 ? 0 : count - 1) : (current + step + count) % count
                    setMenu({ width: event.currentTarget.offsetWidth, active })
                  } else if (event.key === 'Enter' && menu) {
                    event.preventDefault()
                    if (menu.active >= 0) choose(qualityPresets[menu.active].value)
                    else close()
                  }
                }}
              />
              {menu && (
                <FloatingLayer open anchorRef={input} side="bottom" align="start" offset={5}
                  className={selectStyles.menu} style={{ width: menu.width }} onClose={close}
                  role="listbox" id={listId} ariaLabel="清晰度预选">
                  {qualityPresets.map(({ value, label }, index) => (
                    <button key={value} type="button" id={listId + '-' + index} className={selectStyles.option}
                      role="option" tabIndex={-1} aria-selected={index === selected}
                      data-active={menu.active === index || undefined}
                      onMouseDown={event => event.preventDefault()}
                      onMouseEnter={() => setMenu({ ...menu, active: index })}
                      onClick={() => choose(value)}>
                      {label}
                    </button>
                  ))}
                </FloatingLayer>
              )}
            </div>
          </>
        )
      }}
    </Field>
  )
}

export default function PlaybackVersionEditor({
  personal, busy, original, onOriginalChange, draft, onChange, resourceName, qualityProbe
}: {
  personal: boolean
  busy: boolean
  original: PlaybackPlan['original']
  onOriginalChange: (value: PlaybackPlan['original']) => void
  draft: PlaybackVersion[]
  onChange: (versions: PlaybackVersion[]) => void
  resourceName: (id: number) => string
  qualityProbe: (id: number) => QualityProbe | undefined
}) {
  function move(index: number, partIndex: number, to: number) {
    if (index === to) return
    const next = structuredClone(draft)
    const group = next[index]
    const [part] = group.parts.splice(partIndex, 1)
    if (group.parts.length === 1) group.parts[0].number = null
    if (to === -1) next.push({ ...group, label: '', parts: [{ ...part, number: null }] })
    else {
      const target = next[to]
      target.parts[0].number ??= 1
      part.number = Math.max(...target.parts.map(p => p.number ?? 0)) + 1
      target.parts.push(part)
    }
    onChange(next.filter(version => version.parts.length))
  }

  return (
    <EditorFields>
      {!personal && (
        <Field name="原始发行状态" className={styles.original}>
          {props => (
            <>
              <SelectControl {...props} value={original ?? ''} disabled={busy}
                onChange={event => onOriginalChange((event.target.value as PlaybackPlan['original']) || null)}>
                <option value="">未标注</option>
                <option value="censored">原始有码</option>
                <option value="uncensored">原始无码</option>
              </SelectControl>
              <span className={styles.scope}>当前影片的所有版本共用</span>
            </>
          )}
        </Field>
      )}
      {draft.map((version, index) => {
        const single = version.parts.length === 1
        const first = version.parts[0]
        const name = resourceName(first.id)
        function update(mutator: (copy: PlaybackVersion) => void) {
          const next = structuredClone(draft)
          mutator(next[index])
          onChange(next)
        }
        return (
          <fieldset key={first.id} className={styles.version} disabled={busy} aria-label={`版本 ${index + 1}`}>
            <div className={styles.heading}>
              <strong>版本 {index + 1}</strong>
              {single ? (
                <span className={styles.source}>
                  <FileVideo {...UI_ICON_MD} />
                  <span className={styles.filename} title={name}>{name}</span>
                </span>
              ) : (
                <span className={styles.count}>{version.parts.length} 个分盘</span>
              )}
              {single && first.number != null && (
                <Button size="sm" variant="ghost" className={styles.split}
                  title="如果此文件是完整影片，清除分盘标记。保存整理后生效，保留名称、清晰度和画面格式。"
                  onClick={() => update(v => { v.parts[0].number = null })}>
                  改为单文件
                </Button>
              )}
              {single && draft.length > 1 && (
                <div className={styles.merge}>
                  <SelectControl variant="inline" aria-label="并入其他版本" displayLabel="并入其他版本"
                    title="将此文件作为分盘追加到所选版本，采用目标版本的名称、内容和画面格式。"
                    value="" menuMinWidth={200} onChange={event => move(index, 0, Number(event.target.value))}>
                    {draft.map((target, j) => j !== index && (
                      <option key={j} value={j}>版本 {j + 1} {target.label || resourceName(target.parts[0].id)}</option>
                    ))}
                  </SelectControl>
                </div>
              )}
              {!single && (
                <Button size="sm" variant="ghost" className={styles.split}
                  title="把每个分盘拆成一个独立版本，清空版本名称和盘号，保留清晰度和画面格式。"
                  onClick={() => onChange(draft.flatMap(v => v !== version ? [v] :
                    v.parts.map(p => ({ ...v, label: '', parts: [{ ...p, number: null }] }))))}>
                  <Split {...UI_ICON_MD} />拆为独立版本
                </Button>
              )}
            </div>
            <div className={styles.attributes}>
              <Field name="版本名称" className={styles.versionName}>
                {props => <TextInput {...props} maxLength={120} value={version.label}
                  placeholder={personal ? '例如 旅行剪辑版' : '例如 导演剪辑版'}
                  onChange={event => update(v => { v.label = event.target.value })} />}
              </Field>
              {!personal && (
                <Field name="版本内容">
                  {props => (
                    <SelectControl {...props} value={version.edition ?? ''} disabled={original !== 'censored'}
                      displayLabel={!original && !version.edition ? '先选发行状态' : undefined}
                      onChange={event => update(v => { v.edition = (event.target.value as typeof v.edition) || null })}>
                      <option value="">未标注</option>
                      <option value="original">原版</option>
                      {original !== 'uncensored' && <option value="decensored">破解无码</option>}
                      {original !== 'uncensored' && <option value="leaked">流出</option>}
                    </SelectControl>
                  )}
                </Field>
              )}
              <Field name="画面格式">
                {props => (
                  <SelectControl {...props} value={version.projection ?? ''} menuMinWidth={160}
                    onChange={event => update(v => { v.projection = (event.target.value as typeof v.projection) || null })}>
                    <option value="">未标注</option>
                    <option value="flat">平面</option>
                    <option value="vr">VR（角度未知）</option>
                    <option value="vr180">VR 180°</option>
                    <option value="vr360">VR 360°</option>
                  </SelectControl>
                )}
              </Field>
              {single && <QualityField probe={qualityProbe(first.id)} quality={first.quality} onChange={value => update(v => { v.parts[0].quality = value })} />}
            </div>
            {!single && (
              <div className={styles.parts}>
                {version.parts.map((part, i) => (
                  <div className={styles.part} key={part.id}>
                    <div className={styles.field}>
                      <span className={styles.label} data-version-field="资源文件">资源文件<CircleHelp {...UI_ICON_MD} /></span>
                      <span className={styles.file}>
                        <FileVideo {...UI_ICON_MD} />
                        <span className={styles.filename} title={resourceName(part.id)}>{resourceName(part.id)}</span>
                      </span>
                    </div>
                    <Field name="盘号">
                      {props => <TextInput {...props} type="number" min={1} max={999} value={part.number ?? ''}
                        onChange={event => update(v => { v.parts[i].number = event.target.value ? Number(event.target.value) : null })} />}
                    </Field>
                    <QualityField probe={qualityProbe(part.id)} quality={part.quality} onChange={value => update(v => { v.parts[i].quality = value })} />
                    <Field name="所属版本">
                      {props => (
                        <SelectControl {...props} value={index} onChange={event => move(index, i, Number(event.target.value))}>
                          {draft.map((v, j) => <option key={j} value={j}>版本 {j + 1} {v.label}</option>)}
                          <option value={-1}>独立版本</option>
                        </SelectControl>
                      )}
                    </Field>
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        )
      })}
    </EditorFields>
  )
}
