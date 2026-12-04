import { z } from 'zod'

export const BROWSER_ROUTES_FILE = 'browser-routes.json'
export const BROWSER_ROUTES_ENVIRONMENT = 2
export const BROWSER_ROUTES_MAX_BYTES = 64 * 1024

const reserved = new Set(['manage', 'play', 'runtime', 'update', 'connect', 'live', 'ready'])
const guid = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i
const webId = /^[1-9]\d{0,9}$/
const matchParameter: Record<string, (part: string) => boolean> = {
  '{guid}': part => guid.test(part),
  '{id}': part => webId.test(part),
  '{asset}': part => /^[\w.-]+\.(js|css|png)$/.test(part),
  '{webImage}': part => part === 'cover' || /^(?:actress-)?[1-9]\d{0,9}$/.test(part),
  '{stream}': part => /^stream(?:\.[a-z0-9]{2,8})?$/i.test(part),
  '{name}': part => part.length <= 1024 && jellyfinRouteName(part) !== undefined,
  '{imageIndex}': part => /^(?:0|[1-9]\d{0,3})$/.test(part)
}

export function jellyfinRouteName(encoded: string): string | undefined {
  try {
    const name = decodeURIComponent(encoded).trim()
    if (name && name.length <= 200 && !/[/\\\p{Cc}]/u.test(name)) return name
  } catch { /* Invalid URI segment. */ }
  return undefined
}

export function protectedBrowserPath(pathname: string): boolean {
  try {
    const first = decodeURIComponent(pathname.split('/')[1] ?? '').toLowerCase()
    return reserved.has(first) || /[/\\\p{Cc}]/u.test(first)
  } catch { return true }
}

const literal = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/
const browserMethod = z.enum(['GET', 'HEAD', 'POST'])
const ruleSchema = z.object({ path: z.string().max(256), methods: z.array(browserMethod).min(1).max(3),
  surface: z.enum(['web', 'jellyfin', 'jellyfinImage']) }).strict().superRefine(({ path, methods, surface }, ctx) => {
  const parts = path.slice(1).split('/')
  if (path !== '/' && (!path.startsWith('/') || parts.length > 8 || !literal.test(parts[0]) ||
    protectedBrowserPath(path) || !parts.every(part => literal.test(part) || Object.hasOwn(matchParameter, part)))) {
    ctx.addIssue({ code: 'custom', message: '浏览路由路径无效或属于保留接口' })
  }
  if (new Set(methods).size !== methods.length) ctx.addIssue({ code: 'custom', message: '浏览路由方法重复' })
  if (surface === 'jellyfinImage' && (methods.includes('POST') || parts.length < 4 || parts[2].toLowerCase() !== 'images')) {
    ctx.addIssue({ code: 'custom', message: 'Jellyfin 图片规则仅支持图片读取' })
  }
})
const policySchema = z.object({ format: z.literal(1), routes: z.array(ruleSchema).max(512) }).strict()
export type BrowserRouteRule = z.infer<typeof ruleSchema>
export type BrowserRoutePolicy = (method: string, pathname: string) => BrowserRouteRule['surface'] | undefined

export function matchBrowserRouteRules<T extends BrowserRouteRule>(routes: readonly T[]): (method: string, pathname: string) => T | undefined {
  const groups = new Map<string, { parts: string[]; rule: T }[]>()
  const seen = new Set<string>()
  for (const rule of routes) {
    const parts = rule.path.slice(1).split('/')
    const key = parts[0].toLowerCase()
    for (const method of rule.methods) {
      const identity = `${method} ${rule.path.toLowerCase()}`
      if (seen.has(identity)) throw new Error('浏览路由重复')
      seen.add(identity)
    }
    const group = groups.get(key) ?? []
    group.push({ parts, rule })
    groups.set(key, group)
  }
  return (method, pathname) => {
    if (!pathname.startsWith('/') || protectedBrowserPath(pathname)) return undefined
    const parts = pathname.slice(1).split('/')
    const candidates = groups.get(parts[0].toLowerCase())
    for (const { parts: pattern, rule } of candidates ?? []) {
      if (!rule.methods.some(allowed => allowed === method) || parts.length !== pattern.length) continue
      if (pattern.every((part, index) => Object.hasOwn(matchParameter, part)
        ? matchParameter[part](parts[index])
        : (rule.surface === 'web' ? part === parts[index] : part.toLowerCase() === parts[index].toLowerCase()))) return rule
    }
    return undefined
  }
}

export function compileBrowserRoutePolicy(value: unknown): BrowserRoutePolicy {
  const match = matchBrowserRouteRules(policySchema.parse(value).routes)
  return (method, pathname) => match(method, pathname)?.surface
}
