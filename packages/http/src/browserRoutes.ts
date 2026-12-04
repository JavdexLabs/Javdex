import { matchBrowserRouteRules, type BrowserRouteRule } from './browserRoutePolicy'
import { jellyfinBrowserRules } from './jellyfin/routes'

export const browserVideoRoute = /^\/api\/videos\/([1-9]\d{0,9})(?:\/(images|media)\/(cover|actress-[1-9]\d{0,9}|[1-9]\d{0,9}))?$/

const webRead = ['/', '/index.html', '/api/session', '/api/collections', '/api/home', '/api/videos', '/assets/{asset}',
  '/api/videos/{id}', '/api/videos/{id}/images/{webImage}', '/api/videos/{id}/media/{webImage}']
const webPost = ['/api/login', '/api/logout', '/api/pair/start', '/api/pair/poll', '/api/pair/cancel', '/api/pair/status']

export const browserRoutesManifest = { format: 1, routes: [
  ...webRead.map((path): BrowserRouteRule => ({ path, methods: ['GET', 'HEAD'], surface: 'web' })),
  ...webPost.map((path): BrowserRouteRule => ({ path, methods: ['POST'], surface: 'web' })),
  ...jellyfinBrowserRules()
] } as const
const match = matchBrowserRouteRules(browserRoutesManifest.routes)

export function isBrowserRequest(method: string, pathname: string): boolean {
  return match(method, pathname) !== undefined
}
