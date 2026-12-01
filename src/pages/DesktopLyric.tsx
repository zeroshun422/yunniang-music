import React, { useEffect, useRef, useState } from 'react'

interface LyricPayload {
  current?: string
  trans?: string
  next?: string
}

interface DragState {
  active: boolean
  startScreenX: number
  startScreenY: number
  startWinX: number
  startWinY: number
}

/**
 * 桌面歌词：独立透明置顶窗口（#/desktop-lyric）
 * 主进程通过 lyric:update 事件推送当前行
 *
 * 关于拖动：
 *   没有用 CSS 的 -webkit-app-region: drag。原因有两个：
 *   1. 这个窗口在 Linux 上曾配合 setIgnoreMouseEvents({forward:true}) 使用，
 *      而 forward 在 Linux 是失效的（electron#16777），旧方案下窗口根本收不到指针事件；
 *   2. -webkit-app-region 无法做屏幕边界约束，也无法在拖动结束后持久化位置。
 *   改用 pointer 事件 + IPC setPosition：pointerdown 记下基准，
 *   pointermove 按屏幕坐标差值算出新位置交给主进程，主进程负责夹紧到可见区域。
 *   这套做法与 SPlayer / MoeKoeMusic 的实现思路一致。
 */
export function DesktopLyric() {
  const [data, setData] = useState<LyricPayload>({ current: '云娘音乐', trans: '', next: '' })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<DragState>({
    active: false,
    startScreenX: 0,
    startScreenY: 0,
    startWinX: 0,
    startWinY: 0,
  })

  useEffect(() => {
    // 首次入参
    window.yun.lyricShow({ current: '云娘音乐', trans: '', next: '' })
    const off = window.yun.onLyricUpdate((d: LyricPayload) => {
      setData((prev) => ({ ...prev, ...d }))
    })
    return () => { off?.() }
  }, [])

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const s = dragRef.current
      if (!s.active) return
      // 用屏幕坐标算位移，避免把窗口自身移动也算进去导致抖动
      const nx = s.startWinX + (e.screenX - s.startScreenX)
      const ny = s.startWinY + (e.screenY - s.startScreenY)
      void window.yun.lyricMove(nx, ny)
    }
    const onUp = () => {
      if (!dragRef.current.active) return
      dragRef.current.active = false
      setDragging(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [])

  const onPointerDown = async (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const bounds = await window.yun.lyricGetBounds()
    if (!bounds) return
    dragRef.current = {
      active: true,
      startScreenX: e.screenX,
      startScreenY: e.screenY,
      startWinX: bounds.x,
      startWinY: bounds.y,
    }
    setDragging(true)
  }

  return (
    <div
      className={`desktop-lyric${dragging ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
    >
      <div className="dl-current">{data.current || '♪'}</div>
      {data.trans && <div className="dl-trans">{data.trans}</div>}
      {data.next && <div className="dl-next">{data.next}</div>}
    </div>
  )
}
