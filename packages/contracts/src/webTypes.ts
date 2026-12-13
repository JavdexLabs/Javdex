/** Browser DTOs intentionally contain no filesystem paths or desktop commands. */
export interface WebAccessInput {
  enabled: boolean
  port: number
  username: string
  password?: string
}
export interface WebAccessStatus {
  enabled: boolean
  running: boolean
  port: number
  username: string
  hasPassword: boolean
  urls: string[]
  devices: WebDevice[]
  players?: WebDevice[]
  pairingUntil: number
  pairingActivity: { code: string; name: string; state: 'approved' | 'connected' }[]
  sessions: number
  error: string | null
}
export interface WebVideo {
  personal?: boolean
  id: number
  code: string
  title: string
  cover: string | null
  releaseDate: string | null
  duration: number | null
  rating: number
}
export interface WebCollection {
  id: number
  name: string
  count: number
}
export interface WebBrowse {
  items: WebVideo[]
  total: number
  page: number
  pageSize: number
}
export interface WebResource {
  /** A public resource id identifying a version within this detail response. */
  versionGroupId: number
  versionTitle: string
  versionTags: string[]
  partNumber: number | null
  nextPartId: number | null
  id: number
  libraryId: number
  isPrimary: boolean
  name: string
  kind: string
  format: string | null
  sizeBytes: number | null
  durationSeconds: number | null
  libraryName: string | null
  downloadUrl: string | null
  link: string | null
  mime: string | null
  playable: boolean
  reason: string | null
}
export interface WebDetail extends WebVideo {
  summary: string | null
  maker: string | null
  publisher: string | null
  series: string | null
  director: string | null
  actresses: { id: number; name: string; avatar: string | null; gender: 'female' | 'male' | null }[]
  tags: { id: number; name: string }[]
  images: string[]
  resources: WebResource[]
}

export interface WebDevice {
  id: string
  name: string
  remember: boolean
  created: number
  touched: number
  expires: number | null
}

export interface WebPairState {
  code: string
  remainingMs: number
  state: 'pending' | 'approved'
}
