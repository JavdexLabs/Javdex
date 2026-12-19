import sharp from 'sharp'
import { availableParallelism } from 'node:os'
import type { ImageThumbnailSize } from '@shared/imageVariants'
import { AssetReadQueue } from './readQueue'
import { MAX_ASSET_PIXELS } from './pixelBudget'
import type { ImageDimensions } from './types'

// All requests already hold one of four file slots. Reserve the stricter
// two-decode limit for expensive inputs and machines with fewer cores.
const decodes = new AssetReadQueue(2, 4)
const parallelCards = availableParallelism() >= 6

export function createAssetThumbnail(
  body: Buffer, size: ImageThumbnailSize, signal?: AbortSignal,
  source?: { dimensions: ImageDimensions; crop?: 'right-poster' }
): Promise<Buffer> {
  const card = size <= 640 && !source?.crop
  const resize = async (): Promise<Buffer> => {
    signal?.throwIfAborted()
    const image = sharp(body, { limitInputPixels: MAX_ASSET_PIXELS, pages: 1 }).autoOrient()
    try {
      const poster = source?.crop === 'right-poster' ? source.dimensions : undefined
      if (poster && poster.width > poster.height && poster.height >= 3) {
        const { width, height } = poster
        const unit = Math.floor(height / 3)
        image.extract({ left: width - 2 * unit, top: Math.floor((height - 3 * unit) / 2),
          width: 2 * unit, height: 3 * unit })
      }
      // Favour latency for card-sized images generated during scrolling.
      const thumbnail = await image.resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82, effort: card ? 0 : 3 }).toBuffer()
      signal?.throwIfAborted()
      return thumbnail
    } finally {
      image.destroy()
    }
  }
  const dimensions = source?.dimensions
  if (parallelCards && card && dimensions && dimensions.width * dimensions.height <= 4 * 1024 * 1024) {
    return resize()
  }
  return decodes.run(resize, signal)
}
