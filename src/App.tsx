import React, { useEffect, useState } from 'react'
import { Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { usePlayer } from '@/store/player'
import { Sidebar } from '@/components/Sidebar'
import { PlayerBar } from '@/components/PlayerBar'
import { TitleBar } from '@/components/TitleBar'
import { SongContextMenu } from '@/components/SongContextMenu'
import { useUi } from '@/store/ui'
import { LoginPage } from '@/pages/Login'
import { NowPlaying } from '@/pages/NowPlaying'
import { songCoverUrl } from '@/api/ncm'
import { loadCoverPalette } from '@/utils/cover-palette'

/**
 * 应用骨架（iOS 26 风格）
 *
 * 层级：标题栏（固定）-> 主体（侧边栏 + 内容区）-> 播放栏（绝对定位浮于内容之上）
 *
 * 关键：播放栏**不占布局高度**，这样内容可以一直滚到窗口底部，
 * 从播放栏背后经过，实现"透见底层文字"的液态玻璃效果。
 * 内容区用 --content-inset-bottom 预留底部留白，避免最后几行被永久遮挡。
 */
export default function App() {
  const { user, ready, bootstrap } = useAuth()
  const [lyricOn, setLyricOn] = useState(false)
  const drawerOpen = useUi((s) => s.drawer !== null)

  useEffect(() => { bootstrap() }, [])

  // 当前歌曲封面取色 → 驱动 body::before 环境光（参考 Coda ArtworkPalette）
  // 用 store 订阅而非 usePlayer() 解构，避免 timeupdate 触发任何 React 重渲染
  useEffect(() => {
    let alive = true
    const apply = () => {
      const st = usePlayer.getState()
      const song = st.queue[st.currentIndex]
      void loadCoverPalette(songCoverUrl(song, 300)).then((p) => {
        if (!alive || !p) return
        const root = document.documentElement
        root.style.setProperty('--cover-primary', p.primary)
        root.style.setProperty('--cover-secondary', p.secondary)
      })
    }
    apply()
    const unsub = usePlayer.subscribe((s, prev) => {
      if (s.queue !== prev.queue || s.currentIndex !== prev.currentIndex) apply()
    })
    return () => { alive = false; unsub() }
  }, [])

  // 托盘菜单里也能开关桌面歌词，这里监听主进程的回推，保证播放栏按钮与托盘状态一致
  useEffect(() => {
    const off = window.yun.onLyricToggled?.((on) => {
      usePlayer.setState({ showDesktopLyric: on })
      setLyricOn(on)
    })
    return () => { off?.() }
  }, [])

  // 全局媒体键（MediaPlayPause / MediaNextTrack / MediaPreviousTrack / MediaStop）
  useEffect(() => {
    const off = window.yun.onPlayerCommand?.((action) => {
      const p = usePlayer.getState()
      if (action === 'toggle') void p.toggle()
      else if (action === 'next') void p.next(true)
      else if (action === 'prev') void p.prev()
      else if (action === 'pause' && p.playing) void p.toggle()
    })
    return () => { off?.() }
  }, [])

  const toggleDesktopLyric = async () => {
    const player = usePlayer.getState()
    await player.toggleDesktopLyric()
    setLyricOn(player.showDesktopLyric)
  }

  if (!ready) {
    return (
      <div className="app" style={{ display: 'grid', placeItems: 'center' }}>
        <div className="u-loading">
          <div className="u-spinner" />
          <div>正在启动云娘音乐…</div>
        </div>
      </div>
    )
  }

  // 未登录强制到登录页
  if (!user) {
    return <LoginPage />
  }

  return (
    <>
    <div className="app">
      <TitleBar />

      {/* drawer-open 由 CSS 负责给内容区让位（推挤，不遮挡） */}
      <div className={`app-main${drawerOpen ? ' is-drawer-open' : ''}`}>
        <Sidebar />

        <main className="content">
          <div className="content__scroll">
            <div className="content__inner">
              <Outlet />
            </div>
          </div>
        </main>
      </div>

      {/* 播放栏：绝对定位，浮于内容之上 */}
      <PlayerBar onToggleDesktopLyric={toggleDesktopLyric} />

      <SongContextMenu />
    </div>
    <NowPlaying />
    </>
  )
}
