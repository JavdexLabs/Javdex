import { jellyfinRouteName, matchBrowserRouteRules, type BrowserRouteRule } from '../browserRoutePolicy'
import type { JellyfinSubtitleFormat } from './subtitles'

const id = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i

export type JellyfinImageType = 'primary' | 'backdrop' | 'screenshot'
export type JellyfinRoute =
  | { kind: 'system' | 'systemInfo' | 'ping' | 'publicUsers' | 'login' | 'logout' | 'playstate' | 'virtualFolders' | 'displayPreferences' }
  | { kind: 'user' | 'views' | 'viewGrouping' | 'items' | 'latest' | 'resume' | 'nextUp'; userId?: string }
  | { kind: 'search' | 'counts' | 'facets' | 'legacyFacets' | 'studios' | 'persons' | 'genres' }
  | { kind: 'item'; id: string; userId?: string }
  | { kind: 'playback' | 'ancestors' | 'similar' | 'userData' | 'imageList' | 'file'; id: string }
  | { kind: 'image'; id: string; imageType: JellyfinImageType; index?: number }
  | { kind: 'personImage'; name: string }
  | { kind: 'namedItem'; collection: 'persons' | 'studios'; name: string }
  | { kind: 'stream'; id: string; extension?: string }
  | { kind: 'subtitle'; id: string; sourceId: string; index: number; format: JellyfinSubtitleFormat }

const read = ['GET'] as const
const readHead = ['GET', 'HEAD'] as const
const readPost = ['GET', 'POST'] as const
const post = ['POST'] as const

const routes = [
  ['/System/Ping', readPost, 'ping'], ['/System/Info/Public', read, 'system'], ['/System/Info', read, 'systemInfo'],
  ['/Users/Public', read, 'publicUsers'], ['/Users/Me', read, 'user'], ['/UserViews', read, 'views'],
  ['/UserViews/GroupingOptions', read, 'viewGrouping'], ['/Library/VirtualFolders', read, 'virtualFolders'],
  ['/DisplayPreferences/usersettings', read, 'displayPreferences'], ['/Items', read, 'items'],
  ['/Items/Filters', read, 'legacyFacets'], ['/Items/Filters2', read, 'facets'], ['/Items/Counts', read, 'counts'],
  ['/Search/Hints', read, 'search'], ['/Studios', read, 'studios'], ['/Persons', read, 'persons'], ['/Genres', read, 'genres'],
  ['/Items/Latest', read, 'latest'], ['/Items/Resume', read, 'resume'], ['/UserItems/Resume', read, 'resume'],
  ['/Shows/NextUp', read, 'nextUp'], ['/Users/AuthenticateByName', post, 'login'], ['/Sessions/Logout', post, 'logout'],
  ['/Sessions/Playing', post, 'playstate'], ['/Sessions/Playing/Progress', post, 'playstate'], ['/Sessions/Playing/Stopped', post, 'playstate'],
  ['/Persons/{name}', read, 'namedItem'], ['/Studios/{name}', read, 'namedItem'], ['/UserItems/{guid}/UserData', read, 'userData'],
  ['/Users/{guid}', read, 'user'], ['/Users/{guid}/Views', read, 'views'], ['/Users/{guid}/Items', read, 'items'],
  ['/Users/{guid}/Items/Resume', read, 'resume'], ['/Users/{guid}/Items/{guid}', read, 'item'],
  ['/Items/{guid}', read, 'item'], ['/Items/{guid}/Ancestors', read, 'ancestors'], ['/Items/{guid}/Similar', read, 'similar'],
  ['/Items/{guid}/Images', read, 'imageList'], ['/Items/{guid}/PlaybackInfo', readPost, 'playback'],
  ['/Items/{guid}/File', readHead, 'file'], ['/Videos/{guid}/{stream}', readHead, 'stream'],
  ['/Items/{guid}/Images/Primary', readHead, 'image'], ['/Items/{guid}/Images/Primary/0', readHead, 'image'],
  ['/Items/{guid}/Images/Backdrop', readHead, 'image'], ['/Items/{guid}/Images/Backdrop/{imageIndex}', readHead, 'image'],
  ['/Items/{guid}/Images/Screenshot', readHead, 'image'], ['/Items/{guid}/Images/Screenshot/{imageIndex}', readHead, 'image'],
  ['/Persons/{name}/Images/Primary', readHead, 'personImage'], ['/Persons/{name}/Images/Primary/0', readHead, 'personImage'],
  ...(['srt', 'subrip', 'ass'] as const).flatMap(format => [
    [`/Videos/{guid}/{guid}/Subtitles/{name}/Stream.${format}`, readHead, 'subtitle'] as const,
    [`/Videos/{guid}/{guid}/Subtitles/{name}/0/Stream.${format}`, readHead, 'subtitle'] as const
  ])
] as const satisfies readonly (readonly [string, readonly BrowserRouteRule['methods'][number][], JellyfinRoute['kind']])[]

const jellyfinRules = routes.map(([path, methods, kind]) => ({
  path, methods: [...methods], kind, surface: isImageKind(kind) ? 'jellyfinImage' : 'jellyfin'
} satisfies BrowserRouteRule & { kind: JellyfinRoute['kind'] }))
const match = matchBrowserRouteRules(jellyfinRules)

export function jellyfinBrowserRules(): BrowserRouteRule[] {
  return jellyfinRules.map(({ path, methods, surface }) => ({ path, methods, surface }))
}

export function jellyfinId(value: string): string | null {
  return id.test(value) ? value.replaceAll('-', '').toLowerCase() : null
}

function isImageKind(kind: JellyfinRoute['kind'] | undefined): boolean {
  return kind === 'image' || kind === 'personImage'
}

export function isJellyfinImageRoute(route: JellyfinRoute | null): boolean {
  return isImageKind(route?.kind)
}

export function jellyfinRoute(method: string, pathname: string): JellyfinRoute | null {
  const rule = match(method, pathname)
  if (!rule) return null
  const [, group, key, source, tail, index] = pathname.split('/')
  const kind = rule.kind
  switch (kind) {
    case 'namedItem': return { kind, collection: group.toLowerCase() as 'persons' | 'studios', name: jellyfinRouteName(key)! }
    case 'personImage': return { kind, name: jellyfinRouteName(key)! }
    case 'image': return { kind, id: jellyfinId(key)!, imageType: tail.toLowerCase() as JellyfinImageType,
      index: index === undefined ? undefined : Number(index) }
    case 'stream': return { kind, id: jellyfinId(key)!, extension: pathname.split('.').at(1)?.toLowerCase() }
    case 'subtitle': {
      if (!/^(?:0|[1-9]\d{0,9})$/.test(index) || Number(index) > 2_147_483_647) return null
      return { kind, id: jellyfinId(key)!, sourceId: jellyfinId(source)!, index: Number(index),
        format: pathname.toLowerCase().endsWith('.ass') ? 'ass' : 'srt' }
    }
    case 'item': return group.toLowerCase() === 'users'
      ? { kind, id: jellyfinId(tail)!, userId: jellyfinId(key)! }
      : { kind, id: jellyfinId(key)! }
    case 'ancestors': case 'similar': case 'userData': case 'imageList': case 'file': case 'playback':
      return { kind, id: jellyfinId(key)! }
    case 'user': case 'views': case 'items': case 'resume':
      return { kind, userId: key ? jellyfinId(key) ?? undefined : undefined }
    default: return { kind }
  }
}
