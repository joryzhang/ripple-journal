import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  Check,
  Feather,
  Grid2X2,
  List,
  LockKeyhole,
  LogOut,
  Moon,
  Plus,
  Rss,
  Search,
  Share2,
  Sparkles,
  Sun,
  Trash2,
  UsersRound,
  Waves,
  X,
} from 'lucide-react'
import Water from './components/Water'
import ArticleViews from './components/ArticleViews'
import { categories, dateLabel, isPublicPost, readMinutes, STORAGE_KEY } from './data'
import type { Category, Post } from './data'
import {
  fetchPosts,
  fetchPublicOrigin,
  importLocalPosts,
  markPostsMigrated,
  putPost,
  readLocalPosts,
  removePost,
} from './posts-client'
import type { SiteMode } from './posts-client'
import { postMediaPath } from './post-media'

const EditorPage = lazy(() => import('./Editor'))
const MarkdownRenderer = lazy(() => import('./components/Markdown'))
const MusicPlayer = lazy(() => import('./components/MusicPlayer'))
const MembersAdmin = lazy(() => import('./components/MembersAdmin'))
type BlogContextType = {
  posts: Post[]
  mode: SiteMode
  publicOrigin: string
  savePost: (post: Post) => Promise<Post>
  deletePost: (post: Post) => Promise<void>
  notify: (message: string) => void
}
const BlogContext = createContext<BlogContextType | null>(null)
export const useBlog = () => useContext(BlogContext)!

export function RippleMark({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <ellipse cx="24" cy="29" rx="21" ry="11" />
      <ellipse cx="24" cy="26" rx="14" ry="7.5" />
      <ellipse cx="24" cy="23" rx="6.5" ry="3.8" />
      <path d="M24 6v7" />
    </svg>
  )
}

export function Modal({
  children,
  onClose,
  className = '',
  label,
}: {
  children: ReactNode
  onClose: () => void
  className?: string
  label: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      {children}
    </dialog>
  )
}

export function DeletePostDialog({
  post,
  onClose,
  onDeleted,
}: {
  post: Post
  onClose: () => void
  onDeleted: () => void
}) {
  const { deletePost, notify } = useBlog()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const confirm = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await deletePost(post)
      notify(
        isPublicPost(post)
          ? '文章已删除，公开博客也已更新'
          : post.published
            ? '文章已删除'
            : '草稿已删除',
      )
      onDeleted()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '暂时无法删除，请稍后重试。')
      setBusy(false)
    }
  }
  return (
    <Modal
      label="确认删除文章"
      onClose={() => {
        if (!busy) onClose()
      }}
      className="delete-post-modal"
    >
      <div className="modal-heading">
        <div>
          <span className="eyebrow">A LITTLE SPACE TO LET GO</span>
          <h2>删除这篇文字？</h2>
        </div>
        <button className="icon-button" disabled={busy} onClick={onClose} aria-label="取消删除">
          <X size={19} />
        </button>
      </div>
      <p className="delete-post-title">{post.title || '未命名的文字'}</p>
      <p className="delete-post-description">
        {isPublicPost(post)
          ? '删除后，这篇文章将从后台和公开博客中移除。'
          : post.published
            ? '删除后，这篇文章及本机备份将被移除。'
            : '删除后，这篇草稿及本机备份将被移除。'}
        此操作无法撤销，重要的文字请先导出备份。
      </p>
      {error && (
        <p className="delete-post-error" role="alert">
          {error}
        </p>
      )}
      <div className="delete-post-actions">
        <button autoFocus className="button button-outline" disabled={busy} onClick={onClose}>
          保留文章
        </button>
        <button className="button button-danger" disabled={busy} onClick={() => void confirm()}>
          <Trash2 size={15} />
          {busy ? '正在删除…' : '确认删除'}
        </button>
      </div>
    </Modal>
  )
}

function Header({
  onSearch,
  onMembers,
  dark,
  onTheme,
}: {
  onSearch: () => void
  onMembers: () => void
  dark: boolean
  onTheme: () => void
}) {
  const { mode, publicOrigin } = useBlog()
  const admin = mode === 'admin'
  return (
    <header className="site-header page-width">
      <Link className="brand" to="/" aria-label="涟漪 Ripple 首页">
        <RippleMark />
        <span className="brand-name">
          涟漪<span>RIPPLE</span>
        </span>
      </Link>
      <nav className="main-nav" aria-label="主导航">
        <NavLink to="/" end>
          文字
          <span className="nav-dot" />
        </NavLink>
        <NavLink to="/notes">
          灵感
          <span className="nav-dot" />
        </NavLink>
        <NavLink to="/about">
          关于
          <span className="nav-dot" />
        </NavLink>
      </nav>
      <div className="header-actions">
        {admin && (
          <button
            className="icon-button logout-button"
            onClick={() => void logout()}
            aria-label="退出登录"
            title="退出登录"
          >
            <LogOut size={17} />
          </button>
        )}
        <button className="icon-button search-trigger" onClick={onSearch} aria-label="搜索文章">
          <Search size={19} />
          <kbd>⌘ K</kbd>
        </button>
        <span className="header-divider" />
        <button
          className="icon-button theme-toggle"
          onClick={onTheme}
          aria-label={dark ? '切换浅色模式' : '切换深色模式'}
        >
          <span className={`theme-icon ${dark ? 'hidden-icon' : ''}`}>
            <Moon size={18} />
          </span>
          <span className={`theme-icon ${dark ? '' : 'hidden-icon'}`}>
            <Sun size={18} />
          </span>
        </button>
        {admin && (
          <button
            className="icon-button"
            onClick={onMembers}
            aria-label="管理邀请码"
            title="管理邀请码"
          >
            <UsersRound size={17} />
          </button>
        )}
        {admin && (
          <a
            href={publicOrigin}
            className="text-button public-site-link"
            target="_blank"
            rel="noreferrer"
          >
            公开博客
            <ArrowUpRight size={14} />
          </a>
        )}
        {admin && (
          <Link to="/write" className="button button-dark write-button">
            <Feather size={16} />
            <span>写点什么</span>
            <Plus size={14} />
          </Link>
        )}
      </div>
    </header>
  )
}

function Hero() {
  return (
    <section className="hero" aria-label="让思绪泛起涟漪">
      <div className="hero-shade" />
      <div className="hero-content">
        <div className="hero-eyebrow">
          <span className="status-dot" />
          一处安静的互联网角落
          <span className="eyebrow-line" />
        </div>
        <h1>
          让思绪，
          <br />
          泛起<span className="hero-title-em">涟漪</span>。
        </h1>
        <p>
          记录生活的切片、设计的思考，
          <br />
          和那些不想被遗忘的微小瞬间。
        </p>
        <a href="#journal" className="button hero-button">
          随处读读
          <ArrowDown size={15} />
        </a>
      </div>
      <div className="hero-edition">
        A PERSONAL JOURNAL <span>—</span> VOL. 001
      </div>
      <div className="hero-poem">
        <span className="poem-star">✳</span>
        <p>
          Small thoughts.
          <br />
          Endless ripples.
        </p>
        <span>每一个想法，都有回响。</span>
      </div>
      <div className="hero-bottom">
        <span className="water-hint">
          <span className="tiny-ripple">◎</span>移动鼠标，让思绪流动
        </span>
      </div>
    </section>
  )
}

function PrivatePostLabel() {
  return (
    <span className="post-visibility">
      <LockKeyhole size={12} aria-hidden="true" />
      仅自己可见
    </span>
  )
}

function PostCard({ post, index, layout }: { post: Post; index: number; layout: 'grid' | 'list' }) {
  const { mode, publicOrigin } = useBlog()
  return (
    <Link
      to={`/post/${post.id}`}
      className={`post-card ${layout === 'list' ? 'post-list-item' : ''}`}
    >
      <div
        className={`post-image ${!post.image ? 'generated-cover' : ''} ${post.coverCrop ? 'has-framed-cover' : ''} ${post.category === '技术手记' ? 'code-cover' : 'garden-cover'}`}
      >
        {post.image ? (
          <img
            src={mode === 'admin' ? postMediaPath(post.image, publicOrigin) : post.image}
            alt={`${post.title}的封面`}
            loading={index < 3 ? 'eager' : 'lazy'}
            width="1100"
            height="740"
          />
        ) : (
          <>
            <RippleMark />
            <span>
              {post.category === '技术手记'
                ? 'A little code, a little poetry.'
                : 'Ideas are always growing.'}
            </span>
            <i>RIPPLE STUDIO</i>
          </>
        )}
        <span className="image-category">{post.category}</span>
        <span className="card-image-arrow">
          <ArrowUpRight size={21} />
        </span>
      </div>
      <div className="post-info">
        <div className="post-meta">
          <time dateTime={post.date}>{dateLabel(post.date)}</time>
          <span>·</span>
          {post.visibility === 'private' ? (
            <PrivatePostLabel />
          ) : (
            <span>{readMinutes(post.content)} 分钟阅读</span>
          )}
        </div>
        <h3>
          {post.title}
          <ArrowUpRight size={18} />
        </h3>
        <p>{post.excerpt}</p>
        <span className="read-link">
          读这一篇
          <ArrowRight size={14} />
        </span>
      </div>
    </Link>
  )
}

function Home() {
  const { posts, mode } = useBlog()
  const [page, setPage] = useState(1)
  const pageSize = 9
  const [category, setCategory] = useState<Category | '全部'>('全部')
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const [savedOnly, setSavedOnly] = useState(false)
  const [bookmarks] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('ripple.bookmarks.v1') || '[]')
    } catch {
      return []
    }
  })
  const published = posts.filter((p) => p.published)
  const filtered = published
    .filter(
      (p) =>
        (category === '全部' || p.category === category) &&
        (!savedOnly || bookmarks.includes(p.id)),
    )
    .sort((a, b) => b.date.localeCompare(a.date))
  const totalPages = Math.ceil(filtered.length / pageSize)
  const currentPage = Math.min(page, Math.max(1, totalPages))
  const visiblePosts = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  return (
    <main className="page-width home-page" id="main">
      <Hero />
      <div className="welcome-strip">
        <span>
          <span className="small-star">✳</span>不必匆忙，随意逛逛。
        </span>
        <p>这里收集日常，也收藏灵光。</p>
        <span className="welcome-note">
          慢慢写，慢慢生长
          <svg viewBox="0 0 50 20" aria-hidden="true">
            <path d="M2 13q12-15 20-2t24-6m-7 0h7v8" />
          </svg>
        </span>
      </div>
      <section className="journal" id="journal">
        <div className="section-heading">
          <div>
            <span className="eyebrow">THE JOURNAL</span>
            <h2>
              最近的文字<span> / {String(published.length).padStart(2, '0')}</span>
            </h2>
          </div>
          <p>一些观察，一些记录，一些尚未成形的想法。</p>
          <div className="view-switch" aria-label="文章布局">
            <button
              aria-label="网格视图"
              aria-pressed={layout === 'grid'}
              className={layout === 'grid' ? 'selected' : ''}
              onClick={() => setLayout('grid')}
            >
              <Grid2X2 size={16} />
            </button>
            <button
              aria-label="列表视图"
              aria-pressed={layout === 'list'}
              className={layout === 'list' ? 'selected' : ''}
              onClick={() => setLayout('list')}
            >
              <List size={18} />
            </button>
          </div>
        </div>
        <div className="filter-bar">
          <div className="category-tabs" aria-label="文章分类">
            {(['全部', ...categories] as const).map((c) => (
              <button
                key={c}
                className={category === c ? 'active' : ''}
                onClick={() => {
                  setCategory(c)
                  setPage(1)
                }}
                aria-pressed={category === c}
              >
                {c === '全部' ? '全部文章' : c}
                {c === '全部' && <span>{published.length}</span>}
              </button>
            ))}
          </div>
          <button
            className={`bookmark-filter ${savedOnly ? 'active' : ''}`}
            onClick={() => {
              setSavedOnly(!savedOnly)
              setPage(1)
            }}
            aria-pressed={savedOnly}
          >
            <Bookmark size={15} fill={savedOnly ? 'currentColor' : 'none'} />
            <span>收藏的文字</span>
          </button>
        </div>
        {filtered.length ? (
          <div className={`posts-grid ${layout === 'list' ? 'posts-list' : ''}`}>
            {visiblePosts.map((post, index) => (
              <PostCard key={post.id} post={post} index={index} layout={layout} />
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <Bookmark size={30} />
            <h3>{savedOnly ? '还没有收藏的文字' : '这一页，等待新的文字'}</h3>
            <p>
              {savedOnly
                ? '读文章时，点击书签就能把喜欢的文字留在这里。'
                : '试试其他分类，或改天再来读读。'}
            </p>
            <button
              className="text-button"
              onClick={() => {
                setCategory('全部')
                setSavedOnly(false)
              }}
            >
              看看全部文章
              <ArrowRight size={15} />
            </button>
          </div>
        )}
        {totalPages > 1 && (
          <nav className="post-pagination" aria-label="文章分页">
            <button
              className="text-button"
              disabled={currentPage === 1}
              onClick={() => setPage(currentPage - 1)}
            >
              <ArrowLeft size={15} />
              上一页
            </button>
            <span>
              第 {currentPage} / {totalPages} 页
            </span>
            <button
              className="text-button"
              disabled={currentPage === totalPages}
              onClick={() => setPage(currentPage + 1)}
            >
              下一页
              <ArrowRight size={15} />
            </button>
          </nav>
        )}
        <div className="journal-end">
          <span />
          <span>
            读到这里，刚刚好 <span className="end-flower">✳</span>
          </span>
          <span />
        </div>
      </section>
      {mode === 'admin' && (
        <section className="writing-invitation">
          <div className="invitation-mark">
            <RippleMark />
          </div>
          <div>
            <span className="eyebrow">MAKE A LITTLE SPACE</span>
            <h2>有些想法，值得被写下来。</h2>
            <p>不必完整，不必完美。从第一句话开始就好。</p>
          </div>
          <Link to="/write" className="button button-dark">
            开始写作
            <Feather size={16} />
          </Link>
        </section>
      )}
    </main>
  )
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const { posts } = useBlog()
  const results = useMemo(
    () =>
      posts
        .filter(
          (p) =>
            p.published &&
            `${p.title} ${p.excerpt} ${p.content} ${p.category}`
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .slice(0, 8),
    [posts, query],
  )
  return (
    <Modal label="搜索文章" onClose={onClose} className="search-modal">
      <div className="search-input-wrap">
        <Search size={21} />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="找一篇文字，或一个想法…"
          aria-label="搜索关键词"
        />
        <button className="icon-button" onClick={onClose} aria-label="关闭搜索">
          <X size={18} />
        </button>
      </div>
      <div className="search-results">
        <div className="search-caption">
          {query ? `找到 ${results.length} 篇相关文字` : '从这些文字开始'}
        </div>
        {results.map((p) => (
          <Link to={`/post/${p.id}`} key={p.id} onClick={onClose}>
            <span>
              <small>{p.category}</small>
              <strong>{p.title}</strong>
            </span>
            <ArrowUpRight size={18} />
          </Link>
        ))}
        {!results.length && (
          <div className="empty-state">
            <Waves size={28} />
            <p>还没有找到这个想法，换个词试试吧。</p>
          </div>
        )}
      </div>
      <div className="search-footer">
        <span>文字会找到它的读者。</span>
        <span>
          <kbd>esc</kbd> 关闭
        </span>
      </div>
    </Modal>
  )
}

export function Markdown({ content }: { content: string }) {
  const { mode, publicOrigin } = useBlog()
  return (
    <Suspense fallback={<p className="markdown-loading">文字正在铺开…</p>}>
      <MarkdownRenderer
        content={content}
        publicOrigin={mode === 'admin' ? publicOrigin : undefined}
      />
    </Suspense>
  )
}

function PostPage() {
  const { id } = useParams()
  const { posts, notify, mode, publicOrigin } = useBlog()
  const navigate = useNavigate()
  const post = posts.find((p) => p.id === id)
  const [saved, setSaved] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    try {
      setSaved(JSON.parse(localStorage.getItem('ripple.bookmarks.v1') || '[]').includes(id))
    } catch {
      setSaved(false)
    }
  }, [id])
  useEffect(() => {
    const onScroll = () => {
      const available = document.documentElement.scrollHeight - innerHeight
      setProgress(available > 0 ? Math.min(100, (scrollY / available) * 100) : 0)
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [id])
  if (!post || !post.published || (mode === 'public' && !isPublicPost(post))) return <NotFound />
  const privateArticle = post.visibility === 'private'
  const next = posts.filter((p) => p.published && p.id !== post.id)[0]
  const toggleSaved = () => {
    try {
      const stored: string[] = JSON.parse(localStorage.getItem('ripple.bookmarks.v1') || '[]')
      const updated = saved ? stored.filter((key) => key !== id) : [...stored, id!]
      localStorage.setItem('ripple.bookmarks.v1', JSON.stringify(updated))
      setSaved(!saved)
      notify(saved ? '已取消收藏' : '已收藏，留着慢慢读')
    } catch {
      notify('暂时无法保存收藏，请检查浏览器存储设置')
    }
  }
  const share = async () => {
    try {
      await navigator.clipboard.writeText(`${publicOrigin}/post/${encodeURIComponent(post.id)}`)
      notify('文章链接已复制')
    } catch {
      notify('无法自动复制，请复制浏览器地址栏中的链接')
    }
  }
  return (
    <main className="article-page page-width" id="main">
      <div className="reading-progress" style={{ width: `${progress}%` }} />
      <div className="article-topline">
        <Link to="/#journal" className="text-button">
          <ArrowLeft size={16} />
          回到文字
        </Link>
        <div>
          <button
            className={`icon-button ${saved ? 'is-bookmarked' : ''}`}
            onClick={toggleSaved}
            aria-label={saved ? '取消收藏' : '收藏文章'}
            aria-pressed={saved}
          >
            <Bookmark size={18} fill={saved ? 'currentColor' : 'none'} />
          </button>
          {!privateArticle && (
            <button className="icon-button" aria-label="复制文章链接" onClick={() => void share()}>
              <Share2 size={18} />
            </button>
          )}
          {mode === 'admin' && (
            <Link to={`/write/${post.id}`} className="text-button edit-article">
              <Feather size={15} />
              编辑文章
            </Link>
          )}
          {mode === 'admin' && (
            <button className="text-button delete-article" onClick={() => setDeleting(true)}>
              <Trash2 size={15} />
              删除文章
            </button>
          )}
        </div>
      </div>
      <header className="article-heading">
        <span className="category-label">{post.category}</span>
        <h1>{post.title}</h1>
        <p>{post.excerpt}</p>
        <div className="article-author">
          <span className="author-avatar">R</span>
          <span>
            Ripple<span className="author-divider">/</span>
            <time dateTime={post.date}>{dateLabel(post.date)}</time>
            <span className="meta-dot">·</span>
            {privateArticle ? <PrivatePostLabel /> : <ArticleViews postId={post.id} mode={mode} />}
          </span>
        </div>
      </header>
      {post.image && (
        <img
          className={`article-cover${post.coverCrop ? ' is-framed' : ''}`}
          src={mode === 'admin' ? postMediaPath(post.image, publicOrigin) : post.image}
          alt={`${post.title}的封面`}
        />
      )}
      <article className="prose reading-prose">
        <Markdown content={post.content} />
        <div className="article-signoff">
          <RippleMark />
          <span>写于日常，留给未来。</span>
        </div>
      </article>
      <div className="article-bottom">
        <span>谢谢你，读到这里。</span>
        <button
          className={`button ${saved ? 'button-dark' : 'button-outline'}`}
          onClick={toggleSaved}
        >
          <Bookmark size={16} fill={saved ? 'currentColor' : 'none'} />
          {saved ? '已收藏' : '收藏这篇文字'}
        </button>
      </div>
      {next && (
        <Link className="next-post" to={`/post/${next.id}`}>
          <span>
            <small>再读一篇</small>
            <h2>{next.title}</h2>
          </span>
          <ArrowRight size={26} />
        </Link>
      )}
      {deleting && (
        <DeletePostDialog
          post={post}
          onClose={() => setDeleting(false)}
          onDeleted={() => navigate('/', { replace: true })}
        />
      )}
    </main>
  )
}

const notes = [
  {
    date: '10.14',
    text: '今天发现，阳光在下午四点经过书桌。以前怎么没有注意到呢。',
    tag: '日常的缝隙',
    color: 'sage',
  },
  {
    date: '10.11',
    text: '「设计不是添加细节，而是找到事物本来该有的样子。」\n\n记下来，慢慢体会。',
    tag: '关于设计',
    color: 'cream',
  },
  {
    date: '10.07',
    text: '想做一个没有红点、没有推送、没有无限滚动的地方。\n\n让每一次到访，都是自己的选择。',
    tag: '一个小小的念头',
    color: 'pink',
  },
  {
    date: '10.02',
    text: '秋天真是适合散步的季节。\n风有形状，光有温度，时间也愿意慢一点。',
    tag: '季节来信',
    color: 'cream',
  },
  {
    date: '09.28',
    text: '不必等到想清楚才开始写。\n有时候，写下来，就是想清楚的过程。',
    tag: '写作这件小事',
    color: 'sage',
  },
  {
    date: '09.23',
    text: '最近的快乐：\n一本没读完的书，一杯刚好温热的茶，和一个没有安排的下午。',
    tag: '微小而确切',
    color: 'pink',
  },
]

function NotesPage() {
  return (
    <main className="page-width notes-page" id="main">
      <div className="inner-page-heading">
        <span className="eyebrow">IN BETWEEN THE LINES</span>
        <h1>
          灵光，偶尔一现<span>✳</span>
        </h1>
        <p>还没长成文章的小念头，也值得拥有一片土壤。</p>
      </div>
      <div className="notes-grid">
        {notes.map((note, i) => (
          <article className={`note-card note-${note.color}`} key={i}>
            <div className="note-top">
              <Sparkles size={17} />
              <time>{note.date} / 2026</time>
            </div>
            <p>{note.text}</p>
            <span className="note-tag"># {note.tag}</span>
          </article>
        ))}
      </div>
      <div className="notes-ending">
        <span>…</span>
        <p>有新的想法时，再来这里坐坐。</p>
      </div>
    </main>
  )
}

function AboutPage() {
  return (
    <main className="page-width about-page" id="main">
      <div className="about-picture">
        <img src="/images/forest.jpg" alt="阳光穿过森林" />
        <div className="about-picture-caption">
          <RippleMark />
          <span>
            A small corner.
            <br />A world of thoughts.
          </span>
        </div>
      </div>
      <article className="about-content">
        <span className="eyebrow">ABOUT RIPPLE</span>
        <h1>
          很高兴，
          <br />
          在这里遇见你。
        </h1>
        <p className="about-lead">一个写代码、做设计，也喜欢发呆的人。</p>
        <p>
          我相信，生活里有很多值得被记录的小事。一次散步时看到的光，一本书里遇见的句子，或是突然浮现的一个想法。
        </p>
        <p>
          于是有了「涟漪」。它是一座个人的数字花园，收集生活的切片、设计的思考，和那些暂时还没有答案的问题。
        </p>
        <blockquote>
          写作不是为了被看见，
          <br />
          是为了更清楚地看见自己。
        </blockquote>
        <p>
          这里没有固定的更新频率。如果你恰好路过，希望这些文字能让你停下来，喝一口茶，给思绪留一点空间。
        </p>
        <div className="about-signature">
          Ripple<span>保持好奇，慢慢生长。</span>
        </div>
        <Link to="/" className="text-button">
          去读一些文字
          <ArrowUpRight size={16} />
        </Link>
      </article>
    </main>
  )
}

function Footer() {
  const { posts, notify, publicOrigin } = useBlog()
  const downloadRss = () => {
    const escape = (text: string) =>
      text.replace(
        /[<>&"']/g,
        (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!,
      )
    const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>涟漪 Ripple</title><link>${escape(publicOrigin)}</link><description>生活的切片，思绪的回响。</description>${posts
      .filter(isPublicPost)
      .map(
        (p) =>
          `<item><title>${escape(p.title)}</title><link>${escape(`${publicOrigin}/post/${encodeURIComponent(p.id)}`)}</link><guid>${escape(`${publicOrigin}/post/${encodeURIComponent(p.id)}`)}</guid><description>${escape(p.excerpt)}</description><pubDate>${new Date(`${p.date}T12:00:00+08:00`).toUTCString()}</pubDate></item>`,
      )
      .join('')}</channel></rss>`
    const url = URL.createObjectURL(new Blob([xml], { type: 'application/rss+xml;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'ripple-feed.xml'
    a.click()
    URL.revokeObjectURL(url)
    notify('RSS 文件已导出，包含当前公开的文章')
  }
  return (
    <footer className="site-footer page-width">
      <div className="footer-top">
        <Link to="/" className="brand footer-brand">
          <RippleMark />
          <span className="brand-name">
            涟漪<span>RIPPLE</span>
          </span>
        </Link>
        <p>文字落下的地方，总会有回响。</p>
        <button className="text-button" onClick={downloadRss}>
          <Rss size={14} />
          导出 RSS
          <ArrowUpRight size={13} />
        </button>
      </div>
      <div className="footer-bottom">
        <span>
          © {new Date().getFullYear()} Ripple<span className="footer-separator">·</span>
          用热爱，慢慢构建。
        </span>
        <span>
          Stay curious. Stay a little longer.
          <span className="footer-dot" />
        </span>
        <a href="#top" className="back-top" aria-label="回到顶部">
          回到顶部 <ArrowUpRight size={13} />
        </a>
      </div>
    </footer>
  )
}

function NotFound() {
  return (
    <main className="not-found" id="main">
      <RippleMark />
      <span className="eyebrow">404 · A QUIET DETOUR</span>
      <h1>这片水面，还没有文字。</h1>
      <p>可能走了一点远路，回到熟悉的地方吧。</p>
      <Link to="/" className="button button-dark">
        <ArrowLeft size={16} />
        回到首页
      </Link>
    </main>
  )
}

export default function App({ mode = 'admin' }: { mode?: SiteMode }) {
  const admin = mode === 'admin'
  const [posts, setPosts] = useState<Post[]>(() => (admin ? readLocalPosts() : []))
  const postsRef = useRef(posts)
  postsRef.current = posts
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [publicOrigin, setPublicOrigin] = useState(location.origin)
  const [search, setSearch] = useState(false)
  const [membersOpen, setMembersOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem('ripple.theme') === 'dark'
    } catch {
      return false
    }
  })
  const route = useLocation()
  const navigate = useNavigate()
  const isEditor = admin && route.pathname.startsWith('/write')
  useEffect(() => {
    if (!admin) return
    const check = async () => {
      try {
        const response = await fetch('/api/auth/session', { cache: 'no-store' })
        if (response.status === 401)
          location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search))
      } catch {
        /* Keep unsaved drafts available during temporary network loss. */
      }
    }
    const timer = window.setInterval(() => void check(), 60_000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [admin])
  const notify = useCallback((message: string) => setToast(message), [])
  const backup = useCallback(
    (updated: Post[]) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated))
      } catch {
        notify('文章已保存到服务器，本机空间不足，请导出 Markdown 留存备份')
      }
    },
    [notify],
  )
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError('')
    const load = async () => {
      try {
        const [loaded, origin] = await Promise.all([
          (async () => {
            if (admin) await importLocalPosts()
            return fetchPosts(mode)
          })(),
          fetchPublicOrigin(mode).catch(() => location.origin),
        ])
        if (cancelled) return
        postsRef.current = loaded
        setPosts(loaded)
        setPublicOrigin(origin)
        if (admin) {
          markPostsMigrated()
          backup(loaded)
        }
      } catch (error) {
        if (!cancelled)
          setLoadError(
            error instanceof Error ? error.message : '文章暂时未能加载，请检查网络后重试。',
          )
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [admin, mode, loadAttempt, backup])
  const savePost = useCallback(
    async (post: Post) => {
      if (!admin) throw new Error('请在博客后台修改文章。')
      const saved = await putPost(post)
      const current = postsRef.current
      const updated = current.some((p) => p.id === saved.id)
        ? current.map((p) => (p.id === saved.id ? saved : p))
        : [saved, ...current]
      postsRef.current = updated
      setPosts(updated)
      backup(updated)
      return saved
    },
    [admin, backup],
  )
  const deletePost = useCallback(
    async (post: Post) => {
      if (!admin) throw new Error('请在博客后台删除文章。')
      await removePost(post)
      const updated = postsRef.current.filter((p) => p.id !== post.id)
      postsRef.current = updated
      setPosts(updated)
      backup(updated)
      try {
        const drafts: Post[] = JSON.parse(localStorage.getItem('ripple.drafts.v1') || '[]')
        if (Array.isArray(drafts))
          localStorage.setItem(
            'ripple.drafts.v1',
            JSON.stringify(drafts.filter((p) => p.id !== post.id)),
          )
        if (localStorage.getItem('ripple.active-draft.v1') === post.id)
          localStorage.removeItem('ripple.active-draft.v1')
      } catch {
        /* Server deletion is already durable; its tombstone prevents reimport. */
      }
    },
    [admin, backup],
  )
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    try {
      localStorage.setItem('ripple.theme', dark ? 'dark' : 'light')
    } catch {
      /* Theme still works without storage. */
    }
  }, [dark])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setSearch((s) => !s)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (route.hash === '#journal') {
      requestAnimationFrame(() =>
        document.getElementById('journal')?.scrollIntoView({ behavior: 'instant' }),
      )
    } else if (!route.hash) window.scrollTo({ top: 0, behavior: 'instant' })
  }, [route.pathname, route.hash])
  const pageTitle = posts.find((p) => route.pathname === `/post/${p.id}`)?.title
  useEffect(() => {
    document.title = pageTitle
      ? `${pageTitle} — 涟漪 Ripple`
      : isEditor
        ? '写点什么 — 涟漪 Ripple'
        : '涟漪 Ripple — 让思绪，泛起涟漪。'
  }, [pageTitle, isEditor])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3600)
    return () => clearTimeout(timer)
  }, [toast])
  const value = useMemo(
    () => ({ posts, mode, publicOrigin, savePost, deletePost, notify }),
    [posts, mode, publicOrigin, savePost, deletePost, notify],
  )
  return (
    <BlogContext.Provider value={value}>
      <div
        className={
          route.pathname === '/'
            ? 'home-water'
            : isEditor
              ? 'inner-water writing-water'
              : 'inner-water'
        }
      >
        <Water mode={route.pathname === '/' ? 'home' : isEditor ? 'writing' : 'light'} />
        <div id="top" />
        <a className="skip-link" href="#main">
          跳到正文
        </a>
        {!isEditor && (
          <Header
            onSearch={() => setSearch(true)}
            onMembers={() => setMembersOpen(true)}
            dark={dark}
            onTheme={() => setDark((v) => !v)}
          />
        )}
        <Suspense
          fallback={
            <div className="page-loading">
              <RippleMark />
              <span>给思绪一点空间…</span>
            </div>
          }
        >
          {loadError && (
            <div className="posts-load-error page-width" role="alert">
              <p>
                {admin ? `${loadError} 本机草稿仍可继续编辑。` : '文字暂时未能加载，请稍后重试。'}
              </p>
              <button className="text-button" onClick={() => setLoadAttempt((v) => v + 1)}>
                重新加载
                <ArrowRight size={14} />
              </button>
            </div>
          )}
          {loading ? (
            <main className="page-loading" id="main">
              <RippleMark />
              <span>文字正在铺开…</span>
            </main>
          ) : (
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/post/:id" element={<PostPage />} />
              <Route path="/notes" element={<NotesPage />} />
              <Route path="/about" element={<AboutPage />} />
              {admin && <Route path="/write" element={<EditorPage />} />}
              {admin && <Route path="/write/:id" element={<EditorPage />} />}
              <Route path="*" element={<NotFound />} />
            </Routes>
          )}
        </Suspense>
        {!isEditor && <Footer />}
        <Suspense fallback={null}>
          <MusicPlayer publicMode={!admin} />
        </Suspense>
        {search && <SearchDialog onClose={() => setSearch(false)} />}
        {admin && membersOpen && (
          <Suspense fallback={null}>
            <MembersAdmin onClose={() => setMembersOpen(false)} />
          </Suspense>
        )}
        <div className={`toast ${toast ? 'toast-visible' : ''}`} role="status">
          <Check size={16} />
          {toast}
        </div>
        {admin && (
          <button className="mobile-write" onClick={() => navigate('/write')} aria-label="写新文章">
            <Feather size={21} />
          </button>
        )}
      </div>
    </BlogContext.Provider>
  )
}

async function logout() {
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' })
    if (response.ok) location.replace('/login')
    else window.alert('暂时无法退出，请刷新后重试')
  } catch {
    window.alert('连接中断，请检查网络后重试')
  }
}
