# Nyx 1.21.0 大审计报告

- 审计对象：`D:\Nyx-src`（Electron 桌面浏览器），`package.json` = 1.21.0，HEAD = `eba5695`，tag `v1.21.0`
- 审计时点：2026-11-27（Asia/Shanghai）
- 审计人：Nyx 开发线（自审），非第三方
- 判定：**可继续内部使用；不建议对外宣称「安全浏览器」**。3 条 P1、6 条 P2、**5 条 P3**，无 P0（无「今天就能被远程打穿」的已知路径）。
- 修订记录：2026-11-27 首版（`3ee095c`）→ 同日按独立复核意见修订，逐条处理见 §10；本版所有计数取自 `scripts/verify-all.js` 的 `items` 与脚本实测输出，不用记忆与旧文档。
- 本报告全部结论只依赖两类证据：**仓库里的代码行**与**本机可复现的脚本输出**。凡属推断，一律标注「推断」，不混进「已证实」。

---

## 0. 一句话结论

这不是一次「找漏洞」的审计，而是一次**把「我们以为自己有的控制」逐条对着代码核对**的审计。结果是：**控制基本都在，但有三处是结构性的——渲染进程沙箱态、IPC 没有权限分级、调试旋钮在正式包里仍然生效。这三处不是「改一行就好」的缺陷：前者要先把 preload 的 Node 用法拆出去（工作量 2–3 天，列在 1.23），后两者各自需要一次专门改造（半天 / 约 1 天），短期靠加断言只能收窄、不能消除。** 剩下的问题集中在「证据面」：真机路径、真实站点、无障碍，都还只有人工记录。

---

## 1. 审计范围与方法

### 1.1 做了什么

| 动作 | 覆盖面 | 证据形态 |
| --- | --- | --- |
| 代码面清点 | `src/` 递归 **146 个文件**（其中 js+css+html **142 个**）、`scripts/` **97 个 js 脚本** | 行数、导出面、调用点（口径与命令见 §2.1 与附录 A） |
| 信任边界核对 | 9 条边界（§3） | 每条给出实现位置与判定 |
| 控制项核对 | 26 项（§4） | `file:line` + 脚本断言编号 |
| 静态危险面扫描 | `eval` / `new Function` / `innerHTML` / `openExternal` / `sandbox:false` / `webSecurity:false` / `nodeIntegration` | 全仓正则计数，逐处看上下文 |
| 回归门禁核对 | `scripts/verify-all.js` 70 步 / 1602 项 | 本时点重跑（附录 B） |
| 产物与供应链 | 安装包、签名、fuses、更新清单签名、留档 | `latest.json`、`verify:integrity`、`verify-packaged-smoke` |
| 隐私红线核对 | 6 条产品红线（§7） | 逐条给落点 |

### 1.2 没有做（因此不能证明）

1. **没有做二进制逆向**：只审 `src/` 与打包配置，未反编译 `Nyx.exe`、未审 `app.asar` 内产物与源码是否逐字一致（只有打包冒烟 12 项间接覆盖）。
2. **没有第三方渗透测试**：没有外部攻击者视角、没有真实恶意站点批量测试、没有对代理内核 `mihomo` 做审计。
3. **没有做 Windows 权限边界测试**：未测低权限用户、未测 `%APPDATA%` 目录被其他用户读写的情况。
4. **没有做压力/长稳测试**：没有 24 小时以上运行、没有 100+ 标签、没有弱网切换矩阵。
5. **没有做无障碍人工验收**：没有读屏软件实测、没有键盘全路径人工走查。
6. **没有验证「没有遥测」这一否定命题**：只验证了「依赖里没有统计 SDK、出站请求点可枚举」，不能证明绝对没有外联（§7.6 详述）。

---

## 2. 代码面

### 2.1 规模

| 区域 | 文件数 | 行数 | 覆盖口径 |
| --- | --- | --- | --- |
| `src/main.js` | 1 | **14,248** | 主进程唯一入口，仍是最重的一块 |
| `src/core/` | **85**（全是 `.js`） | 31,286 | 主进程模块（会话/代理/内核/工具箱/更新/扩展/媒体） |
| `src/renderer/` | **51**（`.js` 26 + `.html` 13 + `.css` 12） | 32,547 | 外壳与各浮层/页面 |
| `src/` 其余 | 9 | 19,326 | `preload*.js`、`api/`、`mcp/`、`locales/` 等 |
| `scripts/` | **97**（全是 `.js`） | 36,901 | 回归、发版、安装器、签名、夜间任务 |
| `docs/` | **118 个 `.md`**（目录内共 125 个文件） | — | 发版记录、审查文档、台账（333 KB） |

口径：上表「文件数」= `Get-ChildItem -Recurse -File` 计数（`src` 全部扩展名共 **146** 个文件，除表内代码外还有 2 个 `.json` 与 2 张图）；「行数」= 该口径下逐文件 `\n` 计数之和，空文件计 1 行。四个分项相加 = 146，与总计自洽（附录 A 给出可复现命令）。

### 2.2 运行时依赖

只有两个，均为 MCP server 所需：`@modelcontextprotocol/sdk`、`zod`。devDependencies 3 个（含 `electron` 45.3.2、`@electron/fuses`）。**这条是红线 6 的落地证据**：新增任何运行时依赖都等于改这条结论。

### 2.3 对外接口面

| 类别 | 数量 | 现状 |
| --- | --- | --- |
| `ipcMain.handle` | **261** | 全部经 `installIpcSenderGuard()`（`src/main.js:5915`，在 `registerIpc()` 之前调用） |
| `ipcMain.on` | 1 | 同步通道，guard 回填 `event.returnValue` 防对端死等 |
| `ipcRenderer.invoke` | 280 | preload 暴露面（红线内：加接口要同步白名单） |
| `setWindowOpenHandler` | 13 | 每个窗口关掉 `window.open` 的默认行为 |
| `will-navigate` | 18 | 外壳导航守卫（`src/core/shell-guard.js` 判定） |
| `shell.openExternal` | **3** | 3 处全部先过 scheme 校验（两处 `^https?://`，一处是内置公告表的固定 URL） |

### 2.4 静态危险面

| 模式 | 命中 | 判定 |
| --- | --- | --- |
| `eval(` | **0** | 干净 |
| `new Function(` | **2** | 都在 `src/core/security-switches.js:375` 的自检探针里（用来验证「页面里能不能动态求值」），不接收外部输入 |
| `innerHTML =` | 5 | 3 处是清空（`= ''`）；2 处是写入，均经 `sanitizeRich()` 或等价白名单（`page-i18n.js:90`、`settings.js:2066`） |
| `sandbox: false` | **4 处代码** | 见 P1-1 |
| `contextIsolation: false` | **0** | 干净 |
| `nodeIntegration: true` | **0** | 干净 |
| `webSecurity: false` | **0** | 干净 |
| `node:crypto` | 11 处 | 加密能力未引第三方库 |

---

## 3. 信任边界与攻击面

| # | 边界 | 入口 | 现有控制 | 残余风险 |
| --- | --- | --- | --- | --- |
| B1 | 网页 → 标签进程 | 任意 URL | 标签用独立 `WebContentsView`；`preload-tab.js` 只暴露读取类接口；`setWindowOpenHandler` 13 处；`will-navigate` 18 处 | 标签进程与 preload 同属渲染面，网页若能打到 preload 的洞就能用它的能力（preload 面越小越好） |
| B2 | 标签 → 主进程 | 261 个 IPC 通道 | `ipc-guard.js` 校验发送方（`decideIpcSender`）与 URL 白名单 | **无权限分级**（P1-2） |
| B3 | 外壳 DOM → 标签视图 | 视图层叠 | 外壳与视图都走主进程 `layout()`，网页永远在上层（不是 DOM 覆盖，避免浮层劫持） | 无 |
| B4 | 扩展 → 页面/主进程 | 加载的 Chrome 扩展 | 扩展只跑在页面上下文；`explainLoadError` + 权限分组 + 敏感权限标红；扩展弹窗走独立窗口（`sandbox:true`、无 preload） | 扩展本身是任意 JS，装什么由用户决定（红线：不自动装） |
| B5 | 本地 HTTP API | `127.0.0.1:<随机端口>` | 只绑回环 + Token（`x-nyx-token`，文件权限）；`PRIVATE_MODE_AGENT_BLOCKED` 挡掉隐私模式下 screenshot/readPage | token 文件在用户目录，同机其他进程可读（同用户攻击面） |
| B6 | MCP server | stdio 子进程 | 只转发到本地 HTTP API，不直连浏览器 | 同 B5 |
| B7 | 更新源 → 本机 | `latest.json` + 安装包 | `update-policy.js`（只许 https、版本必须更新、缺 sha256 拒）；`update-signature.js` Ed25519 验签（`keyId dc2cec22…`）；差分闸门 `DIFF_MIN_HIT_RATE = 0.2` | 单密钥、私钥在本机构建机上（P2-1） |
| B8 | 媒体/缩略图取数 | 页面里的清单与分片地址 | `net-safety.js`（字面量 + DNS 解析各判一次、逐跳重定向、`credentials` 受控）+ 回环默认拒 | 调试旋钮可放行回环（P1-3） |
| B9 | 安装器 → 系统 | NSIS 安装包 | 自签名（`CN=Nyx Self-Signed`）+ 安装器 e2e 覆盖 降级/升级/修复/卸载/保留数据 | 自签名 ≠ 公信签名，SmartScreen 仍报未知发布者（**如实告知，不掩饰**） |

---

## 4. 控制项核对表（26 项 + 1 项补充，共 27 行）

判定口径：**pass** = 有实现 + 有断言 + 有可复现证据；**partial** = 有实现，但证据只在人工记录或覆盖不全；**gap** = 只有文档承诺。

| # | 控制 | 实现位置 | 证据 | 判定 |
| --- | --- | --- | --- | --- |
| C01 | 外壳不接受外部导航 | `src/core/shell-guard.js` `decideShellNavigation` | `verify-shell-guard.js` **13 项** | pass |
| C02 | `window.open` 全关 | 13 处 `setWindowOpenHandler` | 同上脚本 | pass |
| C03 | IPC 发送方校验 | `src/core/ipc-guard.js` `decideIpcSender` | `verify-ipc-guard.js` 10 项 | pass |
| C03b | 本地 API 只绑回环 | `src/main.js:14191` 硬编码 `host: '127.0.0.1'`；`src/api/http-api.js:32` 有 `LOOPBACK` 集合 | `verify-http-api-auth.js` 9 项 | pass（P1-3 的环境旋钮不影响监听地址） |
| C04 | 上下文隔离开、Node 关 | 所有窗口 `contextIsolation:true` / `nodeIntegration:false` | `verify-security-switches.js` 19 项 | pass |
| C05 | 渲染沙箱 | 4 处 `sandbox:false` 已登记在 `WINDOW_ROLES` | 同上（`SANDBOX_OFF_ALLOWED` 由表派生） | **partial**（P1-1） |
| C06 | CSP 审计 | `security-switches.js` `auditCsp` / `parseCsp` | 同上 | pass |
| C07 | 更新只走 https | `update-policy.js` `decideUpdateSource` | `verify-update-policy.js` 10 项 | pass |
| C08 | 更新清单签名 | `update-signature.js` `verifyManifestSignature` | `verify-update-signature.js` **17 项**、`verify-release-gate.js` 52 项 | pass |
| C09 | 安装包 sha256 校验 | 更新器流式 sha256 + 半包守卫 | `verify-downloads.js` / `verify-release-gate.js` | pass |
| C10 | 差分命中率闸门 | `DIFF_MIN_HIT_RATE = 0.2` | 实测 0.00% 时零 Range 请求 | pass |
| C11 | 下载不静默、落点可见 | `src/core/downloads.js` + 下载中心 | `verify-downloads.js` 16 项（含静态守卫：必须 `showSaveDialogSync`） | pass |
| C12 | 隐私模式不落盘 | `src/core/private-cache.js`（`safeStorage` 整条加密、24 小时、上限 20） | `verify-page-cache.js` 67 项 | pass |
| C13 | 隐私模式强制代理 | `sessions.js` 的 `setLink` 对 `private+direct` 硬拒绝；`link-guard.js` 不降级 | `verify-link-guard.js` **14 项** | pass |
| C14 | 指纹面统一 | `privacy-hardening.js`（UA-CH、Canvas 噪声、WebGL/WebGPU 白名单、字体、时区/语言对齐） | `verify-privacy-surface.js` **84 项** | pass |
| C15 | 隐私自检（本地） | `privacy-check.js` 16 项四组；结果五档 | `verify-privacy-check.js` 29 项 | **partial**（P3-3） |
| C16 | 脚本执行策略三档 | `script-policy.js` `resolveScriptPolicy` | `verify-script-policy.js` 18 项 | pass |
| C17 | 站点设备权限 | `permissions.js` / `permission-store.js` | `verify-permissions.js` 22 项 | pass |
| C18 | agent 站点三层授权 | `agent-sites.js`（屏蔽 → 白名单 → 未命中问一次 → 全局关） | `verify-agent-sites.js` **36 项** | pass |
| C19 | agent 动作留痕 + 急停 | `agent-audit.js`（1000 条环 + jsonl）、`agent-shortcut.js` | `verify-agent-audit.js` 17 项、`verify-agent-stop.js` 12 项 | pass |
| C20 | 外部接入模式审计缺口明示 | `agent-mode.js` + 外壳常驻「审计不完整」 | `verify-agent-mode.js` 16 项 | pass |
| C21 | 页面取数防 SSRF | `net-safety.js`（字面量 + DNS、元数据段、`100.64/10`、`*.local`） | `verify-media-fetch.js` 34 项 | pass |
| C22 | 媒体分片不落半截 | `media-download.js`（`.parts` → `.part` → `rename`，失败/取消同一清理） | `verify-media-download.js` 16 项 | pass |
| C23 | DRM 一律拒绝 | `hls.js` `DRM_METHODS`、`dash.js` `ContentProtection` | `verify-media-hls.js` 16 项、`verify-dash.js` 33 项 | pass |
| C24 | 隐私模式不下载媒体 | `main.js` 在取数之前拒绝 | `verify-media-fetch.js` 接线断言 | pass |
| C25 | 安装器真机路径 | `test-installer-e2e.js` 56/57 项 | 需管理员，**不在** `npm run verify` | **partial**（P2-3） |
| C26 | 无障碍 | 对比度实算、`:focus-visible`、`prefers-reduced-motion`、`role=alert` | `verify-themes.js` 7 项 | **partial**（P2-5） |

小计：**pass 23、partial 4、gap 0**（共 27 行；C03b 是这次审计新增的一行；partial 分别是 C05 沙箱、C15 隐私自检、C25 安装器真机、C26 无障碍）。

---

## 5. 发现清单

### P1（结构性：需要架构改造或分阶段收窄，不是「改一行」）

#### P1-1 渲染进程沙箱未开，且这是「preload 需要 Node 能力」换来的

- 现象：`sandbox: false` 在代码里出现 4 处，每一处都对应一个**已在 `WINDOW_ROLES` 登记的窗口角色**（4 个代码点 = 4 个角色，不是 5 个、也不是 12 个）：
  1. `src/main.js:4464` → **注入演示窗口**（`runSecurityProbe()` 的 `prefs`，`registerSecurityWindow('probe', …)`；注释写着「与外壳保持一致：演示的结论必须适用于真实外壳」）；
  2. `src/main.js:4597` → **主窗口外壳**（`createMainWindow()` 的 `shellPrefs`，`registerSecurityWindow('shell', …)`）；
  3. `src/main.js:5693` → **首装引导**（`openOnboardingWindow()` 的 `prefs`，`registerSecurityWindow('onboarding', …)`）；
  4. `src/core/tabs.js:589` → **应用页**（起始页/设置页，`appPreferences` + `preload: APP_PRELOAD`；注释：「preload.js 里用到 Node 侧能力，sandbox 必须关」）。
- 证据：4 处全部登记在 `src/core/security-switches.js` 的 `WINDOW_ROLES`，`SANDBOX_OFF_ALLOWED` 由该表 `filter(expect.sandbox === false)` 派生；`verify-security-switches.js` 19 项会对着真窗口读 `webPreferences` 比对，未声明就红。该文件里另有 6 次 `sandbox` 出现在字符串/表项（`PREFS_DEFAULTS`、`why` 说明等），不是第 5、第 6 个窗口点——按代码核过。
- 影响：这 4 个渲染进程里跑着 Node 能力。**应用页与引导页不加载外部内容**，但**外壳本身也在名单里**——外壳的 preload 需要 Node 能力（偏好、对话框、剪贴板都走 IPC，但仍需 `require`），所以「外壳没有沙箱」是当前架构的直接后果，不是疏忽。一旦有 XSS 或扩展注入进这些渲染进程，沙箱不构成第二道防线。
- 建议：把 preload 的 Node 用法继续往主进程下沉（偏好读写、剪贴板、对话框已经是 IPC 了，剩下的逐项清）；**分两步收窄**——1.23 先把应用页与引导页改 `sandbox: true`（它们不加载外部内容、要沉的能力最少），外壳留到最后（它的 preload 需要最多 Node 能力）。**不要为了「看起来安全」把 `sandbox:true` 直接点上**——那会让 preload 的 `require` 立刻抛错，是假修。
- 状态：已登记、有断言，未修。

#### P1-2 261 个 IPC 通道没有权限分级

- 现象：任何通过 `decideIpcSender` 的渲染进程，可以调用**全部** 261 个通道，包括「改设置」「读剪贴板」「写文件路径」「开外部浏览器」。
- 证据：`src/core/ipc-guard.js` 只有 59 行、导出 `decideIpcSender` / `BLOCK_CODES` / `BLOCK_MESSAGES`，只判「发送方是不是本应用的窗口、是不是本地页面」，不判「这个通道该不该被这个页面调」。
- 影响：这是纵深防御缺失，不是当场可利用的漏洞——攻击者要先能在渲染进程里执行 JS 且能打到 preload。但一旦发生，横向移动面是整个主进程。
- 建议：给通道打来源标签（`shell` / `tab` / `app-page` / `overlay`），在 guard 里按「来源 → 允许的通道前缀」拦截；私有标记（如 `nyx:privacy:*`）只许应用页调。工作量约 1 天，收益明确。
- 状态：未修，本报告首次明确提出。

#### P1-3 `NYX_*` 调试旋钮在正式安装包里仍然生效

- 现象：**20 个**环境变量旋钮（`NYX_MEDIA_ALLOW_LOOPBACK`、`NYX_MEDIA_SAVE_DIR`、`NYX_FULLSHOT_PATH`、`NYX_USER_DATA`、`NYX_API_PORT`、`NYX_API_HOST`、`NYX_TOKEN`、`NYX_ONBOARD`、`NYX_TAB_SLEEP_MS`、`NYX_MAX_TABS`、`NYX_PRIVACY_CHECK_WAIT` 等）在 `app.isPackaged === true` 时**没有任何门槛**，直接读 `process.env`（用脚本按 `process.env.NYX_*` 正则统计，共 20 个不同名字；`NYX_VERIFY` 也在其中，但它是"声明这是验证运行"的开关）。
- 证据：`src/main.js` 媒体段 `const MEDIA_ALLOW_LOOPBACK = process.env.NYX_MEDIA_ALLOW_LOOPBACK === '1';`；落点覆盖 `NYX_MEDIA_SAVE_DIR`；`NYX_FULLSHOT_PATH` 同形（注释里写着「验证旋钮：自动验收没法点模态保存框…与 NYX_TAB_SLEEP_MS 同一性质」）。`NYX_API_HOST` / `NYX_TOKEN` 只影响 **MCP 客户端进程**连哪里（`src/mcp/server.js:46/48`），不影响 API 服务端监听——服务端监听地址是硬编码的（`src/main.js:14191` 传 `host: '127.0.0.1'`），这一点已核对，不构成远端暴露面。
- 影响：能改用户环境变量的人（同机同用户的恶意程序、被篡改的快捷方式、父进程注入）可以：让媒体取数放行回环地址（SSRF 面从「公网」扩到「本机服务」）、把下载落点指到任意目录、跳过首装引导、改数据目录。
- 建议：所有旋钮统一过一道 `if (!app.isPackaged || process.env.NYX_VERIFY === '1')`，并在诊断页显示「本次运行有 N 个调试旋钮生效」；验收脚本本来就设 `NYX_VERIFY=1`，改动不影响回归。
- 状态：未修。**这是本次审计里性价比最高的一条**。

### P2（该修，但不阻塞使用）

#### P2-1 更新签名是单密钥，私钥就在构建机上

- 证据：`update-signature.js` 的 `UPDATE_KEY_ID = 'dc2cec223e6ea7c7'`、`UPDATE_PUBLIC_KEY_SPKI_B64` 内置，`signManifest()` 用同机私钥签；`make-release` 强制签名。
- 影响：验签能证明「清单由持私钥者签发」，但证明不了「签发者≠构建者」。构建机被控 = 可发任意更新。这是自建分发链的通病，不是实现错误。
- 建议：① 把私钥挪到离线介质/另一台机器，发版时只把 `--notes` 与包哈希传过去签；② 文档里把「单密钥」写进威胁模型（现在只在代码注释里）；③ 可选：加第二把密钥做双签。
- 状态：未改（属流程而非代码）。

#### P2-2 媒体下载的能力缺口（功能，不是安全）

- 证据：`dash.js` 只看第一个 `Period`（多 Period 返回 `multiPeriod:true` 让界面提示「只解析了第一段」）；分层索引（`reference_type === 1`）直接拒绝；`SegmentList` 只识别不产分片；`presentationTimeOffset` 未实现；DRM 一律拒（这是红线，不是缺口）。
- 影响：部分真实站点的 DASH 流下不了，用户会看到中文原因，但得不到文件。
- 建议：按用户实际遇到的站点优先级排；分层索引与多 Period 是最常见的两个。
- 状态：已知，`docs/审查-媒体P2-SIDX与字幕.md` 有边界记录。

#### P2-3 真机安装与管理员路径不在门禁里

- 证据：`test-installer-e2e.js` 56 项（`--cross` 57 项，1 项显式跳过）需要管理员权限，只在 `make-release --with-installer-test` 时跑；`npm run verify` 完全不碰安装器。
- 影响：日常改动的回归绿灯，**不覆盖安装路径**。曾经真的踩过：`AUD-03` 的字节判据永远为假，靠换判据才发现。
- 建议：把「安装器 e2e 的 dry-run 摘要」挂进 `verify-release-gate` 的输出（已有），并把「上次真机通过的时间」显示在设置页状态卡（夜间 e2e 卡已有雏形）。
- 状态：机制在，证据面不足。

#### P2-4 `dist/` 堆了 30 个安装包，3.54 GB

- 证据：`dist\Nyx-Setup-*.exe` 30 个（1.17.0 → 1.21.0），合计 3.54 GB；`.gitignore` 已排除，但不影响它占盘与「验签挑错包」的风险。
- 影响：`verify-signing` 曾按目录顺序挑包，验过旧包还报 Valid；后来加了 `scripts/lib/pick-artifact.js` 按版本号挑才解决。残留的包仍会误导手工操作。
- 建议：只留最近 3 个在 `dist/`，其余移到 `%APPDATA%\Nyx\updates-archive`（留档已经在那儿了）。
- 状态：可随时清理（不在本次审计动手，避免与发版产物混淆）。

#### P2-5 无障碍只有「能算出来的那部分」

- 证据：`verify-themes.js` 7 项里对比度是**实算**的（`--text-faint` 曾在奶白/海盐上掉到 2.87 被修到 3.41）；`:focus-visible` 有断言（要先 `Emulation.setFocusEmulationEnabled`）；`prefers-reduced-motion` 有实现；`role=alert` / `aria-live` 有使用。
- 缺口：没有键盘全路径走查（Tab 序、浮层焦点陷阱、Esc 归位），没有读屏软件实测，没有 200% 缩放下布局检查。
- 建议：先补「浮层打开时焦点是否进得去、Esc 是否回得来」这一组（之前踩过浮层 `focusable:false` 的坑，正需要断言兜住）。
- 状态：未做。

#### P2-6 文档治理成本已经很高

- 证据：`docs/` **118 个 `.md`**（目录内共 125 个文件）；`docs/实测修复台账.md` 333 KB；审查文档命名混用（`审查-*`、`Nyx-*发版记录`、`计划-*`）。
- 影响：接手者要先读 300+ KB 才敢动一行；数字口径靠人肉同步（已用脚本数数缓解，但 CHANGELOG 里的历史数字仍是「当时口径」）。
- 建议：台账按版本切片（每版一个文件 + 一个索引），`AGENTS.md` 只留当前口径。
- 状态：未做。

### P3（记录在案，暂不处理）

| # | 现象 | 为什么暂不动 |
| --- | --- | --- |
| P3-1 | 媒体 e2e 全为自建源，真实站点只在手工脚本里跑 | 公网可用性不该决定「今天算不算通过」（已在脚本注释里写明理由） |
| P3-2 | 全量回归耗时 545–801 秒随负载波动，门禁无时间上限 | 加时间上限会制造假红；项数与通过数才是判据 |
| P3-3 | 隐私自检是「页面内观察」，看不到 C++ 层（GPU/字体栈） | 本地自检的边界，已在 UI 文案写明；要更进一步得自建探针站 + 服务端比对 |
| P3-4 | 字幕不做时间轴重排（`X-TIMESTAMP-MAP` 直接丢弃） | 简单场景够用；带偏移的流会错位，已在边界里写清 |
| P3-5 | 门禁包装器会把「Electron 的 stderr」当成失败：`Manifest version 2 is deprecated` 这类日志让 `2>&1 \| Tee-Object` 的后台任务 `exit code 1`，而脚本自身是 70/70 全绿 | 判定口径应看脚本结论行，不看包装器的退出码。本次审计起的复跑已改为 `cmd /c "node scripts\verify-all.js > 日志 2>&1"`，`exit=0` 与结论行一致 |

---

## 6. 回归与门禁

### 6.1 当前门禁

| 项 | 值 |
| --- | --- |
| `npm run verify` | **70 个脚本 / 1602 项**（`scripts/verify-all.js` 的 `items` 之和，脚本统计，非人工抄写） |
| 失败策略 | 首次失败会「干净环境重试一次」，两次都红才报失败；**不许改断言**（红线 7） |
| 覆盖形态 | 纯 Node 断言（多数）+ 真起 Electron 的端到端（外壳/设置/媒体/扩展/休眠/引导） |
| 打包冒烟 | 12 项（`tbPanes=9`、fuses、`ELECTRON_RUN_AS_NODE` 漏网检查） |
| 完整性 | `npm run verify:integrity` 9/9（清单随包） |
| 安装器 | 56 项 / `--cross` 57 项（1 跳过），进发版门禁不进日常回归 |

### 6.2 覆盖盲区（按风险排序）

1. **安装/升级路径**（P2-3）：日常回归完全不覆盖。
2. **真实站点**：媒体下载的真实 CDN 只在手工脚本（`verify-media-real.js`）里跑。
3. **无障碍**：见 P2-5。
4. **并发与长稳**：没有 100 标签、没有 12 小时以上的内存曲线。
5. **多屏 / 高 DPI**：`devicePixelRatio` 相关逻辑只有单机单屏验证。
6. **代理内核**：`mihomo` 二进制与配置生成有断言，但内核行为本身不测。

---

## 7. 隐私红线核对

| 红线 | 落点 | 证据 | 判定 |
| --- | --- | --- | --- |
| 7.1 不做内置 AI/生成式 | 全仓无生成式 SDK；`page-digest.js` 是抽取式（切句 + 滑窗关键词） | `verify-page-digest.js` 34 项含「不许出现 `fetch(` 与生成式 API 地址」的守卫 | pass |
| 7.2 隐私模式不落盘 | `private-cache.js` 整条 `safeStorage` 加密、24 小时、上限 20；密钥不可用一律不存 | `verify-page-cache.js` 67 项 | pass |
| 7.3 隐私模式必须经代理 | `sessions.js` 对 `private+direct` 硬拒绝；`link-guard.js` 代理失败只提示不降级 | `verify-link-guard.js` **14 项** | pass |
| 7.4 用户本地数据不上传 | 下载历史、媒体、字幕、摘要全部本地文件；无统计 SDK | 依赖清单 + 出站点枚举（P1-3 是反向风险） | pass |
| 7.5 不做 DRM 破解 | `hls.js` / `dash.js` 见到 DRM 一律拒绝并给中文原因 | `verify-media-hls` 16 / `verify-dash` 33 | pass |
| 7.6 「没有遥测」 | 依赖里无统计 SDK；出站请求点可枚举（更新检查、代理、用户点按的取数） | —— | **不可证明**（只能证明「没有已知的遥测代码」） |

---

## 8. 产物与供应链

| 项 | 值 |
| --- | --- |
| 产物 | `dist\Nyx-Setup-1.21.0.exe`，127,494,392 字节 |
| sha256 | `8dccc9e1e3e6742a241d8e46fdf3ca877f3278b79d1896475cef757720855a45` |
| 签名 | 自签名 `CN=Nyx Self-Signed, O=Nyx contributors, OU=local build`，指纹 `256F208A5D31782DAF9DA041CF1D7A2A382931D0`，`Status=Valid`，证书剩 1826 天 |
| fuses | `RunAsNode=false`、`OnlyLoadAppFromAsar=true` 等（`build/after-pack.js`，签名之前翻）；**刻意不开** `EnableEmbeddedAsarIntegrityValidation`（会砸启动） |
| 更新清单 | `latest.json`：`version 1.21.0`、`size` 与包一致、`signature: true`、`keyId dc2cec223e6ea7c7`、notes 中文正常 |
| 留档 | `%APPDATA%\Nyx\updates-archive`：1.21.0 / 1.20.1 / 1.20.0 |
| 差分 | 1.20.1 → 1.21.0：244 块 / 命中 0 / 0.00%（闸门 0.2，命中不足就零 Range 请求） |
| 本机安装 | `%LOCALAPPDATA%\Programs\Nyx`，FileVersion **1.21.0** |
| 运行时 | Electron 45.3.2 / Chromium 156.0.8078.100 / Node 24.22.2 |

**关于自签名（必须如实说）**：自签名能防「包在传输中被换掉」与「改了一行代码的包冒充官方包」，**不能**消掉 SmartScreen 的「未知发布者」，也**不能**替代公信证书。买公信证书的障碍是组织资质与硬件令牌要求（OV/EV 都要），不是技术。

---

## 9. 修复路线

> 工作量的单位是「一个人连续做」的量级估计，不是承诺。**P1-1 属于架构改造**（先把应用页 preload 的 Node 用法逐项下沉，再翻 `sandbox:true`）；P1-2 与 P1-3 各需要一次专门改造。按复核意见，顺序是 P1-3（半天，先把「能在正式包里改行为」这条收掉）→ P1-2（约 1 天）→ P1-1（排 1.23）。

| 顺序 | 项 | 工作量 | 判据 |
| --- | --- | --- | --- |
| 1 | **P1-3** 调试旋钮只在非打包或 `NYX_VERIFY=1` 时生效 | 半天 | 回归脚本已设 `NYX_VERIFY=1`，改完应零红；新增 3 项断言 |
| 2 | **P1-2** IPC 通道按来源分级 | 1 天 | 新增 `verify-ipc-scope.js`（每条通道标注来源，越权即红） |
| 3 | **P1-1** 应用页 preload 去 Node 化 → `sandbox:true` | 2–3 天 | `WINDOW_ROLES` 里 `app-page` 的 `expect.sandbox` 改成 `true`；`verify-security-switches` 19 项自动变严格 |
| 4 | **P2-1** 私钥离线化 | 半天 + 流程 | `docs` 里写威胁模型；发版脚本只收签名不回传私钥 |
| 5 | **P2-3** 安装器 e2e 状态进设置页 | 1 天 | 夜间 e2e 卡显示「上次真机通过时间」 |
| 6 | **P2-5** 浮层焦点进出断言 | 半天 | `verify-ui-polish` 加 3 项 |
| 7 | **P2-2 / P2-4 / P2-6** | 按需 | 见各条 |

---

## 10. 独立复核处理（2026-11-27）

复核件：`temp\audit\reports\2026-11-27-PC-1.21.0-大审计报告复核.md`（206 行）。结论是「技术发现基本成立、无新 P0，但报告不能按原样作为放行或对外审计证据」。五条必改逐条处理如下。

| # | 复核意见 | 处理 | 结果 |
| --- | --- | --- | --- |
| 1 | 控制表计数过期（link-guard 12→14、privacy-surface 70→84、agent-sites 34→36） | 全部按 `verify-all.js` 的 `items` 重取，并复核同类数字：另改 C01 11→**13**、7.1 26→**34**、C08 补 `verify-update-signature.js` **17 项** | 已改；**`verify-all.js` 的 `items` 本来就是对的**（14/84/36），错在报告抄了过期的 `AGENTS.md` §6 与记忆，所以不需要动门禁代码 |
| 2 | 文件数自相矛盾（写 136，分项却是 1+85+51=137）且不可复现 | §2.1 重写：146 全文件 / 142 代码文件 / core 85 / renderer 51 / main 1 / 其余 9，四个分项相加 = 146；补口径与命令（附录 A1–A4） | 已改；`scripts` 由 103 修正为 **97**、`docs` 由 125 修正为 **118 个 md**（目录内共 125 个文件） |
| 3 | 附录 A 用 `node -e "..."` 省略号，不可复核 | 附录 A 换成 8 组可直接粘贴执行的命令（A1–A8），每组标出它支撑报告里的哪个数字 | 已改 |
| 4 | 附录 B 日志缺失（`temp\v-audit.log` 已不存在），耗时 725s 与复核 640s 不一致 | 重跑并入库原始日志 `docs/审计证据/2026-11-27-全量回归.log`（221,779 字节），附录 B 给出结论行原文与四个真实耗时的关系（613/586/640/725 都是实测，波动即 P3-2） | 已改 |
| 5 | 「靠改代码改不掉」是修辞 | §0 与 §5 标题改成「需要架构改造或分阶段收窄」，并写清 P1-1/2/3 各自的工作量与顺序；§9 加「量级估计，不是承诺」 | 已改 |

**对复核本身的一处更正（按代码，不按印象）**：复核认为 P1-1 的 4 个代码点身份是「书签管理浮层、更多菜单浮层、首装引导、应用页」。按 `src/main.js` 上下文逐处核对，**`4464` 是注入演示窗口（`runSecurityProbe` / role `probe`）、`4597` 是主窗口外壳（`createMainWindow` / role `shell`）**，`5693` 是首装引导、`tabs.js:589` 是应用页——后两处与复核一致。浮层窗口（书签管理、更多菜单）确实存在，但它们不在 `sandbox:false` 名单里。这也改变结论的措辞：**外壳本身没有沙箱**，不是「只有几个边缘浮层没有」。

**新增一条 P3-5**（复核提出、首版报告漏记）：门禁包装器把 Electron 的 stderr 当成失败——`Manifest version 2 is deprecated` 会让 `2>&1 | Tee-Object` 的后台任务 `exit code 1`，而脚本自身 70/70 全绿。本次复跑改用 `cmd /c "node … > 日志 2>&1"`，退出码与结论行一致。

**遗留的文档缺陷（本次未改，建议单独一次提交）**：`AGENTS.md` §6 那个长脚本清单里仍有 4 处过期数字（`verify-privacy-surface` 70、`verify-agent-sites` 34、`verify-shell-guard` 11、`verify-page-digest` 26），而 `verify-all.js` 的 `items` 已经是 84/36/13/34。这次报告的错数正是从这里抄来的——**清单是 1.17.10 时期写的，应以 `items` 为准**，建议把那段历史清单整段替换成「以 `verify-all.js` 的 `items` 为唯一口径」。

## 附录 A：本次取证用的命令

全部在 `D:\Nyx-src` 下执行（PowerShell 5.1 / Node 24）。每条都直接可跑，不省略参数。

```powershell
# A1 文件数与扩展名分布（§2.1「146 个文件」）
Get-ChildItem src -Recurse -File |
  Group-Object Extension |
  Sort-Object Count -Descending |
  ForEach-Object { '{0}={1}' -f $_.Name, $_.Count }
(Get-ChildItem src -Recurse -File).Count

# A2 代码文件数（js + css + html = 142）
(Get-ChildItem src -Recurse -File -Include *.js, *.css, *.html).Count

# A3 各区域文件数
(Get-ChildItem src\core -File -Filter *.js).Count
(Get-ChildItem src\renderer -Recurse -File -Include *.js, *.css, *.html).Count
(Get-ChildItem scripts -Recurse -File -Filter *.js).Count
(Get-ChildItem docs -Recurse -File -Filter *.md).Count

# A4 行数（逐文件 \n 计数；“core” = 85 个 .js 之和 = 31,286）
node -e "const fs=require('fs'),p=require('path');const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>{const f=p.join(d,e.name);return e.isDirectory()?walk(f):[f]});const L=f=>fs.readFileSync(f,'utf8').split('\n').length;const core=walk('src/core').filter(f=>f.endsWith('.js'));const rend=walk('src/renderer').filter(f=>/\.(js|css|html)$/.test(f));console.log('main',L('src/main.js'));console.log('core',core.length,core.reduce((n,f)=>n+L(f),0));console.log('renderer',rend.length,rend.reduce((n,f)=>n+L(f),0));"

# A5 回归步数与项数（70 步 / 1602 项；“项数与标签一致”这条判据就靠它）
node -e "const fs=require('fs');const s=fs.readFileSync('scripts/verify-all.js','utf8');const n=[...s.matchAll(/items:\s*'(\d+)\s*项/g)].map(m=>+m[1]);const st=[...s.matchAll(/script:\s*'([^']+)'/g)].length;console.log('steps',st,'items',n.reduce((a,b)=>a+b,0));"

# A6 危险面定点取证（§2.4）。注意正则要转义，且总数要再按文件拆开看。
$js = (Get-ChildItem src -Recurse -File -Include *.js).FullName
(Select-String -Path $js -Pattern 'new Function\(').Count          # 2
(Select-String -Path $js -Pattern 'innerHTML\s*=').Count            # 5
(Select-String -Path $js -Pattern 'sandbox:\s*false').Count         # 11：含注释与 security-switches 的登记表
(Select-String -Path $js -Pattern '(?<![A-Za-z.])eval\(').Count     # 0

# A6b sandbox:false 的“真实代码点”只认整行赋值（4 处：probe / shell / onboarding / 应用页）
Select-String -Path src\main.js, src\core\tabs.js -Pattern '^\s*sandbox:\s*false,\s*$' |
  ForEach-Object { $_.Filename + ':' + $_.LineNumber }

# A7 产物体积、签名、安装版本（§8）
Get-Item dist\Nyx-Setup-1.21.0.exe | ForEach-Object { $_.Length; (Get-FileHash $_.FullName -Algorithm SHA256).Hash }
Get-AuthenticodeSignature dist\Nyx-Setup-1.21.0.exe | Format-List Status, SignerCertificate
(Get-Item "$env:LOCALAPPDATA\Programs\Nyx\Nyx.exe").VersionInfo.FileVersion

# A8 全量回归（§6 / 附录 B；用 cmd 包一层是为了拿真实退出码，见 P3-5）
cmd /c "node scripts\verify-all.js > temp\v-audit2.log 2>&1"; $LASTEXITCODE
```

## 附录 B：本时点回归结果

`cmd /c "node scripts\verify-all.js > temp\v-audit2.log 2>&1"` 在 HEAD `3ee095c` 上重跑，**退出码 0**，结论行原文：

```
[回归] 共 70 个脚本：70 通过 / 0 失败 / 0 跳过，耗时 586s
[回归] 结论：全部通过（跳过项需先构建解包产物）。
```

- 原始日志已入库：`docs/审计证据/2026-11-27-全量回归.log`（221,779 字节，2,228 行，UTF-8，含每个脚本的逐项输出与耗时）。`*.log` 被 `.gitignore` 屏蔽，这个文件是用 `git add -f` 显式入库的（提交 `e1508d2`），不是漏加。
- 同一天三次全绿分别是 **613s / 640s / 586s**，首版报告里那句 725s 也是同一天早些时候的实测——四个数都真实，差的就是 P3-2 说的负载波动。**耗时不是版本特征，项数与通过数才是。**
- 70 个脚本 / **1602 项** 与 §6.1 一致；项数取自 `verify-all.js` 的 `items`（附录 A5），不是人工抄写。

## 附录 C：模块清单（`src/core`，85 个）

会话与网络：`sessions.js`、`proxy-*.js`（6）、`kernel-*.js`（2）、`net-safety.js`、`net-interfaces.js`、`net-terms.js`、`link-guard.js`、`network-state.js`、`switch-cache.js`、`risk-guard.js`
隐私与指纹：`privacy-hardening.js`、`privacy-surface.js`、`privacy-check.js`、`privacy-baseline.js`、`private-cache.js`、`page-cache.js`、`screen-watch.js`、`script-policy.js`
agent：`agent-audit.js`、`agent-dispatch.js`、`agent-doc.js`、`agent-lamp.js`、`agent-mode.js`、`agent-settings.js`、`agent-shortcut.js`、`agent-sites.js`、`actions.js`、`page-reader.js`、`page-digest.js`、`navigate-budget.js`
媒体：`hls.js`、`dash.js`、`sidx.js`、`media-collector.js`、`media-crypto.js`、`media-download.js`、`media-fetch.js`、`media-history.js`、`media-tasks.js`、`fullshot.js`
外壳与界面：`tabs.js`、`tab-lifecycle.js`、`toolbar.js`、`toolbox*.js`（4）、`motion.js`、`font-scale.js`、`i18n.js`、`ui-store.js`、`site-icons.js`、`startup-store.js`、`onboarding.js`
安全基线：`security-baseline.js`、`security-switches.js`、`shell-guard.js`、`ipc-guard.js`、`permissions.js`、`permission-store.js`、`update-policy.js`、`update-signature.js`、`updater.js`、`vault.js`
其它：`bookmark-store.js`、`history-store.js`、`downloads.js`、`diagnostics.js`、`extensions.js`、`edge-cookie-import.js`、`gpu-policy.js`、`hardware.js`、`nightly-status.js`、`nightly-task.js`、`process-args.js`、`delta-stats.js`、`signing-status.js`、`user-agent.js`、`digest-assets.js`、`smart-patrol.js`、`toolbox-devtools.js`、`mode-events.js`、`update-*`（见上）

## 附录 D：术语

- **红线**：`AGENTS.md` §5 的 12 条硬性禁止，违反即回滚。
- **闸门**：`DIFF_MIN_HIT_RATE`，差分命中率低于 20% 就不发 Range 请求。
- **三档脚本策略**：`allow` / `safer`（只允许 HTTPS 页面跑 JS）/ `block`。
- **三层站点授权**：屏蔽名单 → 白名单 → 未命中问一次 → 全局开关（全局关排在白名单之前）。
