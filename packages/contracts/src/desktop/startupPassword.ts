import type { DesktopPalette } from './appearance'

export const STARTUP_PASSWORD_MIN_LENGTH = 8
export const STARTUP_PASSWORD_MAX_LENGTH = 256

export type StartupPasswordSettingsCommand =
  | { action: 'status' }
  | { action: 'enable'; password: string; confirmation: string }
  | { action: 'change'; currentPassword: string; password: string; confirmation: string }
  | { action: 'disable'; currentPassword: string }

export interface StartupPasswordSettingsStatus {
  enabled: boolean
}

export const STARTUP_UNLOCK_IPC = {
  status: 'startup-unlock:status',
  unlock: 'startup-unlock:unlock',
  quit: 'startup-unlock:quit'
} as const

export interface StartupUnlockStatus {
  available: boolean
  retryAt: number
}

export interface StartupUnlockAttempt {
  outcome: 'accepted' | 'incorrect' | 'wait'
  retryAt: number
}

export interface StartupUnlockApi {
  status(): Promise<StartupUnlockStatus & { palette: DesktopPalette }>
  unlock(password: string): Promise<StartupUnlockAttempt>
  quit(): Promise<void>
}
