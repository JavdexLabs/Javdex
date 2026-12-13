import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  STARTUP_PASSWORD_MAX_LENGTH,
  STARTUP_PASSWORD_MIN_LENGTH,
  type StartupPasswordSettingsCommand
} from '@shared/desktop/startupPassword'
import { api } from '../../api'
import Button from '../Button'
import { AppFormField, EditForm, EditFormLabelNote } from '../FormPrimitives'
import Modal from '../Modal'
import TextInput from '../TextInput'
import SettingsFeedback from './SettingsFeedback'
import { SettingsCard, SettingsValueRow } from './SettingsPrimitives'

type Action = Exclude<StartupPasswordSettingsCommand['action'], 'status'>
const actionText: Record<Action, string> = {
  enable: '设置启动密码',
  change: '修改启动密码',
  disable: '关闭启动密码'
}

function PasswordForm({ action, onSave, onCancel }: {
  action: Action
  onSave(enabled: boolean): void
  onCancel(): void
}): JSX.Element {
  const formId = useId()
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitting.current) return
    const form = event.currentTarget
    const data = new FormData(form)
    const currentPassword = String(data.get('currentPassword') ?? '')
    const password = String(data.get('password') ?? '')
    const confirmation = String(data.get('confirmation') ?? '')
    const command: StartupPasswordSettingsCommand = action === 'enable' ? { action, password, confirmation }
      : action === 'change' ? { action, currentPassword, password, confirmation } : { action, currentPassword }
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.settings.startupPassword(command)
      onSave(result.enabled)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动密码设置未保存，请重试。')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <Modal
      title={actionText[action]}
      hint={action === 'disable' ? '关闭后，在这台电脑上启动 Javdex 将无需输入密码。' : undefined}
      layout={action === 'disable' ? 'single-field' : action === 'enable' ? 'short-form' : 'compact-form'}
      busy={busy}
      onCancel={onCancel}
      actions={<>
        <Button onClick={onCancel} disabled={busy}>取消</Button>
        <Button type="submit" form={formId} variant={action === 'disable' ? 'danger' : 'primary'} busy={busy}>
          {action === 'disable' ? actionText.disable : '保存'}
        </Button>
      </>}
    >
      <form id={formId} onSubmit={submit}>
        <EditForm>
          {action !== 'enable' && (
            <AppFormField label="当前密码">
              <TextInput name="currentPassword" type="password" autoComplete="current-password" maxLength={STARTUP_PASSWORD_MAX_LENGTH} required readOnly={busy} />
            </AppFormField>
          )}
          {action !== 'disable' && <>
            <AppFormField label={<>新密码 <EditFormLabelNote>至少 {STARTUP_PASSWORD_MIN_LENGTH} 个字符，可使用中文和空格</EditFormLabelNote></>}>
              <TextInput name="password" type="password" autoComplete="new-password" minLength={STARTUP_PASSWORD_MIN_LENGTH} maxLength={STARTUP_PASSWORD_MAX_LENGTH} required readOnly={busy} />
            </AppFormField>
            <AppFormField label="确认新密码">
              <TextInput name="confirmation" type="password" autoComplete="new-password" maxLength={STARTUP_PASSWORD_MAX_LENGTH} required readOnly={busy} />
            </AppFormField>
          </>}
          {error && <SettingsFeedback error message={error} />}
        </EditForm>
      </form>
    </Modal>
  )
}

export default function StartupPasswordSettings(): JSX.Element | null {
  const control = api.settings?.startupPassword
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [readError, setReadError] = useState(false)
  const [action, setAction] = useState<Action | null>(null)

  useEffect(() => {
    if (!control) return
    let active = true
    void control({ action: 'status' }).then(
      result => { if (active) setEnabled(result.enabled) },
      () => { if (active) setReadError(true) }
    )
    return () => { active = false }
  }, [control])

  if (!control) return null
  return (
    <SettingsCard title="启动密码" hint="在此电脑上保护桌面资料库。启动或关闭窗口后重新打开时需要解锁。">
      <SettingsValueRow
        label="应用锁"
        value={enabled === null ? readError ? '无法读取设置' : '读取中' : enabled ? '已启用' : '未启用'}
        actions={enabled === null ? undefined : enabled ? <>
          <Button size="sm" onClick={() => setAction('change')}>修改密码</Button>
          <Button size="sm" onClick={() => setAction('disable')}>关闭密码</Button>
        </> : <Button size="sm" onClick={() => setAction('enable')}>设置密码</Button>}
      />
      {action && (
        <PasswordForm
          action={action}
          onCancel={() => setAction(null)}
          onSave={next => { setEnabled(next); setAction(null) }}
        />
      )}
    </SettingsCard>
  )
}
