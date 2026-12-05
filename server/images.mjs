import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readdir, lstat, open, rename, unlink, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

const imageName = /^[a-f0-9]{48}\.webp$/
const imagePath = /^\/media\/([a-f0-9]{48}\.webp)$/
const acceptedTypes = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['image/avif', 'heif'],
])
const maxInputBytes = 15 * 1024 * 1024
const maxOutputBytes = 5 * 1024 * 1024
const maxInputPixels = 40_000_000

const fail = (status, code, message) => {
  const error = new Error(message)
  Object.assign(error, { status, code })
  throw error
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Assets are intentionally retained: browser-only drafts can refer to them indefinitely.
// Identical uploads share a stable URL. Public reads depend on published article references.
export async function createImagesStore({
  directory,
  maxBytes = 1024 * 1024 * 1024,
  maxFiles = 20_000,
} = {}) {
  if (!directory) throw new Error('Image directory is required')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const files = new Map()
  const hashes = new Map()
  let bytes = 0
  let queue = Promise.resolve()
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!imageName.test(entry.name)) continue
    const target = join(directory, entry.name)
    const info = await lstat(target)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxOutputBytes)
      throw new Error('Invalid image store entry')
    bytes += info.size
    if (files.size >= maxFiles || bytes > maxBytes) throw new Error('Image store exceeds limits')
    const buffer = await readFile(target)
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP')
      throw new Error('Invalid image store entry')
    const hash = digest(buffer)
    files.set(entry.name, { size: buffer.length, hash })
    hashes.set(hash, entry.name)
  }
  return {
    put(buffer) {
      const write = async () => {
        const hash = digest(buffer)
        const existing = hashes.get(hash)
        if (existing) return '/media/' + existing
        if (buffer.length > maxOutputBytes)
          fail(413, 'IMAGE_TOO_LARGE', '处理后的图片仍然过大，请缩小图片后重试')
        if (bytes + buffer.length > maxBytes || files.size >= maxFiles)
          fail(507, 'IMAGES_STORAGE_FULL', '图片空间已满，请联系管理员')
        const name = randomBytes(24).toString('hex') + '.webp'
        const temporary = join(
          directory,
          '.' + name + '.' + randomBytes(8).toString('hex') + '.tmp',
        )
        let file
        try {
          file = await open(temporary, 'wx', 0o600)
          await file.writeFile(buffer)
          await file.sync()
          await file.close()
          file = undefined
          await rename(temporary, join(directory, name))
          // fsync directory entries on platforms that support it.
          let parent
          try {
            parent = await open(directory, 'r')
            await parent.sync()
          } catch (error) {
            if (!['EPERM', 'EISDIR', 'EINVAL', 'ENOTSUP'].includes(error.code)) throw error
          } finally {
            await parent?.close()
          }
        } catch (error) {
          await file?.close().catch(() => {})
          await unlink(temporary).catch(() => {})
          throw error
        }
        files.set(name, { size: buffer.length, hash })
        hashes.set(hash, name)
        bytes += buffer.length
        return '/media/' + name
      }
      const next = queue.then(write)
      queue = next.catch(() => {})
      return next
    },
    async get(name) {
      await queue
      const expected = files.get(name)
      if (!imageName.test(name) || !expected) return null
      const target = join(directory, name)
      const info = await lstat(target).catch(() => null)
      if (!info?.isFile() || info.isSymbolicLink() || info.size !== expected.size) return null
      return { path: target, size: expected.size, etag: '"' + expected.hash + '"' }
    },
  }
}

function readImage(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const cleanup = () => {
      req.off('data', data)
      req.off('end', end)
      req.off('error', failed)
      req.off('aborted', aborted)
    }
    const failed = (error) => {
      cleanup()
      reject(error)
    }
    const aborted = () => failed(new Error('Upload aborted'))
    const data = (chunk) => {
      size += chunk.length
      if (size > maxInputBytes) {
        const error = Object.assign(new Error('图片不能超过 15 MB'), {
          status: 413,
          code: 'IMAGE_TOO_LARGE',
        })
        failed(error)
        req.resume()
      } else chunks.push(chunk)
    }
    const end = () => {
      cleanup()
      if (!size)
        return reject(
          Object.assign(new Error('请选择有效的图片'), { status: 400, code: 'INVALID_IMAGE' }),
        )
      resolve(Buffer.concat(chunks))
    }
    req.on('data', data)
    req.once('end', end)
    req.once('error', failed)
    req.once('aborted', aborted)
  })
}

export function createImagesHandler({
  store,
  now = Date.now,
  maxActive = 1,
  maxReads = 32,
  uploadsPerMinute = 30,
}) {
  let active = 0
  let activeReads = 0
  const attempts = new Map()
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(value))
  }
  const error = (res, status, code, message, headers) =>
    json(res, status, { error: { code, message } }, headers)
  return async (req, res, { path, sessionId, isPublic = false, isPublicMedia }) => {
    if (path.startsWith('/media/')) {
      if (!['GET', 'HEAD'].includes(req.method))
        return error(res, 405, 'METHOD_NOT_ALLOWED', '请使用 GET 或 HEAD', { Allow: 'GET, HEAD' })
      const match = imagePath.exec(path)
      if (!match || ((isPublic || !sessionId) && !(await isPublicMedia?.(path))))
        return error(res, 404, 'NOT_FOUND', '图片不存在')
      const image = await store.get(match[1])
      if (!image) return error(res, 404, 'NOT_FOUND', '图片不存在')
      const notModified = req.headers['if-none-match'] === image.etag
      if (req.method === 'GET' && !notModified && activeReads >= maxReads)
        return error(res, 503, 'IMAGES_BUSY', '图片请求较多，请稍后重试', { 'Retry-After': '2' })
      res.setHeader(
        'Cache-Control',
        isPublic || !sessionId ? 'public, no-cache' : 'private, no-store',
      )
      res.setHeader('ETag', image.etag)
      res.setHeader('Content-Type', 'image/webp')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      if (notModified) {
        res.writeHead(304)
        return res.end()
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Length': image.size })
        return res.end()
      }
      activeReads++
      let file
      try {
        file = await open(image.path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
        const info = await file.stat()
        if (!info.isFile() || info.size !== image.size) throw new Error('Invalid image entry')
        if (res.destroyed) return
        res.writeHead(200, { 'Content-Length': image.size })
        const stream = file.createReadStream({ highWaterMark: 64 * 1024 })
        // The descriptor-backed stream closes its file even if the reader disconnects.
        file = undefined
        await new Promise((resolve) => {
          const disconnected = () => stream.destroy()
          res.once('close', disconnected)
          stream.once('close', () => {
            res.off('close', disconnected)
            resolve()
          })
          stream.once('error', () => res.destroy())
          stream.pipe(res)
        })
      } catch {
        if (res.headersSent) res.destroy()
        else {
          res.setHeader('Cache-Control', 'no-store')
          res.removeHeader('ETag')
          return error(res, 404, 'NOT_FOUND', '图片不存在')
        }
      } finally {
        await file?.close().catch(() => {})
        activeReads--
      }
      return
    }
    if (path !== '/api/images' || isPublic) return error(res, 404, 'NOT_FOUND', '接口不存在')
    if (!sessionId) return error(res, 401, 'UNAUTHENTICATED', '请先登录')
    if (req.method !== 'POST')
      return error(res, 405, 'METHOD_NOT_ALLOWED', '请使用 POST', { Allow: 'POST' })
    const type = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
    if (!acceptedTypes.has(type))
      return error(res, 415, 'INVALID_IMAGE_TYPE', '支持 PNG、JPEG、WebP、GIF 和 AVIF 图片')
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')
      return error(res, 415, 'INVALID_CONTENT_ENCODING', '请上传原始图片文件')
    if (Number(req.headers['content-length']) > maxInputBytes)
      return error(res, 413, 'IMAGE_TOO_LARGE', '图片不能超过 15 MB')
    for (const [key, value] of attempts) if (value.until <= now()) attempts.delete(key)
    let entry = attempts.get(sessionId)
    if (entry?.count >= uploadsPerMinute)
      return error(res, 429, 'IMAGES_RATE_LIMITED', '图片上传过于频繁，请稍后再试', {
        'Retry-After': String(Math.max(1, Math.ceil((entry.until - now()) / 1000))),
      })
    if (active >= maxActive || (!entry && attempts.size >= 2048))
      return error(res, 503, 'IMAGES_BUSY', '正在处理其他图片，请稍后重试', { 'Retry-After': '2' })
    if (!entry) {
      entry = { count: 0, until: now() + 60_000 }
      attempts.set(sessionId, entry)
    }
    entry.count++
    active++
    try {
      const input = await readImage(req)
      let output
      try {
        // First frame only: animated formats become a stable image in the article.
        const pipeline = sharp(input, {
          limitInputPixels: maxInputPixels,
          failOn: 'warning',
          animated: false,
        })
        const metadata = await pipeline.metadata()
        if (
          metadata.format !== acceptedTypes.get(type) ||
          (type === 'image/avif' && metadata.compression !== 'av1')
        )
          fail(400, 'INVALID_IMAGE', '图片内容与文件格式不匹配')
        output = await pipeline
          .rotate()
          .resize({ width: 2560, height: 2560, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 90, effort: 4 })
          .toBuffer()
      } catch (cause) {
        if (cause.status) throw cause
        fail(400, 'INVALID_IMAGE', '图片损坏或分辨率过大，请换一张图片')
      }
      const url = await store.put(output)
      return json(res, 201, { url }, { Location: url })
    } catch (cause) {
      if (cause.status) return error(res, cause.status, cause.code, cause.message)
      console.error(JSON.stringify({ event: 'image_upload_failed', code: 'STORAGE_UNAVAILABLE' }))
      return error(res, 503, 'IMAGES_UNAVAILABLE', '图片服务暂时不可用，请稍后重试', {
        'Retry-After': '5',
      })
    } finally {
      active--
    }
  }
}
