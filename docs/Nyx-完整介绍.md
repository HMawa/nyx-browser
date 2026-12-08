# Nyx 完整介绍

> 这份文档是 Nyx 的**全貌说明**：它是什么、能做什么、边界在哪、怎么验证、数据存在哪、出了问题怎么查。
> 想快速上手看 [README](../README.md)；想知道"这一版改了什么"看 [CHANGELOG](CHANGELOG.md) 与各版本发版记录；想安装前核对包看 [学术交流版发布说明](学术交流版-发布说明.md)。
>
> 适用版本：**1.22.1**（2026-12-07）。文档里的数字都是本机实测，命令与口径写在对应小节。

---

## 目录

1. [一句话定位](#1-一句话定位)
2. [它是什么，不是什么](#2-它是什么不是什么)
3. [运行环境与技术栈](#3-运行环境与技术栈)
4. [双模式隐私模型](#4-双模式隐私模型)
5. [反指纹与泄漏防护](#5-反指纹与泄漏防护)
6. [功能全景](#6-功能全景)
7. [本地 AI 操作接口](#7-本地-ai-操作接口)
8. [架构与代码地图](#8-架构与代码地图)
9. [数据都存在哪](#9-数据都存在哪)
10. [安全设计](#10-安全设计)
11. [验证体系](#11-验证体系)
12. [构建与发版](#12-构建与发版)
13. [已知限制（如实清单）](#13-已知限制如实清单)
14. [常见问题](#14-常见问题)
15. [版本里程碑](#15-版本里程碑)
16. [许可证与不可逾越的红线](#16-许可证与不可逾越的红线)
17. [附录：文件地图与术语](#17-附录文件地图与术语)

---

## 1. 一句话定位

**Nyx 是一个 Windows 桌面双模式浏览器：普通模式像普通浏览器一样好用，隐私模式把"会话、链路、指纹、权限"四件事同时收紧，并且数据不落盘。**

它的重点不是"功能多"，而是**每个承诺都有代码层约束和可复现的验证**：

- 隐私模式只许走代理——写在 `src/core/sessions.js` 的 `setLink` 里，传 `direct` 直接拒绝，不是界面开关；
- 隐私模式无下载——`will-download` 在会话层 `preventDefault()`，没有"下一半再拦"的窗口；
- 没有遥测——打包里不含统计 SDK、崩溃上报、远程日志，也没有自建服务器。

---

## 2. 它是什么，不是什么

| 是 | 不是 |
| --- | --- |
| 双模式桌面浏览器，两种模式的会话分区、网络链路、指纹策略、权限规则彼此独立 | 不是 Tor / 匿名网络。出口 IP 仍然是最强标识符，需要你自己保证出口可信 |
| 隐私模式的**工程收紧**：不落盘、强制代理、WebRTC 不泄直连、指纹按真实出口对齐 | 不是"一键隐身"。内核 TLS / HTTP2 特征与出口 IP 无法伪装 |
| 媒体清单下载器：HLS / DASH 解析、AES-128 分片内存解密、按字节区间取 | 不做 DRM 破解（SAMPLE-AES / Widevine / PlayReady 一律拒绝），不转码 |
| 本地 AI 操作接口（HTTP + MCP），带站点授权、动作留痕、急停 | 不做内置 AI / 生成式功能；页面摘要也是**纯抽取式**，不调用任何模型 |
| 自带工具箱：抓包、元素拾取、截图、Cookie、限速、控制台 | 不提供、不运营任何代理节点或订阅；节点由用户自行准备 |
| 源码公开（source-available），可读可审可自建 | 不是 OSI 开源项目；**禁止商业使用**（PolyForm Noncommercial 1.0.0） |

**四条产品红线**（写进代码与流程，不是口号）：

1. 不做内置 AI / 生成式功能；
2. 隐私模式不落盘，且必须经代理（或用户显式选"真实 IP"并明确告知边界）；
3. 用户本地数据绝不上传，无遥测；
4. 不做 DRM 破解。

---

## 3. 运行环境与技术栈

| 项 | 值 |
| --- | --- |
| 系统 | Windows 10 / 11 x64（只支持这一种平台，内核对齐 windows-amd64） |
| 运行时 | Electron **45.3.2**（Chromium 156）/ Node.js 24 内置 |
| 界面 | 原生 HTML + CSS + JS，**无前端框架** |
| 运行时依赖 | 仅 2 个：`@modelcontextprotocol/sdk`、`zod`（MCP 服务用） |
| 代理内核 | mihomo（Clash Meta），**独立进程**，只监听 `127.0.0.1`，二进制不入库（`npm run setup-vendor` 下载并校验 SHA256） |
| 当前版本 | **1.22.1**，安装包 `127,513,592` 字节，sha256 `41e0ab5d…b1b8fb`，自签名（`CN=Nyx Self-Signed`） |
| 源码规模 | `src/main.js` 约 **15,400 行**；`src/core/` **97** 个模块；`src/renderer/` 13 个页面 |

> 安装包是**学术交流版**：自签名没有公共信任链，SmartScreen 仍会提示"未知发布者"。安装前请核对发布说明里的 SHA256 与证书指纹。

---

## 4. 双模式隐私模型

### 4.1 两种模式的分工

| 维度 | 普通模式 | 隐私模式 |
| --- | --- | --- |
| 会话分区 | `persist:nyx-normal`（落盘持久） | `nyx-private`（纯内存，退出即清） |
| Cookie / 站点数据 | 持久保存 | 仅本次会话 |
| 缓存 | 保留 | 离开时清除（Storage / Cache / Auth Cache / HostResolver / Code Cache + `flushStorageData`） |
| 下载 | 允许（可设每次询问） | **禁止**（会话层拦截） |
| 网络出口 | 直连 / 智能分流 | **强制**本机 mihomo，代码层禁直连 |
| 代理不可达 | 重新探测后回落直连并提示 | **拒绝进入隐私模式**，不降级 |
| WebRTC | 系统默认 | `disable_non_proxied_udp` |
| UA / CH-UA / 语言 | 系统默认 | 按**真实出口**对齐并改写 |
| 时区 | 系统时区 | 能确认出口地区才改，否则不改并标注 `(未对齐)` |
| 指纹 | 系统默认 | 每次进入重新随机 |
| 权限 | 原生弹窗，会话内记住 | 默认全拒（仅全屏 / 脱敏剪贴板写入） |
| 扩展 | 允许（仅此分区） | **永不加载** |
| 凭据保险箱 | 可读写 | 不可访问 |
| 退出 / 恐慌键 | 保留数据 | 清场并重建界面 |

### 4.2 三个容易被忽略但很关键的行为

- **切换即重建**：每次切模式都销毁并重建全部标签页，不残留上一模式的页面、来源与滚动位置。
- **进入前先探活**：进隐私模式前做一次纯 TCP `connect` 探测（不发业务数据）确认代理端口活着；失败就拒绝并说原因，绝不"先让你用上"悄悄切直连。
- **隐私模式关窗即退出**（1.22.1）：点窗口 × 时隐私会话不会留在托盘——`win.on('close')` 里直接 `app.quit()` 并写 `PRIVACY_CLOSE_QUIT` 诊断。普通模式才按「关闭窗口时退出 / 收进托盘」偏好常驻。
- **闲置自动关**（1.22.0，1.22.1 修正）：隐私模式 15 分钟无操作自动退回普通模式（5 / 15 / 30 / 60 分钟或关）。**下载中、标签有声时不关**；外壳指针/键盘/滚轮心跳、页面键盘、页面内**滚轮 / 按下 / 触控**都算"有人在用"。

---

## 5. 反指纹与泄漏防护

分四层，每层都能在设置 → 隐私与安全里看到当前状态。

### 5.1 请求层（主进程）

- `User-Agent`、`Accept-Language`、`Sec-CH-UA` / `-Mobile` / `-Platform` 统一改写；
- 删除 `X-Client-Data`、`X-Requested-With`、`X-Electron-Version` 等特征头；
- Chromium 主版本取本机真实的 `process.versions.chrome`——**对齐"你从哪个地区出口"，而不是伪造一台不存在的机器**。

### 5.2 页面层（`src/preload-tab.js`，仅隐私模式）

Canvas / OffscreenCanvas 取图噪声（面积 ≥16×16 才扰动）、WebGL 渲染器统一且保证扩展与取值自洽、字体枚举、`OfflineAudioContext` 音频指纹、屏幕尺寸量化、`hardwareConcurrency` / `deviceMemory` 固定、媒体设备枚举掩码，以及 Geolocation / 电池 / WebGPU / 语音合成接口封装。

### 5.3 网络层

- WebRTC 固定 `disable_non_proxied_udp`，防 STUN 泄漏真实 IP（起始页 / 设置页也受约束，1.18.2 起）；
- 时区"宁可不改"：拿不到出口地理位置就不伪装，避免引入新的矛盾信号。

### 5.4 行为层

- 协议白名单（`src/core/risk-guard.js`）：只放行 `http/https/ws/wss/data/blob/about/file/devtools/chrome/chrome-extension`，其余直接拦截；
- 所有请求进出记入 **800 条**环形缓冲，可随时查看被拦项；
- 拼写检查两个分区都关闭，避免拼写数据外流；
- 一次一指纹：每次进隐私模式重新生成随机种子，离开重置。

### 5.5 自检（1.18.0）

设置 → 隐私与安全 → 第一张卡，点「运行自检」当场量 **16 项**：身份 / 图像与音频 / 网络出口 / 行为约束四组，结果分 **泄漏 / 可疑 / 测不到 / 已伪装 / 正常** 五档。

两条口径：

- **真实值由主进程给，观察值由页面自报**；拿不到真实值就显示「测不到」，绝不拿观察值顶上；
- **DNS 出口永远是「测不到」**——不去第三方问，就不可能知道解析走了哪条链路；
- **没有评分**，以后也不会有单一分数（分数会盖住盲区）。

报告默认脱敏；`npm run privacy:audit` 在隔离实例跑一遍并写 `temp/privacy-audit/<版本>.md`（不入库）。

---

## 6. 功能全景

### 6.1 浏览与书签

- 多标签（默认上限 12，`NYX_MAX_TABS` 可调）、标签休眠（30 分钟，被 agent 驱动 / 当前 / 设置页不休眠）；
- 地址栏联想：历史 + 书签加权、同站聚合、置顶分组（每组最多 5 条、可拖拽排序、JSON 导入导出）、剪贴板 URL 行、搜索直通行、标签页标注、键盘导航（Home / End / Ctrl+Enter）；
- 书签树 v2、文件夹选择器（搜索 / 最近 / 右键建子文件夹）、独立管理窗口、从 Edge / Chrome 导入；
- 历史 5000 条、5 分钟去重、按站点/时间视图、**隐私模式不写盘**。

### 6.2 下载与媒体

- 普通下载：可选「每次询问」或固定目录；下载中心可暂停/重试/定位；
- 媒体（1.21.0）：工具箱「媒体」页签嗅探 `hls/dash/video/audio`，解析 `.m3u8` / `.mpd`、多码率选择、AES-128-CBC 内存解密（密钥不落盘、不进日志）、`EXT-X-BYTERANGE` 与 fMP4 `indexRange` 按区间取、副字幕存 `.vtt`、防盗链站点带 Referer、403 给中文原因、并发 4 段、取消不留半截；
- 五条硬边界：不做 DRM 破解、不转码、只支持静态清单、只解 AES-128-CBC、隐私模式不下载；一次只跑一个任务，>4 GB 先确认。

### 6.3 隐私自检与修复（1.18.0 / 1.22.0）

- 16 项自检 + 分组重跑；
- 1.22.0 起**每一项都标"能不能修"**，不可修必须给原因；一键修只改设置、切模式要先确认；
- **修复历史**：五字段（项 / 动作 / 目标 / 时间 / 结果）、最多 50 条、可导出 Markdown（不含 UA / IP）；
- 真机 e2e 会真的点按钮、答确认框、走取消路径。

### 6.4 按需打开（1.22.0 / 1.22.1）

| 入口 | 行为 |
| --- | --- |
| 托盘 | 右键「打开剪贴板里的链接」；是链接开新标签，不是就说清为什么（如"多行文字"） |
| 粘贴即开 | 地址栏空着时 Ctrl+V 直接开新标签；不是链接就把原文 `insertText` 放回，**不吞粘贴** |
| 快捷键 | 恐慌清场与 agent 急停可自己改；九条系统保留组合直接拒绝；被占用时界面写「实际生效」的键 |
| `nyx://open?url=` | 只认 `open`、目标只许 http/https；拒绝原地说明 + 留诊断（**不落原文**，查询串可能带 token） |
| 闲置自动关 | 15 分钟无操作退回普通模式；下载中 / 有声标签不关 |

### 6.5 网络与代理

- 三档接入外壳（校园 / 单位 / 自定义服务端），内核、订阅、端口、分流一行未动；
- mihomo 独立进程 + 随机 secret + `mihomo -t` 配置校验 + 订阅清洗（强制 loopback、关 `allow-lan`/`tun`、丢 `dns.listen`）+ 节点过滤；
- 智能模式：定时直连探测，国内直连、被阻断走 PAC，规则上限 300 条；
- 代理中心：内核日志、端口、订阅状态集中展示。

### 6.6 工具箱（内置，不依赖扩展）

CDP 资源嗅探与网络抓包（4000 条，仅内存）、页面环境覆盖（UA / 设备 / 限速）、控制台执行、Cookie 管理与 Edge 导入、元素拾取与高亮、截图、页面摘要（**纯抽取式**，同时给抓包结论）。

### 6.7 扩展

- Edge / Chrome MV3 扩展只加载进普通模式，**隐私模式永不加载**；
- 能力等级如实标注：内容脚本可用，`webRequest` / `declarativeNetRequest` / `nativeMessaging` 不可用；
- 内置扩展是**可选安装**、不自动启用，隐私模式不加载。

### 6.8 界面与可访问性

- 简体中文 / English 两语言，切换即时生效；语言是外层、接入身份是里层；
- 4 套主题（墨夜 / 极光 / 素纸 / 静谧），零新增色值，全部走 `theme-nyx.css` 令牌与 `color-mix()`；
- 无障碍：可访问性树 + 5 次 Tab 焦点顺序 + 可见焦点环 + 设置页 88 个文字样本达 WCAG AA + 折叠卡片 `aria-expanded` 与 Enter/空格翻转；
- 设置页 9 个分区，收起时右侧显示当前值。

---

## 7. 本地 AI 操作接口

Nyx 启动后在 `127.0.0.1` 开 HTTP 服务（默认端口 `17321`，占用自动换，实际端口写 `<userData>/api-port.txt`）。

**鉴权**：除 `/health` 外都需 `X-Nyx-Token`（首次启动随机生成，存 `api-token.txt`，恒定时间比较）；请求体上限 1 MB；只绑回环地址。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 存活探针（免鉴权） |
| GET | `/state` | 模式 / 标签 / 代理端口 |
| GET | `/capabilities` | 当前能力清单 |
| POST | `/action` | 浏览器动作（见下） |
| POST | `/mode/switch` | 切换模式 |
| GET | `/mode/events` | 模式事件环形日志 |
| GET | `/privacy/status` | 隔离与指纹状态 |
| GET | `/privacy/permissions?limit=` | 权限决策审计 |

动作 `type`：`navigate`、`readPage`（**首选**：结构化页面 + 稳定元素 id）、`screenshot`（仅人工辅助）、`click`、`type`（每次人工确认，密码内容不落审计）、`executeJS`、`extractText`、`state`、`riskLog`。

所有动作走同一条通道（`src/core/agent-dispatch.js`）：**站点授权判定 → 需要确认就挂起等桌面点击 → 写审计 → 执行 → 回写结果**。屏蔽名单永远优先于白名单；`click` / `type` / 下载的确认不因白名单豁免。

MCP：`npm run mcp` 以 stdio 包装成 9 个工具（`nyx_navigate` / `nyx_read_page` / `nyx_screenshot` / `nyx_click` / `nyx_type` / `nyx_execute_js` / `nyx_extract_text` / `nyx_state` / `nyx_risk_log`）。

**访问控制四件套**：站点三层授权（白名单 / 屏蔽 / 逐站问）、动作留痕（`agent-audit.jsonl`，可导出 CSV/JSON）、急停（工具栏按钮 + `Ctrl+Alt+X`，只保证"不再派发下一条"）、接入模式（默认内置；切 CDP 需两步确认且必须重启）。

---

## 8. 架构与代码地图

### 8.1 进程模型

```text
Nyx.exe（主进程 src/main.js）
├── 外壳 WebContentsView（index.html）——工具栏 / 标签条 / 地址栏
├── 标签 WebContentsView × N——网页，preload-tab.js 注入隐私或填充能力
├── 独立 BrowserWindow 浮层：addr-suggest / bm-menu / bm-folder / more-menu / downloads /
│   onboard / start / blank / settings / transition
├── mihomo.exe（独立进程，127.0.0.1，随机 secret）
├── 本地 HTTP 服务（127.0.0.1:17321 起，token 鉴权）
└── MCP stdio 子进程（npm run mcp，可选）
```

**为什么浮层是独立窗口**：标签是 `WebContentsView`，永远盖在外壳 DOM 之上；想"浮"在页面上只能另开无边框 `BrowserWindow`，且输入相邻的浮层要 `focusable:false` + `showInactive()`，并且不能因主窗口 `blur/move/resize` 自动关闭（会误关）。

### 8.2 目录

```text
src/
├── main.js            生命周期、模式切换、窗口/托盘/浮层、IPC 装配（约 15,400 行）
├── preload.js         外壳 contextBridge（冻结代理，白名单接口）
├── preload-tab.js     标签页预加载：隐私防泄漏 / 普通模式表单填充 / 页面活动上报
├── api/http-api.js    本地 HTTP 接口
├── mcp/server.js      MCP stdio 服务
├── core/              97 个主进程模块
├── renderer/          13 个页面（外壳 / 设置 / 各浮层 / 起始页）
└── assets/            托盘等静态资源
scripts/               构建、验证、发布、依赖下载（86 个回归脚本 + 工具脚本）
build/                 NSIS 安装器配置与图标
docs/                  发版记录、审计、规格与说明（80+ 篇）
vendor/                mihomo 与 geo 数据（二进制不入库，脚本拉取并校验）
```

### 8.3 `src/core/` 模块分组

| 组 | 模块 |
| --- | --- |
| 会话与模式 | `sessions` `mode-events` `switch-cache` `startup-store` `idle-close` |
| 隐私 | `privacy-hardening` `privacy-surface` `privacy-baseline` `privacy-check` `privacy-fix` `privacy-fix-log` `private-cache` `page-cache` `screen-watch` `user-agent` |
| 网络 | `proxy-kernel` `proxy-config` `proxy-filter` `proxy-service` `proxy-store` `smart-patrol` `net-interfaces` `net-safety` `net-terms` `network-state` `kernel-bridge` `kernel-host` |
| 内容 | `tabs` `tab-lifecycle` `actions` `page-reader` `page-digest` `digest-assets` `fullshot` `media-collector` `media-fetch` `media-crypto` `media-download` `media-tasks` `media-history` `hls` `dash` `sidx` |
| 数据 | `bookmark-store` `history-store` `vault` `ui-store` `extensions` `site-icons` |
| 安全 | `security-baseline` `security-switches` `shell-guard` `risk-guard` `link-guard` `ipc-guard` `ipc-capability` `permissions` `permission-store` `signing-status` `update-signature` `script-policy` |
| Agent | `agent-mode` `agent-dispatch` `agent-audit` `agent-sites` `agent-settings` `agent-doc` `agent-lamp` `agent-shortcut` |
| 系统 | `diagnostics` `env-knobs` `process-args` `hardware` `gpu-policy` `font-scale` `motion` `toolbar` `toolbox` `toolbox-devtools` `toolbox-follow` `navigate-budget` `onboarding` `nightly-task` `nightly-status` `updater` `update-policy` `delta-stats` `blocker` `blocklist` `blocker-lists` `blocker-log` `shortcut-prefs` `protocol-open` `clipboard-link` `i18n` `sessions` 等 |

### 8.4 IPC 分层

- 主进程注册 **274 个 `ipcMain.handle` + 4 个 `ipcMain.on`**；
- `src/core/ipc-capability.js` 按**出处**分级：网页标签只能调页面上下文那 7 条（标签配置 / 密码库 / 表单记忆 / 页面活动等），外壳与设置页各有一份白名单；
- `verify-ipc-capability`（21 项）与 `verify-ipc-guard`（10 项）把这些白名单钉住；
- 它只管"出处能不能调"，**不判参数**——参数校验在各自处理器里，别误以为有统一网关。

---

## 9. 数据都存在哪

`<userData>` 在 Windows 上是 `%APPDATA%\Nyx`。隐私模式的数据**不在这里**（内存分区，退出即清）。

| 路径 | 内容 | 隐私模式是否写 |
| --- | --- | --- |
| `api-token.txt` / `api-port.txt` | 本地接口凭据与端口 | 是（进程级） |
| `ui-preferences.json` | 主题 / 语言 / 标签休眠 / 快捷键 / 关闭行为 / 闲置档位等偏好 | 是（偏好本身不分模式） |
| `bookmarks.json` | 书签树 | 否 |
| `history.json` | 历史（5000 条） | 否 |
| `nyx-vault.json` | 凭据保险箱（`safeStorage` 加密，拒绝明文） | 不可访问 |
| `agent-sites.json` | 站点授权名单（白 / 屏蔽 / 模式 / 前缀规则） | 是（配置） |
| `agent-audit.jsonl` | 动作留痕（输入只记长度与首尾两字） | 是 |
| `page-cache.json` / `private-cache.json` | 离线正文快照（隐私那份整条 `safeStorage` 加密、24 小时作废、上限 20 条） | 加密后单独存 |
| `errors.jsonl` / `errors.1.jsonl` | 本地诊断（环形，滚动一份） | 是 |
| `site-icons/` | 站点图标共享缓存 | 是 |
| `updates/` / `updates-archive/<版本>/` | 自托管更新源与留档（`latest.json` / 安装包 / `.blocks.json`） | 是（进程级） |
| `install-report.txt` | 安装报告 | — |

**从不上传**：以上文件都只在本机；项目没有服务器、没有遥测。

---

## 10. 安全设计

- **窗口沙箱**：外壳、起始页 / 设置页、首装引导、注入演示等窗口全部 `sandbox: true`，preload 只 `require('electron')`；打包后用「交付物断言」直接从 `app.asar` 抽 `src/main.js` 核对，不靠源码自觉。
- **IPC 按出处分级**（见 8.4），并配有静态断言；冻结代理（`window.nyx` 不可被测试桩替换）。
- **本地接口**：只绑回环、token 恒定时间比较、请求体 1 MB 上限、非回环来源拒绝。
- **更新链**：`latest.json` 走 **Ed25519 签名** + 安装前验签；下载支持 Range 断点续传 + 流式 SHA256；`make-release` 写更新源前会真跑一次交付物断言（`NYX_RELEASE_CHECK=1`），不通过拒绝发版。
- **Electron fuses**：打包时关掉不需要的能力（如 `RunAsNode`）。
- **恐慌清场**：`Ctrl+Shift+X`（可改）立即关标签、清分区、退出进程；托盘菜单里写的是**实际注册上的键**。
- **权限**：隐私模式全拒 + 白名单（全屏 / 脱敏剪贴板写入）；每次判定进 500 条环形缓冲，可在设置或 `/privacy/permissions` 查证。

---

## 11. 验证体系

### 11.1 现在跑什么

```powershell
& 'C:\Program Files\nodejs\npm.cmd' run verify     # 全量，约 21 分钟
```

**1.22.1 实测：86 个脚本 / 86 通过 / 0 失败 / 0 跳过 / 2053 项断言 / 1246 秒**。

脚本分四类：

| 类型 | 例子 | 特点 |
| --- | --- | --- |
| 纯逻辑 | `verify-idle-close`、`verify-shortcut-prefs`、`verify-protocol-open`、`verify-blocklist` | 直接调模块里的纯函数，秒级 |
| 静态结构 | `verify-ipc-capability`、`verify-ipc-guard`、`verify-installer-gate`、`verify-security-baseline` | 读源码/构建产物断言"这段逻辑必须存在且顺序对" |
| 真机 e2e（自起 Electron） | `verify-accept-e2e`（34 项）、`verify-privacy-fix-e2e`（25 项）、`verify-open-on-demand-e2e`（19 项）、`verify-packaged-smoke`（13 项） | 走 CDP 真的点按钮 / 发按键 / 起进程；**必须单跑**（单实例锁） |
| 门禁 | `verify-release-gate`、`verify-integrity`、`verify-env-knobs` | 发版前检查产物、清单、旋钮口径 |

另有三个**不在全量表**内的工具脚本：`verify-integrity.js`（打包产物完整性）、`verify-installer-retention.js`（安装器保留策略）、`verify-media-real.js`（真实站点媒体抓取，需网络）。

### 11.2 约定

- 每个脚本自己报「共 N 项 / 通过 / 失败」；`scripts/verify-all.js` 的 `items` 标签必须与脚本实测一致（差一个数字也算没做完）；
- 测试一律把 `NYX_USER_DATA` 指到 `%TEMP%` 隔离目录，**不碰** `%APPDATA%\Nyx`；
- 打包件测试还要 `NYX_VERIFY=1`（打包后默认不认任何 `NYX_*` 旋钮）；
- CDP 端口用 `pickFreePort()`，不写死；
- 失败不许改断言"消掉"，环境性抖动要单跑证明并写进发版记录。

### 11.3 不覆盖什么（诚实边界）

- 没有真人读屏实测（NVDA / 讲述人）；网页标签内容不在无障碍范围；
- 媒体下载的真实站点用例只跑过一次未加密 HLS，其余是本机自建源；
- 安装器真机 e2e（56 项）默认不在发版流程里跑（需要管理员权限、会临时移动真实用户数据），要跑加 `--with-installer-test`；
- 两个真机 e2e 不能与别的 Nyx 实例并行。

---

## 12. 构建与发版

```powershell
npm run setup-vendor              # 下载并校验 mihomo + geo
npm run verify                    # 全绿才允许发版
npm run dist:signed               # 自签名构建（输出 dist-sign\）
npm run verify:integrity          # 交付物 / 清单一致性
node scripts/verify-packaged-smoke.js
node scripts/make-release.js --release --prune
git tag v<版本>                   # 本地标签，提醒：不自动 push
```

要点：

- **中文 `--notes` 不能直接写在 PowerShell 命令行**（代码页会转乱码）：写一个 `temp/*.js`，用 `spawnSync` 以数组传参；
- `--prune` 清理更新源旧包并留档到 `updates-archive/<版本>`；
- 发版收尾会顺手量一次**差分命中率**（LZMA 流实测常是 0%，所以有 20% 命中率门槛，低于门槛不申请 Range）；
- 自签名只证明"包是这把钥匙打的、发布后没被改过"，证明不了作者是谁——SmartScreen 仍会提示。

---

## 13. 已知限制（如实清单）

| # | 限制 | 说明 |
| --- | --- | --- |
| 1 | 平台只有 Windows x64 | 内核只有 windows-amd64，其他平台不能开箱运行 |
| 2 | 隐私 ≠ 匿名 | 出口 IP 是最强标识符；TLS / HTTP2 特征与出口 IP 无法伪装 |
| 3 | 时区"宁可不改" | 拿不到出口地区时不伪装，可能与 IP 归属地不一致——刻意选择 |
| 4 | 指纹噪声是"降低可识别性" | 不是"每次会话完全一致"；多次取图比对仍可能看出扰动 |
| 5 | 内核对齐是主版本 + 平台 | 不是逐位一致的完整指纹 |
| 6 | 媒体下载五条边界 | 不做 DRM、不转码、只静态清单、只 AES-128-CBC、隐私模式不下载 |
| 7 | 扩展能力有限 | MV3 只进普通模式，`webRequest` / DNR / nativeMessaging 不支持 |
| 8 | 更新通道自备 | 没有官方服务器，需本地目录或自建 http(s) 源 |
| 9 | 单机单用户 | 进程级单实例锁；能读 token 文件的本机进程即可控制浏览器 |
| 10 | 无障碍未做真人读屏 | 只有树 / 焦点 / 对比度 / 状态同步的自动断言 |
| 11 | 内核未签名 | `mihomo.exe` 靠 SHA256 校验完整性，SmartScreen 可能提示 |
| 12 | 两个真机 e2e 必须单跑 | 单实例锁；已在发布说明写明 |
| 13 | `nyx://` 只在打包版注册 | 开发态跳过注册（判定与执行仍可用命令行验证） |
| 14 | U-01（1.22.0 复核，未修） | 地址栏粘贴先 `preventDefault()` 再异步判断，图片 / 空内容时可能吞掉粘贴 |

---

## 14. 常见问题

**Q1：隐私模式和"无痕模式"有什么区别？**
无痕模式只清本地痕迹，流量仍直连、指纹仍是你的。Nyx 的隐私模式强制走代理、按出口对齐 UA / 语言 / 时区、WebRTC 禁非代理 UDP、权限全拒、扩展不加载，并且会话数据在内存里。

**Q2：为什么进隐私模式前会拒绝我？**
代理端口没探通就会拒绝，并且**不会**偷偷切成直连——那会让你以为在隐私模式里，实际流量裸奔。先在代理中心把链路修好。

**Q3：为什么我的隐私模式"时区没改"？**
拿不到出口地理位置时就不改，并标注 `(未对齐)`。猜错时区比不改更独特。

**Q4：自检里 DNS 出口永远是"测不到"？**
对。不去第三方问，就不可能知道解析走了哪条链路；这是刻意的"不编"。

**Q5：媒体下载能下某某站的加密视频吗？**
只解 AES-128-CBC。SAMPLE-AES / CENC / Widevine / PlayReady 一律拒绝并给中文原因——**不做 DRM 破解**。

**Q6：agent 会不会偷偷点东西？**
每个动作都走同一条通道：站点授权 → 需要确认就挂起等你点 → 写审计 → 执行。`click` / `type` / 下载的确认不因白名单豁免；`Ctrl+Alt+X` 急停立即拒绝后续。诚实边界：已发出的单条 `executeJavaScript` 无法在内核里中途掐断。

**Q7：能拿它当日常浏览器吗？**
可以，普通模式就是完整浏览器（书签 / 历史 / 下载 / 扩展 / 代理）。但它是个人项目，见限制清单第 1、8、9 条。

**Q8：怎么确认安装包没被改过？**
核对发布说明里的 SHA256 与证书指纹；装好后「设置 → 关于与更新 → 安装包签名」会显示当前 exe 的签名状态。

**Q9：为什么更新不了？**
没有官方更新服务器。要么把 `latest.json` 与安装包放进 `%APPDATA%\Nyx\updates`，要么在设置里配一个 http(s) 源。

**Q10：能商用吗？**
不能。PolyForm Noncommercial 1.0.0：个人学习研究免费，公司内部办公也算商业使用，需要单独授权。

---

## 15. 版本里程碑

| 版本 | 主题 |
| --- | --- |
| 1.17.10 | 安全审计 3 P0 + 7 P1 + 7 P2 全部关闭；更新清单 Ed25519 签名 + 安装前验签 |
| 1.19.0–1.19.2 | 接入外壳三档（校园 / 单位 / 自定义），只改措辞不改内核；审计打回后的两轮修正 |
| 1.20.0 / 1.20.1 | 界面语言能切（中 / 英）；媒体下载第一批（HLS / DASH 解析与分片下载） |
| 1.21.0 | 媒体下载第二批：AES-128 内存解密、多码率、字节区间、fMP4 索引、副字幕 |
| 1.21.1–1.21.4 | IPC 按出处分级、窗口沙箱全开、交付物断言逐字节、无障碍真测（焦点环 + 对比度） |
| 1.22.0 | **按需打开**：拦截列表可管、自检每项能修且留痕、托盘 / 粘贴 / 协议 / 快捷键 / 闲置自动关 |
| **1.22.1** | **关窗就是结束**：隐私关窗直接退出、滚动触控算活动、`nyx://` 卸载清理 |

完整变更见 [CHANGELOG](CHANGELOG.md)；每版的验收数字、踩坑与回滚见 `docs/Nyx-<版本>-发版记录*.md`。

---

## 16. 许可证与不可逾越的红线

- **许可证**：PolyForm Noncommercial License 1.0.0（见 [LICENSE](../LICENSE)）。源码公开、非商业免费、商业需授权；不再自称"开源"（OSI 定义不允许限制商用）。
- **提交 PR** 即视为同意贡献按本项目许可证授权，并授予维护者一份可用于商业授权的非独占许可。
- **第三方**：Electron（MIT）、mihomo / Clash Meta（GPL-3.0，独立进程、未修改、随包分发并附全文）、meta-rules-dat（GPL-3.0）。详见 [THIRD-PARTY-NOTICES](../THIRD-PARTY-NOTICES.md)。
- **红线**：不做内置 AI / 生成式；隐私模式不落盘且必须经代理；本地数据不上传；不做 DRM 破解；不提供代理节点或订阅服务。
- **用途**：仅用于学习交流；使用者自行承担合规责任。

---

## 17. 附录：文件地图与术语

### 17.1 想改某处时先看哪

| 想做的事 | 先读 |
| --- | --- |
| 加一个 IPC 接口 | `src/main.js` 对应 handler + `src/preload.js` + `src/core/ipc-capability.js`（白名单要同步）+ `verify-ipc-capability` |
| 加一个设置页卡片 | `src/renderer/settings.html` + `settings.js` + `settings.css` + 两份语言包 + `verify-ui-polish` / `verify-i18n` |
| 加一个浮层 | 独立无边框 `BrowserWindow`（别做 DOM 覆盖层）+ `focusable:false` + `showInactive()` + 不在主窗口 blur 时关闭 |
| 改隐私策略 | `src/core/sessions.js`、`privacy-hardening.js`、`privacy-surface.js`、`src/preload-tab.js` |
| 改媒体下载 | `src/core/media-*.js`、`hls.js`、`dash.js`、`sidx.js` + `verify-media-*` |
| 改发版流程 | `scripts/make-release.js`、`scripts/build-signed.js`、`build/installer.nsh` + `verify-release-gate` |

### 17.2 术语

| 词 | 含义 |
| --- | --- |
| 分区（partition） | Chromium 的存储隔离单元；`persist:` 前缀落盘，无前缀为纯内存 |
| 清场 | 离开隐私模式 / 退出 / 恐慌键时清除 Storage / Cache / Auth Cache / Code Cache 等 |
| 出口对齐 | 让 UA / 语言 / 时区与本机代理出口的地理位置一致，而不是伪造不存在的机器 |
| 恐慌快捷键 | 一键关标签、清分区、退出进程的全局热键（默认 `Ctrl+Shift+X`） |
| 按需打开 | 1.22.0 的五个入口：托盘、粘贴、协议、快捷键、闲置自动关 |
| 交付物断言 | 从打包后的 `app.asar` 反向核对源码状态（沙箱、版本、文件长度）的测试 |

---

*文档随版本更新；若与代码不一致，以代码与当版发版记录为准。发现错误请开 issue 或邮件 `1700874003@qq.com`。*
