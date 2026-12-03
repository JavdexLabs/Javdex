const id = '(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})'
const userRoute = new RegExp(`^/Users/(${id})(?:/(Views|Items(?:/Resume|/(${id}))?))?$`, 'i')
const itemRoute = new RegExp(`^/Items/(${id})(?:/(PlaybackInfo|Images/Primary(?:/0)?))?$`, 'i')
const streamRoute = new RegExp(`^/Videos/(${id})/stream(?:\\.([a-z0-9]{2,8}))?$`, 'i')

export type JellyfinRoute =
  | { kind: 'system' | 'login' | 'logout' | 'playstate' }
  | { kind: 'user' | 'views' | 'items' | 'resume'; userId?: string }
  | { kind: 'item'; id: string; userId?: string }
  | { kind: 'image' | 'playback'; id: string }
  | { kind: 'stream'; id: string; extension?: string }

export function jellyfinId(value: string): string | null {
  return new RegExp(`^${id}$`, 'i').test(value) ? value.replaceAll('-', '').toLowerCase() : null
}

export function jellyfinRoute(method: string, pathname: string): JellyfinRoute | null {
  const route = pathname.toLowerCase()
  if (method === 'GET') {
    if (route === '/system/info/public') return { kind: 'system' }
    if (route === '/users/me') return { kind: 'user' }
    if (route === '/userviews') return { kind: 'views' }
    if (route === '/items') return { kind: 'items' }
    if (route === '/items/resume') return { kind: 'resume' }
    const user = userRoute.exec(pathname)
    if (user) {
      const userId = user[1].replaceAll('-', '').toLowerCase()
      if (user[3]) return { kind: 'item', id: user[3].replaceAll('-', '').toLowerCase(), userId }
      const suffix = user[2]?.toLowerCase()
      if (suffix === 'views') return { kind: 'views', userId }
      if (suffix === 'items') return { kind: 'items', userId }
      if (suffix === 'items/resume') return { kind: 'resume', userId }
      return { kind: 'user', userId }
    }
  }
  if (method === 'POST') {
    if (route === '/users/authenticatebyname') return { kind: 'login' }
    if (route === '/sessions/logout') return { kind: 'logout' }
    if (route === '/sessions/playing' || route === '/sessions/playing/progress' ||
        route === '/sessions/playing/stopped') return { kind: 'playstate' }
  }
  const item = itemRoute.exec(pathname)
  if (item) {
    const itemId = item[1].replaceAll('-', '').toLowerCase()
    if (item[2]?.toLowerCase() === 'playbackinfo') {
      return method === 'GET' || method === 'POST' ? { kind: 'playback', id: itemId } : null
    }
    if (item[2]) return method === 'GET' || method === 'HEAD' ? { kind: 'image', id: itemId } : null
    return method === 'GET' ? { kind: 'item', id: itemId } : null
  }
  const stream = streamRoute.exec(pathname)
  return stream && (method === 'GET' || method === 'HEAD')
    ? { kind: 'stream', id: stream[1].replaceAll('-', '').toLowerCase(), extension: stream[2]?.toLowerCase() }
    : null
}
