# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)：修复 bug 升 PATCH，新增功能升 MINOR，重大变更升 MAJOR。

## [2.3.1] - 2026-12-27

修复全屏播放页的音质菜单显示成「不透明暗灰块」的问题，改为透明液态玻璃。

### 三处叠加原因

1. **`compat.css:37` 自引用循环**：`--glass-pop: var(--glass-pop)` 覆盖了
   `tokens.css:150` 的正确定义，形成变量依赖环 → 该变量失效，全应用浮层底色受影响。
   删除此行即恢复。
2. **全屏页套用了主窗口配色**：`now-playing.css` 里 `.np .u-menu` 直接用了
   `var(--label)` / `var(--glass-pop)`。浅色主题下菜单文字变暗灰、
   深色主题下底色偏不透明，于是看起来是一块挡住歌词的灰板。
3. **`.u-quality__item` 被源序覆盖**：与 `.u-menu__item` 同为单类选择器，
   后者的 `height:32px` / `padding:0 var(--sp-2)` 压掉了音质项的双行布局。

### 修法

- 删除 `compat.css:37` 的自引用行
- `.u-quality__item` 改为组合选择器 `.u-menu__item.u-quality__item` 提权
- 全屏页菜单改为针对深色沉浸背景的液态玻璃：
  `rgba(255,255,255,0.10)` + `blur(32px) saturate(1.9) brightness(1.12)` +
  顶部棱边高光 + 底部焦散 + 白色文字，背后的歌词和封面取色都能透出来

### 验证

- 真实 Electron 窗口截图核对：歌词与进度条透过菜单可见，白字清晰，
  6 档音质双行排布正常，底部显示「正在播放：超清母带 · 885.6 kbps」
- computed style：`rgba(255,255,255,0.1)` / `blur(32px) saturate(1.9) brightness(1.12)`
- `npm run typecheck` 通过（含 electron）；`npm test` 123/123

## [2.3.0] - 2026-12-27

新增沉浸式全屏播放页（对照 [Coda](https://github.com/Wow-CaiCai/Coda)
`NowPlayingView.swift` 的 `regularLayout`）。

### 界面

- 点击播放栏封面或歌名打开全屏播放页；Esc 收起，空格播放/暂停，左右方向键切歌
- 左栏：大封面 + 歌名/歌手 + 收藏/队列
- 右栏：居中滚动歌词（当前行放大加粗、翻译行、上下渐隐，无歌词显示「♪ 纯音乐，请欣赏」）
  + 进度条 + 音质胶囊 + 播放控制 + 音量 + 底部工具（歌词/队列/收起）
- 背景：封面大模糊 + 暗化遮罩 + v2.2.0 的封面取色变量，缓慢漂移动画；
  `prefers-reduced-motion` 关闭动画；窄窗口自动退化为单栏

### 工程

- 新增 `src/pages/NowPlaying.tsx`、`src/styles/now-playing.css`
- `src/store/ui.ts` 增加 `nowPlaying` 状态
- 全屏页作为 `.app` 的同级 fixed 层渲染，不受主窗口任何包含块或主题过渡影响

### 验证

- 真实 Electron 窗口打开全屏页并截图核对：封面、歌名、49 行歌词、音质胶囊、
  进度、控制、音量、工具条均正常渲染，背景随封面取色
- `npm run typecheck` 通过（含 electron）；`npm test` 123/123

## [2.2.0] - 2026-12-27

对标 [Coda](https://github.com/Wow-CaiCai/Coda) 的一批架构与体验改进。

### 修复

- **切音质不再丢播放进度**：`startAt` 现在在 `loadedmetadata` 后真正 seek 到 `audio.currentTime`；暂停状态下切音质也会重载新源并保持暂停
- **去掉每次播放的第二次音质探测**：第一次 `probeAudio` 已返回 `actualLevel`/`br`/`type`，重复探测只会把风控概率翻倍
- **主进程纳入类型检查**：`npm run typecheck` 现在同时检查 `src` 与 `electron`，修掉 3 个既有类型错误（`findFreePort` / `startAudioProxy` 的 Promise 类型、`info.fee` 不存在）
- **文档去掉 npx**：改用 `npm run typecheck` / `npm run smoke`（CI 的同步改动待具备 workflow 权限的 token 推送）
- **下载文件名扩展名清洗**：`info.type` 来自服务端，此前未清洗可构造路径穿越

### 新增

- **封面取色驱动环境光**（参考 Coda `ArtworkPalette.swift`）：10×10 离屏 canvas + HSB 圆周加权均值求主色相，饱和度与亮度钳制，低 alpha 护栏保证文字对比度；换歌 600ms 平滑过渡。用 `usePlayer.subscribe` 实现，不触发 React 重渲染
- **Linux 全局媒体键**：`MediaPlayPause` / `MediaNextTrack` / `MediaPreviousTrack` / `MediaStop`，按 Coda 的「动作枚举 → 统一 dispatch」结构转发给播放器；退出时注销
- **音频代理改真流式 + 磁盘缓存启用**：
  - 不再 `Buffer.from(await r.arrayBuffer())` 整首读进主进程内存，改为 `Readable.fromWeb().pipe(res)` 边下边播
  - `cacheDir` 从死功能变为真实缓存：完整文件 `.part` 原子发布，命中后按 Range 流式返回（seek 不再回源），500MB LRU + `lease` 保护正在播放的文件
  - 设置页显示缓存占用与「清理缓存」按钮
- **统一音质名称与码率格式**（参考 Coda `unified-audio-quality.md`）：补齐 `jyeffect`/`sky` 中文名，码率最多一位小数、去末尾 `.0`，降级按实际档位显示

### 工程

- 测试运行器改为自动发现 `tests/*.test.ts`，新增 13 个用例（封面取色 5 + 音频缓存 8），总计 **123/123**
- `Settings.tsx` 的 `usePlayer()` 整店订阅改为细粒度 selector

### 验证

- `npm run typecheck` 通过（含 electron）；`npm test` 123/123
- 真实启动：已登录直接进入主界面，无热键注册失败
- 音频代理实测：首次完整请求 `x-cache: MISS`，7,555,245 字节流式写入 `audio-cache/`；再次 `Range: bytes=1024-2047` 返回 `x-cache: HIT`、`206 Partial Content`

### 未做（说明）

- **MPRIS2 D-Bus 服务**：需要引入 D-Bus 依赖或手写协议栈，本版先用 `globalShortcut` 覆盖键盘媒体键，GNOME/KDE 媒体控制面板集成留待后续
- Coda 的插件系统、Metal 全屏 shader、AutoMix：与云娘单音源 Linux 定位不符，明确不照搬

## [2.1.1] - 2026-12-27

修复扫码登录提示「登录成功，正在进入…」但永远卡在登录页。

### 现象

手机扫码并确认后，二维码下方显示「登录成功，正在进入…」，
但页面一直不跳转，反复扫码也一样。

### 根因：落盘的 cookie 带着 Set-Cookie 属性

内嵌 NeteaseCloudMusicApi 的 `login_qr_check.js` 把多条 `Set-Cookie` 头
直接 `join(';')` 放进 `body.cookie`，形态是：

```
MUSIC_U=xxx; Max-Age=1296000; Expires=...; Path=/; __csrf=yyy; Max-Age=...
```

`auth:saveCookie` 原样加密落盘，而 `ncm:request` 的 `loadCookie()` 读出后
**直接当作 Cookie 请求头发出去**，混入了 `Max-Age` / `Expires` / `Path` 等属性。

实测对照（同一份凭据、同一个 `/login/status`）：

| cookie 形态 | 长度 | 结果 |
|---|---|---|
| 落盘原样（含属性） | 4054 字节 | `dataCode:200, hasProfile:false` → 判未登录 |
| 用 `mergeCookie` 清洗后 | 1168 字节 | `dataCode:200, hasProfile:true`（昵称正常返回） |

于是 `refreshUser()` 拿不到 profile、`user` 仍为 null，
`App.tsx` 的 `if (!user) return <LoginPage />` 继续显示登录页，
而 `Login.tsx` 已经把文案改成了「登录成功，正在进入…」——卡死。

### 修法

- `saveCookie` 落盘前用 `mergeCookie('', [cookieStr])` 清洗，只保留合法键值
- `loadCookie` 读回时再清洗一次：**自动修复已经落盘脏 cookie 的老用户**，
  不需要重新扫码、也不需要手动删凭据文件
- `loginByQrPoll` 若 `refreshUser()` 没拿到 profile，不再谎报成功，
  改为提示「凭据已保存，但登录态暂时无法确认，请点击刷新重试」；
  `Login.tsx` 据此判断是否显示「登录成功，正在进入…」

### 验证

- 用本机已落盘的脏 cookie 重启修复后的应用：不再出现登录页，
  日志出现 `[OK] /login/status`、`[OK] /likelist?uid=8262356131`、
  `[OK] /personalized/newsong`、`[OK] /recommend/resource`，主窗口正常打开
- 新增回归测试覆盖真实脏串形态（110/110 通过）
- `typecheck` 0 错误

## [2.1.0] - 2026-12-01

桌面歌词窗口支持拖动，位置与尺寸会记住。

### 为什么之前拖不动

旧实现给歌词窗口设了 `setIgnoreMouseEvents(true, { forward: true })`，
想靠 `forward` 在鼠标悬停时检测并临时解锁。但 **`forward` 选项在 Linux 上根本不生效**
（electron/electron#16777，2019 年提出、至今 open）。

实测验证：给窗口注入鼠标移动，页面里 `mousemove` 命中数为 **0**。
也就是说窗口压根收不到指针事件，所谓「悬停解锁」的路径从一开始就不存在。

### 参考了同类开源项目

- **MoeKoeMusic** 的修复（PR #735，已合并）：在 Linux 上直接跳过发送「忽略鼠标事件」，
  让窗口始终可交互。他们原本也踩了同一个 `forward` 失效的坑。
- **SPlayer** 的做法：窗口不穿透，拖动用 `pointerdown/pointermove` + IPC 设置窗口位置，
  而不是依赖 `-webkit-app-region: drag`。好处是可以做屏幕边界约束和位置持久化。

本项目两种都取了：**不穿透 + 手动 pointer 拖动 + 位置持久化**。

### 改动

**主进程 `createLyricWindow`**
- `focusable: false` → `true`（部分 WM 下不可聚焦的窗口收不到指针事件）
- `setIgnoreMouseEvents(false)`，不再依赖失效的 `forward`
- `resizable: true` → `false`：整块窗口都是拖动热区，边缘 resize 区会抢走 `pointerdown`。
  实测这个问题很直观——拖一下窗口，高度自己从 160 涨到了 265
- `show()` → `showInactive()`，避免点歌词时把键盘焦点从主窗口抢走
- 位置/尺寸落盘到 `userData/lyric-window.json`，并做「是否还落在某块屏幕上」校验，
  拔掉副屏后不会跑到看不见的地方

**新增 IPC**
- `lyric:move(x, y)`：设置窗口位置，夹紧到所有屏幕组成的虚拟桌面内
- `lyric:getBounds()`：拖拽开始时取基准位置
- `lyric:setIgnoreMouse` 保留但改为空操作（兼容旧调用，避免报 "No handler registered"）

**渲染层 `DesktopLyric.tsx`**
- `pointerdown` 记录屏幕坐标与窗口基准位，`pointermove` 按差值算出新位置
- 用 `screenX/screenY` 而不是 `clientX/clientY`：窗口自己在移动，
  用相对坐标会形成正反馈抖动

**同时修掉的旧问题**
- 托盘菜单的「桌面歌词」改为 checkbox，并回推 `lyric:toggled` 给主窗口，
  解决「托盘开了但播放栏显示关着」的状态不同步

### 验证

- 真实 Electron 透明窗口注入拖动：窗口 `(250,250)` → `(442,358)`，
  位移 `+192/+108` 与注入量完全一致，尺寸保持 `900x160` 不变
- 拖动前先确认 `XQueryPointer` 命中的正是歌词窗口的 XID，排除打错目标的假阳性
- `typecheck` 0 错误；`npm test` 109/109

## [2.0.4] - 2026-11-27

修复桌面歌词窗口「背景是一整块纯色矩形，盖住壁纸」。

### 症状

桌面歌词窗口本该是透明悬浮在桌面上的歌词，实际显示成一整块纯白矩形
（深色主题下是纯黑），完全看不到壁纸，像「背景没设成透明」。

### 根因：`body::before` 没被关掉

`tokens.css:322` 给主窗口加了一层「环境光」伪元素，作为玻璃组件可被模糊的底图：

```css
body::before {
  content: '';
  position: fixed; inset: 0; z-index: -1;
  background:
    radial-gradient(...), radial-gradient(...), radial-gradient(...),
    var(--aurora-base);   /* ← 不透明：#f2f2f7 / #000000 */
}
```

桌面歌词走的是同一个 `index.html` 和同一套 CSS，只是给 `<body>` 加了
`desktop-lyric-body` 类。而旧规则只覆盖了 body 自身：

```css
body.desktop-lyric-body { background: transparent; }
```

**伪元素是独立的绘制层，覆盖 body 的 background 管不到它。**
`--aurora-base` 又是不透明色，于是整个窗口被它填满。

用真实窗口读 computed style 复核（修复前）：

```
body                     → rgba(0,0,0,0)      ✅
body::before             → display:block, bg-color: rgb(242,242,247)  ❌
```

### 修法

```css
body.desktop-lyric-body::before { display: none; }
```

修复后 `body::before` 的 computed `display` 变为 `none`，窗口真正透出桌面。

### 顺带修掉的第二个问题

透明修好后立刻暴露：只有主歌词有深色衬底，**翻译和下一句直接压在背景上**。
遇到浅色壁纸时那两行白字几乎不可读。

现在三行都有衬底，透明度递减以保持层次（当前 0.34 > 翻译 0.26 > 下一句 0.18），
并补齐 `line-height` 与内边距，避免行距过挤。

### 验证

- 真实 Electron 透明窗口 + 灌入真实歌词，截图确认桌面文字能透过歌词层可见
- 修复前 `body::before` computed display 为 `block`、底色 `rgb(242,242,247)`；
  修复后为 `none`
- `typecheck` 0 错误；`npm test` 109/109

## [2.0.3] - 2026-11-24

修复 Ubuntu 24.04 上「.deb 能装上但一启动就崩溃」。

### 现象

```
FATAL:sandbox/linux/suid/client/setuid_sandbox_host.cc:172
The SUID sandbox helper binary was found, but is not configured correctly.
Rather than run without sandboxing I'm aborting now.
You need to make sure that /opt/云娘音乐/chrome-sandbox is owned by root and has mode 4755.
```

`/opt/云娘音乐/chrome-sandbox` 实际是 `-rwxr-xr-x root root`，缺 SUID 位。

### 根因：自定义 postinst 整份替换掉了内置模板

`electron-builder.yml` 里的 `deb.afterInstall: build/after-install.sh` 会**完全取代**
`app-builder-lib/templates/linux/after-install.tpl`，而旧的自定义脚本只做了
`update-desktop-database` + `gtk-update-icon-cache`，于是内置模板里这些逻辑全部丢失：

| 丢失的能力 | 后果 |
|---|---|
| `chmod 4755 chrome-sandbox` | 启动即 FATAL（本文主问题） |
| `update-alternatives --install` | 没有 `/usr/bin/yunniang-music` 命令入口 |
| 安装 `resources/apparmor-profile` 到 `/etc/apparmor.d/` | Ubuntu 24 上 Electron namespace sandbox 被 userns 限制卡住 |

### 为什么不照抄内置模板

内置模板用 `unshare --user true` 探测 userns，成功则 `chmod 0755`、失败才 `chmod 4755`。
实测本机 `kernel.apparmor_restrict_unprivileged_userns=1`，但普通 shell 的
`unshare --user true` 仍然返回成功 → 模板会选 `0755` → 依然崩。
而 Chromium 只要发现 `chrome-sandbox` 存在却权限不对就直接 abort，不会回退到 userns sandbox。

因此新脚本**无条件** `chown root:root` + `chmod 4755`，并在 SUID 不可用（如 `/opt` 在
`nosuid` 挂载点）时明确告警，而不是静默失败。

### 另外修掉一个假的逃生门

`electron/main.ts` 里 `YUNNIANG_DISABLE_SANDBOX=1` 的判断位于 JS 层，而 Chromium 的
SUID 检查在原生层、JS 执行之前就完成了。实测无参数启动时，
`[sandbox] chrome-sandbox 缺少 SUID/root 属主` 这行警告**一次都没打印**（`grep -c` 为 0），
证明该分支根本没被执行到。

真正有效的是 Electron 内置的 `ELECTRON_DISABLE_SANDBOX=1`（原生层读取）：

```bash
ELECTRON_DISABLE_SANDBOX=1 yunniang-music
```

已在本文档与告警信息中改用正确的变量名。

### 关于 AppImage

Ubuntu 24.04 只带 `libfuse3-3`，`libfuse2` 已改名为 `libfuse2t64` 且默认不装，直接运行
AppImage 会报 `dlopen(): error loading libfuse.so.2`。需要：

```bash
sudo apt install libfuse2t64
```

AppImage 内的 `chrome-sandbox` 同样是 `0755`，可能仍会撞上同一个 SUID 问题，
此时用 `ELECTRON_DISABLE_SANDBOX=1 ./yunniang-music-2.0.3-x86_64.AppImage` 启动。

### 验证

- `bash -n build/after-install.sh` 语法通过
- 模板宏 `${executable}` / `${sanitizedProductName}` 均在 `bashTemplateOptions` 中定义
- 重新打包后 `dpkg-deb --ctrl-tarfile` 确认 postinst 含 `chmod 4755`
- 安装后 `stat -c '%a %U:%G' /opt/云娘音乐/chrome-sandbox` 应为 `4755 root:root`
- `ELECTRON_DISABLE_SANDBOX=1` 与 `--no-sandbox` 两条临时启动路径均已实测可出窗口

## [2.0.2] - 2026-11-19

修复「非会员完全无法播放（level=standard 无链接）」。

### 真实原因不是会员

先做了实测，排除了会员权益这个假设：

| 请求 | 结果 |
|---|---|
| `/song/url/v1`（新接口） | **`-460` 风控**："检测到您的网络环境存在风险" |
| `/song/url`（旧接口） | **`200` + 有效音频地址**（128kbps MP3） |
| 音频地址 HEAD | `200`、`audio/mpeg`、632 KB |

也就是说：**歌曲是可播的，账号权益也够**，问题在代码。

### 根因：兜底条件写反了

```js
if (!retryable) {
  return await viaLegacy(level)   // ← 只在「非风控」时才走旧接口
}
return { ok: false, retryable: true }  // ← 风控 -460 时直接判失败
```

原意是"风控错误靠重试解决"。但实测恰恰相反：**风控只针对 v1 接口**，
旧接口在同一时刻仍然可用。而代码偏偏在风控时不走旧接口 ——
重试 5 次 × 6 个档位，全部拿到 `-460`，最终判定"无链接"。

这个错误读代码看不出来（逻辑"看起来"合理），只有实测能发现。

### 修法

1. **抽成可测纯函数** `fetchWithLegacyFallback`（`electron/quality.ts`）：
   v1 失败后**无论风控还是无版权，都先试旧接口**；两者都失败才判断是否重试
   （风控可重试、无版权不可重试，避免浪费 5 次）
2. `main.ts` 改为调用该函数，不再自己实现一份 —— 逻辑写在这里测试锁不住

### 验证

- **真实环境端到端**：v1 返回 `-460` 时，旧接口拿到 128kbps MP3，
  `<audio>` 实测 `readyState=4`、`duration=39.47s`、`currentTime` 正常前进
- 新增 **8 个单元测试**覆盖兜底路径（v1 成功不兜底 / 风控兜底 / 无版权也兜底 /
  异常兜底 / 两者皆失败时的可重试判定 / 旧接口抛异常不炸流程）
- `npm test` **109/109**（原 101 + 新增 8）
- typecheck 0 错误

### 附注

排查时我最初用 mock preload 探测接口，返回的全是假数据，得出了错误结论。
后续同类问题必须用真实主进程环境（`serveNcmApi` + 真实接口）验证。

## [2.0.1] - 2026-11-18

修复 v2 音质菜单无法切换。

### 症状

点击播放栏右侧的音质胶囊，看不到菜单，表现为「点了没反应」。

### 成因

CSS 定位被意外覆盖：

- `.u-menu` 声明 `position: fixed`（给右键菜单用，那种要相对视口定位）
- `.u-quality` 声明 `position: absolute`（要相对音质胶囊向上弹出）

两者都是**单类选择器、优先级相同**，靠源码顺序决胜负。
`.u-menu` 定义在文件更后面，覆盖了 `.u-quality` 的 absolute，
音质菜单于是按 `fixed + bottom/right` 定位，直接飞到视口外。

实测坐标：`top = -310px`（在屏幕上方 310px 处），完全不可见。

### 修法

用组合选择器提升优先级，不再依赖源码顺序：

```css
.u-menu.u-quality {
  position: absolute;
  bottom: calc(100% + var(--sp-2));
  right: 0;
  left: auto;
  top: auto;
}
```

### 验证

- 实测菜单回到视口内（`top=426`，`inView=true`），6 档音质齐全
- 逐档切换确认：标准 → 较高 → 极高 → SQ → HR → 母带，胶囊文案全部跟随
- 无损档正确显示 `is-lossless` 高亮
- UI 回归新增 6 项断言（菜单可见性、定位方式、档位数、切换生效、自动关闭）
- **注入 bug 验证**：把组合选择器改回单类后，断言精确复现 `top=-310`，证明测试有效
- typecheck 0 错误；101/101 测试；13 路由冒烟；UI 回归 31 项全通过

## [2.0.0] - 2026-11-18

**UI 整体重写**（iOS 26 风格）。功能逻辑未动，视觉与样式架构全部更换。

旧版完整备份在 tag `ui-v1-backup-1.10.1` 与分支 `backup/ui-v1-1.10.1`，
工作区外还有独立快照 `../yunniang-ui-backup-v1/`。

### 为什么重写而不是继续改

v1 的问题不是"某个地方不好看"，而是**没有设计体系**：

| 症状 | 实测数据 |
|---|---|
| 内联样式散落 | **300 处**，分布在 19 个文件 |
| 圆角取值混乱 | **10 种**（2/3/4/5/6/7/8/10/12/18px） |
| 颜色直接写字面量 | 多处 `#fff`、`rgba(...)` 硬编码 |
| 玻璃各写一套 | 每个组件重复写 `backdrop-filter` |

这些决定了"改一处只能好看一处"，无法靠增量修补收敛。

### 新的样式架构（三层）

| 文件 | 职责 |
|---|---|
| `src/styles/tokens.css` | 设计令牌：颜色 / 圆角 / 间距 / 字阶 / 动效 |
| `src/styles/ui.css` | 组件样式：骨架 / 导航 / 卡片 / 列表 / 播放栏 / 浮层 |
| `src/styles/compat.css` | 兼容层：旧类名映射 + v1 令牌别名 |

分层理由：令牌是"值"，ui 是"用法"，compat 是"过渡"。改配色只动 tokens，
改组件只动 ui，页面迁移期靠 compat 保证不回归。

### iOS 26 风格的具体落地

- **圆角只有 5 档**（6/10/16/22/28px + 胶囊），全部走 `corner-shape: squircle`
  连续曲率，替代 v1 的 10 种散落取值
- **8pt 栅格**：所有留白是 4 的倍数，杜绝 7px/9px 这类"看起来差不多"的偏差
- **层次靠明度不靠阴影**：画布比卡片淡一档，卡片比浮层淡一档
- **超大标题**（34px / 680 字重 / -0.03em 字距），替代 v1 的 21px 平铺标题
- **分组列表**：整张列表是一个圆角卡片 + 内缩分割线，替代 v1 的裸表格
- **浮动侧边栏**：四周留边 + 大圆角 + 独立阴影，替代 v1 的贴边实心条
- **克制动效**：只响应动作（hover/active），不做装饰性动画

### 保留不变

Liquid Glass 与连续曲率圆角继续使用，并做了一致化：

- 播放栏仍浮在内容之上、`blur(1px)`、能透见底层文字
- 所有玻璃面统一走 `.u-glass` / `.u-group` / `.u-list`，不再各写一套
- `corner-shape: squircle` 统一由 `--corner-shape` 控制
  （本机 Chromium 156 实测计算值 `superellipse(2)`）

### 修复的两个问题

1. **主题切换文字对比度跌到 1.12:1**
   重写时漏了"画布与文字必须同帧瞬切"。若让画布参与过渡而文字不参与，
   切换瞬间文字已是白色、画布还是浅色。修正后对比度 **18.82:1**。

2. **v1 令牌被删除导致大面积失色**
   重写令牌时删掉了 `--text-0/--bg-1/--accent-soft` 等旧名，
   但页面内联样式仍在引用。20 个旧令牌已全部在 compat.css 中别名到新令牌。

### 验证

- `typecheck` 0 错误；`npm test` 101/101
- 13 路由冒烟通过，无控制台错误
- 14 路由 × 明暗 = **28 张截图**全部渲染成功
- 新增 `scripts/check-ui-v2.js`：**25 项** UI 回归全通过
  （布局几何 / 玻璃材质 / squircle / 右键菜单 / 抽屉 / 主题切换 / 遮挡检查）
- 性能：无 GPU 加速下滚动 p95 中位数 **16.8ms**（60fps）
- 删除失效的 `scripts/check-glass.js`（依赖 v1 类名，职责已由 check-ui-v2 接管）

## [1.10.1] - 2026-11-17

修复右键菜单「连续右键时交替失效」。

### 症状

连续右键歌曲行，菜单会第一次弹出、第二次什么都不弹、第三次又正常 ——
用户侧表现为"右键偶尔没反应"。

### 成因

两个监听器竞争：

- 歌曲行的 `onContextMenu` 是 React 合成事件（挂根容器冒泡）
- `SongContextMenu` 的 `document.addEventListener('contextmenu', close)` 也在冒泡

两者顺序取决于 React 根容器与 `document` 的相对位置，并不稳定。
document 的 close 若后执行，就会把刚 show 的菜单状态抹掉。

### 修法

在捕获阶段判断右击落点：落在 `.song-row` 内则不关闭（行会开新菜单），
落在别处才关闭。捕获阶段先于冒泡，不受 React 顺序影响。

同时 `click` 处理也加了"点在 `.menu` 内部就不关"，避免菜单项 onClick 打架。

### 关于测试的坦白

这个 bug **无法用自动化测试稳定守住**。我试了同步读取、连续右键不同行、
重复右键同一行三种序列，注入旧代码后断言依然全绿 ——
因为旧行为依赖监听时序，而时序在测试环境不可控。

所以只断言"右键能弹出"与"点空白能收起"两个确定行为，
并在 DESIGN-GLASS.md 记录成因，供后续手动验证（连续右键 6 次）。

### 验证

- typecheck 0 错误；101/101 测试；13 路由冒烟无控制台错误
- 交互回归 23 项全通过
- 手动复核：playlist 页连续右键 6 次全部弹出；点空白/点侧边栏可收起；
  点菜单项后收起
- 逐页复测：playlist / like / daily / radar / cloud / rank / artist / search
  右键均正常

## [1.10.0] - 2026-11-17

播放栏改为**浮在内容之上**，并大幅降低模糊 —— 现在能透过它看到下面的字。

### 根因：播放栏背后原本是空的

之前播放栏是 flex 子项、占据布局高度，内容区止于它的上沿。
**播放栏背后永远是纯色背景**，所以无论模糊调多小，都透不出任何东西。
调模糊参数是在解决错误的问题。

改为绝对定位覆盖后，内容区延伸到窗口底部，滚动时文字从播放栏背后经过。

### 模糊降到 1px

实测扫描（同样的列表内容滚到播放栏背后）：

| blur | 结果 |
|---|---|
| 0px | 文字完全清晰，但无玻璃质感 |
| **1px** | **文字可读，仍有柔化感** ← 采用 |
| 2px | 字已糊到无法辨认 |
| 8–28px | 只剩色块 |

模糊（原来是 28px）现在只承担"柔化"，遮蔽交给不透明度：
浅色 alpha 0.16 → **0.22**，深色 0.26 → **0.30**。

### 三处必须同步补偿

播放栏不再占布局高度后，以下位置需手动补：

- `.content-scroll` 的 `padding-bottom`
- `.sidebar` 的 `padding-bottom`（否则用户信息区被盖住）
- `SongRow` 虚拟列表高度

统一用新增的 `--bar-clearance`（`player-h + bar-gap * 3`）。
实测 like / settings / cloud / rank 四页滚到底时，最后一行都完整可见。

### 验证

- typecheck 0 错误；101/101 测试；13 路由冒烟无控制台错误
- 交互回归 **21 项**全通过（抽屉几何断言改为校验「抽屉不与播放栏重叠」，
  不再硬编码高度公式，布局再调整也不会假红）
- 遮挡检查：四页滚到底 `fullyVisible` 均为 true

## [1.9.0] - 2026-11-17

两项改动：播放栏恢复真正的 liquid glass（高透明），主题切换不再"看着难受"。

### 1. 播放栏改回真正的 liquid glass

v1.8.0 曾把播放栏改成「静态磨砂底」，依据是「无 GPU 下大面积模糊会掉帧」的实测。
但那次把**最坏情况当成了唯一情况**，代价是丢掉整块玻璃的质感。

复测结论：

| 环境 | 实时模糊的表现 |
|---|---|
| **有 GPU（绝大多数机器）** | 帧序列连续 16.7ms，慢帧 0 |
| 无 GPU（最坏情况） | 隔帧丢帧，30fps |

所以恢复实时 `backdrop-filter`，并把透明度大幅压低：

- 浅色 alpha **0.40 → 0.16**（下限 0.08）
- 深色 alpha **0.62 → 0.26**（下限 0.14）
- 新增 `--blur-bar: 28px`（比浮层更强，液体玻璃靠「强模糊 + 极低不透明」成立）

现在能清楚透出身后的列表内容，不再是那块不透明的浅色板。

### 2. 主题切换：修掉两个独立问题

用户反馈"浅色深色切换看着不舒适"，实测是两个互不相干的成因。

**问题一：通配过渡导致掉帧**

旧实现用 `html[data-theme-animating] *` 给所有元素加过渡。
701 元素的页面上，**701 个元素全部持有 transition**，各自插值。

改用 `@property` 注册可插值颜色变量，过渡只发生在 `:root`：

- 自身带 transition 的元素：**701 → 24**
- 过渡位置：逐元素 → `:root` 上 5 个变量

**问题二：前景与背景中途撞色（真正让人难受的原因）**

这才是"看着不舒适"的主因 —— 文字在过渡中途会短暂消失。

实测最低对比度（like 页，侧边栏文字）：

| 尝试 | 最低对比度 |
|---|---|
| 同时插值 | 1.59:1 |
| 文字延后 150ms | 1.51:1 |
| 文字瞬切 + 延迟 230ms | 1.86:1 |
| 背景换快起步缓动 | 2.31:1 |
| 扫描 delay 0/40/80/120/150ms | 1.55 / 1.55 / 1.14 / 1.73 / 1.21 |

结论：**调时序治不了**。深色文字与浅色文字之间的任何线性插值都经过中灰，
而背景过渡中段也是中灰，必然相遇。

最终方案：**页面主背景与文字改为同帧瞬切**（保持原有 16:1 对比），
只让玻璃面板与边框做 620ms 渐变。最低对比度 **1.07 → 9.66**。

### 顺带修复

- CSS 文件里两处历史编辑损坏（`.titl` 与 `ebar-nav` 残留片段）
- 回归测试新增 3 项：过渡规模、过渡集中位置、切换全程对比度

### 验证

- typecheck 0 错误；101/101 测试；13 路由冒烟无控制台错误
- 交互回归 **21 项**全通过
- 主题切换：中位数 16.7ms（60fps）、最低对比度 9.66:1
- 播放栏：浅色 rgba(255,255,255,0.16) + blur(28px)，深色 rgba(30,30,44,0.26)

## [1.8.0] - 2026-11-17

两项视觉增强：可调玻璃透明度、悬浮式连续曲率播放栏。

### 1. 玻璃透明度调节（设置 → 外观）

滑块范围 20%–180%（100% 为设计基准），整体作用于侧边栏、面板、抽屉、
菜单、标题栏与播放栏，持久化在 `localStorage`。

实现上**JS 只写一个数字**（`--glass-scale` 到 `<html>`），
配色仍是 CSS 一处真源：

```css
--ga-2: clamp(var(--gmin-2), calc(var(--gab-2) * var(--glass-scale)), var(--gmax-2));
--glass-2: rgb(var(--gc-2) / var(--ga-2));
```

三个关键约束（均已实测）：
- 派生层必须定义在 `:root` 上，与 JS 内联写变量的元素相同；
  定义在子元素上不会随变量变化
- alpha 基准 `--gab-*` 必须独立存在，否则滑块只能做成绝对值、层次关系无法恢复
- 上下限按层级区分：菜单下限 0.34 保证压得住底下内容，面板可低至 0.10

两端都做了 clamp，实测拉到底也不会让文字不可读（浅色下限 0.14、深色 0.30）。

### 2. 悬浮播放栏 + 连续曲率圆角

播放栏从「贴窗口底边的横条」改为「悬浮的圆润玻璃块」：

- 四周留 10px 间距，自身高度 78px，圆角 26px
- 用 `corner-shape: squircle` 做苹果式连续曲率（Chromium 139+ 原生支持，
  实测本机 Electron 45 / Chrome 156 计算值为 `superellipse(2)`）
- 抽屉同步改为悬浮对齐：右侧留同样 gap、底部让开整条播放栏、圆角一致
- 不支持 `corner-shape` 的浏览器直接忽略该声明，退化为普通圆角

### 修复一个实测发现的性能问题

播放栏悬浮后模糊层从 78px 高横条变成 1340×98 的块，滚动时出现
**稳定的隔帧丢帧**（帧序列交替 16.7/33.3ms，掉到 30fps）。

排查结论：代价与**模糊层面积**成正比，与半径几乎无关 ——
缩小半径（14→4px）、`contain:paint`、`content-visibility`、`will-change`、
独立合成层全部无效；把模糊层缩到 400px 宽才归零。

解法：播放栏改用「静态磨砂底 + 顶部柔光」，不再实时采样背后。
它位于窗口最底部、下方无易变内容，观感损失极小，滚动恢复连续 16.7ms。
该底色仍有独立 alpha，会随透明度滑块变化。

### 验证

- typecheck 0 错误；101/101 测试通过；13 路由冒烟无控制台错误
- 交互回归 **18 项**全通过（新增 3 项透明度断言：缩放生效、下限保护、上限保护）
- 性能：无 GPU 加速下帧序列连续 16.7ms，与 1.7.0 基线一致
- 降级：CDP 模拟 `prefers-reduced-transparency`，播放栏与侧边栏均转为实心

## [1.7.0] - 2026-11-17

玻璃材质升级为**真实光学折射**（`feDisplacementMap` 背景弯折），不再是单纯的
描边 + 高光伪装。纯视觉增强，无功能改动。

### 新增 `.glass-refract` 材质类

参考 liquid-glass-react 的核心手法，但**不引入任何依赖、不改任何 JSX 结构**：

- 位移滤镜全局定义在 `index.html`（一次定义，不参与 React 渲染）
- 折射由 `::before` 伪元素承载，内容层自动 `z-index: 1`
- 已应用于：登录卡、右键菜单、音质菜单

关键设计：位移贴图**中心为中性灰**（`#808080` → 位移量 0），只有边缘偏离。
所以中心内容不弯、只有棱边弯 —— 这是文字仍然清晰的根本原因。

### 修复三个已实测的陷阱

1. **文字被一起弯折**
   `feDisplacementMap` 作用于 `SourceGraphic`（含全部内容）。直接挂在带文字的
   卡片上会扭成乱码。必须拆两层：折射层（无内容）+ 内容层（z-index 抬起）。

2. **会破坏 `position: fixed` 定位**
   `filter` 会让元素成为包含块。实测：抽屉 `right` 偏移 20px、`height` 被裁成 0。
   因此 `.player-bar` / `.main-area` / `.app-shell` **永不**使用该类。

3. **降级时折射必须关闭**
   无 `backdrop-filter` 时位移滤镜只是弯折一张空白背景，会产生边缘锯齿；
   `prefers-reduced-transparency` 下折射也纯属干扰。两处降级均已显式关闭，
   已用 CDP 模拟媒体特性验证（filter/backdrop 都变为 `none`）。

### 同时调整

- 厚壁 bevel 从 1 层内高光升级为 6 层 inset（±2px 棱光 / ±6px 厚壁 / 内圈暗边 / 顶部硬光）
- 斜向 135° 高光带，只在棱上出光，替代原来纵向通铺的 sheen
- 模糊半径下调（面板 5px / 浮层 18–20px）：玻璃变透才看得见折射
- 浅色不透明度 0.50–0.74 → 0.26–0.62，环境光相应加强到 0.17–0.20

### 验证

- typecheck 0 错误；101/101 测试通过；13 路由冒烟无控制台错误
- 交互回归 15 项全通过（新增「菜单挂载折射滤镜」断言，并支持查 `::before` 层）
- 性能：无 GPU 加速下滚动 p95 中位数 16.8ms（60fps），A/B 对照确认折射零开销
- 新增 `scripts/shot-login.js`（登录页折射验证）、`scripts/check-perf.js`（帧时间）

## [1.6.1] - 2026-11-16

文档与截图同步，无代码改动。

- 新增 `docs/DESIGN-GLASS.md`：Liquid Glass 设计基线（玻璃层级、取色方式、
  模糊半径、圆角、阴影），以及三个必须避开的坑（`backdrop-filter` 包含块、
  `--bg-hover` 不能当填充色、禁用态不能只降 opacity）
- README 补充 Liquid Glass 说明、3 条相关设计决策与「视觉回归」小节
- `docs/screenshots/*` 全部替换为新界面截图（13 张浅色 + 登录页）

## [1.6.0] - 2026-11-16

> 本次为**纯视觉层改造**：不新增、不删减任何业务功能，所有交互流程与状态管理未变。
> 涉及文件 7 个（1 个样式表 + 6 个页面的内联样式），无逻辑改动。

### 设计基线

| 维度 | 浅色 | 深色 |
|---|---|---|
| 玻璃底色 `--glass-1/2/3` | 白 0.55 / 0.50 / 0.62 | rgb(30,30,44) 0.58–0.64 |
| 弹层 `--glass-pop` | 白 0.74 | rgb(40,40,58) 0.76 |
| 模糊半径 `--blur-1/2/3/pop` | 18 / 24 / 30 / 36 px | 同左 |
| 饱和度提升 | 180% | 180% |
| 内高光 | inset 0 1px 0 white 0.75 | white 0.10 |
| 圆角 | 面板 14px · 卡片 12px · 菜单 12px · 抽屉沿用 0（贴边推挤） | 同左 |

取色原则：
- **浅色**用白色叠层，透明度随「离用户越近」递增（面板 0.50 < 抽屉 0.62 < 菜单 0.74）
- **深色**不靠「变白」而靠「提亮」，白色仅叠 0.05–0.12，否则整块发灰失去通透
- **描边两层**：外描边取墨色低透明（浅 0.08 / 深 0.30）+ 内高光白线，
  这条「棱边」是玻璃能否立起来的关键，单靠半透明底会糊成一片

### 核心实现

1. **环境光层**（`body::before`）：主窗口保持不透明，玻璃模糊的对象由应用自绘的
   四色极光渐变提供。不依赖桌面壁纸与窗口合成器，X11/Wayland 行为一致，
   也不需要给 `BrowserWindow` 加 `transparent`（避免拖影与黑底风险）。
2. **`::before` 承载播放栏模糊**：`.player-bar` 内的队列/歌词抽屉是 `position: fixed`。
   若把 `backdrop-filter` 直接写在 `.player-bar` 上，它会成为 fixed 后代的**包含块**，
   抽屉将从「贴视口右侧」退化为「贴播放栏内部」并被 78px 高度裁掉。
   改由 `::before` 伪元素承载模糊后，视觉结果一致且不产生包含块。
3. **控件实心令牌** `--control-fill / -hover / -active`：`--bg-hover`、`--bg-active`
   已改为半透明叠加（用于 hover 反馈），不能再用作按钮、输入框、滑块轨道的底色，
   否则会与背后玻璃混出灰雾。需要确定实心灰的地方一律改用这组新令牌。

### 动效与降级

三层防线，按破坏性从小到大：

1. `@supports not (backdrop-filter)` → 全部玻璃退化为实心色，同时隐去环境光层
2. `prefers-reduced-transparency: reduce` → 同上，并显式 `backdrop-filter: none`
3. `prefers-reduced-motion: reduce` → 关闭卡片位移、菜单/抽屉/提示条入场动画；
   另预留 `html[data-glass="lite"]` 压缩模糊半径（本次不提供触发它的 UI）

### 无障碍

- 全部文本对比度实测：正文/标题 16:1，次要文字 ≥3.9:1（浅）/ 4.8:1（深）
- 补 `:focus-visible` 焦点环（2px 强调色 + 2px offset），鼠标点击不显示
- `.btn.primary:disabled` 不再用整体 opacity 降透明度（白字压浅红会掉到 2:1 以下），
  改为中性实心底 + 弱化文字

### 验证

- `npm run typecheck`：0 错误
- `npm test`：101/101 通过（改造未触碰任何被测代码）
- 冒烟：13 个路由全部渲染成功，无控制台错误
- 视觉：新增 `scripts/shot-themes.js`，14 路由 × 明暗两套 = 28 张截图
- 交互回归：新增 `scripts/check-glass.js`，14 项断言全通过
  （抽屉贴视口右侧、推挤 400px、菜单置顶、过渡期玻璃不闪、对比度达标）
- 性能：无 GPU 加速最坏情况下滚动 60fps（avg 15.1ms / p95 16.8ms）

### 回滚

改造集中在单一提交，`git revert <sha>` 即可完整回退；
样式令牌与组件规则均在 `src/styles/global.css`，未散落到多个文件。

## [1.5.1] - 2026-11-14

修复**登录信息丢失**（重启后需重新登录）。两个根因都已定位并用测试锁定。

### 根因一：登录凭据从未被正确持久化（主因）

内嵌的 `NeteaseCloudMusicApi` 用 `res.send(body)` 返回响应，**不设置 `Set-Cookie`
响应头**，而是把凭据放在 JSON 的 `body.cookie` 字段里
（见 `module/login_qr_check.js`、`module/login_cellphone.js`）。

主进程旧实现只读响应头：

```ts
const setCookies = res.headers.getSetCookie()  // 恒为空数组
if (setCookies.length) { /* 永远不执行 */ }
```

于是登录凭据**从未落盘**。实测 `body.cookie` 的真实形态还是「多条 Set-Cookie 用
`join(';')` 拼成的长串」，属性与键值对交织：

```
MUSIC_U=xxx; Max-Age=1296000; Path=/; __csrf=yyy; Max-Age=1296000; Path=/
```

旧 `mergeCookie` 用 `split(';')[0]` 取第一段，恰好只留下匿名的 `NMTID`，
这与事故现场文件内容完全吻合（文件里只有 `NMTID`，没有 `MUSIC_U`）。

**修复**
- 主进程改为从 `body.cookie` 提取凭据并合并落盘，响应头作为兼容分支保留
- 抽出 `electron/cookie.ts`，按「逐段扫描、跳过 Set-Cookie 属性名」解析，
  不再用 `split(';')[0]` 截断
- 扫码登录成功（code 803）后直接用接口返回的凭据落库，不再只依赖读回

### 根因二：风控响应被误判为「登录过期」并删除凭据

`bootstrap` 里只要 `/login/status` 非 200 就 `clearCookie()`，
而网易云风控（`-460`）与临时限流会返回非 200 —— 一次偶发风控就能抹掉登录态。

**修复**
- 新增 `classifyLoginStatus()` 三态判定：仅服务端**明确**表示未登录
  （301/302/-201/400/10004）才清理凭据
- 风控（-460/-447/-462）、5xx、网络失败、未知 code 一律判为 `unknown`，
  **保留凭据**，只标记未登录

### 其它
- `hasLoginCredential()` 精确判断 `MUSIC_U` 非空；`includes('MUSIC_U')`
  会被 `MUSIC_U=` 这种空值误判
- 新增 `electron/cookie.ts`（纯函数，无 Electron 依赖，便于单测）

### 回归
| 项目 | 结果 |
|---|---|
| 类型检查 | 0 错误 |
| 单元测试 | 101 / 101（新增 29 个，覆盖 cookie 解析与登录态判定） |
| 注入 bug 验证 | 把 `mergeCookie` 改回 `split(';')[0]` → 3 个测试失败，确认非假测试 |
| 真机验证 | 修复后凭据成功落盘（`hasMUSIC_U=true`，1588 字节），`/login/status` 返回 `nickname=长野原烟花店biu`、`vipType=110` |

## [1.5.0] - 2026-11-13

自动更新的「下载更新」接入 **gh-proxy 加速镜像**，并修复了导致应用内下载必然失败的两个缺陷。

### 新增：下载加速
- 更新源改为 `https://v4.gh-proxy.org/` 前缀 + `releases/latest/download`（永续最新地址），
  元数据与安装包下载都走加速镜像
- 实测：直连 GitHub 的大文件 Range 请求返回 302 且实收 0 字节；经镜像返回 206、
  单段 1MB 校验通过（ELF 魔数正确），多段 Range 返回 `multipart/byteranges`，
  完整下载 131,852,213 字节达 24–40 MB/s 并通过 sha512 校验
- 设置页新增「下载通道」一行，显示当前走加速镜像还是直连 GitHub
- 镜像检查失败时自动回退直连 GitHub 并重新检查（此时才会重建 provider 与文件 URL）
- deb 与 AppImage 均支持应用内下载；deb 下载完成后由 electron-updater 通过
  pkexec / sudo 提权安装

### 修复（重要）
1. **应用内下载必然 404**：`appImage.artifactName` 原用中文 `${productName}`，
   electron-builder 为兼容 GitHub 将附件改写为 `YunniangMusic-<v>-x86_64.AppImage`，
   但 `latest-linux.yml` 记录的是 `yunniang-music-<v>-x86_64.AppImage`，
   两者不一致 → 检查能过、下载永远 404。现将产物名固定为纯 ASCII 的
   `${name}-${version}-${arch}.AppImage`，产物、元数据、上传附件三者统一。
2. **无效的下载阶段镜像回退**：`downloadUpdate()` 复用的是检查阶段缓存的
   `updateInfoAndProvider`（其中已含拼好的代理 URL），此时更换 feed 不会改变
   正在下载的地址，只会重复下载同一个失败 URL。已移除该分支，回退只保留在
   检查阶段；下载失败给出明确中文提示并引导「前往下载页」手动获取。
3. 自动回退期间抑制 electron-updater 派发的中间 error 事件，避免 UI 状态抖动。
4. `unknown` 安装形态不再显示无法生效的「下载更新」按钮。
5. 错误状态文案不再一律显示「检查失败」（下载失败也会复用该状态）。

### 发版清单（已写入 README）
创建 Release 必须上传**三个**附件：AppImage、deb、`latest-linux.yml`，
且 AppImage 附件名必须与 yml 中 `files[].url` 完全一致。

### 回归
| 项目 | 结果 |
|---|---|
| 类型检查 | 0 错误 |
| 单元测试 | 72 / 72 |
| 端到端下载（gh-proxy，经本地转发服务） | 进度 18.6% → 100%，131852213 字节，sha512 通过，`update-downloaded` 触发 |

## [1.4.0] - 2026-11-13

新增**自动更新**。用户不再需要手动重新下载安装包。

### 实现
- 新增 `electron/updater.ts`：封装 `electron-updater`，提供检查 / 下载 / 安装能力
- 打包配置加入 `publish` 段（provider: github），打包时自动生成 `app-update.yml`
- 启动后延迟 8 秒检查更新，避免与首屏加载抢资源
- 设置页新增「软件更新」分组：显示当前版本、安装形态、状态、操作按钮

### 按安装形态区分策略
| 形态 | 行为 |
|---|---|
| **AppImage** | 支持应用内更新：检测到新版本 → 下载 → 重启自动生效 |
| **deb** | 需要 sudo 安装，因此只提示新版本并提供「前往下载页」按钮 |

### 交互设计
- `autoDownload = false`：由用户确认后再下载，不偷偷占带宽
- 检查失败**不弹窗**，只在设置页显示错误状态（更新失败不该打扰听歌）
- 下载中显示百分比进度条
- 通过 `update:status` 事件实时推送到渲染进程

### 修复（重要）
**此前的发版流程遗漏了 `latest-linux.yml`。**
electron-builder 一直在本地生成该文件，但历史上从未上传到 Release，
导致自动更新检查报 `404 Cannot find latest-linux.yml`。
本版已补上，并在发版清单中固定该步骤。

### 新增依赖
- `electron-updater@6.8.11`（唯一新增依赖）

### 回归
| 项目 | 结果 |
|---|---|
| 单元测试 | 72 / 72 |
| 类型检查 | 0 错误 |
| 冒烟测试 | 13 / 13 路由 |
| 实机验证 | 更新检查成功读到远端元数据，正确判断「已是最新版本」 |

---

## [1.3.0] - 2026-11-13

工程优化：**让测试真正有效** + **大列表虚拟滚动**。

### 1. 测试从"假"变"真"（重要）

**此前的问题**：`tests/player.test.ts` 里内联了一份逻辑副本，
测试跑的是副本而不是源码。源码改了、测试照样通过 —— 属于无效测试。

**修复**：
- 新增 `src/store/queue-logic.ts`，把队列/进度/历史等纯逻辑抽出为独立模块
- `player.ts` 改为**调用**这些真实实现，不再各自维护一份
- 测试直接 `import` 源码模块
- 测试运行器改为 `bundle: true` + 路径别名，把被测源码一起编译

**有效性验证**：故意在 `queue-logic.ts` 注入 bug（删除当前项时不夹紧索引），
测试立刻 **71 通过 / 1 失败**；恢复后 **72 全通过**。

测试数量：**50 → 72**，新增覆盖：
- `computeNextIndex`（循环/顺序/随机/边界）7 例
- `computePrevIndex` 3 例
- `shuffleInPlace`（集合不变/确定性/空数组）3 例
- `buildQualityNotice` 4 例
- `createPlayHistory` 上限与去重增强 1 例

### 2. 大列表虚拟滚动

**实测问题**：「我喜欢的音乐」1221 首 → **13431 个 DOM 节点**，
创建 + 布局耗时 **202ms**，滚动明显掉帧。

**修复**：
- 新增 `src/components/VirtualList.tsx`（无新增依赖，手写约 90 行）
- `SongList` 在 **> 200 首**时自动启用虚拟滚动，小列表保持原渲染
- 用 `ResizeObserver` 自动测量容器高度，窗口缩放自适应

**实测效果**：

| 指标 | 优化前 | 优化后 | 改善 |
|---|---|---|---|
| 渲染行数 | 1221 | **22** | **-98%** |
| DOM 节点 | 13431 | **695** | **-95%** |
| 滚动 | — | 正常（滚到 5000px 显示第 91–112 首） | ✅ |
| 无障碍 | — | `aria-rowcount="1221"` | ✅ |

### 其他
- 测试 mock 补齐 1221 首的大列表场景，并修掉了 `switch` 中重复的 `case`（后一个永远不会执行）

### 回归
| 项目 | 结果 |
|---|---|
| 单元测试 | **72 / 72** |
| 类型检查 | **0 错误** |
| 冒烟测试 | **13 / 13 路由** |

---

## [1.2.2] - 2026-11-13

调整主题切换过渡时长：**320ms → 800ms**（用户反馈过渡太快）。

### 改动
| 位置 | 旧值 | 新值 | 作用 |
|---|---|---|---|
| `global.css` `--theme-transition-duration` | `320ms` | `800ms` | 文档与 JS 对齐用 |
| `global.css` `transition-duration` | `320ms !important` | `800ms !important` | **实际生效值** |
| `theme.ts` `TRANSITION_MS` | `320` | `800` | 控制移除动画标记的时机 |

> 三处必须同步：JS 的标记移除时机若小于 CSS 过渡时长，过渡会被中途截断。

### 保持不变
- 过渡属性集合、缓动曲线 `cubic-bezier(0.4, 0, 0.2, 1)`、延迟 `0s` 均未改动
- `prefers-reduced-motion: reduce` 下仍为 `0.01ms` 瞬时切换
- store 层在 reduce 时不挂 `data-theme-animating`，直接落定
- 首帧 `init()` 仍不播放过渡
- 所有配色值零改动

### 验证
| 检查项 | 结果 |
|---|---|
| 实际 `transition-duration` | `0.8s` |
| 浅→深 曲线 | 0ms `(245,246,248)` → 300ms `(93,93,97)` → 700ms `(10,10,15)` 连续插值 |
| 深→浅 曲线 | 0ms `(10,10,15)` → 300ms `(162,163,166)` → 700ms `(245,246,248)` 对称 |
| 减少动态效果 | 仍为 `1e-05s`，且 store 跳过动画标记 |
| 单元测试 | 50 / 50 |
| 类型检查 | 0 错误 |
| 冒烟测试 | 13 / 13 路由 |

---

## [1.2.1] - 2026-11-13

修复主题切换时的视觉突兀问题，加入平滑颜色过渡。

### 问题成因
CSS 变量本身**不可过渡**。改变 `:root[data-theme]` 的定义时，浏览器会在同一帧把所有引用该变量的元素一次性替换成新值，不产生插值 —— 表现为"瞬间闪变"。
实测证据：切换后同一帧内 `body` 背景已从 `rgb(245,246,248)` 直接变成 `rgb(10,10,15)`，无任何中间值。

### 方案
不试图过渡「变量」，而是过渡**最终计算出的颜色属性**：
- 切换主题前给 `<html>` 挂临时属性 `[data-theme-animating]`
- 该属性存在期间，CSS 对 `background-color` / `border-color` / `color` / `fill` / `stroke` / `box-shadow` 启用过渡
- 过渡结束（320ms + 60ms 余量）后移除该属性

这样避免了两个副作用：常驻的通配 `transition` 会让 hover 手感变迟钝、也会增加渲染开销。

### 过渡参数
| 参数 | 取值 | 理由 |
|---|---|---|
| 时长 | **320ms** | 低于 200ms 时深→浅的明度跨度太大仍显突兀；高于 400ms 会让人等得不耐烦。320ms 是介于两者、且不拖沓的取值 |
| 缓动 | **cubic-bezier(0.4, 0, 0.2, 1)** | 标准 Material 减速曲线：起步快、收尾缓，符合「状态切换」的语义，避免线性过渡的机械感 |
| 延迟 | **0s** | 主题切换无需错峰，所有元素同步渐变更自然 |

### 兼容处理
- **首帧**：`init()` 传 `animate=false`，直接落定不播放过渡 —— 否则 deep 用户会看到「浅色→深色」的渐变，反而像闪屏
- **减少动态效果**：`prefers-reduced-motion: reduce` 时把 duration 降到 `0.01ms`，等同瞬时切换
- **滚动条**：`::-webkit-scrollbar*` 显式 `transition: none`，Chromium 对其颜色过渡支持不稳定会闪烁
- **变量取值**：`transition-duration` 使用字面量而非 `var()` —— 实测「通配选择器 + !important + var()」会让 duration 被解析成 `0s`，导致过渡完全失效

### 验证
| 检查项 | 结果 |
|---|---|
| 浅→深 中间帧 | `rgb(151,151,155)`（真实插值） |
| 深→浅 中间帧 | `rgb(104,105,109)` |
| 终值与 v1.2.0 | 完全一致，配色零改动 |
| 首帧闪屏 | 无（`data-theme` 首帧即终值，`animating` 为 false） |
| 减少动态效果 | duration 降为 `1e-05s` |
| 单元测试 | **50 / 50** |
| 类型检查 | **0 错误** |
| 冒烟测试 | **13 / 13 路由** |

---

## [1.2.0] - 2026-11-13

新增**浅色模式**。两套主题共用同一套 CSS 变量，无平行样式分支。

### 新增
- **浅色主题**（默认），深色通过 `[data-theme="dark"]` 覆盖
- 侧边栏底部「浅色模式 / 深色模式」切换项（太阳/月亮图标）
- 主题偏好持久化到 `localStorage`（键 `yun-theme`）
- 首帧主题引导脚本（`<head>` 内联 + CSP `sha256` 白名单），避免深色用户看到浅色闪屏

### 变量体系
`src/styles/global.css` 中以 `:root` 定义浅色、`:root[data-theme="dark"]` 覆盖深色，两套同名变量：

| 分组 | 变量 |
|---|---|
| 背景层级 | `--bg-0/1/2/3`、`--bg-hover`、`--bg-active` |
| 文本层级 | `--text-0/1/2/3` |
| 强调色 | `--accent`、`--accent-dim`、`--accent-soft`、`--on-accent` |
| 边框/阴影 | `--border`、`--border-light`、`--shadow-1/2`、`--card-shadow` |
| 语义色 | `--error-*`（4 个）、`--notice-*`（4 个） |
| 组件级 | `--scrollbar-thumb*`、`--slider-thumb*`、`--accent-glow`、`--ghost-hover-border` |
| 页面元素 | `--hero-scrim`、`--tag-mv`、`--cover-border` |
| 固定配色 | `--fixed-on-media`、`--fixed-media-scrim`、`--brand-grad-to` |

### 清理写死的深色值
替换了 **28 处**硬编码颜色（CSS 18 处 + 组件 10 处），包括：
- `Cloud/Like/Roam` 顶部横幅里写死的 `rgba(22,22,31,...)`
- `SongRow` 的 MV 标签蓝色 `#6a9cf5`
- 各页卡片投影 `rgba(0,0,0,...)`
- 滚动条、滑块、错误/提醒盒、提示条配色

### 刻意保留的固定配色（不随主题变化）
- 桌面歌词的白字 + 黑投影（透明浮层窗口）
- 二维码的固定白底（保证扫码识别率）
- 图片/遮罩上的白字（`--fixed-on-media` 语义化保留）

### 顺带修复
- 侧边栏因新增切换项出现 14px 溢出导致底部用户区被顶出视口 → 收紧分组间距，现 `scrollH === clientH`
- 浅色下歌曲/队列封面与背景融合难以辨识 → 增加 `--cover-border` 细描边
- `.sidebar-item` 复用于 `<button>`，补齐按钮默认样式清除

### 验证
- 单元测试 **50 / 50 通过**
- 类型检查 **0 错误**
- 冒烟测试 **13 / 13 路由通过**（含 CSP 校验，无控制台错误）
- 双主题截图核对：主界面、抽屉展开态均正常；抽屉在两种主题下 `noOverlap: true`

---

## [1.1.3] - 2026-11-13

UI/UX 优化第一批（P0 布局层级修复）。**仅改 UI 层，业务逻辑与状态行为不变。**

### 修复（均为实测复现的真实遮挡问题）

- **提示条遮挡播放控件**
  原来错误/音质提示用 `left:16; right:16` 撑满全宽并绝对定位于播放栏内，
  向上溢出后盖住播放按钮与进度条。
  改为限宽（≤520px）、贴右下的小卡片，标签与正文分离，正文最多两行省略；
  错误用 `role="alert"`、音质提示用 `role="status"`。

- **队列 / 歌词面板遮挡页面内容**
  原来是 `position:fixed` 浮层，在设置页会盖住音质选项导致无法点击。
  改为**右侧抽屉 + 推挤主内容区**：抽屉打开时 `.main-area` 获得 400px 右边距，
  内容区真正让位，不再有可点击元素被覆盖。
  播放队列与歌词抽屉**互斥**，不会同时出现两个面板。

- **层级冲突**
  抽出层级令牌统一管理（`--z-drawer: 30` / `--z-toast: 40` / `--z-menu: 1000`），
  替代各处硬编码的 `z-index`，避免菜单被面板压制。

### 新增（纯 UI 状态）

- `src/store/ui.ts`：抽屉状态（queue / lyric）独立 store，与 `player` 业务状态解耦。
  仅用于 App 层感知并给内容区让宽，不参与任何播放逻辑。

### 改进

- 队列项改用 `.queue-row` 类，样式从内联移入 `global.css`
- 拖拽落点高亮：目标行显示 2px 强调色插入线（在原有 opacity 基础上增强）
- 清空队列增加二次确认（3 秒无操作自动复原），避免误触
- 队列关闭按钮、移除按钮补 `aria-label`；抽屉本体带 `aria-label`

### 已知限制

- 清空队列的二次确认是纯 UI 状态，未改变 `clearQueue()` 的行为与时机
- 拖拽插入线目前仅提示「上/下」方向，未实现精确的「插入到间隙」视觉

### 测试

- 单元测试 **50 个全部通过**（本次未新增用例，改动集中样式层）
- 冒烟测试：13 个路由全部渲染成功

---

## [1.1.2] - 2026-11-12

修复播放器 4 个真实缺陷，并补充播放器单元测试。

### 修复
- **删除队列中的当前曲目后 UI 与实际播放不一致**
  原实现只修正了 `currentIndex`，音频仍停留在被删除的歌上：
  UI 显示已切到下一首，实际播放的还是原来那首。
  现在会真正重新加载音源；若删空队列则走 `clearQueue`。

- **清空队列未释放音频资源**
  原来只做 `audioEl.src = ''`，浏览器不会释放已缓冲的媒体。
  改为 `removeAttribute('src')` + `load()`，并作废进行中的加载请求（递增 `playSeq`），
  避免旧请求稍后把音源又设回来。

- **随机播放时「上一首」不是真正的上一首**
  原实现走 `currentIndex - 1`，在随机模式下毫无意义。
  新增播放历史栈（上限 100 条），随机模式下「上一首」回到上一条实际播放记录。

- **进度跳转未做边界夹紧**
  `currentTime` 接受负数或超出时长的值（浏览器不报错但不生效），
  导致进度条与实际播放位置错位。现在夹紧到 `[0, duration]`。

- **进度条拖动期间被 `timeupdate` 打断**
  拖动时每一帧 `timeupdate` 都会用真实播放时间覆盖进度条，导致滑块跳动。
  现在拖动期间统一使用预览值 `displayTime`，松手才真正跳转。

### 测试
- 新增 **22 个播放器单元测试**（`tests/player.test.ts`）：
  - `removeFromQueue`：删除当前/之前/之后、删空、非法索引 共 6 例
  - `moveInQueue`：拖拽前后、索引跟随、原地拖拽 共 5 例
  - `clampSeek`：负数、超长、合法值、时长为 0 / NaN 共 5 例
  - `playHistory`：弹出、去重、空栈、reset 共 6 例
- 测试总数 28 → **50**，全部通过

---

## [1.1.1] - 2026-11-12

本版聚焦**安全加固**与**质量基建**。

### 安全
- **凭据改用系统密钥环加密**：优先使用 Electron `safeStorage`（Linux 下走 libsecret/KWallet），
  密钥由系统托管，本机其他程序无法推导。此前是用机器信息（userData 路径 + HOME + hostname）
  派生密钥，理论上可被同机进程复现。
- 保留对旧格式凭据的**向后兼容读取**，并在登录后自动迁移为新格式。
  文件带 `YSF1`（safeStorage）/ `YLG1`（旧方案）文件头以区分。
- **修正沙箱开关逻辑**：原代码条件写反（`!== '1'` 时反而默认禁用沙箱），现改为默认启用沙箱，
  仅在 `chrome-sandbox` 缺少 SUID/root 属主或用户显式设置 `YUNNIANG_DISABLE_SANDBOX=1` 时才降级，
  并在日志中说明原因。

### 可测试性
- 将音质解析逻辑（`inferRealLevel`、降级链、重试）从 `main.ts` 抽到 `electron/quality.ts`，
  成为可独立测试的纯函数模块。
- 新增 **28 个单元测试**（`tests/quality.test.ts`，使用 Node 内置 `node:test`，零新增依赖）：
  - 真实音质反推：真无损/真母带/静默降级/大小写/异常输入等 15 例
  - 档位→码率映射：2 例
  - 降级链完整性：末位为 standard、链路严格递减 等 3 例
  - 重试与降级：风控重试、重试耗尽换档、无版权不重试、异常捕获、空链 等 8 例
- `main.ts` 的 `resolveSongUrl` 改为复用同一份 `resolveWithFallback`，消除重复实现。

### CI
- 新增 `npm run test` 单测步骤
- 新增**最小冒烟测试**：用 mock 数据渲染全部 13 个路由，检查页面非空白且无控制台报错，
  失败则 CI 不通过；截图作为 artifact 保留 7 天
- `scripts/visual-test.js` / `test-quality-menu.js` 的 `ROOT` 改为基于 `__dirname`，
  不再硬编码本机绝对路径，可在任意环境和 CI 运行

### 文档
- README 的 Node 要求更正为 **≥ 22.12.0**（Electron 45 的硬性要求），并在 `package.json` 声明 `engines`

---

## [1.1.0] - 2026-11-12

### 重大更新：升级 Electron 33 → 45

运行时组件全面升级，安全性与兼容性显著提升：

| 组件 | 升级前 (v33.4.11) | 升级后 (v45.3.1) |
|---|---|---|
| Chromium | 130 | **156** |
| Node.js | 20.x | **24.22.2** |
| V8 | 12.x | **15.6** |

**收益**
- 修复 Chromium 130→156 间累积的大量安全漏洞
- 支持更新的 Web 标准与 CSS 特性
- Node 24 带来的性能改进
- 更长的维护周期

**适配改动**
- `electron-builder` 25 → 26
- 桌面条目配置改为 `desktop.entry` 嵌套结构（新版 schema 要求）
- 新增 `desktopName` + `syncDesktopName`，修复窗口与 .desktop 条目的关联（任务栏图标）
- 打包脚本内置 `ELECTRON_MIRROR` 镜像，解决二进制下载问题

**验证**
- 类型检查通过、构建通过
- 实机启动正常，登录态自动恢复
- 核心功能回归通过：搜索、每日推荐、音质（无损 798k / 母带 2755k 实测为真 FLAC）、歌词
- 界面渲染正常，封面与播放量显示无误

---

## [1.0.1] - 2026-11-12

### 新增
- 侧边栏「设置」导航入口 —— 此前设置页只能通过侧边栏底部头像区域进入，无任何视觉提示，用户难以发现
- 新增 `IconSettings` 齿轮图标
- 底部账号区域补充齿轮提示

### 修复
- 修正 v1.0.0 tag 指向旧提交、与 Release 附件不一致的问题

---

## [1.0.0] - 2026-11-11

首个稳定版。完整实现网易云音乐 Linux 桌面客户端。

### 功能
- 账号登录（扫码 / 手机号 / 邮箱），凭据 AES-256-GCM 加密存储
- 六档音质：标准 / 较高 / 极高 / 无损 FLAC / Hi-Res / 超清母带
- 搜索（cloudsearch + 回退）· 每日推荐 · 私人雷达 · 心动模式 · 私人漫游
- 歌单广场 · 排行榜 · 我喜欢的音乐 · 收藏的歌单 · 音乐网盘
- 歌手详情页（热门歌曲 / 全部歌曲 / 专辑）
- 播放控制 · 队列拖拽 · 循环随机 · 滚动歌词 · 桌面歌词 · 下载
- 播放栏红心 · 「我喜欢」按喜欢时间排序 · 心动模式从近期常听抽种子

### 修复（实机联调发现）
| 问题 | 根因 |
|---|---|
| 首次启动崩溃 | `anonymous_token` 在 require 时被同步读取 |
| 重启掉登录 | `/login/status` 判断了错误的 code 层级 |
| 音质菜单不可见 | `fixed` + `bottom:100%` 定位到视口外 |
| 封面空白 | 各接口封面字段不一致 |
| 点歌手无跳转 | 缺少歌手详情页 |
| 心动模式必失败 | 接口只接受用户自己的歌单 |
| 播放量显示 0 | `playcount` / `playCount` 大小写差异 |
| 搜索返回空 | `/search` 被限流返回 405 |
| 切歌误报播放失败 | 异步竞态覆盖音频源 |
| 我喜欢少 221 首 | `tracks` 被截断到 1000 首 |
