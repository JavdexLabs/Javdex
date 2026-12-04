import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { InvalidWebSessionStoreError, WebSessions } from '../auth'

export const JELLYFIN_DEVICES_FILE = 'jellyfin-devices.json'

export function loadJellyfinSessions(directory: string): WebSessions {
  const file = path.join(directory, JELLYFIN_DEVICES_FILE)
  try {
    return new WebSessions(Date.now, file)
  } catch (error) {
    if (!(error instanceof InvalidWebSessionStoreError)) throw error
    const sessions = WebSessions.reset(file)
    console.warn('[Jellyfin] 播放器授权记录已损坏并重置，播放器需要重新登录。')
    return sessions
  }
}

interface CredentialRecord {
  username: string
  verifier: string
  source: 'environment' | 'configuration'
}

/** Keep a salted verifier to compare environment credentials across ordinary restarts. */
export async function reconcileJellyfinCredentials(
  directory: string, sessions: WebSessions, username: string, verifier: string,
  verifyPrevious?: (stored: string) => Promise<boolean>
): Promise<void> {
  const file = path.join(directory, 'jellyfin-credentials.json')
  let previous: Partial<CredentialRecord> | undefined
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (value && typeof value === 'object') previous = value
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const source = verifyPrevious ? 'environment' : 'configuration'
  if (previous?.username === username && previous.source === source && typeof previous.verifier === 'string' &&
      (verifyPrevious ? await verifyPrevious(previous.verifier) : previous.verifier === verifier)) return

  // Revoke first, so an interrupted save never enables stale authorizations.
  sessions.clear()
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify({ username, verifier, source } satisfies CredentialRecord),
      { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}
