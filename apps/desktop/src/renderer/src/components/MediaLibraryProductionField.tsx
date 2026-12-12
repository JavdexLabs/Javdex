import type { MediaLibraryIdentityDraft } from '../mediaLibrarySettingsState'
import { AppFormField } from './FormPrimitives'
import Button from './Button'
import SelectControl from './SelectControl'
import SettingsSwitchRow from './SettingsSwitchRow'

export default function MediaLibraryProductionField({
  draft,
  disabled,
  remoteMode,
  onChange,
  current
}: {
  draft: MediaLibraryIdentityDraft
  current?: MediaLibraryIdentityDraft['productionType']
  disabled: boolean
  remoteMode?: boolean
  onChange: (
    patch: Pick<
      MediaLibraryIdentityDraft,
      'productionType' | 'reviewPersonal' | 'autoPersonalCover' | 'takeOverCovers'
    >
  ) => void
}) {
  const type = draft.productionType ?? 'studio'
  const personal = type === 'personal'
  const device = draft.personalCoverDevice
  const assignedHere = !device || device.current || draft.takeOverCovers
  return (
    <>
      <AppFormField
        label="影片类型"
        hint={
          personal
            ? '每个文件单独建片。同目录、同名主体的 CD1、CD2 可归为一部。只读取本地资料。'
            : '按番号识别影片，支持同番号归并和联网刮削。'
        }
      >
        <SelectControl
          aria-label="影片类型"
          value={type}
          disabled={disabled}
          onChange={(event) =>
            onChange({
              productionType: event.target.value === 'personal' ? 'personal' : 'studio',
              reviewPersonal: false,
              autoPersonalCover: false
            })
          }
        >
          <option value="studio">厂商制作</option>
          <option value="personal">个人拍摄</option>
        </SelectControl>
      </AppFormField>
      {current &&
        (current !== type ? (
          <p role="status">
            仅空库可以切换。保存后最短时长改为 {personal ? 0 : 30} 分钟，{personal ? '关闭' : '开启'}
            同番号归并，启用本地 NFO，清空默认刮削器，关闭文件名番号和自动清理。保留目录。
          </p>
        ) : (
          <small>仅当库中没有影片、资源、待处理文件或运行任务时可以切换类型。</small>
        ))}
      {personal && (
        <SettingsSwitchRow
          title="新文件先确认"
          description="在「来源与扫描」中选择新建影片或加入已有影片。有文件缺失时自动暂存新文件。"
          checked={!!draft.reviewPersonal}
          disabled={disabled}
          onChange={(reviewPersonal) => onChange({ productionType: type, reviewPersonal })}
        />
      )}
      {personal && (
        <SettingsSwitchRow
          title="自动补齐封面"
          description={
            remoteMode
              ? '新影片缺少封面时，由指定电脑连接后读取影片片段、截图并上传。关闭会清空待补记录。'
              : '新影片没有本地封面时，从默认版本的本地首盘截取。封面会随资料库共享和备份。'
          }
          checked={!!draft.autoPersonalCover}
          disabled={disabled}
          onChange={(autoPersonalCover) => onChange({ productionType: type, autoPersonalCover })}
        />
      )}
      {personal && remoteMode && draft.autoPersonalCover && (
        <div>
          <small>
            执行设备 · {assignedHere ? '本机' : device.name}
            {device && ` · 待补 ${device.pending} 部`}
            {draft.takeOverCovers && ' · 保存后生效'}
          </small>{' '}
          {!assignedHere && (
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={() => onChange({ takeOverCovers: true })}
            >
              改为本机执行
            </Button>
          )}
        </div>
      )}
    </>
  )
}
