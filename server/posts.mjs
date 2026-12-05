import { readFile, mkdir, writeFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

const categories = new Set(['生活随笔', '设计思考', '技术手记', '读书笔记'])
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/
const mediaReference =
  /(?:^|[\s(<"'=])(?:(?:https?:)?\/\/[^/\s<>"')]+\/|\.?\/)?(media\/[a-f0-9]{48}\.webp)(?=$|[\s)>?"'#\]])/g
const maxPosts = 1000
const maxStoreBytes = 64 * 1024 * 1024
const maxRequestBytes = 24 * 1024 * 1024
const maxCoverOriginalLength = Math.ceil((220 * 1024 * 4) / 3) + 32
const rasterDataUrl = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/

class PostsError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message)
    this.status = status
    this.code = code
    this.headers = headers
  }
}
const fail = (status, code, message, headers) => {
  throw new PostsError(status, code, message, headers)
}
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const clone = (value) => structuredClone(value)
const publicPost = ({ coverOriginal: _original, ...post }) => post
const isPubliclyReadable = (post) => post.published && post.visibility === 'public'

function indexPublicMedia(posts, previous = new Map()) {
  const byPost = new Map()
  const paths = new Set()
  for (const post of posts) {
    if (!isPubliclyReadable(post)) continue
    let entry = previous.get(post.id)
    if (!entry || entry.revision !== post.revision) {
      const referenced = new Set()
      for (const source of [post.image, post.content]) {
        for (const match of source.matchAll(mediaReference)) referenced.add('/' + match[1])
      }
      entry = { revision: post.revision, paths: referenced }
    }
    byPost.set(post.id, entry)
    for (const path of entry.paths) paths.add(path)
  }
  return { byPost, paths }
}

function validatePost(value, expectedId) {
  if (
    !isObject(value) ||
    !idPattern.test(value.id || '') ||
    (expectedId && value.id !== expectedId)
  )
    fail(400, 'INVALID_POST', '文章标识不正确')
  for (const [field, max] of [
    ['title', 300],
    ['excerpt', 2000],
    ['content', 1024 * 1024],
    ['image', 7 * 1024 * 1024],
  ]) {
    if (typeof value[field] !== 'string' || value[field].length > max)
      fail(400, 'INVALID_POST', '文章内容格式不正确或过长')
  }
  if (
    !value.title.trim() ||
    !categories.has(value.category) ||
    typeof value.published !== 'boolean'
  )
    fail(400, 'INVALID_POST', '请填写文章标题、分类和发布状态')
  const visibility = value.visibility === undefined ? 'public' : value.visibility
  if (visibility !== 'public' && visibility !== 'private')
    fail(400, 'INVALID_POST', '文章可见范围不正确')
  if (
    typeof value.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
    Number.isNaN(Date.parse(value.date)) ||
    new Date(value.date).toISOString().slice(0, 10) !== value.date
  )
    fail(400, 'INVALID_POST', '文章日期不正确')
  const image = value.image
  if (image) {
    const local = /^\/(?!\/)/.test(image) && !/[\\\s\u0000-\u001f]/.test(image)
    const data = rasterDataUrl.test(image)
    let remote = false
    try {
      const url = new URL(image)
      remote =
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !/[\\\s\u0000-\u001f]/.test(image)
    } catch {
      /* A same-origin image does not need an absolute URL. */
    }
    if (!local && !data && !remote) fail(400, 'INVALID_POST', '请使用安全的文章封面地址')
  }
  const clean = Object.fromEntries(
    ['id', 'title', 'excerpt', 'content', 'category', 'date', 'image', 'published'].map((key) => [
      key,
      value[key],
    ]),
  )
  clean.visibility = visibility
  if (value.coverOriginal !== undefined || value.coverCrop !== undefined) {
    const crop = value.coverCrop
    if (
      typeof value.coverOriginal !== 'string' ||
      value.coverOriginal.length > maxCoverOriginalLength ||
      !rasterDataUrl.test(value.coverOriginal) ||
      !rasterDataUrl.test(image) ||
      image.length > maxCoverOriginalLength ||
      !isObject(crop) ||
      !['x', 'y', 'zoom'].every(
        (key) => typeof crop[key] === 'number' && Number.isFinite(crop[key]),
      ) ||
      crop.x < 0 ||
      crop.x > 1 ||
      crop.y < 0 ||
      crop.y > 1 ||
      crop.zoom < 1 ||
      crop.zoom > 4
    )
      fail(400, 'INVALID_POST', '封面原图或取景范围不正确，请重新选择封面')
    clean.coverOriginal = value.coverOriginal
    clean.coverCrop = { x: crop.x, y: crop.y, zoom: crop.zoom }
  }
  return clean
}

function validateState(value) {
  if (
    !isObject(value) ||
    ![1, 2].includes(value.version) ||
    !Array.isArray(value.posts) ||
    !Array.isArray(value.deleted) ||
    value.posts.length > maxPosts ||
    value.deleted.length > 50000
  )
    throw new Error('Invalid posts store')
  const ids = new Set()
  const posts = value.posts.map((post) => {
    const clean = validatePost(post)
    if (!Number.isSafeInteger(post.revision) || post.revision < 0 || ids.has(post.id))
      throw new Error('Invalid posts store')
    ids.add(post.id)
    return { ...clean, revision: post.revision }
  })
  const deleted = [...new Set(value.deleted)]
  if (deleted.some((id) => typeof id !== 'string' || !idPattern.test(id) || ids.has(id)))
    throw new Error('Invalid posts store')
  const version = value.version === 2 || posts.some((post) => post.visibility === 'private') ? 2 : 1
  return { version, posts, deleted }
}

// One process owns this file. All mutations are serialized and committed by atomic rename.
export async function createPostsStore({
  file = '.local/posts.json',
  seedFile = new URL('./seed-posts.json', import.meta.url),
} = {}) {
  const target = resolve(file)
  let state
  let queue = Promise.resolve()
  const persist = async (next) => {
    const serialized = JSON.stringify(next)
    if (Buffer.byteLength(serialized) > maxStoreBytes)
      fail(413, 'POSTS_STORAGE_FULL', '文章存储空间已满，请先导出或删除部分内容')
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    const temporary = target + '.' + randomBytes(8).toString('hex') + '.tmp'
    try {
      await writeFile(temporary, serialized, { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  const bytes = await readFile(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (bytes) {
    // Never replace an unreadable, empty or corrupt existing file with seed content.
    if (bytes.length > maxStoreBytes) throw new Error('Posts store exceeds size limit')
    const stored = JSON.parse(bytes.toString('utf8'))
    state = validateState(stored)
    if (state.version !== stored.version) await persist(state)
  } else {
    const seed = JSON.parse(await readFile(seedFile, 'utf8'))
    if (!Array.isArray(seed) || seed.length > maxPosts) throw new Error('Invalid posts seed')
    state = validateState({
      version: 1,
      posts: seed.map((post) => ({ ...validatePost(post), revision: 0 })),
      deleted: [],
    })
    await persist(state)
  }
  let publicMedia = indexPublicMedia(state.posts)
  const mutate = (change) => {
    const result = queue.then(async () => {
      const next = clone(state)
      const value = change(next)
      // Older releases do not enforce post or image visibility. Keep their format
      // unsupported after saving a private article so rollback fails closed.
      if (next.posts.some((post) => post.visibility === 'private')) next.version = 2
      const nextPublicMedia = indexPublicMedia(next.posts, publicMedia.byPost)
      await persist(next)
      state = next
      publicMedia = nextPublicMedia
      return clone(value)
    })
    queue = result.catch(() => {})
    return result
  }
  const checkRevision = (post, expected) => {
    if (expected !== undefined && expected !== '*' && String(post?.revision || 0) !== expected)
      fail(412, 'POST_CHANGED', '这篇文章已在其他页面更新，请刷新后重试')
    if (expected === '*' && !post) fail(412, 'POST_CHANGED', '这篇文章已经不存在，请刷新后重试')
  }
  return {
    async list({ publishedOnly = false, offset = 0, limit = 30 } = {}) {
      await queue
      const posts = publishedOnly ? state.posts.filter(isPubliclyReadable) : state.posts
      const items = clone(
        posts
          .slice(offset, offset + limit)
          .map((post) => (publishedOnly ? publicPost(post) : post)),
      )
      const hasMore = offset + limit < posts.length
      return { items, hasMore, nextOffset: hasMore ? offset + limit : null }
    },
    async get(id, { publishedOnly = false } = {}) {
      await queue
      const post = state.posts.find(
        (item) => item.id === id && (!publishedOnly || isPubliclyReadable(item)),
      )
      return post ? clone(publishedOnly ? publicPost(post) : post) : null
    },
    async isPublicPost(id) {
      await queue
      return state.posts.some((post) => post.id === id && isPubliclyReadable(post))
    },
    async isPublicMedia(path) {
      await queue
      return publicMedia.paths.has(path)
    },
    put(id, input, expected, { createOnly = false } = {}) {
      const clean = validatePost(input, id)
      const visibilityProvided = input.visibility !== undefined
      return mutate((next) => {
        const index = next.posts.findIndex((post) => post.id === id)
        const old = next.posts[index]
        if (createOnly && old) fail(412, 'POST_CHANGED', '这个文章标识已经存在，请另存为新文章')
        checkRevision(old, expected)
        if (!old && next.posts.length >= maxPosts)
          fail(413, 'POSTS_STORAGE_FULL', '文章数量已达上限')
        const post = {
          ...clean,
          visibility: visibilityProvided ? clean.visibility : (old?.visibility ?? clean.visibility),
          revision: (old?.revision || 0) + 1,
        }
        if (index < 0) next.posts.unshift(post)
        else next.posts[index] = post
        next.deleted = next.deleted.filter((item) => item !== id)
        return post
      })
    },
    delete(id, expected) {
      return mutate((next) => {
        const old = next.posts.find((post) => post.id === id)
        if (!old && next.deleted.includes(id)) return undefined
        checkRevision(old, expected)
        next.posts = next.posts.filter((post) => post.id !== id)
        if (!next.deleted.includes(id)) next.deleted.push(id)
        if (next.deleted.length > 50000)
          fail(413, 'POSTS_STORAGE_FULL', '删除记录已达上限，请联系管理员')
        return undefined
      })
    },
    import(input) {
      if (!Array.isArray(input) || input.length > maxPosts)
        fail(400, 'INVALID_POSTS', '导入文章格式不正确或数量过多')
      const clean = input.map((post) => ({
        post: validatePost(post),
        legacy: post.revision === undefined,
      }))
      return mutate((next) => {
        const known = new Set([...next.posts.map((post) => post.id), ...next.deleted])
        const seedIds = new Set(
          next.posts.filter((post) => post.revision === 0).map((post) => post.id),
        )
        let imported = 0
        for (const { post, legacy } of clean) {
          if (legacy && seedIds.has(post.id)) {
            next.posts[next.posts.findIndex((item) => item.id === post.id)] = {
              ...post,
              revision: 1,
            }
            seedIds.delete(post.id)
            imported++
            continue
          }
          if (known.has(post.id)) continue
          next.posts.push({ ...post, revision: 1 })
          known.add(post.id)
          imported++
        }
        if (next.posts.length > maxPosts) fail(413, 'POSTS_STORAGE_FULL', '文章数量已达上限')
        return { imported }
      })
    },
  }
}

export function createPostsHandler({ store }) {
  const json = (res, status, value, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(value))
  }
  const readBody = async (req) => {
    if (!req.headers['content-type']?.startsWith('application/json'))
      fail(415, 'INVALID_CONTENT_TYPE', '请使用 JSON')
    if (Number(req.headers['content-length']) > maxRequestBytes)
      fail(413, 'BODY_TOO_LARGE', '请求内容过长')
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > maxRequestBytes) fail(413, 'BODY_TOO_LARGE', '请求内容过长')
      chunks.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      fail(400, 'INVALID_BODY', '请求格式不正确')
    }
  }
  const handler = async (req, res, { url, path, isPublic = false }) => {
    try {
      if (path === '/api/posts' && req.method === 'GET') {
        const offset = url.searchParams.get('offset') || '0'
        const limit = url.searchParams.get('limit') || '30'
        if (
          !/^\d{1,7}$/.test(offset) ||
          !/^\d{1,3}$/.test(limit) ||
          Number(limit) < 1 ||
          Number(limit) > 100
        )
          fail(400, 'INVALID_PAGE', '分页参数不正确，每次最多读取 100 篇文章')
        return json(
          res,
          200,
          await store.list({
            publishedOnly: isPublic,
            offset: Number(offset),
            limit: Number(limit),
          }),
        )
      }
      if (path === '/api/posts/import') {
        if (isPublic) fail(404, 'NOT_FOUND', '接口不存在')
        if (req.method !== 'POST') fail(405, 'METHOD_NOT_ALLOWED', '请使用 POST', { Allow: 'POST' })
        const body = await readBody(req)
        return json(res, 200, await store.import(body?.posts))
      }
      const match = /^\/api\/posts\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,159})$/.exec(path)
      if (!match) fail(404, 'NOT_FOUND', '接口不存在')
      const id = match[1]
      if (req.method === 'GET') {
        const post = await store.get(id, { publishedOnly: isPublic })
        if (!post) fail(404, 'POST_NOT_FOUND', '文章不存在')
        return json(res, 200, { post }, { ETag: `"${post.revision}"` })
      }
      if (isPublic) fail(404, 'NOT_FOUND', '接口不存在')
      const header = req.headers['if-match']
      const ifNoneMatch = req.headers['if-none-match']
      if (
        ifNoneMatch !== undefined &&
        (req.method !== 'PUT' || ifNoneMatch !== '*' || header !== undefined)
      )
        fail(400, 'INVALID_REVISION', '文章创建条件格式不正确')
      let expected
      if (header !== undefined) {
        if (header !== '*' && !/^"\d+"$/.test(header))
          fail(400, 'INVALID_REVISION', '文章版本格式不正确')
        expected = header === '*' ? '*' : header.slice(1, -1)
      }
      if (req.method === 'PUT') {
        const post = await store.put(id, await readBody(req), expected, {
          createOnly: ifNoneMatch === '*',
        })
        return json(res, 200, { post }, { ETag: `"${post.revision}"` })
      }
      if (req.method === 'DELETE') {
        await store.delete(id, expected)
        res.writeHead(204)
        return res.end()
      }
      fail(405, 'METHOD_NOT_ALLOWED', '方法不支持', {
        Allow: isPublic ? 'GET' : 'GET, PUT, DELETE',
      })
    } catch (error) {
      if (!(error instanceof PostsError)) throw error
      return json(
        res,
        error.status,
        { error: { code: error.code, message: error.message } },
        error.headers,
      )
    }
  }
  handler.isPublicPost = (id) => store.isPublicPost?.(id) ?? false
  handler.isPublicMedia = (path) => store.isPublicMedia?.(path) ?? false
  return handler
}
