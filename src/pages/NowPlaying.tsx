import React, { useEffect, useRef, useState } from 'react'
import { usePlayer } from '@/store/player'
import { useLibrary } from '@/store/library'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { formatDuration, songCoverUrl } from '@/api/ncm'
import { QualityMenu } from '@/components/QualityMenu'
import {
  IconPlay, IconPause, IconNext, IconPrev, IconVolume, IconVolumeMute,
  IconRepeat, IconRepeatOne, IconShuffle, IconHeart, IconClose, IconQueue, IconLyric,
} from '@/components/Icons'

/**
 * 沉浸式全屏播放页（对照 Coda NowPlayingView.swift 的 regularLayout）
 *
 * 布局：顶部居中收起把手；左栏大封面 + 歌名/歌手/收藏；右栏歌词 + 进度 +
 * 音质 + 播放控制 + 音量 + 底部工具。窗口变窄时自动退化成单栏。
 *
 * 背景由当前封面图大模糊 + 暗化遮罩 + v2.2.0 的封面取色变量共同构成，
 * 不同于主窗口的 body::before，避免影响主窗口的主题过渡纪律。
 */
export function NowPlaying() {
  const open = useUi((s) => s.nowPlaying)
  const close = useUi((s) => s.closeNowPlaying)
  const toggleDrawer = useUi((s) => s.toggleDrawer)

  const song = usePlayer((s) => s.queue[s.currentIndex])
  const playing = usePlayer((s) => s.playing)
  const currentTime = usePlayer((s) => s.currentTime)
  const duration = usePlayer((s) => s.duration)
  const volume = usePlayer((s) => s.volume)
  const muted = usePlayer((s) => s.muted)
  const repeat = usePlayer((s) => s.repeat)
  const shuffle = usePlayer((s) => s.shuffle)
  const loading = usePlayer((s) => s.loading)
  const loadError = usePlayer((s) => s.loadError)
  const lyrics = usePlayer((s) => s.lyrics)
  const currentLine = usePlayer((s) => s.currentLine)
  const hasTrans = usePlayer((s) => s.hasTrans)
  const toggle = usePlayer((s) => s.toggle)
  const next = usePlayer((s) => s.next)
  const prev = usePlayer((s) => s.prev)
  const seek = usePlayer((s) => s.seek)
  const setVolume = usePlayer((s) => s.setVolume)
  const toggleMute = usePlayer((s) => s.toggleMute)
  const setRepeat = usePlayer((s) => s.setRepeat)
  const toggleShuffle = usePlayer((s) => s.toggleShuffle)

  const likedIds = useLibrary((s) => s.likedIds)
  const toggleLike = useLibrary((s) => s.toggleLike)
  const user = useAuth((s) => s.user)
  const [likeBusy, setLikeBusy] = useState(false)

  const lyricBoxRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)

  // Esc 关闭
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        toggle()
      } else if (e.code === 'ArrowRight' && !(e.target instanceof HTMLInputElement)) {
        next(true)
      } else if (e.code === 'ArrowLeft' && !(e.target instanceof HTMLInputElement)) {
        prev()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close, toggle, next, prev])

  // 当前歌词行自动居中
  useEffect(() => {
    if (!open || !activeRef.current || !lyricBoxRef.current) return
    const c = lyricBoxRef.current
    const a = activeRef.current
    c.scrollTo({ top: Math.max(0, a.offsetTop - c.clientHeight / 2 + a.clientHeight / 2), behavior: 'smooth' })
  }, [open, currentLine, lyrics])

  if (!open) return null

  const cover = songCoverUrl(song, 800)
  const isLiked = !!(song && likedIds.has(song.id))
  const displayTime = Number.isFinite(currentTime) ? currentTime : 0
  const displayDur = Number.isFinite(duration) ? duration : 0
  const pct = displayDur > 0 ? Math.min(100, (displayTime / displayDur) * 100) : 0
  const artist = song
    ? (Array.isArray(song.ar) ? song.ar : Array.isArray(song.artists) ? song.artists : [])
        .map((a: any) => a.name).filter(Boolean).join(' / ')
    : ''

  const onLike = async () => {
    if (!song || !user || likeBusy) return
    setLikeBusy(true)
    try { await toggleLike(song.id) } finally { setLikeBusy(false) }
  }

  return (
    <div className="np" role="dialog" aria-modal="true" aria-label="正在播放">
      {/* 封面大模糊背景 + 暗化遮罩；封面取色变量增加层次 */}
      <div className="np__bg" style={cover ? { backgroundImage: `url("${cover}")` } : undefined} />
      <div className="np__scrim" />
      <button className="np__handle" onClick={close} title="收起（Esc）" aria-label="收起正在播放" />

      <div className="np__grid">
        {/* 左栏：封面 + 曲目信息 */}
        <div className="np__left">
          <div className="np__artwrap">
            {cover ? (
              <img className="np__art" src={cover} alt={song?.name || ''} />
            ) : (
              <div className="np__art np__art--empty"><span>♪</span></div>
            )}
          </div>
          <div className="np__meta">
            <div className="np__info">
              <div className="np__title" title={song?.name}>{song?.name || '未在播放'}</div>
              <div className="np__artist">{artist || (song ? '未知歌手' : '选择一首歌曲开始')}</div>
            </div>
            <div className="np__meta-actions">
              <button
                className={`np__icon-btn${isLiked ? ' is-active' : ''}`}
                title={!user ? '登录后可收藏' : isLiked ? '取消喜欢' : '喜欢'}
                disabled={!song || !user || likeBusy}
                onClick={onLike}
              >
                <IconHeart size={24} filled={isLiked} />
              </button>
              <button className="np__icon-btn" title="播放队列" onClick={() => { close(); toggleDrawer('queue') }}>
                <IconQueue size={22} />
              </button>
            </div>
          </div>
        </div>

        {/* 右栏：歌词 + 进度 + 控制 + 音量 + 工具 */}
        <div className="np__right">
          <div className="np__lyrics" ref={lyricBoxRef}>
            {lyrics.length ? (
              <>
                <div className="np__lyrics-spacer" />
                {lyrics.map((l, i) => (
                  <div
                    key={i}
                    ref={i === currentLine ? activeRef : undefined}
                    className={`np__line${i === currentLine ? ' is-active' : ''}`}
                  >
                    <span className="np__line-text">{l.text}</span>
                    {hasTrans && l.trans && <span className="np__line-trans">{l.trans}</span>}
                  </div>
                ))}
                <div className="np__lyrics-spacer" />
              </>
            ) : (
              <div className="np__instrumental">
                <span className="np__instrumental-icon">♪</span>
                <span>纯音乐，请欣赏</span>
              </div>
            )}
          </div>

          <div className="np__controls">
            {loadError && <div className="np__error">{loadError}</div>}

            <div className="np__progress">
              <span className="np__time">{formatDuration(displayTime * 1000)}</span>
              <div className="np__slider">
                <div className="np__slider-track">
                  <div className="np__slider-fill" style={{ width: `${pct}%` }} />
                </div>
                <input
                  type="range"
                  min={0}
                  max={displayDur || 1}
                  step={0.1}
                  value={Math.min(displayTime, displayDur || 1)}
                  disabled={!song || !displayDur}
                  aria-label="播放进度"
                  onChange={(e) => seek(Number(e.target.value))}
                />
              </div>
              <span className="np__time">{displayDur ? '-' + formatDuration((displayDur - displayTime) * 1000) : '0:00'}</span>
            </div>

            <div className="np__quality">
              <QualityMenu />
              {loading && <span className="np__loading">加载中…</span>}
            </div>

            <div className="np__transport">
              <button
                className={`np__icon-btn${shuffle ? ' is-active' : ''}`}
                title="随机播放"
                onClick={toggleShuffle}
              >
                <IconShuffle size={22} />
              </button>
              <button className="np__icon-btn" title="上一首" onClick={() => prev()} disabled={!song}>
                <IconPrev size={30} />
              </button>
              <button className="np__play" title={playing ? '暂停' : '播放'} onClick={toggle} disabled={!song}>
                {playing ? <IconPause size={30} /> : <IconPlay size={30} />}
              </button>
              <button className="np__icon-btn" title="下一首" onClick={() => next(true)} disabled={!song}>
                <IconNext size={30} />
              </button>
              <button
                className={`np__icon-btn${repeat !== 'off' ? ' is-active' : ''}`}
                title={repeat === 'off' ? '列表循环' : repeat === 'all' ? '单曲循环' : '关闭循环'}
                onClick={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')}
              >
                {repeat === 'one' ? <IconRepeatOne size={22} /> : <IconRepeat size={22} />}
              </button>
            </div>

            <div className="np__volume">
              <button className="np__icon-btn" title={muted ? '取消静音' : '静音'} onClick={toggleMute}>
                {muted || volume === 0 ? <IconVolumeMute size={18} /> : <IconVolume size={18} />}
              </button>
              <div className="np__slider np__slider--volume">
                <div className="np__slider-track">
                  <div className="np__slider-fill" style={{ width: `${muted ? 0 : Math.round(volume * 100)}%` }} />
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  aria-label="音量"
                  onChange={(e) => setVolume(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="np__tools">
              <button className="np__tool" title="歌词抽屉" onClick={() => { close(); toggleDrawer('lyric') }}>
                <IconLyric size={18} /> <span>歌词</span>
              </button>
              <button className="np__tool" title="播放队列" onClick={() => { close(); toggleDrawer('queue') }}>
                <IconQueue size={18} /> <span>队列</span>
              </button>
              <button className="np__tool" onClick={close} title="收起">
                <IconClose size={18} /> <span>收起</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
