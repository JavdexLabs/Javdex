import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { WebSessions } from '../auth'

export const JELLYFIN_DEVICES_FILE = 'jellyfin-devices.json'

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
