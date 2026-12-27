// ---------------------------------------------------------------------------
// 音频磁盘缓存（参考 Coda AudioCache.swift / StreamingAudioCacheWriter.swift）
//
// 设计要点：
//   · 只缓存完整文件：回源拉整首流，边播边写 .part，收完 rename 原子发布
//   · 命中后按 Range 用 createReadStream 返回，seek 不再回源
//   · LRU 按 atime 淘汰，默认上限 500MB；lease 保护正在播放的文件
//   · 索引集中在 index.json，启动时校验文件是否存在，缺失条目自动清理
// ---------------------------------------------------------------------------
import fs from 'node:fs'
import path from 'node:path'

interface Entry {
  size: number
  atime: number
  contentType?: string
}

export const DEFAULT_CACHE_LIMIT = 500 * 1024 * 1024 // 500MB

function safeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_.:-]/g, '_')
}

export class AudioCache {
  private dir: string
  private indexFile: string
  private limit: number
  private entries = new Map<string, Entry>()
  private leases = new Map<string, number>()
  private writing = new Set<string>()

  constructor(dir: string, limit = DEFAULT_CACHE_LIMIT) {
    this.dir = dir
    this.indexFile = path.join(dir, 'index.json')
    this.limit = limit
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch { /* ignore */ }
    this.load()
  }

  private load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')) as Record<string, Entry>
      for (const [k, v] of Object.entries(raw || {})) {
        if (!v || typeof v.size !== 'number' || !Number.isFinite(v.size)) continue
        if (!fs.existsSync(this.pathFor(k))) continue
        this.entries.set(k, { size: v.size, atime: v.atime || Date.now(), contentType: v.contentType })
      }
      // 清掉索引里已失效的条目，并在启动时做一次上限裁剪
      this.save()
      this.prune()
    } catch {
      this.entries.clear()
    }
  }

  private save() {
    try {
      const tmp = this.indexFile + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.entries)), { mode: 0o600 })
      fs.renameSync(tmp, this.indexFile)
    } catch { /* ignore */ }
  }

  pathFor(key: string): string {
    return path.join(this.dir, safeKey(key) + '.audio')
  }

  private partPathFor(key: string): string {
    return path.join(this.dir, safeKey(key) + '.part')
  }

  /** 命中返回完整文件路径并更新 atime，否则 null */
  getPath(key: string): string | null {
    const e = this.entries.get(key)
    if (!e) return null
    const p = this.pathFor(key)
    try {
      if (fs.statSync(p).size !== e.size) {
        this.entries.delete(key)
        this.save()
        return null
      }
    } catch {
      this.entries.delete(key)
      this.save()
      return null
    }
    e.atime = Date.now()
    this.save()
    return p
  }

  /** 开始写缓存；同 key 正在写时返回 null（避免并发写同一文件） */
  beginWrite(key: string): { partPath: string; finalPath: string } | null {
    if (this.writing.has(key) || this.entries.has(key)) return null
    this.writing.add(key)
    return { partPath: this.partPathFor(key), finalPath: this.pathFor(key) }
  }

  /** 写完并原子发布 */
  commit(key: string, size: number, contentType?: string) {
    this.writing.delete(key)
    const part = this.partPathFor(key)
    const final = this.pathFor(key)
    try {
      if (size <= 0 || !fs.existsSync(part)) return this.abort(key)
      fs.renameSync(part, final)
      this.entries.set(key, { size, atime: Date.now(), contentType })
      this.save()
      this.prune()
    } catch {
      this.abort(key)
    }
  }

  /** 中止写入，删除残片 */
  abort(key: string) {
    this.writing.delete(key)
    try { fs.unlinkSync(this.partPathFor(key)) } catch { /* ignore */ }
  }

  /** 租借：prune 时跳过正在播放的条目，返回释放函数 */
  lease(key: string): () => void {
    this.leases.set(key, (this.leases.get(key) || 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const n = (this.leases.get(key) || 1) - 1
      if (n <= 0) this.leases.delete(key)
      else this.leases.set(key, n)
    }
  }

  /** 按 atime 升序淘汰，直到总大小不超过上限 */
  prune() {
    const list = Array.from(this.entries.entries())
      .sort((a, b) => a[1].atime - b[1].atime)
    let total = list.reduce((s, [, e]) => s + e.size, 0)
    let changed = false
    for (const [key, e] of list) {
      if (total <= this.limit) break
      if (this.leases.has(key)) continue
      try { fs.unlinkSync(this.pathFor(key)) } catch { /* ignore */ }
      this.entries.delete(key)
      total -= e.size
      changed = true
    }
    if (changed) this.save()
  }

  stats(): { count: number; bytes: number; limit: number } {
    let bytes = 0
    for (const e of this.entries.values()) bytes += e.size
    return { count: this.entries.size, bytes, limit: this.limit }
  }

  clear() {
    for (const key of this.entries.keys()) {
      try { fs.unlinkSync(this.pathFor(key)) } catch { /* ignore */ }
    }
    this.entries.clear()
    this.save()
  }
}

/** 解析 HTTP Range 头，返回闭区间 [start, end]；不合法返回 null */
export function parseRange(header: string | undefined, total: number): { start: number; end: number } | null {
  if (!header || total <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const [, a, b] = m
  if (!a && !b) return null
  let start = a ? Number(a) : Math.max(0, total - Number(b))
  let end = a && b ? Number(b) : total - 1
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  if (start >= total || end < start) return null
  return { start, end: Math.min(end, total - 1) }
}
