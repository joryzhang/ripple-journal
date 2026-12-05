import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'

export type Member = { id: string; username: string; expiresAt: number | string }

export default function MemberAuth({
  onAuthenticated,
}: {
  onAuthenticated: (member: Member) => void
}) {
  const [register, setRegister] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const abort = new AbortController()
    pending.current = abort
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/member/${register ? 'register' : 'login'}`, {
        method: 'POST',
        credentials: 'same-origin',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
          ...(register ? { invite: invite.trim() } : {}),
        }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error?.message || '暂时无法登录，请稍后重试')
      if (!abort.signal.aborted) {
        setPassword('')
        setInvite('')
        onAuthenticated(result as Member)
      }
    } catch (cause) {
      if (!abort.signal.aborted)
        setError(cause instanceof Error ? cause.message : '连接暂时中断，请稍后重试')
    } finally {
      if (!abort.signal.aborted) setBusy(false)
    }
  }
  return (
    <section className="music-member-auth" aria-label="音乐会员登录">
      <h3>{register ? '用一份邀请，留在这里' : '登录后，听一会儿'}</h3>
      <p>文章可以随意阅读。登录会员后，再连接自己的网易云音乐。</p>
      <div className="music-member-tabs" aria-label="会员账户操作">
        <button
          type="button"
          aria-pressed={!register}
          disabled={busy}
          onClick={() => {
            setRegister(false)
            setError('')
          }}
        >
          会员登录
        </button>
        <button
          type="button"
          aria-pressed={register}
          disabled={busy}
          onClick={() => {
            setRegister(true)
            setError('')
          }}
        >
          邀请码注册
        </button>
      </div>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy}>
          <label>
            用户名
            <input
              aria-label="会员用户名"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              minLength={3}
              maxLength={32}
              pattern={'[\\p{Script=Han}a-zA-Z0-9_\\-]{3,32}'}
              required
            />{' '}
          </label>
          <label>
            密码
            <input
              aria-label="会员密码"
              type="password"
              autoComplete={register ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={12}
              maxLength={128}
              required
            />
          </label>
          {register && (
            <>
              <label>
                邀请码
                <input
                  aria-label="邀请码"
                  value={invite}
                  onChange={(event) => setInvite(event.target.value)}
                  autoComplete="off"
                  required
                  maxLength={128}
                />
              </label>
              <small>用户名 3–32 位，可用中英文、数字、_、-；密码至少 12 位。</small>
            </>
          )}
          {error && (
            <p className="music-member-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="music-primary">
            {busy ? (
              <LoaderCircle size={15} className="music-loading-icon" />
            ) : (
              <ArrowRight size={15} />
            )}
            {busy ? '正在连接…' : register ? '注册并登录' : '登录会员'}
          </button>
        </fieldset>
      </form>
    </section>
  )
}
