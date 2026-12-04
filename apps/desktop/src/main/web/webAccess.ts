import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { WebAccessInput, WebAccessStatus } from '@shared/webTypes'
import { getDb } from '@library/db/database'
import { hashPassword, WebSessions } from './auth'
import { createWorkerWebCatalog } from './catalogWorkerAdapter'
import { catalogReadService } from '../services/catalogReadService'
import { localAddresses, WebServer } from './server'
import { loadJellyfinSessions } from '@http/jellyfin/credentials'
import { readCatalogIdentity } from '@library/catalog/catalogIdentity'

interface StoredAccess {
  enabled: boolean
  port: number
  username: string
  passwordHash: string
}
const defaults: StoredAccess = {
  enabled: false,
  port: 8096,
  username: 'viewer',
  passwordHash: ''
}
export class WebAccess {
  private config = { ...defaults }
  private server: WebServer | null = null
  private error: string | null = null
  private busy = false
  private sessions: WebSessions | null = null
  private players: WebSessions | null = null
  private playerStore(): WebSessions {
    return (this.players ??= loadJellyfinSessions(app.getPath('userData')))
  }
  private store(): WebSessions {
    return (this.sessions ??= new WebSessions(
      Date.now,
      path.join(app.getPath('userData'), 'web-devices.json')
    ))
  }
  private file(): string {
    return path.join(app.getPath('userData'), 'web-access.json')
  }
  status(): WebAccessStatus {
    return {
      enabled: this.config.enabled,
      running: this.server !== null,
      port: this.config.port,
      username: this.config.username,
      hasPassword: Boolean(this.config.passwordHash),
      urls: this.server
        ? localAddresses().map((host) => `http://${host}:${this.config.port}`)
        : [],
      sessions: this.sessions?.count() ?? 0,
      devices: this.sessions?.list() ?? [],
      players: this.players?.list() ?? [],
      pairingActivity: this.server?.pairing.activity() ?? [],
      pairingUntil: this.server?.pairing.enabledUntil ?? 0,
      error: this.error
    }
  }
  private async listen(): Promise<void> {
    const staticRoot = path.join(app.getAppPath(), 'out/web')
    if (!fs.existsSync(path.join(staticRoot, 'index.html')))
      throw new Error('Web 页面未构建，请先运行 npm run web:build')
    let players: WebSessions | undefined
    try { players = this.playerStore() }
    catch { console.warn('[Jellyfin] 无法读取或修复播放器授权记录，播放器入口暂不可用。') }
    const server = new WebServer({
      ...this.config,
      sessions: this.store(),
      staticRoot,
      catalog: createWorkerWebCatalog(getDb(), catalogReadService),
      jellyfin: players ? {
        database: getDb,
        namespace: () => readCatalogIdentity(getDb())!.catalogId,
        canRead: () => readCatalogIdentity(getDb())?.frozen === false,
        read: (query, signal) => catalogReadService.readJellyfin(query, signal),
        sessions: players
      } : undefined,
      listenHost: '0.0.0.0',
      accessHosts: localAddresses(),
      surface: 'browser',
      onError: (message) => {
        if (this.server === server) {
          this.server = null
          this.error = message
        }
      }
    })
    try {
      await server.start(this.config.port)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
        throw new Error('端口已被占用，请更换端口后保存')
      throw new Error('Web 服务启动失败，请检查网络权限和端口')
    }
    this.server = server
  }
  async initialize(): Promise<void> {
    try {
      if (!fs.existsSync(this.file())) return
      const saved = JSON.parse(
        fs.readFileSync(this.file(), 'utf8')
      ) as StoredAccess
      if (
        typeof saved.enabled !== 'boolean' ||
        !Number.isInteger(saved.port) ||
        saved.port < 1024 ||
        saved.port > 65535 ||
        typeof saved.username !== 'string' ||
        !/^[\w.-]{1,64}$/.test(saved.username) ||
        typeof saved.passwordHash !== 'string' ||
        (saved.passwordHash &&
          !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(saved.passwordHash))
      )
        throw new Error('Web 配置无效，请重新保存')
      if (saved.enabled && !saved.passwordHash)
        throw new Error('启用 Web 访问前请设置密码')
      this.config = saved
      this.store()
      if (this.config.enabled) await this.listen()
      else this.playerStore().clear()
    } catch (error) {
      this.error = (error as Error).message
    }
  }
  async apply(input: WebAccessInput): Promise<WebAccessStatus> {
    if (this.busy) throw new Error('Web 服务正在切换，请稍后重试')
    this.busy = true
    try {
      if (
        !Number.isInteger(input.port) ||
        input.port < 1024 ||
        input.port > 65535 ||
        !/^[\w.-]{1,64}$/.test(input.username)
      )
        throw new Error('请填写有效端口与账号（字母、数字、点、横线或下划线）')
      const passwordHash = input.password
        ? await hashPassword(input.password)
        : this.config.passwordHash
      if (input.enabled && !passwordHash)
        throw new Error('启用前请设置访问密码')
      const config: StoredAccess = {
        enabled: input.enabled,
        port: input.port,
        username: input.username,
        passwordHash
      }
      const wasRunning = this.server !== null
      const temporary = `${this.file()}.tmp`
      try {
        // Stage the new configuration before interrupting the current service.
        fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 })
        await this.stop()
        // Revoke before publishing new credentials. Never restore revoked tokens.
        const credentialsChanged = Boolean(input.password) || config.username !== this.config.username
        if (credentialsChanged) this.store().clear()
        if (!config.enabled || credentialsChanged) this.playerStore().clear()
        fs.renameSync(temporary, this.file())
      } catch (reason) {
        const message = (reason as Error).message
        if (wasRunning && !this.server) {
          try {
            await this.listen()
            this.error = null
          } catch (recovery) {
            this.error = `恢复原服务失败：${(recovery as Error).message}`
            throw new Error(`保存失败：${message}；${this.error}`)
          }
        }
        throw new Error(`保存失败，原配置未更改：${message}`)
      } finally {
        try { fs.rmSync(temporary, { force: true }) } catch { /* Preserve the save error. */ }
      }
      this.config = config
      this.error = null
      if (config.enabled) {
        try {
          await this.listen()
        } catch (error) {
          this.error = (error as Error).message
        }
      }
      return this.status()
    } finally {
      this.busy = false
    }
  }
  removePlayer(id: string): WebAccessStatus {
    if (this.server) this.server.removePlayer(id)
    else this.playerStore().remove(id)
    return this.status()
  }
  revokeForRestore(): void {
    try {
      if (this.server && this.players) this.server.revokePlayersForRestore()
      else this.playerStore().clear()
    } finally {
      this.revoke()
    }
  }
  revoke(): WebAccessStatus {
    if (this.server) this.server.revokeSessions()
    else this.store().clear()
    return this.status()
  }
  openPairing(): WebAccessStatus {
    if (!this.server) throw new Error('请先启动 Web 服务')
    this.server.pairing.open()
    return this.status()
  }
  inspectPair(code: string) {
    if (!this.server) throw new Error('Web 服务未运行')
    return this.server.pairing.inspect(code)
  }
  closePairing(): WebAccessStatus {
    this.server?.pairing.clear()
    return this.status()
  }
  decidePair(code: string, approve: boolean): WebAccessStatus {
    if (!this.server) throw new Error('Web 服务未运行')
    this.server.pairing.decide(code, approve)
    return this.status()
  }
  removeDevice(id: string): WebAccessStatus {
    if (this.server) this.server.removeDevice(id)
    else this.store().remove(id)
    return this.status()
  }
  renameDevice(id: string, name: string): WebAccessStatus {
    this.store().rename(id, name)
    return this.status()
  }
  async resetDevices(): Promise<WebAccessStatus> {
    if (this.busy) throw new Error('Web 服务正在切换，请稍后重试')
    this.busy = true
    try {
      await this.stop()
      this.sessions = WebSessions.reset(
        path.join(app.getPath('userData'), 'web-devices.json')
      )
      this.error = null
      if (this.config.enabled) await this.listen()
      return this.status()
    } finally {
      this.busy = false
    }
  }
  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    await server?.stop()
  }
}
export const webAccess = new WebAccess()
