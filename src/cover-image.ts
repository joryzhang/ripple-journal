const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'])
const MAX_FILE_BYTES = 15 * 1024 * 1024
const MAX_IMAGE_PIXELS = 50_000_000
// A cover is saved with both the draft and the published article in browser storage.
export const MAX_COVER_DATA_URL_LENGTH = Math.ceil((220 * 1024 * 4) / 3) + 32

export async function prepareCoverImage(file: File): Promise<string> {
  if (!IMAGE_TYPES.has(file.type)) {
    throw new Error('请选择 JPG、PNG、WebP、AVIF 或 GIF 图片')
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('图片超过 15 MB，请选择小一些的图片')
  }
  const url = URL.createObjectURL(file)
  const image = new window.Image()
  try {
    image.src = url
    try {
      await image.decode()
    } catch {
      throw new Error('这张图片未能读取，请换一张完整的图片')
    }
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
      throw new Error('图片尺寸过大，请选择 5000 万像素以内的图片')
    }
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器暂时无法处理图片，请重试')
    for (const maxSide of [1600, 1280, 1024, 800]) {
      const scale = Math.min(1, maxSide / Math.max(width, height))
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      context.fillStyle = '#f4f6ef'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.82, 0.7, 0.58]) {
        let result = canvas.toDataURL('image/webp', quality)
        if (!result.startsWith('data:image/webp;')) result = canvas.toDataURL('image/jpeg', quality)
        if (result.length <= MAX_COVER_DATA_URL_LENGTH) return result
      }
    }
    throw new Error('这张图片压缩后仍然过大，请换一张图片')
  } finally {
    image.src = ''
    URL.revokeObjectURL(url)
  }
}
