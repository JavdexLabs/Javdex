import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  STARTUP_PASSWORD_MAX_LENGTH,
  STARTUP_PASSWORD_MIN_LENGTH,
  type StartupPasswordSettingsCommand,
  type StartupPasswordSettingsStatus,
  type StartupUnlockAttempt,
  type StartupUnlockStatus
} from '@shared/desktop/startupPassword'

export const STARTUP_PASSWORD_FILENAME = 'startup-password.json'
const MAX_FAILURES = 5
const RETRY_DELAY_MS = 30_000
const passwordFileSchema = z.object({
  format: z.literal(1),
  salt: z.string().regex(/^[0-9a-f]{32}$/),
  hash: z.string().regex(/^[0-9a-f]{128}$/),
  failures: z.number().int().min(0).max(MAX_FAILURES),
  retryAt: z.number().int().nonnegative()
}).strict()
type PasswordFile = z.infer<typeof passwordFileSchema>

function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const options = { N: 2 ** 16, r: 8, p: 2, maxmem: 96 * 1024 ** 2 }
    scrypt(password, Buffer.from(salt, 'hex'), 64, options, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

function readPasswordFile(file: string): PasswordFile | 'unavailable' | null {
  try {
    return passwordFileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unavailable'
  }
}

export class StartupPassword {
  private readonly file: string
  private record: PasswordFile | 'unavailable' | null
  private locked: boolean
  private revision = 0
  private busy = false

  constructor(root: string, private readonly now = Date.now) {
    this.file = path.join(root, STARTUP_PASSWORD_FILENAME)
    this.record = readPasswordFile(this.file)
    this.locked = this.record !== null
  }

  get isLocked(): boolean { return this.locked }

  lock(): void {
    this.revision++
    this.locked = this.record !== null
  }

  unlockStatus(): StartupUnlockStatus {
    return { available: this.record !== 'unavailable', retryAt: this.passwordFile()?.retryAt ?? 0 }
  }

  unlock(password: string): Promise<StartupUnlockAttempt> {
    if (!this.locked) throw new Error('Javdex 已解锁')
    return this.exclusive(async revision => {
      const result = await this.verify(password, revision)
      if (result.outcome === 'accepted') this.locked = false
      return result
    })
  }

  async settings(command: StartupPasswordSettingsCommand): Promise<StartupPasswordSettingsStatus> {
    if (this.locked) throw new Error('请先解锁 Javdex')
    if (command.action === 'status') return { enabled: this.record !== null }

    return this.exclusive(async revision => {
      if (command.action === 'enable' && this.record !== null) throw new Error('已设置启动密码')
      if (command.action !== 'disable') {
        if (Array.from(command.password).length < STARTUP_PASSWORD_MIN_LENGTH ||
            command.password.length > STARTUP_PASSWORD_MAX_LENGTH) {
          throw new Error(`密码长度需为 ${STARTUP_PASSWORD_MIN_LENGTH}–${STARTUP_PASSWORD_MAX_LENGTH} 个字符`)
        }
        if (command.password !== command.confirmation) throw new Error('两次输入的新密码不一致')
      }
      if (command.action !== 'enable') {
        const result = await this.verify(command.currentPassword, revision)
        const remaining = result.retryAt - this.now()
        if (remaining > 0) {
          throw new Error(`请等待 ${Math.ceil(remaining / 1000)} 秒后重试`)
        }
        if (result.outcome !== 'accepted') throw new Error('当前密码有误')
      }
      if (command.action === 'disable') {
        this.assertCurrent(revision)
        fs.unlinkSync(this.file)
        this.record = null
        return { enabled: false }
      }
      const salt = randomBytes(16).toString('hex')
      const hash = (await deriveKey(command.password, salt)).toString('hex')
      this.assertCurrent(revision)
      this.save({ format: 1, salt, hash, failures: 0, retryAt: 0 })
      return { enabled: true }
    })
  }

  private passwordFile(): PasswordFile | null {
    return this.record === 'unavailable' ? null : this.record
  }

  private assertCurrent(revision: number): void {
    if (this.revision !== revision) throw new Error('窗口已关闭，请重新操作')
  }

  private async exclusive<T>(operation: (revision: number) => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('正在验证密码，请稍后重试')
    this.busy = true
    try { return await operation(this.revision) }
    finally { this.busy = false }
  }

  private async verify(password: string, revision: number): Promise<StartupUnlockAttempt> {
    const record = this.passwordFile()
    if (!record) throw new Error('无法读取启动密码配置，请参阅隐私设置中的恢复指引')
    if (record.retryAt > this.now()) return { outcome: 'wait', retryAt: record.retryAt }
    if (!password || password.length > STARTUP_PASSWORD_MAX_LENGTH) throw new Error('请输入有效长度的密码')
    const key = await deriveKey(password, record.salt)
    this.assertCurrent(revision)
    if (timingSafeEqual(key, Buffer.from(record.hash, 'hex'))) {
      if (record.failures || record.retryAt) this.save({ ...record, failures: 0, retryAt: 0 })
      return { outcome: 'accepted', retryAt: 0 }
    }
    const failures = Math.min(record.failures + 1, MAX_FAILURES)
    const retryAt = failures === MAX_FAILURES ? this.now() + RETRY_DELAY_MS : 0
    this.save({ ...record, failures, retryAt })
    return { outcome: 'incorrect', retryAt }
  }

  private save(record: PasswordFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true })
      fs.renameSync(temporary, this.file)
      this.record = record
    } finally {
      fs.rmSync(temporary, { force: true })
    }
  }
}
