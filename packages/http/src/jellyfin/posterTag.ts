import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const tagWindow = 30 * 60 * 1000

export function posterRevision(cover: string): string {
  return createHash('sha256').update(cover).digest('hex').slice(0, 16)
}

/** A player's image tag grants access only to that item's current poster. */
export class JellyfinPosterTags {
  private readonly key = randomBytes(32)

  issue(itemId: string, cover: string, sessionId: string): string {
    const window = Math.floor(Date.now() / tagWindow) + 2
    const payload = sessionId + window.toString(16).padStart(8, '0') + posterRevision(cover)
    return payload + this.sign(itemId, payload).toString('hex')
  }

  verify(itemId: string, tag: string | null) {
    if (!tag || !/^[a-f0-9]{88}$/.test(tag)) return null
    const payload = tag.slice(0, 56)
    const expiresAt = Number.parseInt(payload.slice(32, 40), 16) * tagWindow
    if (expiresAt <= Date.now() ||
        !timingSafeEqual(this.sign(itemId, payload), Buffer.from(tag.slice(56), 'hex'))) return null
    return { sessionId: payload.slice(0, 32), expiresAt, revision: payload.slice(40) }
  }

  private sign(itemId: string, payload: string): Buffer {
    return createHmac('sha256', this.key).update(itemId).update(payload).digest().subarray(0, 16)
  }
}
