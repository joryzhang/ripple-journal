import { useEffect, useState } from 'react'
import type { SiteMode } from '../posts-client'

type ViewState = {
  postId: string
  mode: SiteMode
  status: 'loading' | 'loaded' | 'unavailable'
  views?: number
}

const countExplanation =
  '访问量自该功能上线起统计；同一浏览器对同一篇文章 30 分钟内计 1 次，后台查看不计入。'
const numberFormat = new Intl.NumberFormat('zh-CN')

export default function ArticleViews({ postId, mode }: { postId: string; mode: SiteMode }) {
  const [state, setState] = useState<ViewState>({ postId, mode, status: 'loading' })

  useEffect(() => {
    let active = true
    let requestId = 0
    let controller: AbortController | undefined
    let recorded = false
    const endpoint = `/api/posts/${encodeURIComponent(postId)}/views`
    const isForeground = () =>
      document.visibilityState === 'visible' &&
      !(document as Document & { prerendering?: boolean }).prerendering
    const removeListeners = () => {
      document.removeEventListener('visibilitychange', onForeground)
      document.removeEventListener('prerenderingchange', onForeground)
    }
    const waitForForeground = () => {
      if (!active) return
      recorded = false
      document.addEventListener('visibilitychange', onForeground)
      document.addEventListener('prerenderingchange', onForeground)
    }
    const requestViews = async (method: 'GET' | 'POST') => {
      const currentRequest = ++requestId
      controller?.abort()
      const requestController = new AbortController()
      controller = requestController
      const fetchViews = async (requestMethod: 'GET' | 'POST') => {
        const response = await fetch(endpoint, {
          method: requestMethod,
          credentials: 'same-origin',
          cache: 'no-store',
          signal: requestController.signal,
        })
        if (!response.ok) throw new Error('Views unavailable')
        const data: unknown = await response.json()
        const views = data && typeof data === 'object' && 'views' in data ? data.views : undefined
        if (typeof views !== 'number' || !Number.isSafeInteger(views) || views < 0)
          throw new Error('Invalid view count')
        return {
          views,
          needsConfirmation:
            typeof data === 'object' &&
            data !== null &&
            'needsConfirmation' in data &&
            data.needsConfirmation === true,
        }
      }
      const recordVisit = async () => {
        // A tab can become hidden while waiting for another tab's initialization lock.
        if (!isForeground()) {
          waitForForeground()
          return fetchViews('GET')
        }
        const result = await fetchViews('POST')
        if (!result.needsConfirmation) return result
        if (!isForeground()) {
          waitForForeground()
          return result
        }
        // Confirm the HttpOnly visitor cookie once; blocked cookies must not cause a retry loop.
        return fetchViews('POST')
      }
      try {
        const { views } =
          method === 'GET'
            ? await fetchViews('GET')
            : navigator.locks
              ? await navigator.locks.request(
                  'ripple-visitor-initialization',
                  { signal: requestController.signal },
                  recordVisit,
                )
              : await recordVisit()
        if (active && currentRequest === requestId)
          setState({ postId, mode, status: 'loaded', views })
      } catch {
        if (active && currentRequest === requestId && !requestController.signal.aborted)
          setState({ postId, mode, status: 'unavailable' })
      }
    }
    function onForeground() {
      if (!active || recorded || !isForeground()) return
      recorded = true
      removeListeners()
      void requestViews('POST')
    }

    setState({ postId, mode, status: 'loading' })
    if (mode === 'public' && isForeground()) {
      onForeground()
    } else {
      void requestViews('GET')
      if (mode === 'public') waitForForeground()
    }

    return () => {
      active = false
      controller?.abort()
      removeListeners()
    }
  }, [postId, mode])

  const status = state.postId === postId && state.mode === mode ? state.status : 'loading'
  return (
    <span className="article-views" role="status" aria-atomic="true" title={countExplanation}>
      {status === 'loaded'
        ? `${numberFormat.format(state.views!)} 次访问`
        : status === 'unavailable'
          ? '访问量暂不可用'
          : '访问量加载中'}
    </span>
  )
}
