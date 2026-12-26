import { useId } from 'react'
import { Camera, Check, Clapperboard, Monitor } from 'lucide-react'
import type { MediaLibraryIdentityDraft } from '../mediaLibrarySettingsState'
import { AppFormChoiceGroup } from './FormPrimitives'
import Button from './Button'
import { UI_ICON, UI_ICON_MD } from './iconDefaults'
import SettingsSwitchRow from './SettingsSwitchRow'
import SettingsToggleList from './SettingsToggleList'
import styles from './MediaLibraryProductionField.module.css'

const types = [
  { key: 'studio', name: '厂商制作', icon: Clapperboard, hint: '按番号识别，支持同番号归并和联网刮削。' },
  { key: 'personal', name: '个人拍摄', icon: Camera, hint: '按文件建片，无需番号，只读取本地资料。' }
] as const

interface ProductionFieldProps {
  draft: MediaLibraryIdentityDraft
  current?: MediaLibraryIdentityDraft['productionType']
  disabled: boolean
  remoteMode?: boolean
  onChange: (
    patch: Partial<Pick<MediaLibraryIdentityDraft, 'productionType' | 'autoPersonalCover' | 'takeOverCovers'>>
  ) => void
}

export default function MediaLibraryProductionField({
  draft, disabled, remoteMode, onChange, current, showOptions = true
}: ProductionFieldProps & { showOptions?: boolean }) {
  const name = useId()
  const type = draft.productionType
  const personal = type === 'personal'
  return (
    <div className={styles.field}>
      <AppFormChoiceGroup label="影片类型" disabled={disabled}>
        <div className={styles.options}>
          {types.map(({ key, name: label, icon: Icon, hint }) => (
            <label className={styles.choice} key={key}>
              <input
                className={styles.radio}
                type="radio"
                name={name}
                aria-label={label}
                aria-describedby={name + key}
                value={key}
                checked={type === key}
                onChange={() => onChange({ productionType: key })}
              />
              <Icon {...UI_ICON} />
              <span className={styles.label}>{label}</span>
              {type === key && <Check {...UI_ICON_MD} />}
              <span id={name + key} className={styles.description}>{hint}</span>
            </label>
          ))}
        </div>
      </AppFormChoiceGroup>
      {current && (current !== type ? (
        <p className={styles.warning} role="status">
          仅空库可切换。保存后保留来源目录，最短时长改为 {personal ? 0 : 30} 分钟，
          {personal ? '关闭' : '开启'}同番号归并，启用本地 NFO，清空默认刮削器，关闭文件名番号，{personal ? '关闭自动分盘识别，开启缺失资源自动清理' : '关闭无资源成员自动清理'}。
        </p>
      ) : (
        <p className={styles.note}>仅当库中没有影片、资源、待处理文件或运行任务时，才能切换类型。</p>
      ))}
      {personal && showOptions && (
        <PersonalLibraryOptions draft={draft} disabled={disabled} remoteMode={remoteMode} onChange={onChange} />
      )}
    </div>
  )
}

export function PersonalDiscSwitch({ enabled, disabled, onChange }: {
  enabled: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <SettingsSwitchRow
      title="自动分盘识别"
      description={
        <>同目录下的 <span className={styles.discName}>旅行-CD1</span> 和 <span className={styles.discName}>旅行-CD2</span>
          {enabled ? ' 将归为一部影片的两盘。' : ' 将分别导入为两部影片。'}Part 盘号同样处理。仅影响新文件。</>
      }
      checked={enabled}
      disabled={disabled}
      onChange={onChange}
    />
  )
}

export function PersonalCleanupSwitch({ enabled, disabled, onChange }: {
  enabled?: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <SettingsSwitchRow
      title="自动移除缺失资源"
      description="扫描在线目录时移除缺失资源。无剩余资源时删除影片、资料及清单引用。关闭后保留影片并标记「文件缺失」。"
      checked={enabled ?? true}
      disabled={disabled}
      onChange={onChange}
    />
  )
}

export function PersonalLibraryOptions({ draft, disabled, remoteMode, onChange }: ProductionFieldProps) {
  const device = draft.personalCoverDevice
  const assignedHere = !device || device.current || draft.takeOverCovers
  return (
    <SettingsToggleList className={styles.toggles}>
      <SettingsSwitchRow
        title="自动补齐封面"
        description={remoteMode
          ? '新影片缺图时，由指定电脑读取默认版首盘并上传封面。STRM 和视频直链由该电脑直接访问。关闭后清空待补记录。'
          : '新影片缺图时，从默认版本的首盘截取封面。会直接访问 STRM 和视频直链。封面随资料库共享和备份。'}
        checked={draft.autoPersonalCover}
        disabled={disabled}
        onChange={(autoPersonalCover) => onChange({ productionType: 'personal', autoPersonalCover })}
      />
      {remoteMode && draft.autoPersonalCover && (
        <div className={styles.device}>
          <Monitor {...UI_ICON_MD} />
          <span>执行设备</span>
          <strong className={styles.deviceName}>{assignedHere ? '本机' : device.name}</strong>
          {device && <span>待补 {device.pending} 部</span>}
          {draft.takeOverCovers && <span>保存后生效</span>}
          {!assignedHere && (
            <Button size="sm" disabled={disabled} onClick={() => onChange({ takeOverCovers: true })}>
              改为本机执行
            </Button>
          )}
        </div>
      )}
    </SettingsToggleList>
  )
}
