import { useState } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Eye, EyeOff, LockKeyhole, LoaderCircle } from 'lucide-react'
import Water from './components/Water'
import './styles.css'
import './login.css'

function Login() {
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return
    setError('')
    setPending(true)
    const form = new FormData(event.currentTarget)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error?.message || '暂时无法登录，请稍后重试')
        return
      }
      const next = new URLSearchParams(location.search).get('next') || '/'
      location.replace(
        /^\/(?!\/)/.test(next) && !next.includes('\\') && !next.startsWith('/login') ? next : '/',
      )
    } catch {
      setError('连接暂时中断，请检查网络后重试')
    } finally {
      setPending(false)
    }
  }
  return (
    <main className="login-page" id="main">
      <Water mode="login" />
      <header className="login-header">
        <a className="brand" href="/login" aria-label="涟漪 Ripple">
          <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
            <ellipse cx="24" cy="29" rx="21" ry="11" />
            <ellipse cx="24" cy="26" rx="14" ry="7.5" />
            <ellipse cx="24" cy="23" rx="6.5" ry="3.8" />
            <path d="M24 6v7" />
          </svg>
          <span className="brand-name">
            涟漪<span>RIPPLE</span>
          </span>
        </a>
        <span className="login-edition">A QUIET PLACE FOR YOUR THOUGHTS</span>
      </header>
      <div className="login-layout">
        <section className="login-poetry" aria-label="每个想法，都有回响">
          <span className="login-eyebrow">
            <i /> 留一片安静，给自己
          </span>
          <h1>
            一念落下，
            <br />
            万物回响。
          </h1>
          <p>
            Some thoughts deserve
            <br />
            <em>a place to stay.</em>
          </p>
          <span className="login-caption">记录生活，也慢慢遇见自己。</span>
        </section>
        <section className="login-card" aria-labelledby="login-title">
          <span className="login-card-overline">
            YOUR PERSONAL JOURNAL <span>01 / ∞</span>
          </span>
          <span className="login-welcome">WELCOME BACK</span>
          <h2 id="login-title">好久不见。</h2>
          <p className="login-intro">水面依然平静，思绪等你继续。</p>
          <form onSubmit={submit} aria-label="登录" aria-busy={pending}>
            <label htmlFor="username">
              用户名 <span>USERNAME</span>
            </label>
            <input
              id="username"
              name="username"
              autoComplete="username"
              required
              maxLength={128}
              placeholder="你的名字"
              disabled={pending}
            />
            <label htmlFor="password">
              密码 <span>PASSWORD</span>
            </label>
            <div className="login-password">
              <input
                id="password"
                name="password"
                type={visible ? 'text' : 'password'}
                autoComplete="current-password"
                required
                maxLength={256}
                placeholder="开启这片安静的水面"
                disabled={pending}
                aria-describedby={error ? 'login-error' : undefined}
              />
              <button
                type="button"
                className="icon-button"
                onClick={() => setVisible((v) => !v)}
                aria-label={visible ? '隐藏密码' : '显示密码'}
                aria-pressed={visible}
              >
                {visible ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            <div className="login-error" id="login-error" role="alert">
              {error}
            </div>
            <button className="login-submit" type="submit" disabled={pending}>
              <span>{pending ? '正在回到涟漪…' : '回到涟漪'}</span>
              {pending ? (
                <LoaderCircle size={18} className="login-spinner" />
              ) : (
                <ArrowRight size={18} />
              )}
            </button>
          </form>
          <div className="login-private">
            <LockKeyhole size={12} />
            <span>一处只属于你的文字角落</span>
          </div>
        </section>
      </div>
      <footer className="login-footer">
        <span>© {new Date().getFullYear()} RIPPLE</span>
        <span>Small thoughts. Endless ripples.</span>
        <span>让思绪，自由流淌。</span>
      </footer>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<Login />)
