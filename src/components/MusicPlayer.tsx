import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  Disc3,
  LoaderCircle,
  LogOut,
  Music2,
  Pause,
  Play,
  QrCode,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
  Waves,
  X,
} from 'lucide-react'
import './music-player.css'
import MemberAuth from './MemberAuth'
import type { Member } from './MemberAuth'

type Profile = { id: string | number; nickname: string; avatarUrl?: string }
type Playlist = { id: string | number; name: string; coverUrl?: string; trackCount: number }
type Track = {
  id: string | number
  name: string
  artists: string
  album: string
  coverUrl?: string
  durationMs: number
}
type Page<T> = { items: T[]; hasMore: boolean; nextOffset: number }
type Quality = 'lossless' | 'hires' | 'exhigh' | 'jyeffect' | 'jymaster' | 'sky' | 'vivid'
type Playback = {
  url: string
  quality: string
  bitrate: number
  format: string
  trial: boolean
  durationMs?: number
  delivery?: 'direct' | 'proxy'
}
type Login = { loginId: string; qrImage: string; expiresAt: number | string }
type Queue = { items: Track[]; playlist: Playlist; hasMore: boolean; nextOffset: number }

class MusicError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

async function request<T>(
  path: string,
  signal: AbortSignal,
  body?: unknown,
  scope = 'music',
): Promise<T> {
  const response = await fetch(`/api/${scope}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new MusicError(
      data?.error?.code || 'UNAVAILABLE',
      data?.error?.message || '暂时连接不上音乐，请稍后再试',
    )
  }
  return data as T
}

function timeLabel(seconds: number) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const qualityNames: Record<string, string> = {
  standard: '标准',
  higher: '较高',
  exhigh: '极高',
  lossless: '无损',
  hires: 'Hi-Res',
  jyeffect: '高清臻音',
  jymaster: '超清母带',
  sky: '沉浸环绕声',
  vivid: '臻音全景声',
}

function qualityLabel(playback: Playback) {
  const bitrate = playback.bitrate > 0 ? `${Math.round(playback.bitrate / 1000)} kbps` : ''
  return [
    qualityNames[playback.quality] || playback.quality,
    playback.format?.toUpperCase(),
    bitrate,
  ]
    .filter(Boolean)
    .join(' · ')
}

const TrackList = memo(function TrackList({
  tracks,
  activeId,
  pendingId,
  onSelect,
}: {
  tracks: Track[]
  activeId?: string | number
  pendingId?: string | number
  onSelect: (track: Track) => void
}) {
  return (
    <div className="music-track-list">
      {tracks.map((track, index) => (
        <button
          key={track.id}
          type="button"
          className={`music-track ${track.id === activeId ? 'is-current' : ''}`}
          onClick={() => onSelect(track)}
          aria-label={`播放 ${track.name}，${track.artists}`}
          aria-current={track.id === activeId ? 'true' : undefined}
        >
          <span className="music-track-number">
            {track.id === pendingId ? (
              <LoaderCircle className="music-loading-icon" size={14} />
            ) : track.id === activeId ? (
              <Music2 size={14} />
            ) : (
              String(index + 1).padStart(2, '0')
            )}
          </span>
          <span className="music-track-copy">
            <strong>{track.name}</strong>
            <small>{track.artists || track.album}</small>
          </span>
          <span className="music-track-duration">{timeLabel(track.durationMs / 1000)}</span>
        </button>
      ))}
    </div>
  )
})

const directPlaybackError = '音源暂时无法直连，请换首歌或切换音质，也可前往网易云官方客户端收听'
function isOfficialAudioUrl(source: URL, raw: string) {
  const authority = /^https:\/\/([^/?#]+)/i.exec(raw)?.[1]
  return (
    source.protocol === 'https:' &&
    !source.username &&
    !source.password &&
    !source.port &&
    authority?.toLowerCase() === source.hostname.toLowerCase() &&
    (source.hostname.endsWith('.music.126.net') || source.hostname.endsWith('.music.163.com'))
  )
}

export default function MusicPlayer({ publicMode = false }: { publicMode?: boolean }) {
  const [open, setOpen] = useState(false)
  const [member, setMember] = useState<Member | null>(null)
  const [memberStatus, setMemberStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    publicMode ? 'idle' : 'ready',
  )
  const [memberLoggingOut, setMemberLoggingOut] = useState(false)
  const [memberLogoutFailed, setMemberLogoutFailed] = useState(false)
  const [connected, setConnected] = useState(false)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [error, setError] = useState('')
  const [siteExpired, setSiteExpired] = useState(false)
  const [login, setLogin] = useState<Login | null>(null)
  const [loginState, setLoginState] = useState<'waiting' | 'scanned' | 'expired'>('waiting')
  const [loginBusy, setLoginBusy] = useState(false)
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [playlistPage, setPlaylistPage] = useState({ hasMore: false, nextOffset: 0 })
  const [playlistsLoaded, setPlaylistsLoaded] = useState(false)
  const [listBusy, setListBusy] = useState(false)
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null)
  const [tracks, setTracks] = useState<Track[]>([])
  const [trackPage, setTrackPage] = useState({ hasMore: false, nextOffset: 0 })
  const [tracksBusy, setTracksBusy] = useState(false)
  const [trackError, setTrackError] = useState(false)
  const [track, setTrack] = useState<Track | null>(null)
  const [playback, setPlayback] = useState<Playback | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pendingId, setPendingId] = useState<string | number>()
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [quality, setQuality] = useState<Quality>('lossless')
  const [waterPlaying, setWaterPlaying] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const volumeRef = useRef(volume)
  const waterRef = useRef<AudioContext | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const controllers = useRef(new Set<AbortController>())
  const switchController = useRef<AbortController | null>(null)
  const tracksController = useRef<AbortController | null>(null)
  const queueRef = useRef<Queue | null>(null)
  const switchSequence = useRef(0)
  const loadStatusRef = useRef(false)
  const mountedRef = useRef(true)

  const controller = useCallback(() => {
    const value = new AbortController()
    controllers.current.add(value)
    return value
  }, [])

  const stopWater = useCallback(() => {
    const context = waterRef.current
    waterRef.current = null
    if (context) void context.close().catch(() => {})
    setWaterPlaying(false)
  }, [])

  const stopAudio = useCallback(() => {
    switchSequence.current += 1
    switchController.current?.abort()
    const audio = audioRef.current
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    setPlaying(false)
    setPendingId(undefined)
    setTrack(null)
    setPlayback(null)
    setPosition(0)
    setDuration(0)
    queueRef.current = null
  }, [])

  const resetConnection = useCallback(() => {
    controllers.current.forEach((value) => value.abort())
    controllers.current.clear()
    tracksController.current = null
    stopAudio()
    switchController.current = null
    setConnected(false)
    setStatus('ready')
    setProfile(null)
    setLogin(null)
    setLoginBusy(false)
    setLoggingOut(false)
    setMemberLoggingOut(false)
    setPlaylists([])
    setPlaylistPage({ hasMore: false, nextOffset: 0 })
    setPlaylistsLoaded(false)
    setListBusy(false)
    setSelectedPlaylist(null)
    setTracks([])
    setTrackPage({ hasMore: false, nextOffset: 0 })
    setTracksBusy(false)
    setTrackError(false)
  }, [stopAudio])

  const showError = useCallback(
    (cause: unknown) => {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      if (!mountedRef.current) return
      if (publicMode && cause instanceof MusicError && cause.code === 'MEMBER_LOGIN_REQUIRED') {
        resetConnection()
        setMember(null)
        setMemberStatus('ready')
        setSiteExpired(false)
        stopWater()
        setError('会员登录已过期，请重新登录后继续收听')
      } else if (
        publicMode &&
        cause instanceof MusicError &&
        ['MUSIC_SESSION_EXPIRED', 'UNAUTHENTICATED', 'MUSIC_LOGIN_REQUIRED'].includes(cause.code)
      ) {
        resetConnection()
        setSiteExpired(false)
        stopWater()
        setError('音乐临时登录已过期，重新扫码后就能继续听')
      } else if (cause instanceof MusicError && cause.code === 'UNAUTHENTICATED') {
        resetConnection()
        setSiteExpired(true)
        stopWater()
        setError('网站登录已过期，请重新登录')
      } else if (cause instanceof MusicError && cause.code === 'MUSIC_LOGIN_REQUIRED') {
        resetConnection()
        setError('网易云登录已过期，重新扫码后就能继续听')
      } else setError(cause instanceof Error ? cause.message : '暂时连接不上音乐，请稍后再试')
    },
    [publicMode, resetConnection, stopWater],
  )

  const loadStatus = useCallback(async () => {
    const abort = controller()
    setStatus('loading')
    setError('')
    try {
      const data = await request<{ connected: boolean; profile?: Profile }>('/status', abort.signal)
      if (abort.signal.aborted) return
      setConnected(data.connected)
      setProfile(data.profile || null)
      setStatus('ready')
    } catch (cause) {
      if (!abort.signal.aborted) {
        setStatus('error')
        showError(cause)
      }
    } finally {
      controllers.current.delete(abort)
    }
  }, [controller, showError])

  const loadMember = useCallback(async () => {
    const abort = controller()
    setMemberStatus('loading')
    setError('')
    try {
      const account = await request<Member>('/session', abort.signal, undefined, 'member')
      if (abort.signal.aborted) return
      setMember(account)
      setMemberStatus('ready')
      await loadStatus()
    } catch (cause) {
      if (!abort.signal.aborted) {
        if (cause instanceof MusicError && cause.code === 'MEMBER_LOGIN_REQUIRED') {
          setMember(null)
          setMemberStatus('ready')
          setStatus('ready')
        } else {
          setMemberStatus('error')
          showError(cause)
        }
      }
    } finally {
      controllers.current.delete(abort)
    }
  }, [controller, loadStatus, showError])

  useEffect(() => {
    if (!publicMode || !member) return
    const raw =
      typeof member.expiresAt === 'number' ? member.expiresAt : Date.parse(member.expiresAt)
    const expiresAt = raw < 1e12 ? raw * 1000 : raw
    if (!Number.isFinite(expiresAt)) return
    const remaining = expiresAt - Date.now()
    if (remaining > 2_147_483_647) return
    const timer = window.setTimeout(
      () => showError(new MusicError('MEMBER_LOGIN_REQUIRED', '会员登录已过期')),
      Math.max(0, remaining),
    )
    return () => window.clearTimeout(timer)
  }, [publicMode, member, showError])

  useEffect(() => {
    mountedRef.current = true
    const activeControllers = controllers.current
    const audio = audioRef.current
    return () => {
      mountedRef.current = false
      activeControllers.forEach((value) => value.abort())
      activeControllers.clear()
      audio?.pause()
      audio?.removeAttribute('src')
      audio?.load()
      void waterRef.current?.close().catch(() => {})
      waterRef.current = null
    }
  }, [])

  useEffect(() => {
    if (open && !loadStatusRef.current) {
      loadStatusRef.current = true
      if (publicMode) void loadMember()
      else void loadStatus()
    }
  }, [open, publicMode, loadMember, loadStatus])

  useEffect(() => {
    if (!open) return
    closeRef.current?.focus()
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const loadPlaylists = useCallback(
    async (offset = 0) => {
      const abort = controller()
      setListBusy(true)
      setError('')
      try {
        const page = await request<Page<Playlist>>(
          `/playlists?offset=${offset}&limit=30`,
          abort.signal,
        )
        if (abort.signal.aborted) return
        setPlaylists((previous) => (offset ? [...previous, ...page.items] : page.items))
        setPlaylistPage({ hasMore: page.hasMore, nextOffset: page.nextOffset })
        setPlaylistsLoaded(true)
      } catch (cause) {
        if (!abort.signal.aborted) {
          showError(cause)
          if (!abort.signal.aborted) setPlaylistsLoaded(true)
        }
      } finally {
        controllers.current.delete(abort)
        if (!abort.signal.aborted) setListBusy(false)
      }
    },
    [controller, showError],
  )

  useEffect(() => {
    if (open && connected && !playlistsLoaded && !listBusy) void loadPlaylists()
  }, [open, connected, playlistsLoaded, listBusy, loadPlaylists])

  const loadTracks = useCallback(
    async (playlist: Playlist, offset = 0) => {
      tracksController.current?.abort()
      const abort = controller()
      tracksController.current = abort
      setSelectedPlaylist(playlist)
      setTracksBusy(true)
      setTrackError(false)
      setError('')
      if (!offset) {
        setTracks([])
        setTrackPage({ hasMore: false, nextOffset: 0 })
      }
      try {
        const page = await request<Page<Track>>(
          `/playlists/${encodeURIComponent(playlist.id)}/tracks?offset=${offset}&limit=50`,
          abort.signal,
        )
        if (abort.signal.aborted) return
        setTracks((previous) => (offset ? [...previous, ...page.items] : page.items))
        setTrackPage({ hasMore: page.hasMore, nextOffset: page.nextOffset })
      } catch (cause) {
        if (!abort.signal.aborted) {
          showError(cause)
          if (!abort.signal.aborted) setTrackError(true)
        }
      } finally {
        controllers.current.delete(abort)
        if (!abort.signal.aborted) setTracksBusy(false)
      }
    },
    [controller, showError],
  )

  const beginLogin = useCallback(async () => {
    const abort = controller()
    setLoginBusy(true)
    setError('')
    setLogin(null)
    try {
      const data = await request<Login>('/login/start', abort.signal, {})
      if (abort.signal.aborted) return
      setLoginState('waiting')
      setLogin(data)
    } catch (cause) {
      if (!abort.signal.aborted) showError(cause)
    } finally {
      controllers.current.delete(abort)
      if (!abort.signal.aborted) setLoginBusy(false)
    }
  }, [controller, showError])

  useEffect(() => {
    if (!open || !login || connected || loginState === 'expired') return
    const abort = controller()
    let timer: ReturnType<typeof setTimeout> | undefined
    const rawExpiry =
      typeof login.expiresAt === 'number' ? login.expiresAt : Date.parse(login.expiresAt)
    const expiresAt = rawExpiry < 1e12 ? rawExpiry * 1000 : rawExpiry
    const poll = async () => {
      if (abort.signal.aborted) return
      if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
        setLoginState('expired')
        return
      }
      try {
        const data = await request<{
          state: 'waiting' | 'scanned' | 'expired' | 'connected'
          profile?: Profile
        }>('/login/check', abort.signal, { loginId: login.loginId })
        if (abort.signal.aborted) return
        if (data.state === 'connected') {
          setConnected(true)
          setProfile(data.profile || null)
          setPlaylistsLoaded(false)
          setLogin(null)
          setError('')
          return
        }
        setLoginState(data.state)
        if (data.state !== 'expired') timer = setTimeout(() => void poll(), 3000)
      } catch (cause) {
        if (!abort.signal.aborted) {
          showError(cause)
          if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 3000)
        }
      }
    }
    timer = setTimeout(() => void poll(), 3000)
    return () => {
      clearTimeout(timer)
      abort.abort()
      controllers.current.delete(abort)
    }
  }, [open, login, connected, loginState === 'expired', controller, showError])

  const playTrack = useCallback(
    async (nextTrack: Track, nextQuality: Quality, nextQueue?: Queue, resumeAt = 0) => {
      switchController.current?.abort()
      const abort = controller()
      switchController.current = abort
      const sequence = ++switchSequence.current
      setPendingId(nextTrack.id)
      setError('')
      try {
        const result = await request<Playback>('/playback', abort.signal, {
          id: nextTrack.id,
          quality: nextQuality,
        })
        if (abort.signal.aborted || sequence !== switchSequence.current) return
        const source = new URL(result.url, window.location.origin)
        if (publicMode) {
          if (result.delivery !== 'direct' || !isOfficialAudioUrl(source, result.url))
            throw new Error(directPlaybackError)
        } else if (
          source.origin !== window.location.origin ||
          !source.pathname.startsWith('/api/music/')
        ) {
          throw new Error('暂时无法播放这首歌，请换一首试试')
        }
        const audio = audioRef.current
        if (!audio) return
        if (
          result.format.toLowerCase() === 'av3a' &&
          !['audio/av3a', 'audio/x-av3a', 'audio/mp4; codecs="av3a"'].some((type) =>
            audio.canPlayType(type),
          )
        ) {
          throw new Error('当前浏览器暂不支持 AV3A 音源，请切换其他音质')
        }
        stopWater()
        if (nextQueue) queueRef.current = nextQueue
        audio.src = source.href
        audio.volume = volumeRef.current
        audio.load()
        if (resumeAt > 0) {
          audio.addEventListener(
            'loadedmetadata',
            () => {
              if (sequence === switchSequence.current) audio.currentTime = resumeAt
            },
            { once: true },
          )
        }
        setTrack(nextTrack)
        setPlayback(result)
        setPosition(resumeAt)
        setDuration((result.durationMs || nextTrack.durationMs) / 1000)
        try {
          await audio.play()
        } catch (cause) {
          if (
            sequence === switchSequence.current &&
            !(cause instanceof DOMException && cause.name === 'AbortError')
          ) {
            setPlaying(false)
            setError(
              publicMode &&
                (audio.error ||
                  (cause instanceof DOMException && cause.name === 'NotSupportedError'))
                ? directPlaybackError
                : '歌曲已准备好，点击播放继续收听',
            )
          }
        }
      } catch (cause) {
        if (!abort.signal.aborted) showError(cause)
      } finally {
        controllers.current.delete(abort)
        if (sequence === switchSequence.current && !abort.signal.aborted) setPendingId(undefined)
      }
    },
    [controller, publicMode, showError, stopWater],
  )

  const selectTrack = useCallback(
    (nextTrack: Track) => {
      if (!selectedPlaylist) return
      void playTrack(nextTrack, quality, {
        items: tracks,
        playlist: selectedPlaylist,
        ...trackPage,
      })
    },
    [playTrack, quality, selectedPlaylist, tracks, trackPage],
  )

  const skip = useCallback(
    async (direction: -1 | 1) => {
      const queue = queueRef.current
      if (!queue || !track || pendingId !== undefined) return
      const index = queue.items.findIndex((item) => item.id === track.id)
      const next = queue.items[index + direction]
      if (next) {
        await playTrack(next, quality)
        return
      }
      if (direction !== 1 || !queue.hasMore) return
      const abort = controller()
      const sequence = switchSequence.current
      setPendingId(track.id)
      try {
        const page = await request<Page<Track>>(
          `/playlists/${encodeURIComponent(queue.playlist.id)}/tracks?offset=${queue.nextOffset}&limit=50`,
          abort.signal,
        )
        if (abort.signal.aborted || sequence !== switchSequence.current) return
        const updated = {
          ...queue,
          items: [...queue.items, ...page.items],
          hasMore: page.hasMore,
          nextOffset: page.nextOffset,
        }
        queueRef.current = updated
        if (page.items[0]) await playTrack(page.items[0], quality, updated)
        else setError('已经听到这份歌单的最后一首了')
      } catch (cause) {
        if (!abort.signal.aborted && sequence === switchSequence.current) showError(cause)
      } finally {
        controllers.current.delete(abort)
        if (sequence === switchSequence.current) setPendingId(undefined)
      }
    },
    [controller, pendingId, playTrack, quality, showError, track],
  )

  const togglePlayback = async () => {
    const audio = audioRef.current
    if (!audio || !track) return
    const sequence = switchSequence.current
    if (!audio.paused) {
      audio.pause()
      return
    }
    stopWater()
    try {
      await audio.play()
      if (sequence === switchSequence.current) setError('')
    } catch {
      if (sequence === switchSequence.current)
        setError(publicMode ? directPlaybackError : '这首歌暂时无法播放，请重新选择后再试')
    }
  }

  const toggleWater = async () => {
    if (publicMode && !member) return
    if (waterRef.current) {
      stopWater()
      return
    }
    audioRef.current?.pause()
    switchController.current?.abort()
    switchSequence.current += 1
    setPendingId(undefined)
    try {
      const context = new AudioContext()
      waterRef.current = context
      const buffer = context.createBuffer(1, context.sampleRate * 4, context.sampleRate)
      const data = buffer.getChannelData(0)
      let last = 0
      for (let i = 0; i < data.length; i++) {
        last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02
        data[i] = last * 3.5
      }
      const source = context.createBufferSource()
      const filter = context.createBiquadFilter()
      const gain = context.createGain()
      source.buffer = buffer
      source.loop = true
      filter.type = 'lowpass'
      filter.frequency.value = 650
      gain.gain.value = 0.22
      source.connect(filter)
      filter.connect(gain)
      gain.connect(context.destination)
      source.start()
      await context.resume()
      if (waterRef.current === context) setWaterPlaying(true)
    } catch {
      stopWater()
      setError('浏览器暂时无法播放水声')
    }
  }

  const logout = async () => {
    resetConnection()
    const abort = controller()
    setLoggingOut(true)
    setError('')
    try {
      await request('/logout', abort.signal, {})
    } catch (cause) {
      if (!abort.signal.aborted) showError(cause)
    } finally {
      controllers.current.delete(abort)
      if (!abort.signal.aborted) setLoggingOut(false)
    }
  }

  const logoutMember = async () => {
    if (memberLoggingOut) return
    resetConnection()
    stopWater()
    setMember(null)
    setMemberStatus('ready')
    const abort = controller()
    setMemberLoggingOut(true)
    setMemberLogoutFailed(false)
    setError('')
    try {
      await request('/logout', abort.signal, {}, 'member')
    } catch {
      if (!abort.signal.aborted) {
        setMemberLogoutFailed(true)
        setError('本机播放已停止，服务器尚未确认退出会员，请重试退出。')
      }
    } finally {
      controllers.current.delete(abort)
      if (!abort.signal.aborted) setMemberLoggingOut(false)
    }
  }

  const queue = queueRef.current
  const queueIndex = track ? (queue?.items.findIndex((item) => item.id === track.id) ?? -1) : -1
  const canPrevious = queueIndex > 0
  const canNext = !!queue && (queueIndex < queue.items.length - 1 || queue.hasMore)
  const soundActive = playing || waterPlaying

  return (
    <div ref={rootRef} className={`music-widget ${soundActive ? 'has-sound' : ''}`}>
      <audio
        ref={audioRef}
        preload="none"
        aria-label="网易云音乐音频"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onDurationChange={(event) => {
          if (Number.isFinite(event.currentTarget.duration))
            setDuration(event.currentTarget.duration)
        }}
        onEnded={() => {
          setPlaying(false)
          void skip(1)
        }}
        onError={() => {
          if (audioRef.current?.getAttribute('src')) {
            setPlaying(false)
            setError(publicMode ? directPlaybackError : '这首歌暂时无法播放，请重新选择后再试')
          }
        }}
      />
      {open ? (
        <section
          className="music-panel"
          role="dialog"
          aria-label="音乐播放器"
          id="ripple-music-panel"
        >
          <header className="music-panel-header">
            <div>
              <span className="music-eyebrow">RIPPLE · MUSIC</span>
              <h2>听一会儿</h2>
            </div>
            <button
              ref={closeRef}
              type="button"
              className="music-icon-button"
              aria-label="收起音乐播放器"
              onClick={() => {
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              <X size={18} />
            </button>
          </header>
          {publicMode && member && (
            <div className="music-member-account">
              <span>
                {member.username}
                <small>音乐会员</small>
              </span>
              <button
                type="button"
                className="music-text-button"
                disabled={memberLoggingOut}
                onClick={() => void logoutMember()}
                aria-label="退出会员登录"
              >
                退出会员
              </button>
            </div>
          )}
          <div className="music-panel-body">
            {error ? (
              <div className="music-message" role="alert">
                <span>{error}</span>
                {siteExpired ? (
                  <button type="button" onClick={() => window.location.reload()}>
                    重新登录
                  </button>
                ) : (
                  <button type="button" aria-label="关闭提示" onClick={() => setError('')}>
                    <X size={13} />
                  </button>
                )}
              </div>
            ) : null}
            {publicMode && memberLoggingOut ? (
              <div className="music-empty" role="status">
                <LoaderCircle size={22} className="music-loading-icon" />
                <p>正在退出会员…</p>
              </div>
            ) : publicMode && memberLogoutFailed ? (
              <div className="music-empty">
                <p>服务器尚未确认退出</p>
                <button className="music-primary" type="button" onClick={() => void logoutMember()}>
                  重试退出会员
                </button>
              </div>
            ) : publicMode && (memberStatus === 'idle' || memberStatus === 'loading') ? (
              <div className="music-empty">
                <LoaderCircle size={22} className="music-loading-icon" />
                <p>正在查看会员登录…</p>
              </div>
            ) : publicMode && memberStatus === 'error' ? (
              <div className="music-empty">
                <p>暂时无法连接会员服务</p>
                <button className="music-primary" type="button" onClick={() => void loadMember()}>
                  重新连接
                </button>
              </div>
            ) : publicMode && !member ? (
              <MemberAuth
                onAuthenticated={(account) => {
                  setMember(account)
                  setMemberStatus('ready')
                  setError('')
                  void loadStatus()
                }}
              />
            ) : status === 'loading' ? (
              <div className="music-empty">
                <LoaderCircle size={22} className="music-loading-icon" />
                <p>正在连接网易云音乐…</p>
              </div>
            ) : status === 'error' ? (
              <div className="music-empty">
                <Disc3 size={28} />
                <p>音乐暂时还没连上</p>
                <button className="music-primary" onClick={() => void loadStatus()} type="button">
                  <RefreshCw size={14} />
                  重新连接
                </button>
                <button
                  className="music-text-button"
                  onClick={() => void logout()}
                  disabled={loggingOut || siteExpired}
                  type="button"
                >
                  重置连接
                </button>
              </div>
            ) : !connected ? (
              <div className="music-connect">
                <span className="music-connect-mark">
                  <Music2 size={29} strokeWidth={1.3} />
                </span>
                <h3>把喜欢的歌，带到这里</h3>
                <p>
                  {publicMode ? (
                    <>
                      仅登录自己的网易云账号。
                      <br />
                      登录状态临时保存，退出清除，最长 8 小时。
                    </>
                  ) : (
                    '登录你的网易云音乐，听自己的歌单。'
                  )}
                </p>
                {login ? (
                  <div className="music-qr-area">
                    <div className={`music-qr ${loginState === 'expired' ? 'is-expired' : ''}`}>
                      <img
                        src={login.qrImage}
                        alt="网易云音乐登录二维码"
                        width="160"
                        height="160"
                      />
                      {loginState === 'expired' ? (
                        <button type="button" onClick={() => void beginLogin()}>
                          <RefreshCw size={20} />
                          刷新二维码
                        </button>
                      ) : null}
                    </div>
                    <p role="status">
                      {loginState === 'scanned'
                        ? '已扫码，请在手机上确认登录'
                        : loginState === 'expired'
                          ? '二维码已过期，刷新后再试'
                          : '用网易云音乐 App 扫码登录'}
                    </p>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="music-primary"
                    disabled={loginBusy || loggingOut || siteExpired || status === 'idle'}
                    onClick={() => void beginLogin()}
                  >
                    {loginBusy ? (
                      <LoaderCircle size={15} className="music-loading-icon" />
                    ) : (
                      <QrCode size={16} />
                    )}
                    {loginBusy ? '正在生成二维码…' : '扫码登录网易云'}
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="music-account">
                  <span className="music-avatar">
                    {profile?.avatarUrl ? (
                      <img src={profile.avatarUrl} alt="" width="29" height="29" />
                    ) : (
                      <Music2 size={15} />
                    )}
                  </span>
                  <span>
                    {profile?.nickname || '已登录网易云音乐'}
                    <small>{publicMode ? '临时登录 · 最长 8 小时' : '网易云音乐'}</small>
                  </span>
                  <button
                    type="button"
                    className="music-icon-button"
                    aria-label="退出网易云音乐"
                    disabled={loggingOut}
                    onClick={() => void logout()}
                  >
                    {loggingOut ? (
                      <LoaderCircle size={14} className="music-loading-icon" />
                    ) : (
                      <LogOut size={15} />
                    )}
                  </button>
                </div>
                <div className="music-library-heading">
                  {selectedPlaylist ? (
                    <button
                      className="music-back"
                      type="button"
                      onClick={() => {
                        tracksController.current?.abort()
                        setSelectedPlaylist(null)
                        setTracksBusy(false)
                      }}
                    >
                      <ArrowLeft size={14} />
                      <span>{selectedPlaylist.name}</span>
                    </button>
                  ) : (
                    <h3>
                      我的歌单
                      <span>
                        {playlists.length ? String(playlists.length).padStart(2, '0') : ''}
                      </span>
                    </h3>
                  )}
                  {!selectedPlaylist ? (
                    <button
                      type="button"
                      className="music-icon-button"
                      aria-label="刷新歌单"
                      disabled={listBusy}
                      onClick={() => void loadPlaylists()}
                    >
                      <RefreshCw size={13} className={listBusy ? 'music-loading-icon' : ''} />
                    </button>
                  ) : null}
                </div>
                <div className="music-library-scroll">
                  {selectedPlaylist ? (
                    <>
                      <TrackList
                        tracks={tracks}
                        activeId={track?.id}
                        pendingId={pendingId}
                        onSelect={selectTrack}
                      />
                      {!tracks.length && !tracksBusy ? (
                        <div className="music-list-empty">
                          <p>{trackError ? '歌曲暂时没有加载出来' : '这份歌单还没有歌曲'}</p>
                          {trackError ? (
                            <button
                              type="button"
                              className="music-text-button"
                              onClick={() => void loadTracks(selectedPlaylist)}
                            >
                              重新加载
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {tracksBusy ? (
                        <p className="music-list-status" role="status">
                          <LoaderCircle size={14} className="music-loading-icon" />
                          正在加载歌曲…
                        </p>
                      ) : trackPage.hasMore ? (
                        <button
                          type="button"
                          className="music-more"
                          onClick={() => void loadTracks(selectedPlaylist, trackPage.nextOffset)}
                        >
                          更多歌曲
                          <ChevronRight size={13} />
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="music-playlists">
                        {playlists.map((playlist) => (
                          <button
                            type="button"
                            className="music-playlist"
                            key={playlist.id}
                            onClick={() => void loadTracks(playlist)}
                          >
                            <span className="music-playlist-cover">
                              {playlist.coverUrl ? (
                                <img
                                  src={playlist.coverUrl}
                                  alt=""
                                  loading="lazy"
                                  width="46"
                                  height="46"
                                />
                              ) : (
                                <Disc3 size={23} strokeWidth={1.2} />
                              )}
                            </span>
                            <span>
                              <strong>{playlist.name}</strong>
                              <small>{playlist.trackCount} 首歌曲</small>
                            </span>
                            <ChevronRight size={14} />
                          </button>
                        ))}
                      </div>
                      {!playlists.length && !listBusy ? (
                        <div className="music-list-empty">
                          <p>这里还没有歌单</p>
                          <button
                            type="button"
                            className="music-text-button"
                            onClick={() => void loadPlaylists()}
                          >
                            刷新看看
                          </button>
                        </div>
                      ) : null}
                      {listBusy ? (
                        <p className="music-list-status" role="status">
                          <LoaderCircle size={14} className="music-loading-icon" />
                          正在加载歌单…
                        </p>
                      ) : playlistPage.hasMore ? (
                        <button
                          type="button"
                          className="music-more"
                          onClick={() => void loadPlaylists(playlistPage.nextOffset)}
                        >
                          更多歌单
                          <ChevronRight size={13} />
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              </>
            )}
          </div>
          {track ? (
            <div className="music-now-playing">
              <div className="music-song-info">
                <span className="music-now-cover">
                  {track.coverUrl ? (
                    <img src={track.coverUrl} alt="" width="42" height="42" />
                  ) : (
                    <Music2 size={21} />
                  )}
                </span>
                <span>
                  <strong>{track.name}</strong>
                  <small>{track.artists}</small>
                </span>
                {playback ? (
                  <span className="music-quality-badge" title={qualityLabel(playback)}>
                    {playback.trial ? '试听' : qualityNames[playback.quality] || '在线'}
                  </span>
                ) : null}
              </div>
              <div className="music-progress">
                <input
                  aria-label="播放进度"
                  type="range"
                  min="0"
                  max={Math.max(1, duration)}
                  step="0.1"
                  value={Math.min(position, Math.max(1, duration))}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    if (audioRef.current && Number.isFinite(audioRef.current.duration))
                      audioRef.current.currentTime = next
                    setPosition(next)
                  }}
                />
                <div>
                  <span>{timeLabel(position)}</span>
                  <span>{timeLabel(duration)}</span>
                </div>
              </div>
              <div className="music-playback-controls">
                <label className="music-volume">
                  <Volume2 size={14} />
                  <input
                    aria-label="音乐音量"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={volume}
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      volumeRef.current = next
                      setVolume(next)
                      if (audioRef.current) audioRef.current.volume = next
                    }}
                  />
                </label>
                <div className="music-transport">
                  <button
                    type="button"
                    className="music-icon-button"
                    aria-label="上一首"
                    disabled={!canPrevious || pendingId !== undefined}
                    onClick={() => void skip(-1)}
                  >
                    <SkipBack size={17} fill="currentColor" />
                  </button>
                  <button
                    type="button"
                    className="music-play-toggle"
                    aria-label={playing ? '暂停音乐' : '播放音乐'}
                    disabled={pendingId !== undefined}
                    onClick={() => void togglePlayback()}
                  >
                    {pendingId !== undefined ? (
                      <LoaderCircle size={18} className="music-loading-icon" />
                    ) : playing ? (
                      <Pause size={18} fill="currentColor" />
                    ) : (
                      <Play size={18} fill="currentColor" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="music-icon-button"
                    aria-label="下一首"
                    disabled={!canNext || pendingId !== undefined}
                    onClick={() => void skip(1)}
                  >
                    <SkipForward size={17} fill="currentColor" />
                  </button>
                </div>
                <label className="music-quality-select">
                  <span className="music-sr-only">播放音质</span>
                  <select
                    value={quality}
                    onChange={(event) => {
                      const next = event.target.value as Quality
                      setQuality(next)
                      void playTrack(track, next, undefined, position)
                    }}
                  >
                    <option value="exhigh">极高</option>
                    <option value="lossless">无损</option>
                    <option value="hires">Hi-Res</option>
                    <option value="jyeffect">高清臻音</option>
                    <option value="jymaster">超清母带</option>
                    <option value="sky">沉浸环绕声</option>
                    <option value="vivid">臻音全景声</option>
                  </select>
                </label>
              </div>
              {playback ? (
                <p className="music-actual-quality">
                  {qualityLabel(playback)}
                  {playback.trial ? ' · 当前为试听片段' : ''}
                </p>
              ) : null}
              {playback && pendingId === undefined && playback.quality !== quality ? (
                <p className="music-quality-note" role="status">
                  这首歌未返回所选音质，正在播放上方标注的实际音源。
                </p>
              ) : playback?.quality === 'sky' ? (
                <p className="music-quality-note" role="status">
                  环绕立体声兼容播放，效果可能与网易云客户端不同。
                </p>
              ) : playback?.quality === 'vivid' ? (
                <p className="music-quality-note" role="status">
                  全景声播放需要浏览器支持相应编码，当前未提供专用空间渲染。
                </p>
              ) : null}
            </div>
          ) : null}
          <footer className="music-panel-footer">
            <span>让旋律泛起涟漪</span>
            <button
              type="button"
              className={waterPlaying ? 'is-active' : ''}
              aria-label={waterPlaying ? '关闭水声' : '开启水声'}
              aria-pressed={waterPlaying}
              disabled={publicMode && (!member || memberLoggingOut || memberLogoutFailed)}
              onClick={() => void toggleWater()}
            >
              <Waves size={14} />
              水声{waterPlaying ? <i /> : null}
            </button>
          </footer>
        </section>
      ) : null}
      <button
        ref={triggerRef}
        type="button"
        className="music-fab"
        aria-label={
          open
            ? '收起音乐播放器'
            : soundActive
              ? `打开音乐播放器，${waterPlaying ? '水声播放中' : `正在播放 ${track?.name || '音乐'}`}`
              : '打开音乐播放器'
        }
        aria-expanded={open}
        aria-controls="ripple-music-panel"
        onClick={() => setOpen((previous) => !previous)}
      >
        <Music2 size={21} strokeWidth={1.55} />
        {soundActive ? <span className="music-playing-dot" /> : null}
      </button>
    </div>
  )
}
