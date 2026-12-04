import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const tagWindow = 30 * 60 * 1000

export function assetRevision(asset: string): string {
  return createHash('sha256').update(asset).digest('hex').slice(0, 16)
}

/** Each tag grants temporary access to one asset in a live player session. */
export class JellyfinAssetTags {
  private readonly key = randomBytes(32)

  issue(assetId: string, asset: string, sessionId: string): string {
    const window = Math.floor(Date.now() / tagWindow) + 2
    const payload = sessionId + window.toString(16).padStart(8, '0') + assetRevision(asset)
    return payload + this.sign(assetId, payload).toString('hex')
  }

  verify(assetId: string, tag: string | null) {
    if (!tag || !/^[a-f0-9]{88}$/.test(tag)) return null
    const payload = tag.slice(0, 56)
    const expiresAt = Number.parseInt(payload.slice(32, 40), 16) * tagWindow
    if (expiresAt <= Date.now() ||
        !timingSafeEqual(this.sign(assetId, payload), Buffer.from(tag.slice(56), 'hex'))) return null
    return { sessionId: payload.slice(0, 32), expiresAt, revision: payload.slice(40) }
  }

  private sign(assetId: string, payload: string): Buffer {
    return createHmac('sha256', this.key).update(assetId).update(payload).digest().subarray(0, 16)
  }
}
