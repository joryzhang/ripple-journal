import { categories, isPublicPost, STORAGE_KEY } from './data'
import type { Post } from './data'

export type SiteMode = 'admin' | 'public'
export type StoredPost = Post & { revision?: number }
const MIGRATED_KEY = 'ripple.posts.server-migrated.v1'
const contentFields = [
  'title',
  'excerpt',
  'content',
  'category',
  'date',
  'image',
  'published',
] as const

export function samePostContent(a: Post, b: Post): boolean {
  return (
    contentFields.every((key) => a[key] === b[key]) &&
    (a.visibility ?? 'public') === (b.visibility ?? 'public') &&
    a.coverOriginal === b.coverOriginal &&
    a.coverCrop?.x === b.coverCrop?.x &&
    a.coverCrop?.y === b.coverCrop?.y &&
    a.coverCrop?.zoom === b.coverCrop?.zoom
  )
}

export class LegacyPostConflictError extends Error {
  constructor() {
    super(
      '这份本机备份缺少版本记录，内容与服务器文章不同。请先导出备份，或另存为新草稿；原文章不会被覆盖。',
    )
    this.name = 'LegacyPostConflictError'
  }
}

export function readLocalPosts(): StoredPost[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (post): post is StoredPost =>
        post &&
        typeof post.id === 'string' &&
        typeof post.title === 'string' &&
        typeof post.content === 'string' &&
        typeof post.excerpt === 'string' &&
        typeof post.date === 'string' &&
        typeof post.image === 'string' &&
        typeof post.published === 'boolean' &&
        categories.includes(post.category),
    )
  } catch {
    return []
  }
}

async function checked(response: Response): Promise<Response> {
  if (response.ok) return response
  if (response.status === 401) throw new Error('登录已过期，请重新登录；当前编辑内容仍保留在本机。')
  if (response.status === 409 || response.status === 412)
    throw new Error('这篇文字已在其他页面修改，请先导出当前内容，再刷新查看最新版本。')
  if (response.status === 403) throw new Error('当前页面没有修改文章的权限，请回到博客后台操作。')
  if (response.status === 413) throw new Error('文章或封面过大，请缩小后重试，当前内容已保留。')
  throw new Error('暂时无法连接文章服务，请检查网络后重试，当前内容已保留。')
}

export async function fetchPosts(mode: SiteMode): Promise<StoredPost[]> {
  const posts: StoredPost[] = []
  const seen = new Set<string>()
  let offset = 0
  for (;;) {
    const response = await checked(
      await fetch(`/api/posts?offset=${offset}&limit=100`, {
        credentials: mode === 'public' ? 'omit' : 'same-origin',
        cache: 'no-store',
      }),
    )
    const page = (await response.json()) as {
      items: StoredPost[]
      hasMore: boolean
      nextOffset: number | null
    }
    if (!Array.isArray(page.items)) throw new Error('文章列表暂时无法读取，请稍后重试。')
    for (const post of page.items) {
      if (!seen.has(post.id) && (mode === 'admin' || isPublicPost(post))) {
        posts.push(post)
        seen.add(post.id)
      }
    }
    if (!page.hasMore) return posts
    if (typeof page.nextOffset !== 'number' || page.nextOffset <= offset)
      throw new Error('文章分页暂时无法读取，请稍后重试。')
    offset = page.nextOffset
  }
}

export async function importLocalPosts(): Promise<void> {
  try {
    if (localStorage.getItem(MIGRATED_KEY) === '1') return
  } catch {
    /* The import endpoint is idempotent when browser storage is unavailable. */
  }
  const posts = readLocalPosts()
  // Import only a real browser backup. The server owns its initial sample articles.
  if (!posts.length) return
  await checked(
    await fetch('/api/posts/import', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ posts }),
    }),
  )
  markPostsMigrated()
}

export function markPostsMigrated(): void {
  try {
    localStorage.setItem(MIGRATED_KEY, '1')
  } catch {
    /* A future import is safe; the server does not overwrite existing articles. */
  }
}

export async function putPost(post: StoredPost): Promise<StoredPost> {
  let revision = post.revision
  let creating = false
  if (revision === undefined) {
    // Old browser drafts predate revision tracking. Never attach the latest server
    // revision to different content, even after a failed initial migration.
    const existing = await fetch(`/api/posts/${encodeURIComponent(post.id)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (existing.status === 404) creating = true
    else {
      await checked(existing)
      const remote = ((await existing.json()) as { post: StoredPost }).post
      if (!samePostContent(post, remote)) throw new LegacyPostConflictError()
      if (!Number.isSafeInteger(remote.revision))
        throw new Error('无法确认服务器文章版本，请稍后重试。')
      revision = remote.revision
    }
  }
  const response = await checked(
    await fetch(`/api/posts/${encodeURIComponent(post.id)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(revision !== undefined ? { 'If-Match': `"${revision}"` } : {}),
        ...(creating ? { 'If-None-Match': '*' } : {}),
      },
      body: JSON.stringify(post),
    }),
  )
  return ((await response.json()) as { post: StoredPost }).post
}

export async function removePost(post: StoredPost): Promise<void> {
  await checked(
    await fetch(`/api/posts/${encodeURIComponent(post.id)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: post.revision !== undefined ? { 'If-Match': `"${post.revision}"` } : {},
    }),
  )
}

export async function fetchPublicOrigin(mode: SiteMode): Promise<string> {
  const response = await checked(
    await fetch('/api/site', {
      credentials: mode === 'public' ? 'omit' : 'same-origin',
      cache: 'no-store',
    }),
  )
  const site = (await response.json()) as { publicOrigin?: string }
  return site.publicOrigin || location.origin
}
