import sharp from 'sharp'
import type { ImageThumbnailSize } from '@shared/imageVariants'
import { AssetReadQueue } from './readQueue'
import { MAX_ASSET_PIXELS } from './pixelBudget'
import type { ImageDimensions } from './types'

// Only requests already admitted by the four-slot file queue reach this queue.
const decodes = new AssetReadQueue(2, 4)

export function createAssetThumbnail(
  body: Buffer, size: ImageThumbnailSize, signal?: AbortSignal, posterSource?: ImageDimensions
): Promise<Buffer> {
  return decodes.run(async () => {
    signal?.throwIfAborted()
    const image = sharp(body, { limitInputPixels: MAX_ASSET_PIXELS, pages: 1 }).autoOrient()
    try {
      if (posterSource && posterSource.width > posterSource.height && posterSource.height >= 3) {
        const { width, height } = posterSource
        const unit = Math.floor(height / 3)
        image.extract({ left: width - 2 * unit, top: Math.floor((height - 3 * unit) / 2),
          width: 2 * unit, height: 3 * unit })
      }
      const thumbnail = await image.resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82, effort: 3 }).toBuffer()
      signal?.throwIfAborted()
      return thumbnail
    } finally {
      image.destroy()
    }
  }, signal)
}
