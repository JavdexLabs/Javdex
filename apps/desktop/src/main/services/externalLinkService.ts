import { shell } from 'electron'
import { normalizeExternalHttpUrl } from '@shared/externalHttpUrl'

export { normalizeExternalHttpUrl }

export async function openExternalLink(rawUrl: string): Promise<boolean> {
  const url = normalizeExternalHttpUrl(rawUrl)
  if (!url) return false
  await shell.openExternal(url)
  return true
}
