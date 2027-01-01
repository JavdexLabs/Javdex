import type { ImageThumbnailSize } from '@shared/imageVariants'

/** A function that downloads a URL into a Buffer (session-aware). */
export type AssetFetcher = (url: string) => Promise<Buffer>

/** Pixel dimensions read from an image file or buffer. */
export interface ImageDimensions {
  width: number
  height: number
}

export type AssetThumbnailRequest = ImageThumbnailSize | { size: ImageThumbnailSize; crop: 'right-poster' }

export interface DownloadedImageAsset {
  localPath: string
  width: number | null
  height: number | null
}

export type ImageAssetSubdir =
  | 'covers'
  | 'avatars'
  | 'actress_gallery'
  | 'samples'
  | 'note_screenshots'
  | 'playlist_covers'

/** Result of rewriting a stored asset path during encrypt/decrypt migration. */
export interface StoredAssetPathRewrite {
  fromRel: string
  toRel: string
}
