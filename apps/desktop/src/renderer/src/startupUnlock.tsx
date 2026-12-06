import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { STARTUP_PASSWORD_MAX_LENGTH, type StartupUnlockApi, type StartupUnlockStatus } from '@shared/desktop/startupPassword'
import Button from './components/Button'
import { AppFormField } from './components/FormPrimitives'
import TextInput from './components/TextInput'
import styles from './startupUnlock.module.css'

declare global {
  interface Window {
    startupUnlock: StartupUnlockApi
  }
}

function StartupUnlock(): JSX.Element {
  const [status, setStatus] = useState<StartupUnlockStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [message, setMessage] = useState('')
  const [now, setNow] = useState(Date.now)
  const input = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const retryAt = status?.retryAt ?? 0
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000))

  useEffect(() => {
    void window.startupUnlock.status().then(({ palette, ...status }) => {
      document.documentElement.dataset.theme = palette
      setStatus(status)
    }, () => {
      setStatus({ available: false, retryAt: 0 })
    })
  }, [])

  useEffect(() => {
    if (!status?.available) return
    input.current?.focus()
  }, [status?.available])

  useEffect(() => {
    if (!retryAt || retryAt <= Date.now()) return
    const timer = window.setInterval(() => {
      const time = Date.now()
      setNow(time)
      if (time >= retryAt) window.clearInterval(timer)
    }, 250)
    return () => window.clearInterval(timer)
  }, [retryAt])

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const field = input.current
    if (!field?.value || !status?.available || seconds > 0 || submitting.current || opening) return
    const password = field.value
    field.value = ''
    submitting.current = true
    setBusy(true)
    setMessage('')
    try {
      const attempt = await window.startupUnlock.unlock(password)
      setNow(Date.now())
      setStatus({ available: true, retryAt: attempt.retryAt })
      if (attempt.outcome === 'accepted') setOpening(true)
      if (attempt.outcome === 'incorrect') setMessage('密码有误。')
    } catch {
      setMessage('验证未完成，请重试。')
    } finally {
      submitting.current = false
      setBusy(false)
      field.focus()
    }
  }

  const feedback = opening ? '正在打开 Javdex…'
    : status?.available === false ? '无法读取启动密码配置。请退出后按使用指南恢复。'
      : seconds > 0 ? `请等待 ${seconds} 秒后重试。` : message

  return (
    <main className={styles.window}>
      <form className={styles.form} onSubmit={submit}>
        <h1 className={styles.title}>解锁 Javdex</h1>
        <AppFormField label="启动密码">
          <TextInput
            ref={input}
            type="password"
            autoComplete="current-password"
            aria-describedby="unlock-feedback"
            maxLength={STARTUP_PASSWORD_MAX_LENGTH}
            disabled={!status?.available || opening}
            readOnly={busy}
            required
          />
        </AppFormField>
        <p className={styles.feedback} id="unlock-feedback" role="status">{feedback}</p>
        <div className={styles.actions}>
          <Button onClick={() => { void window.startupUnlock.quit().catch(() => undefined) }}>退出</Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!status?.available || opening || seconds > 0}>解锁</Button>
        </div>
      </form>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StartupUnlock />)
