import { useEffect, useRef, useState } from 'react'
import { Check, Copy, LoaderCircle, Plus, RefreshCw, Ticket, X } from 'lucide-react'
import { Modal } from '../App'
import './members-admin.css'

type Invite = {
  id: string
  createdAt: string | number
  expiresAt: string | number
  used: boolean
  revoked: boolean
}
type CreatedInvite = Omit<Invite, 'used' | 'revoked'> & { code: string }

async function request<T>(path: string, signal: AbortSignal, method = 'GET'): Promise<T> {
  const response = await fetch(`/api/member-invites${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
    body: method === 'POST' ? '{}' : undefined,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
        (response.status === 401
          ? '后台登录已过期，请重新登录后管理邀请码。'
          : response.status === 403
            ? '当前账号没有管理邀请码的权限。'
            : '暂时无法管理邀请码，请稍后重试。'),
    )
  }
  return data as T
}

function dateLabel(value: string | number) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function inviteState(invite: Invite) {
  if (invite.revoked) return { label: '已撤销', active: false }
  if (invite.used) return { label: '已使用', active: false }
  if (new Date(invite.expiresAt).getTime() <= Date.now()) {
    return { label: '已过期', active: false }
  }
  return { label: '待使用', active: true }
}

export default function MembersAdmin({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Invite[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [created, setCreated] = useState<CreatedInvite | null>(null)
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState('')
  const controllers = useRef(new Set<AbortController>())
  const codeInput = useRef<HTMLInputElement>(null)
  const pending = loading || !!busy

  const load = async (signal: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const result = await request<{ items: Invite[] }>('', signal)
      if (!signal.aborted) setItems(result.items)
    } catch (reason) {
      if (!signal.aborted) {
        setError(reason instanceof Error ? reason.message : '邀请码列表加载失败，请重试。')
      }
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    const currentControllers = controllers.current
    currentControllers.add(controller)
    void load(controller.signal).finally(() => currentControllers.delete(controller))
    return () => {
      for (const pendingController of currentControllers) pendingController.abort()
      currentControllers.clear()
    }
  }, [])

  const refresh = () => {
    if (pending) return
    const controller = new AbortController()
    controllers.current.add(controller)
    void load(controller.signal).finally(() => controllers.current.delete(controller))
  }

  const generate = async () => {
    if (pending) return
    const controller = new AbortController()
    controllers.current.add(controller)
    setBusy('create')
    setError('')
    setNotice('')
    try {
      const { invite } = await request<{ invite: CreatedInvite }>('', controller.signal, 'POST')
      if (controller.signal.aborted) return
      setCreated(invite)
      setCopied(false)
      setItems((current) => [
        {
          id: invite.id,
          createdAt: invite.createdAt,
          expiresAt: invite.expiresAt,
          used: false,
          revoked: false,
        },
        ...current,
      ])
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '邀请码生成失败，请重试。')
      }
    } finally {
      controllers.current.delete(controller)
      if (!controller.signal.aborted) setBusy('')
    }
  }

  const revoke = async (invite: Invite) => {
    if (pending || !inviteState(invite).active) return
    const controller = new AbortController()
    controllers.current.add(controller)
    setBusy(invite.id)
    setError('')
    setNotice('')
    try {
      await request<{ ok: true }>(`/${encodeURIComponent(invite.id)}`, controller.signal, 'DELETE')
      if (controller.signal.aborted) return
      setItems((current) =>
        current.map((item) => (item.id === invite.id ? { ...item, revoked: true } : item)),
      )
      if (created?.id === invite.id) setCreated(null)
      setNotice('邀请码已撤销，无法再用于注册。')
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '邀请码撤销失败，请重试。')
      }
    } finally {
      controllers.current.delete(controller)
      if (!controller.signal.aborted) setBusy('')
    }
  }

  const copy = async () => {
    if (!created) return
    setError('')
    try {
      await navigator.clipboard.writeText(created.code)
      setCopied(true)
      setNotice('邀请码已复制。')
    } catch {
      codeInput.current?.focus()
      codeInput.current?.select()
      setError('浏览器未允许复制，请长按或选中邀请码手动复制。')
    }
  }

  return (
    <Modal
      label="管理会员邀请码"
      className="members-admin-modal"
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      <div className="modal-heading">
        <div>
          <span className="eyebrow">A SMALL INVITATION</span>
          <h2>邀朋友来坐坐</h2>
        </div>
        <button
          className="icon-button"
          type="button"
          onClick={onClose}
          disabled={!!busy}
          aria-label="关闭邀请码管理"
        >
          <X size={19} />
        </button>
      </div>
      <p className="members-admin-intro">
        生成邀请码，邀请朋友注册会员。每个邀请码 7 天内有效，仅可使用一次。
      </p>
      <div className="members-admin-toolbar">
        <button
          type="button"
          className="button button-dark"
          disabled={pending}
          onClick={() => void generate()}
        >
          {busy === 'create' ? (
            <LoaderCircle size={15} className="members-admin-spinner" />
          ) : (
            <Plus size={15} />
          )}
          {busy === 'create' ? '正在生成…' : '生成邀请码'}
        </button>
        <button
          type="button"
          className="members-admin-refresh"
          onClick={refresh}
          disabled={pending}
          aria-label="刷新邀请码列表"
        >
          <RefreshCw size={14} className={loading ? 'members-admin-spinner' : ''} />
          刷新列表
        </button>
      </div>
      {created && (
        <section className="members-admin-created" aria-label="新生成的邀请码">
          <div className="members-admin-created-heading">
            <Ticket size={16} />
            <strong>这份邀请，请保存好</strong>
          </div>
          <p>邀请码仅在此展示一次，关闭窗口后无法再次查看。请先复制保存，再发送给朋友。</p>
          <div className="members-admin-code-row">
            <input
              ref={codeInput}
              aria-label="新邀请码"
              readOnly
              value={created.code}
              onFocus={(event) => event.currentTarget.select()}
              spellCheck={false}
            />
            <button type="button" className="button button-outline" onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? '已复制' : '复制'}
            </button>
          </div>
          <small>{dateLabel(created.expiresAt)} 到期 · 单次有效</small>
        </section>
      )}
      {error && (
        <p className="members-admin-error" role="alert">
          {error}
        </p>
      )}
      <p className="members-admin-notice" role="status" aria-live="polite">
        {notice}
      </p>
      <div className="members-admin-list-heading">
        <h3>邀请记录</h3>
        <span>{items.length} 份邀请</span>
      </div>
      {loading ? (
        <p className="members-admin-empty" role="status">
          正在读取邀请记录…
        </p>
      ) : items.length ? (
        <ul className="members-admin-list" aria-label="邀请记录">
          {items.map((invite) => {
            const state = inviteState(invite)
            return (
              <li key={invite.id}>
                <div className="members-admin-invite-details">
                  <span className={`members-admin-state ${state.active ? 'is-active' : ''}`}>
                    {state.label}
                  </span>
                  <span>创建于 {dateLabel(invite.createdAt)}</span>
                  <small>{dateLabel(invite.expiresAt)} 到期</small>
                </div>
                {state.active && (
                  <button
                    type="button"
                    className="members-admin-revoke"
                    disabled={pending}
                    onClick={() => void revoke(invite)}
                    aria-label={`撤销 ${dateLabel(invite.createdAt)} 创建的邀请码`}
                  >
                    {busy === invite.id ? '正在撤销…' : '撤销'}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="members-admin-empty">
          {error
            ? '列表暂时不可用，请点击刷新重试。'
            : '还没有发出邀请。生成一份，留给想邀请的人。'}
        </p>
      )}
    </Modal>
  )
}
