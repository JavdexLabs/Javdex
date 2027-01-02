import { EditFormField } from '../components/FormPrimitives'
import SelectControl from '../components/SelectControl'
import type { DesktopNoteRemoval } from '@shared/videoIpcContract'

export type NoteDeletionAction = DesktopNoteRemoval['action']

export default function NoteDeletionChoice({ count, value, onChange, disabled }: {
  count?: number; value: NoteDeletionAction; onChange(value: NoteDeletionAction): void; disabled: boolean
}) {
  if (!count) return null
  const hint = value === 'keep' ? '可从片段页的「需要处理」查看、导出或重新关联。'
    : (value === 'export' ? '完整导出并校验 ZIP 后才会删除。' : '') + '笔记将从所有设备永久删除，无法恢复。'
  return <EditFormField label={`将影响 ${count} 条笔记`} hint={hint}>
    <SelectControl aria-label="笔记处理" value={value} disabled={disabled}
      onChange={event => onChange(event.target.value as NoteDeletionAction)}>
      <option value="keep">保留笔记</option>
      <option value="export">导出后删除</option>
      <option value="purge">一并删除笔记</option>
    </SelectControl>
  </EditFormField>
}
