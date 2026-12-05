import { MAX_COVER_DATA_URL_LENGTH } from './cover-image'

export const COVER_ASPECT_RATIO = 16 / 9
export type CoverCrop = { x: number; y: number; zoom: number }
export const DEFAULT_COVER_CROP: Readonly<CoverCrop> = { x: 0.5, y: 0.5, zoom: 1 }

const clamp = (value: unknown, minimum: number, maximum: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, value))
    : fallback

export function normalizeCoverCrop(value?: Partial<CoverCrop> | null): CoverCrop {
  return {
    x: clamp(value?.x, 0, 1, DEFAULT_COVER_CROP.x),
    y: clamp(value?.y, 0, 1, DEFAULT_COVER_CROP.y),
    zoom: clamp(value?.zoom, 1, 4, DEFAULT_COVER_CROP.zoom),
  }
}

// Position is the fraction of available travel, so both edges remain reachable at
// every zoom level and the saved framing is independent of the preview's size.
export function calculateCoverCrop(width: number, height: number, value: CoverCrop) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    throw new Error('图片尺寸不正确，请换一张图片')
  const crop = normalizeCoverCrop(value)
  const cropWidth = Math.min(width, height * COVER_ASPECT_RATIO) / crop.zoom
  const cropHeight = cropWidth / COVER_ASPECT_RATIO
  return {
    x: (width - cropWidth) * crop.x,
    y: (height - cropHeight) * crop.y,
    width: cropWidth,
    height: cropHeight,
  }
}

export async function cropCoverImage(source: string, value: CoverCrop): Promise<string> {
  if (
    source.length > MAX_COVER_DATA_URL_LENGTH ||
    !/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/.test(source)
  )
    throw new Error('封面原图无效，请重新上传图片')
  const image = new window.Image()
  try {
    image.src = source
    try {
      await image.decode()
    } catch {
      throw new Error('这张图片未能读取，请重新上传图片')
    }
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 50_000_000)
      throw new Error('图片尺寸过大，请重新上传图片')
    const area = calculateCoverCrop(width, height, value)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器暂时无法处理图片，请重试')
    for (const maxWidth of [1600, 1280, 1024, 800]) {
      // Whole multiples of 16 × 9 give the saved image exactly the preview ratio.
      canvas.width = Math.max(16, Math.floor(Math.min(area.width, maxWidth) / 16) * 16)
      canvas.height = (canvas.width / 16) * 9
      context.fillStyle = '#f4f6ef'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(
        image,
        area.x,
        area.y,
        area.width,
        area.height,
        0,
        0,
        canvas.width,
        canvas.height,
      )
      for (const quality of [0.82, 0.7, 0.58]) {
        let result = canvas.toDataURL('image/webp', quality)
        if (!result.startsWith('data:image/webp;')) result = canvas.toDataURL('image/jpeg', quality)
        if (result.length <= MAX_COVER_DATA_URL_LENGTH) return result
      }
    }
    throw new Error('这张封面压缩后仍然过大，请减小选取范围或换一张图片')
  } finally {
    image.src = ''
  }
}
