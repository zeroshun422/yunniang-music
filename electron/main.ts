import { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, safeStorage, screen, globalShortcut } from 'electron'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import crypto from 'node:crypto'
// 音质解析逻辑抽到独立模块，便于单测（见 tests/quality.test.ts）
import {
  initAutoUpdater,
  checkForUpdates,
  downloadUpdate,
  quitAndInstall,
  getUpdateStatus,
  getUpdateInfo,
} from './updater'
import {
  QUALITY_CHAIN as Q_CHAIN,
  levelToBr as qLevelToBr,
  inferRealLevel as qInferRealLevel,
  resolveWithFallback,
  fetchWithLegacyFallback,
} from './quality'
// Cookie 合并 / 校验逻辑抽到独立模块，便于单测（见 tests/auth.test.ts）
import { mergeCookie, hasLoginCredential } from './cookie'
import { AudioCache, parseRange } from './audio-cache'

// ---------------------------------------------------------------------------
// 云娘音乐 — Electron 主进程
// 负责：内嵌网易云 API 服务、Cookie 安全持久化、音质代理、缓存下载、桌面歌词窗口
// ---------------------------------------------------------------------------

// 仅当显式提供了 Vite dev server 地址时才走开发模式；
// 否则一律加载已构建的 dist/，这样 `npm start`（未打包）也能正常运行。
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || ''
const isDev = !!DEV_SERVER_URL
const PROXY_PORT_MIN = 47100
const PROXY_PORT_MAX = 47140
const NCM_API_PORT_MIN = 47200
const NCM_API_PORT_MAX = 47240

// Chromium 沙箱策略
//
// 默认保留沙箱（Electron 的安全基线）。仅在以下情况放宽：
//   1. 用户显式设置 YUNNIANG_DISABLE_SANDBOX=1（或 Electron 原生的
//      ELECTRON_DISABLE_SANDBOX=1，那个由原生层更早读取）
//   2. 检测到 chrome-sandbox 权限不正确（打包后常见，否则会直接启动失败）
//
// 说明 1：早期版本此处条件写反了（`!== '1'` 反而默认禁用沙箱），已修正。
// 说明 2（重要）：本函数救不了「chrome-sandbox 存在但缺 SUID」这一种情况。
//   Chromium 的 SUID helper 校验发生在 C++ 层、JS 还没开始执行，会直接 FATAL 退出。
//   实测：不带任何参数启动时，下面那行 console.warn 一次都不会打印，说明代码没跑到。
//   所以这是「权限已经正确、但其他原因需要放宽」时的兜底，不是缺 SUID 的逃生门。
//   缺 SUID 的正解是安装时 chmod 4755（见 build/after-install.sh），
//   临时绕过用 `ELECTRON_DISABLE_SANDBOX=1 <bin>` 或 `--no-sandbox`。
function shouldDisableSandbox(): boolean {
  if (process.env.YUNNIANG_DISABLE_SANDBOX === '1') return true
  if (process.platform !== 'linux') return false

  // 检查 chrome-sandbox 是否具备 SUID 且属主为 root —— 否则 Chromium 会拒绝启动
  try {
    const helper = path.join(path.dirname(process.execPath), 'chrome-sandbox')
    if (!fs.existsSync(helper)) return false // 缺失时不主动禁用，交给 Chromium 判断
    const st = fs.statSync(helper)
    const ownerIsRoot = typeof st.uid === 'number' ? st.uid === 0 : true
    const hasSuid = (st.mode & 0o4000) !== 0
    if (!ownerIsRoot || !hasSuid) {
      console.warn('[sandbox] chrome-sandbox 缺少 SUID/root 属主，为兼容而禁用沙箱')
      return true
    }
    return false
  } catch {
    return false
  }
}

const SANDBOX_DISABLED = shouldDisableSandbox()
if (SANDBOX_DISABLED) {
  app.commandLine.appendSwitch('no-sandbox')
}

// 关键：显式设置 WM_CLASS，让桌面环境能把窗口与 .desktop 条目/图标正确关联。
// 若不同步设置，Cinnamon/GNOME 任务栏会显示默认占位图标。
app.setName('yunniang-music')
if (process.platform === 'linux') {
  // Linux 下 WM_CLASS 由 app name 推导，需在 ready 之前固定
  app.commandLine.appendSwitch('class', 'yunniang-music')
}
if (SANDBOX_DISABLED) {
  app.commandLine.appendSwitch('disable-gpu-sandbox')
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// 单实例锁
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let mainWindow = null
let lyricWindow = null
let tray = null
let apiBaseUrl = ''
let apiServer = null
let audioCache: AudioCache | null = null

// userData 路径：登录 Cookie、缓存、下载都放在这里
const userDataDir = app.getPath('userData')
const cookieFile = path.join(userDataDir, 'login-session.bin')
const downloadDir = path.join(app.getPath('music'), '云娘音乐下载')
const cacheDir = path.join(userDataDir, 'audio-cache')

for (const d of [downloadDir, cacheDir]) {
  try { fs.mkdirSync(d, { recursive: true }) } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Cookie 加密持久化
//
// 优先使用 Electron safeStorage（Linux 下走 libsecret / KWallet / kwallet，
// 密钥由系统密钥环托管，本机其他程序无法推导）。
// 若系统无可用密钥环（如无桌面环境的服务器），回退到「机器信息派生密钥」的
// 旧方案，并通过文件头标记区分，保证老用户凭据仍可读取。
// ---------------------------------------------------------------------------

/** 新格式文件头（safeStorage 加密） */
const COOKIE_MAGIC_SAFE = Buffer.from('YSF1', 'ascii') // "YSF1"
/** 旧格式文件头（机器派生的 AES-256-GCM） */
const COOKIE_MAGIC_LEGACY = Buffer.from('YLG1', 'ascii')

/** 旧方案：由机器信息派生密钥（可被本机其他程序复现，仅作回退） */
function deriveLegacyKey() {
  const seed = [
    'yunniang-music-v1',
    app.getPath('userData'),
    process.env.HOME || '',
    require('node:os').hostname(),
  ].join('|')
  return crypto.createHash('sha256').update(seed).digest()
}

/**
 * 当前环境是否支持系统密钥环加密。
 * Electron 45 起 isEncryptionAvailable 已废弃，改用异步版本。
 */
async function safeStorageReady(): Promise<boolean> {
  try {
    const anySS = safeStorage as any
    if (typeof anySS.isAsyncEncryptionAvailable === 'function') {
      return !!(await anySS.isAsyncEncryptionAvailable())
    }
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/** 加密字符串（兼容 Electron 45 的异步 API 与旧版同步 API） */
async function secureEncrypt(plain: string): Promise<Buffer> {
  const anySS = safeStorage as any
  if (typeof anySS.encryptStringAsync === 'function') {
    const r = await anySS.encryptStringAsync(plain)
    // 返回 {shouldReEncrypt, result} 或 Buffer，做兼容
    const buf = r && r.result ? r.result : r
    return Buffer.from(buf)
  }
  return Buffer.from(safeStorage.encryptString(plain))
}

/** 解密（兼容异步/同步两种返回） */
async function secureDecrypt(payload: Buffer): Promise<string> {
  const anySS = safeStorage as any
  if (typeof anySS.decryptStringAsync === 'function') {
    const r = await anySS.decryptStringAsync(payload)
    return r && typeof r === 'object' && 'result' in r ? String(r.result) : String(r)
  }
  return safeStorage.decryptString(payload)
}

async function saveCookie(cookieStr: string): Promise<boolean> {
  try {
    // 落盘前必须先清洗：内嵌 API 的 body.cookie 是 Set-Cookie 混合串，
    // 带着 Max-Age / Expires / Path 等属性。若原样存入，下次请求直接把它当
    // Cookie 头发给网易云，/login/status 会返回 200 但无 profile，
    // 表现就是「扫码提示登录成功、却永远卡在登录页」。
    const clean = mergeCookie('', [cookieStr])
    let payload: Buffer

    if (await safeStorageReady()) {
      // 首选：系统密钥环
      payload = Buffer.concat([COOKIE_MAGIC_SAFE, await secureEncrypt(clean)])
    } else {
      // 回退：机器派生 AES-256-GCM
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', deriveLegacyKey(), iv)
      const enc = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      payload = Buffer.concat([COOKIE_MAGIC_LEGACY, iv, tag, enc])
    }

    fs.writeFileSync(cookieFile, payload.toString('base64'), { mode: 0o600 })
    return true
  } catch (e) {
    console.error('[cookie] save failed', e)
    return false
  }
}

async function loadCookie(): Promise<string> {
  try {
    if (!fs.existsSync(cookieFile)) return ''
    const raw = Buffer.from(fs.readFileSync(cookieFile, 'utf8'), 'base64')
    if (raw.length < 5) return ''

    const magic = raw.subarray(0, 4)
    let plain = ''

    // 新格式：safeStorage
    if (magic.equals(COOKIE_MAGIC_SAFE)) {
      const body = raw.subarray(4)
      if (!(await safeStorageReady())) {
        console.warn('[cookie] 凭据由系统密钥环加密，但当前环境不可用，无法解密')
        return ''
      }
      plain = await secureDecrypt(body)
    } else if (magic.equals(COOKIE_MAGIC_LEGACY)) {
      // 旧格式：机器派生密钥（向后兼容）
      const iv = raw.subarray(4, 16)
      const tag = raw.subarray(16, 32)
      const enc = raw.subarray(32)
      const d = crypto.createDecipheriv('aes-256-gcm', deriveLegacyKey(), iv)
      d.setAuthTag(tag)
      plain = Buffer.concat([d.update(enc), d.final()]).toString('utf8')
    } else {
      // 无文件头的历史数据：按旧方案尝试（兼容更早版本）
      const iv = raw.subarray(0, 12)
      const tag = raw.subarray(12, 28)
      const enc = raw.subarray(28)
      const d = crypto.createDecipheriv('aes-256-gcm', deriveLegacyKey(), iv)
      d.setAuthTag(tag)
      plain = Buffer.concat([d.update(enc), d.final()]).toString('utf8')
    }

    // 读回时再清洗一次：旧版本可能已经把带 Set-Cookie 属性的脏串落盘了，
    // 这里清洗能自动修复既有用户，不需要重新扫码登录。
    return plain ? mergeCookie('', [plain]) : ''
  } catch (e) {
    console.error('[cookie] load failed', e)
    return ''
  }
}

function clearCookie() {
  try { fs.unlinkSync(cookieFile) } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 内嵌 NeteaseCloudMusicApi
// ---------------------------------------------------------------------------
function findFreePort(start: number, end: number): Promise<number> {
  return new Promise<number>((resolve) => {
    let port = start
    const tryPort = () => {
      if (port > end) return resolve(0)
      const srv = net.createServer()
      srv.once('error', () => { port++; tryPort() })
      srv.once('listening', () => srv.close(() => resolve(port)))
      srv.listen(port, '127.0.0.1')
    }
    tryPort()
  })
}

async function startEmbeddedApi() {
  // 打包后 API 模块位于 resources/NeteaseCloudMusicApi
  // 开发时位于 <project>/node_modules/NeteaseCloudMusicApi
  const candidates = [
    // 打包后：模块在 asar 内的 node_modules 中
    path.join(app.getAppPath(), 'node_modules', 'NeteaseCloudMusicApi'),
    path.join(process.resourcesPath || '', 'app.asar', 'node_modules', 'NeteaseCloudMusicApi'),
    // 兼容旧布局（extraResources）
    path.join(process.resourcesPath || '', 'NeteaseCloudMusicApi'),
    path.join(app.getAppPath(), 'node_modules', 'NeteaseCloudMusicApi'),
    path.join(app.getAppPath(), '..', 'node_modules', 'NeteaseCloudMusicApi'),
    path.join(__dirname, '..', 'node_modules', 'NeteaseCloudMusicApi'),
    path.join(process.cwd(), 'node_modules', 'NeteaseCloudMusicApi'),
  ]

  const apiRoot = candidates.find((p) => p && fs.existsSync(path.join(p, 'server.js')))
  if (!apiRoot) {
    throw new Error(
      '内嵌 API 模块缺失，已尝试以下路径：\n' + candidates.join('\n')
    )
  }
  console.log('[api] 模块路径:', apiRoot)

  process.env.NETEASE_API_ROOT = apiRoot

  // 关键：NeteaseCloudMusicApi/util/request.js 在「被 require 时」就会同步读取
  // <tmpdir>/anonymous_token，若文件不存在会直接抛 ENOENT 导致应用启动崩溃。
  // 因此必须在 require 之前确保该文件存在（全新系统首次启动时它并不存在）。
  const anonTokenPath = path.resolve(require('node:os').tmpdir(), 'anonymous_token')
  if (!fs.existsSync(anonTokenPath)) {
    try {
      fs.writeFileSync(anonTokenPath, '', { encoding: 'utf-8', mode: 0o600 })
      console.log('[api] 已创建 anonymous_token:', anonTokenPath)
    } catch (e) {
      console.warn('[api] 无法创建 anonymous_token:', e.message)
    }
  }

  const serverJs = path.join(apiRoot, "server.js")
  const { serveNcmApi } = require(serverJs)
  const generateConfig = require(path.join(apiRoot, 'generateConfig.js'))

  try { await generateConfig() } catch (e) { console.warn('[api] generateConfig warn', e.message) }

  // 关键修复：generateConfig 会生成一个「随机中国 IP」写入 global.cnIp，
  // 服务端把来自 ::1 的请求的 X-Real-IP 替换成该随机 IP，
  // 而网易云服务端会因 IP 与真实出口 IP 不符触发风控（code -460）。
  // 清空它，让请求不携带伪造的 X-Real-IP。
  global.cnIp = ''

  const port = await findFreePort(NCM_API_PORT_MIN, NCM_API_PORT_MAX)
  if (!port) throw new Error('找不到可用端口启动内嵌 API')

  await serveNcmApi({ port, host: '127.0.0.1', checkVersion: false })
  apiBaseUrl = `http://127.0.0.1:${port}`
  console.log('[api] embedded server at', apiBaseUrl)
  return apiBaseUrl
}

// ---------------------------------------------------------------------------
// 音频代理：解决防盗链 Referer、跨域、音质回退，并做本地缓存
// ---------------------------------------------------------------------------


const levelToBr = qLevelToBr

async function ncmGet(apiPath, cookie, timeoutMs = 15000) {
  const url = apiBaseUrl + apiPath
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers = {}
    if (cookie) headers['cookie'] = cookie
    const res = await fetch(url, { headers, signal: controller.signal })
    const text = await res.text()
    try { return JSON.parse(text) } catch (e) { return { code: -1, raw: text } }
  } finally {
    clearTimeout(timer)
  }
}

const QUALITY_CHAIN = Q_CHAIN as unknown as Record<string, string[]>
const inferRealLevel = qInferRealLevel

/**
 * 获取歌曲播放地址。
 * 网易云对 /song/url/v1 有随机风控（返回 -460），实测概率约 40–60%，
 * 因此同一音质档位需要短间隔重试；全部档位都失败才判定失败。
 * 返回 { url, br, type, size, level, requestedLevel, error }
 */
async function resolveSongUrl(songId, wantedLevel, cookie) {
  const chain = (QUALITY_CHAIN[wantedLevel] || QUALITY_CHAIN.exhigh) as any[]

  // 单一档位的请求：v1 接口优先，失败后回退旧接口。
  // 具体的兜底判定抽在 quality.ts 的 fetchWithLegacyFallback 里（有单测覆盖），
  // 这里只负责发起两次请求 —— 避免"逻辑写在 main.ts 里、测试锁不住"。
  const fetchLevel = async (level) => {
    const v1 = async () => {
      const r = await ncmGet(
        `/song/url/v1?id=${encodeURIComponent(songId)}&level=${level}&encodeType=flac`,
        cookie
      )
      const item = r && r.data && r.data[0]
      if (r.code === 200 && item && item.url) {
        return { ok: true, url: item.url, br: item.br, type: item.type, size: item.size }
      }
      // 把原始 code 带出去，交给 fetchWithLegacyFallback 判断是否值得重试
      return { ok: false, code: r?.code }
    }

    const legacy = async () => {
      const br = levelToBr(level)
      const r2 = await ncmGet(`/song/url?id=${encodeURIComponent(songId)}&br=${br}`, cookie)
      const item2 = r2 && r2.data && r2.data[0]
      if (r2.code === 200 && item2 && item2.url) {
        return { ok: true, url: item2.url, br: item2.br, type: item2.type, size: item2.size }
      }
      return { ok: false, code: r2?.code }
    }

    return await fetchWithLegacyFallback(v1 as any, legacy as any)
  }

  // 用共享的重试 + 降级链实现（见 electron/quality.ts，已有单测覆盖）
  const res = await resolveWithFallback(chain, fetchLevel)

  if (!res.found) {
    return { url: null, error: res.lastError || '无法获取播放地址' }
  }

  // 服务端可能悄悄降级：以实际 br/type 反推真实档位，避免 UI 虚标「无损」
  const realLevel = inferRealLevel(res.level!, res.br, res.type)
  return {
    url: res.url,
    br: res.br,
    type: res.type,
    size: res.size,
    level: realLevel,
    requestedLevel: res.level,
  }
}

function startAudioProxy(): Promise<string> {
  // 不要用 `new Promise(async (resolve) => ...)`：executor 内抛错不会 reject，
  // 调用方的 await 会永久挂起。显式声明 Promise<string> 也修正了 port 被推断为 unknown。
  return new Promise<string>((resolve, reject) => {
    ;(async () => {
    const port = await findFreePort(PROXY_PORT_MIN, PROXY_PORT_MAX)
    if (!port) return resolve('')

    audioCache = new AudioCache(cacheDir)
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      res.setHeader('Access-Control-Allow-Origin', '*')

      // /audio?id=xxx&level=lossless
      if (u.pathname === '/audio') {
        const id = u.searchParams.get('id')
        const level = u.searchParams.get('level') || 'exhigh'
        const cookie = await loadCookie()
        if (!id) { res.writeHead(400); return res.end(JSON.stringify({ code: 400, msg: 'missing id' })) }

        const info = await resolveSongUrl(id, level, cookie)
        if (!info.url) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          return res.end(JSON.stringify({ code: 404, msg: info.error, level }))
        }

        // 让前端能通过 HEAD 拿到真实音质信息
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'x-audio-br': String(info.br || 0),
            'x-audio-type': String(info.type || ''),
            'x-audio-level': String(info.level || ''),
          })
          return res.end()
        }

        const cacheKey = `${id}:${info.level || level}`
        const baseHeaders: Record<string, string> = {
          'x-audio-br': String(info.br || 0),
          'x-audio-type': String(info.type || ''),
          'x-audio-level': String(info.level || ''),
          'accept-ranges': 'bytes',
        }

        // 1) 命中磁盘缓存：按 Range 流式返回，seek 不再回源
        const cached = audioCache.getPath(cacheKey)
        if (cached) {
          const stat = fs.statSync(cached)
          const range = parseRange(req.headers.range, stat.size)
          const release = audioCache.lease(cacheKey)
          res.on('close', release)
          if (range) {
            res.writeHead(206, {
              ...baseHeaders,
              'content-type': 'audio/mpeg',
              'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
              'content-length': String(range.end - range.start + 1),
              'x-cache': 'HIT',
            })
            fs.createReadStream(cached, range).pipe(res)
          } else {
            res.writeHead(200, {
              ...baseHeaders,
              'content-type': 'audio/mpeg',
              'content-length': String(stat.size),
              'x-cache': 'HIT',
            })
            fs.createReadStream(cached).pipe(res)
          }
          return
        }

        // 2) 未命中：边播边缓存。回源不转发 Range，拉完整流并同时写 .part，
        //    收完 rename 原子发布；这样全程不把整首歌读进主进程内存。
        try {
          const r = await fetch(info.url, {
            headers: {
              'Referer': 'https://music.163.com/',
              'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
            },
          })
          if (!r.ok || !r.body) {
            res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            return res.end(JSON.stringify({ code: 502, msg: `upstream status ${r.status}` }))
          }
          const contentType = r.headers.get('content-type') || 'audio/mpeg'
          const total = Number(r.headers.get('content-length')) || 0
          const range = total ? parseRange(req.headers.range, total) : null
          res.writeHead(range ? 206 : 200, {
            ...baseHeaders,
            'content-type': contentType,
            ...(range ? {
              'content-range': `bytes ${range.start}-${range.end}/${total}`,
              'content-length': String(range.end - range.start + 1),
            } : total ? { 'content-length': String(total) } : {}),
            'x-cache': 'MISS',
          })

          const nodeStream = Readable.fromWeb(r.body as any)
          const pending = audioCache.beginWrite(cacheKey)
          if (pending) {
            const writer = fs.createWriteStream(pending.partPath)
            let written = 0
            nodeStream.on('data', (chunk: Buffer) => { written += chunk.length })
            nodeStream.pipe(writer)
            writer.on('finish', () => audioCache.commit(cacheKey, written, contentType))
            writer.on('error', () => audioCache.abort(cacheKey))
            res.on('close', () => { if (!res.writableEnded) audioCache.abort(cacheKey) })
          }
          // 播放器只请求某一段时，从流中截取对应字节，避免整段灌给 audio 元素
          if (range) {
            let skipped = 0
            let sent = 0
            const span = range.end - range.start + 1
            nodeStream.on('data', (chunk: Buffer) => {
              if (skipped + chunk.length <= range.start) { skipped += chunk.length; return }
              const from = Math.max(0, range.start - skipped)
              const slice = chunk.subarray(from, Math.max(from, span - sent))
              if (slice.length) { sent += slice.length; res.write(slice) }
              skipped += chunk.length
              if (sent >= span) nodeStream.unpipe(res)
            })
            nodeStream.on('end', () => res.end())
          } else {
            nodeStream.pipe(res)
          }
        } catch (e) {
          audioCache.abort(cacheKey)
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ code: 502, msg: 'proxy fetch failed: ' + e.message }))
        }
        return
      }

      // /info?id=xxx&level=lossless — 只查音质信息，不下载音频
      if (u.pathname === '/info') {
        const id = u.searchParams.get('id')
        const level = u.searchParams.get('level') || 'lossless'
        const info = await resolveSongUrl(id, level, await loadCookie())
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify({
          code: info.url ? 200 : 404,
          requested: level,
          actualLevel: info.level || null,
          downgraded: !!(info.requestedLevel && info.level && info.level !== info.requestedLevel),
          br: info.br || 0,
          type: info.type || null,
          size: info.size || 0,
          error: info.error || null,
        }))
      }

      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: 404 }))
    })

    server.listen(port, '127.0.0.1', () => {
      console.log('[proxy] audio proxy at http://127.0.0.1:' + port)
      resolve(`http://127.0.0.1:${port}`)
    })
    })().catch(reject)
  })
}

export function getProxyBase() { return proxyBase || '' }
let proxyBase = ''

// ---------------------------------------------------------------------------
// 下载（无损缓存到磁盘）
// ---------------------------------------------------------------------------
async function downloadSong({ id, name, artist, level }, onProgress) {
  const info = await resolveSongUrl(id, level || 'lossless', await loadCookie())
  if (!info.url) throw new Error(info.error || '无法获取下载地址')

  const safe = (s: string) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
  // ext 来自服务端 info.type，必须清洗成纯字母数字，否则可构造路径穿越
  const rawExt = String(info.type || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'mp3'
  const ext = rawExt.includes('flac') ? 'flac' : rawExt
  const filename = `${safe(name)} - ${safe(artist)}.${ext}`
  const dest = path.join(downloadDir, filename)
  const part = dest + '.part'

  const r = await fetch(info.url, {
    headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0' },
  })
  if (!r.ok || !r.body) throw new Error('下载失败 HTTP ' + r.status)

  // 流式落 .part，完成后做大小校验再原子 rename，避免整首歌驻留内存或留下半截文件
  const total = Number(r.headers.get('content-length') || 0)
  const nodeStream = Readable.fromWeb(r.body as any)
  const writer = fs.createWriteStream(part)
  let received = 0
  await new Promise<void>((resolve, reject) => {
    nodeStream.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (onProgress && total) onProgress({ received, total, percent: Math.round(received / total * 100) })
    })
    nodeStream.on('error', reject)
    writer.on('error', reject)
    writer.on('finish', () => resolve())
    nodeStream.pipe(writer)
  })

  if (received === 0 || (total > 0 && received !== total)) {
    try { fs.unlinkSync(part) } catch { /* ignore */ }
    throw new Error(`下载不完整：期望 ${total || '>0'} 字节，实际 ${received} 字节`)
  }
  fs.renameSync(part, dest)
  return { path: dest, size: received, level: info.level, br: info.br, ext }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function setupIPC() {
  ipcMain.handle('app:getConfig', () => ({
    apiBase: apiBaseUrl,
    proxyBase,
    downloadDir,
    cacheDir,
    version: app.getVersion(),
    isDev,
  }))

  ipcMain.handle('app:getPlatform', () => ({
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  }))

  // --- 登录态 ---
  ipcMain.handle('auth:saveCookie', (_e, cookie) => saveCookie(cookie))
  ipcMain.handle('auth:loadCookie', () => loadCookie())
  ipcMain.handle('auth:clearCookie', () => { clearCookie(); return true })

  // --- 网易云接口透传（带上登录 Cookie） ---
  ipcMain.handle('ncm:request', async (_e, { path: apiPath, method = 'GET', body }) => {
    const cookie = await loadCookie()
    // 不注入 realIP：伪造的来源 IP 会触发网易云风控（code -460）
    const url = apiBaseUrl + apiPath
    try {
      const headers = { 'content-type': 'application/json' }
      if (cookie) headers['cookie'] = cookie
      const res = await fetch(url, {
        method,
        headers,
        body: method === 'POST' && body ? JSON.stringify(body) : undefined,
      })
      const text = await res.text()
      let data
      try { data = JSON.parse(text) } catch (e) { data = { code: -1, raw: text } }

      // 持久化登录凭据。
      //
      // 重要：内嵌的 NeteaseCloudMusicApi 用 `res.send(body)` 返回，
      // 并不会设置 Set-Cookie 响应头 —— 它把凭据放在 JSON 的 body.cookie 里
      // （见 module/login_qr_check.js、login_cellphone.js）。
      // 因此这里必须从 body.cookie 取，不能只依赖响应头，否则登录态永远存不下来。
      const bodyCookie = typeof data?.cookie === 'string' ? data.cookie : ''
      let merged = cookie
      if (bodyCookie && hasLoginCredential(bodyCookie)) {
        merged = mergeCookie(cookie, [bodyCookie])
      } else {
        // 兼容其它可能真的走响应头的场景
        const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
        if (setCookies.length) merged = mergeCookie(cookie, setCookies)
      }
      // 只有内容真的变化才落盘，避免无谓的写盘与密钥环调用
      if (merged && merged !== cookie) await saveCookie(merged)
      return data
    } catch (e) {
      return { code: -1, msg: '请求失败: ' + e.message }
    }
  })

  // 允许前端直接指定 cookie（登录流程中）
  ipcMain.handle('ncm:requestWithCookie', async (_e, { path: apiPath, cookie }) => {
    const url = apiBaseUrl + apiPath
    try {
      const res = await fetch(url, { headers: { cookie: cookie || '' } })
      const text = await res.text()
      try { return JSON.parse(text) } catch (e) { return { code: -1, raw: text } }
    } catch (e) {
      return { code: -1, msg: e.message }
    }
  })

  // --- 音质探测 ---
  ipcMain.handle('audio:probe', async (_e, { id, level }) => {
    if (!proxyBase) return { code: -1, msg: '代理未启动' }
    try {
      const r = await fetch(`${proxyBase}/info?id=${encodeURIComponent(id)}&level=${level}`)
      return await r.json()
    } catch (e) { return { code: -1, msg: e.message } }
  })

  // --- 下载 ---
  ipcMain.handle('audio:download', async (e, payload) => {
    const sender = e.sender
    try {
      const result = await downloadSong(payload, (p) => {
        sender.send('audio:downloadProgress', { id: payload.id, ...p })
      })
      return { ok: true, ...result }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('audio:openDownloadDir', () => shell.openPath(downloadDir))

  // --- 音频缓存统计与清理 ---
  ipcMain.handle('cache:stats', () => audioCache ? audioCache.stats() : { count: 0, bytes: 0, limit: 0 })
  ipcMain.handle('cache:clear', () => { audioCache?.clear(); return true })

  // --- 桌面歌词窗口 ---
  ipcMain.handle('lyric:show', (_e, text) => {
    if (!lyricWindow) createLyricWindow()
    if (lyricWindow) {
      lyricWindow.showInactive()
      lyricWindow.webContents.send('lyric:update', text)
    }
    return true
  })
  ipcMain.handle('lyric:update', (_e, payload) => {
    if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.webContents.send('lyric:update', payload)
    return true
  })
  ipcMain.handle('lyric:hide', () => { if (lyricWindow) lyricWindow.hide(); return true })
  ipcMain.handle('lyric:toggle', () => {
    if (lyricWindow && lyricWindow.isVisible()) { lyricWindow.hide(); return false }
    if (!lyricWindow) createLyricWindow()
    lyricWindow.showInactive(); return true
  })
  ipcMain.handle('lyric:setIgnoreMouse', (_e, ignore) => {
    // 刻意不生效：桌面歌词需要始终可交互才能拖动。
    // 保留这个通道是为了兼容旧渲染层调用，避免它们报「No handler registered」。
    return true
  })

  // 拖拽移动：渲染层监听 pointermove 后调用，坐标由渲染层按屏幕坐标算好。
  // 之所以不用 -webkit-app-region: drag，是因为它和 setIgnoreMouseEvents /
  // transparent 窗口在部分 Linux WM 下组合表现不稳定，而且无法做边界约束与位置持久化。
  ipcMain.handle('lyric:move', (_e, x, y) => {
    if (!lyricWindow || lyricWindow.isDestroyed()) return false
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    const b = lyricWindow.getBounds()
    // 夹到所有屏幕组成的虚拟桌面内，避免窗口被拖到屏幕外再也抓不回来
    const displays = screen.getAllDisplays()
    const minX = Math.min(...displays.map((d) => d.workArea.x))
    const minY = Math.min(...displays.map((d) => d.workArea.y))
    const maxX = Math.max(...displays.map((d) => d.workArea.x + d.workArea.width))
    const maxY = Math.max(...displays.map((d) => d.workArea.y + d.workArea.height))
    const nx = Math.round(Math.max(minX - b.width + 120, Math.min(maxX - 120, x)))
    const ny = Math.round(Math.max(minY, Math.min(maxY - 40, y)))
    lyricWindow.setPosition(nx, ny)
    return true
  })

  // 渲染层拖拽开始时查询当前窗口位置，作为位移基准
  ipcMain.handle('lyric:getBounds', () => {
    if (!lyricWindow || lyricWindow.isDestroyed()) return null
    return lyricWindow.getBounds()
  })

  // --- 窗口控制 ---
  ipcMain.handle('win:minimize', () => mainWindow?.minimize())
  ipcMain.handle('win:maximize', () => {
    if (!mainWindow) return false
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('win:close', () => mainWindow?.close())
  ipcMain.handle('win:isMaximized', () => mainWindow?.isMaximized() ?? false)

  // --- 自动更新 ---
  ipcMain.handle('update:info', () => getUpdateInfo())
  ipcMain.handle('update:status', () => getUpdateStatus())
  ipcMain.handle('update:check', () => checkForUpdates())
  ipcMain.handle('update:download', () => downloadUpdate())
  ipcMain.handle('update:install', () => {
    quitAndInstall()
    return true
  })
  ipcMain.handle('update:openReleasePage', () => {
    shell.openExternal('https://github.com/zeroshun422/yunniang-music/releases/latest')
    return true
  })
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

/**
 * 加载应用图标。
 * Electron 从 asar 内按路径加载 PNG 作为窗口图标时经常失败，
 * 因此显式读成 Buffer 再 createFromBuffer，确保 _NET_WM_ICON 被正确设置。
 */
function loadAppIcon(): Electron.NativeImage {
  const candidates = [
    path.join(__dirname, '../resources/icon.png'),
    path.join(process.resourcesPath || '', 'app.asar', 'resources', 'icon.png'),
    path.join(process.resourcesPath || '', 'resources', 'icon.png'),
    path.join(process.resourcesPath || '', 'icon.png'),
  ]
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) {
        const buf = fs.readFileSync(p)
        const img = nativeImage.createFromBuffer(buf)
        if (!img.isEmpty()) return img
      }
    } catch (e) { /* try next */ }
  }
  return nativeImage.createEmpty()
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    frame: false,
    backgroundColor: '#0b0b12',
    show: false,
    icon: loadAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())

  if (isDev) {
    mainWindow.loadURL(DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.on('maximize', () => mainWindow.webContents.send('win:maximized', true))
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('win:maximized', false))
  mainWindow.on('closed', () => { mainWindow = null })

  // 外链用系统浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

/**
 * 桌面歌词窗口的位置/尺寸持久化。
 *
 * 参考同类项目的做法（SPlayer、MoeKoeMusic）：位置存到磁盘，下次打开还原，
 * 并在恢复时做一次「是否还落在某块屏幕上」的校验，避免拔掉副屏后窗口跑到看不见的地方。
 */
const LYRIC_STATE_FILE = path.join(userDataDir, 'lyric-window.json')

interface LyricWinState { x?: number; y?: number; width?: number; height?: number }

function loadLyricWinState(): LyricWinState {
  try {
    const raw = fs.readFileSync(LYRIC_STATE_FILE, 'utf8')
    const j = JSON.parse(raw) as LyricWinState
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

function saveLyricWinState(s: LyricWinState) {
  try {
    fs.writeFileSync(LYRIC_STATE_FILE, JSON.stringify(s), { mode: 0o600 })
  } catch (e) {
    console.warn('[lyric] 保存窗口位置失败', e.message)
  }
}

/** 判断给定矩形是否与任一屏幕的工作区有足够重叠（否则视为越界） */
function isRectOnSomeDisplay(x: number, y: number, w: number, h: number): boolean {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea
    const ix = Math.max(0, Math.min(x + w, a.x + a.width) - Math.max(x, a.x))
    const iy = Math.max(0, Math.min(y + h, a.y + a.height) - Math.max(y, a.y))
    // 至少要露出 120x60 的一块，用户才抓得到
    return ix >= 120 && iy >= 60
  })
}

function createLyricWindow() {
  const saved = loadLyricWinState()
  const width = Math.max(320, saved.width || 900)
  const height = Math.max(100, saved.height || 160)

  // 位置合法就还原，否则居中
  const canRestore =
    Number.isFinite(saved.x) && Number.isFinite(saved.y) &&
    isRectOnSomeDisplay(saved.x as number, saved.y as number, width, height)

  lyricWindow = new BrowserWindow({
    width,
    height,
    ...(canRestore ? { x: Math.round(saved.x as number), y: Math.round(saved.y as number) } : { center: true }),
    frame: false,
    transparent: true,
    // 关闭边缘拖拽改尺寸：桌面歌词的整块区域都是拖动热区，
    // 边缘 resize 区会抢走 pointerdown，导致「拖一下窗口高度自己变了」。
    // 需要改尺寸时用 pinch/系统快捷键的场景极少，优先保证拖动手感。
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    // 必须可聚焦，否则部分 WM 下无法接收指针事件（拖拽会失效）。
    // 代价是点歌词会把焦点抢走，所以显示时用 showInactive()，并且不激活到任务栏。
    focusable: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // 不穿透：桌面歌词需要能被拖动、能响应hover。
  // 注意 Linux 上 setIgnoreMouseEvents 的 forward 选项是失效的（electron#16777），
  // 因此这里不采用「穿透 + forward 检测hover」的方案，而是让窗口一直可交互，
  // 交互元素用 -webkit-app-region: no-drag 排除，其余区域整体作为拖拽区。
  lyricWindow.setIgnoreMouseEvents(false)
  lyricWindow.setAlwaysOnTop(true, 'screen-saver')

  if (isDev) {
    lyricWindow.loadURL(DEV_SERVER_URL + '#/desktop-lyric')
  } else {
    lyricWindow.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/desktop-lyric' })
  }

  // 位置/尺寸变化后落盘（防抖，避免拖动过程中疯狂写文件）
  let saveTimer: NodeJS.Timeout | null = null
  const persist = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (!lyricWindow || lyricWindow.isDestroyed()) return
      const b = lyricWindow.getBounds()
      saveLyricWinState({ x: b.x, y: b.y, width: b.width, height: b.height })
    }, 400)
  }
  lyricWindow.on('move', persist)
  lyricWindow.on('resize', persist)

  lyricWindow.on('closed', () => {
    if (saveTimer) clearTimeout(saveTimer)
    lyricWindow = null
  })
}

function createTray() {
  try {
    const iconPath = path.join(__dirname, '../resources/tray.png')
    let img = nativeImage.createFromPath(iconPath)
    if (img.isEmpty()) img = nativeImage.createEmpty()
    tray = new Tray(img)
    tray.setToolTip('云娘音乐')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => mainWindow?.show() },
      { label: '桌面歌词', type: 'checkbox', checked: false, click: (item) => {
        // 用 checkbox 让托盘里能直观看到开关状态；点击后与主窗口的 store 状态对齐，
        // 避免「托盘开了、播放栏显示关着」这种不同步（旧版就有这个问题）。
        if (item.checked) {
          if (!lyricWindow) createLyricWindow()
          lyricWindow?.showInactive()
        } else {
          lyricWindow?.hide()
        }
        mainWindow?.webContents.send('lyric:toggled', !!item.checked)
      } },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]))
    tray.on('click', () => mainWindow?.show())
  } catch (e) {
    console.warn('[tray] init failed', e.message)
  }
}

// ---------------------------------------------------------------------------
// 全局媒体键（参考 Coda：动作枚举 → 绑定表 → 统一 dispatch）
// ---------------------------------------------------------------------------
const MEDIA_KEY_BINDINGS: Array<[string, 'toggle' | 'next' | 'prev' | 'pause']> = [
  ['MediaPlayPause', 'toggle'],
  ['MediaNextTrack', 'next'],
  ['MediaPreviousTrack', 'prev'],
  ['MediaStop', 'pause'],
]

function setupGlobalMediaKeys() {
  if (process.platform !== 'linux' && process.platform !== 'win32') return
  for (const [accelerator, action] of MEDIA_KEY_BINDINGS) {
    try {
      globalShortcut.register(accelerator, () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('player:command', action)
        }
      })
    } catch (e: any) {
      console.warn('[hotkey] 注册失败', accelerator, e?.message)
    }
  }
}

// ---------------------------------------------------------------------------
// 启动流程
// ---------------------------------------------------------------------------
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  try {
    await startEmbeddedApi()
  } catch (e) {
    console.error('[api] 启动失败', e)
    dialog.showErrorBox('云娘音乐启动失败', '内嵌音乐接口服务无法启动：\n' + e.message)
    app.quit()
    return
  }

  try {
    proxyBase = await startAudioProxy()
  } catch (e) {
    console.error('[proxy] 启动失败', e)
  }

  setupIPC()

  // 初始化自动更新：状态推送到主窗口
  initAutoUpdater((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update:status', status)
    }
  })

  createMainWindow()
  setupGlobalMediaKeys()
  createTray()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  globalShortcut.unregisterAll()
  if (apiServer && apiServer.close) { try { apiServer.close() } catch (e) {} }
})
