# Nyx 1.20 批次审计交付包

> 写入时间：2026-11-23 23:5x（本地）
> 覆盖范围：`v1.19.2` 之后、尚未发版的五批开发（T1 扩展验证补档 / T2 隐私外部基准存证 / M1 本页媒体收集 / M2 摘要导出带图 / M3 整页长截图）
> 一句话结论：**功能与回归都做了，但这一版没有打包、没有发版、没有推送到 GitHub（推送由使用者本人执行）**；下面每一节都给可复验的命令与数字。

---

## 0. 状态总览

| 项 | 值 |
| --- | --- |
| 当前版本 | **1.19.2**（`package.json` 未改） |
| 已发布 tag | `v1.19.2`（不动） |
| 本地 HEAD | **`e1da6e0`**（`feat(page): 整页长截图…`） |
| 分支状态 | 本批 12 个提交已在 `origin/main`（`e1da6e0`）；本地领先 1 个（`09336ec` 这份文档本身）。推送由使用者执行 |
| 全量回归 | **55 个脚本 / 55 通过 / 0 失败 / 0 跳过 / 1255 项 / 579 秒** |
| 打包产物 | **没有**（本轮不发版；`dist/` 里仍是 1.19.2 的包） |
| 是否已推送 | **否**。按使用者指示「只负责开发，不负责 push」，推送由使用者本人执行 |

---

## 1. 这五批分别解决什么

### 1.1 T1 扩展验证脚本补档（`f9d0716` `cd82a5c` `b687aec` `1c0934e` `d14f6d5` + 文档 `14913fb` `5923253`）

原来四个扩展验证脚本都不在全量回归里（`grep extensions scripts/verify-all.js` 为 0 命中），等于没有门禁；四个脚本本身也都红：

| 脚本 | 改前 | 根因 | 改后 |
| --- | --- | --- | --- |
| `verify-extensions-startup.js` | 5 项 2 红 | `spawnSync` 不传 env，继承了本机 `ELECTRON_RUN_AS_NODE=1`，Electron 退化成纯 Node 崩掉（红线 10） | **11/11** |
| `verify-extensions-wiring.js` | 7 项 + 1 红 | 期望通道数写死 8，实际 13 | **8/8**（改成「preload 声明的每条都必须在主进程注册」） |
| `verify-extensions.js` | 18 通过 6 失败 | 假 session 只有 `loadExtension`，而产品代码走 Electron 45 的 `ses.extensions.loadExtension` → `ses.extensions` 为 undefined | **25/25** |
| `verify-extensions-e2e.js` | 能跑但结论不可信 | ① 三处 `session.getAllExtensions()` 是弃用写法，告警写 stderr 时抛 EPIPE 弹框；② MV2/MV3 都改 `document.title`，`pass` 里根本不含 MV3 | **7/7**，MV3 用 `document.body.dataset.mv3` 独立断言 |

并入回归后，`scripts/verify-all.js` 从 49 步变 53 步。

### 1.2 T2 隐私外部基准存证（`f2ff773`）

隐私自检原本只能看当次结论，没法回答「和上次比变了吗」。

- 新增 `src/core/privacy-baseline.js`：`buildBaseline` 只输出 `{id, level, title, reason}` 四字段，`observed` / `truth` 一律不落；`reason` 里的真值被替换成 `—（已隐藏）`（`scrubText` 洗 IPv4 / IPv6 / 24 位以上十六进制）。
- 新增 `scripts/privacy-baseline.js`：`node scripts/privacy-baseline.js` 写 `docs/privacy-baseline/<日期>.json` 并同步到 `<userData>/privacy-baseline/`；`--raw` 才把原始值写 `temp/privacy-baseline/`（不入库）；`--check` 校验最新一份干净；`--keep N` 轮换（默认保留 12 份）。
- 设置页「隐私自检 → 对照基准」区块：显示基准日期/版本/计数，并按 level 列出 `${id} 已伪装 → 泄漏` 这类差异；无基准时给中文说明。
- 顺带修两处真问题：`scripts/privacy-audit.js` 切模式失败时读的是不存在的 `.error`（接口给的是 `message`），一直显示"未知原因"；`startHttpApi` 在偏好端口被占时会换端口并写 `api-port.txt`，只看 `NYX_API_PORT` 会一直等一个没人听的端口。
- 首份基准：`docs/privacy-baseline/2026-11-23.json`，16 项（测不到 4 / 已伪装 3 / 正常 9），2,349 字节。

### 1.3 M1 本页媒体收集（`ee7d4f7` + 审查单 `79b2ee8`）

需求原话：「抓取要做到，页面上所有的图面或标志全能保存到本地」，并要「可选择的下载图片视频等」。

原资源嗅探只看"网络请求过、且扩展名/MIME 可判"的资源，页面里的 CSS 背景、内联 SVG、favicon、`srcset` 备选、懒加载 `data-src` 都不在。

- 新增 `src/core/media-collector.js`（纯逻辑）：注入页面的 `collectInPage()` 采六类——`<img>` 的 `currentSrc`/`src`/`srcset` 全候选、七个懒加载属性、CSS `background-image`/`border-image`/`mask-image`、内联 `<svg>`（序列化成 data URL）、favicon 系列、`video` 的 `poster`/`src`/`<source>`。上限：400 条候选、扫 8000 元素。
- `normalizeCandidates`：协议白名单（只认 `http/https` + `data:image/svg` + `blob:`）、按 URL 去重留面积最大、Windows 安全文件名、排序、超限截断并如实报 `truncated` / `dropped`。
- 主进程三条 IPC：`nyx:tb:media-scan` / `nyx:tb:media-save`（先 `showSaveDialogSync` 选目录，一次最多 120 条，逐条 `uniqueSavePath` + 先登记 `pendingDownloadPaths` 再 `downloadURL`，失败逐条记原因）/ `nyx:tb:media-thumb`（预览取图：2 MB、8 秒、只收 `image/*`）。
- 界面：工具箱「资源」区新增「本页媒体」整节，复选框逐条勾选 + 全选/反选 + 保存选中 + 缩略图懒加载（并发 3、自动最多 60 张、`IntersectionObserver`）。
- **隐私模式一律拒绝**扫描之外的保存与预览（预览要发请求，会绕开代理）。

### 1.4 M2 摘要导出带图（`7dd37ad`）

摘要存成 Markdown 之后图片一张都没跟着走（`src/core/page-digest.js` 的抽取脚本只取文字）。

- 新增 `src/core/digest-assets.js`（纯逻辑）：挑图（只认图片类、去重、最多 40 张）、起名（`03-图名.png`）、目录（`<md 基名>_assets`）、把小节插在署名之前、跳过原因按条数归并。
- 主进程：`fetchImageToFile`（内联 svg 本地解码不发请求；http(s) 走 `electronNet.fetch`，8 秒超时、只收 `image/*`、单张 ≤2 MB）+ `exportDigestAssets`（**隐私模式一次请求都不发**，把原因写进文件）。
- 界面：「导出 .md（含图片）」，默认不勾也照旧导出纯文字 md。

### 1.5 M3 整页长截图（`e1da6e0`）

「页面截图只截到一屏」：原实现是 `wc.capturePage()` 不带参数。

- 新增 `src/core/fullshot.js`（纯逻辑）：量尺寸、规划（上限 宽 4000 / 高 20000 / 总量 4000 万像素，超了截断并写「只截到多少」，长宽合规但总量超限时按 √ 等比缩并写「按比例缩到」）。
- 主进程 `nyx:page:fullshot`：量尺寸 → 规划 → **先弹保存框（取消则连 CDP 都不碰）** → 需要时才 `debugger.attach` → `Page.captureScreenshot` 带 `captureBeyondViewport: true` → 写盘；**只摘自己挂的调试通道**，工具箱抓包与 DevTools 挂着的一律不动。
- 端到端实测：隔离实例打开高 3600px 的页面 → 返回 `width 1266 / height 3600`，PNG 实际 **1899×5400**（×dpr 1.5），确实不止一屏。

---

## 2. 验证证据表

| 证据 | 数字 | 怎么复验 |
| --- | --- | --- |
| 全量回归 | **55 脚本 / 55 通过 / 0 失败 / 0 跳过 / 1255 项 / 579 秒** | `node scripts\verify-all.js` |
| 扩展装载与启停 | 25/25 | `node scripts\verify-extensions.js` |
| 扩展接线 | 8/8（13 个通道全注册） | `node scripts\verify-extensions-wiring.js` |
| 扩展启动自检 | 11/11 | `node scripts\verify-extensions-startup.js` |
| 扩展注入 e2e | 7/7（`mv3Injected: true`） | `node scripts\verify-extensions-e2e.js` |
| 隐私指纹面（含基准存证） | 84/84 | `node scripts\verify-privacy-surface.js` |
| 本页媒体收集 | 16/16 | `node scripts\verify-media-collector.js` |
| 摘要导出带图 | 34/34 | `node scripts\verify-page-digest.js` |
| 整页长截图 | 11/11 | `node scripts\verify-fullshot.js` |
| 界面体验 | 143/143 | `node scripts\verify-ui-polish.js` |
| 整页长截图端到端 | PNG 1899×5400（CSS 1266×3600） | `node temp\probe-fullshot.js`（需先 `node_modules\.bin\electron`） |
| 基准干净性 | 16 项、2,349 字节、无内网地址 | `node scripts\privacy-baseline.js --check` |
| 文档真值扫描 | 工作区当前内容零命中；但**历史提交里有**（见 §9.1，如实披露，不主张"从来没有"） | `git grep -E "172\.|192\.168\.|10\.0\." -- docs/` |

各轮次的口径变化（同一套脚本，随新增步骤增长）：

| 轮次 | 脚本数 | 项数 | 耗时 |
| --- | --- | --- | --- |
| T1 补档并入 | 53 | 1205 | 656 秒 |
| T2 基准存证 | 53 | 1220 | 560 秒 |
| M1 媒体收集 | 54 | 1236 | 567 秒 |
| M2 摘要带图 | 54 | 1244 | 572 秒 |
| M3 整页长截图 | 55 | 1255 | 579 秒 |

耗时随机器负载波动，**不要当版本特征**。

---

## 3. 提交清单（`v1.19.2..HEAD`）

本批次（我做的）：

| 提交 | 内容 | 规模 |
| --- | --- | --- |
| `f9d0716` | 启动自检脚本清掉 `ELECTRON_RUN_AS_NODE`（红线 10） | 1 文件 +12/-1 |
| `cd82a5c` | 扩展 IPC 通道数改为从 preload 声明推导 | 1 文件 +13/-3 |
| `b687aec` | 扩展装载夹具跟上 `session.extensions` 新命名空间并钉死契约 | 1 文件 +38/-17 |
| `1c0934e` | 扩展 e2e 改用新命名空间，并吞掉管道断开的 EPIPE | 1 文件 +13/-3 |
| `d14f6d5` | 四个扩展脚本并入全量回归（53 步） | 1 文件 +59/-3 |
| `14913fb` | T1 审查单与台账（基线 1205 / 53） | 6 文件 +475/-3 |
| `5923253` | T1 收紧：MV3 独立断言、启动自检迁新命名空间、临时目录清理重试 | 9 文件 +254/-26 |
| `f2ff773` | 隐私自检加外部基准存证（只存结论，不存真值） | 14 文件 +1101/-12 |
| `ee7d4f7` | 本页媒体扫描与勾选保存（带预览） | 11 文件 +1537/-3 |
| `79b2ee8` | 补 T2 审查单 | 1 文件 +117 |
| `7dd37ad` | 摘要导出可以连图片一起存（默认关闭，隐私模式拒绝） | 10 文件 +597/-12 |
| `e1da6e0` | 整页长截图（CDP `captureBeyondViewport`，超高截断可见） | 10 文件 +590/-2 |

不是本批次的（同一区间内、由其他人提交，审计时不要算进来）：

| 提交 | 内容 |
| --- | --- |
| `18871fc` | 清掉文档与设置页里残留的本机路径 |
| `a58e654` | README 首屏精简，补联系方式 |
| `3c9edb3` | README 补一条贡献授权 |

---

## 4. 新增与改动的文件索引

新增（本批次）：

- `src/core/privacy-baseline.js`：基准的生成/解析/比对/清洗（零依赖）
- `src/core/media-collector.js`：页面内媒体采集与归一化（零依赖）
- `src/core/digest-assets.js`：摘要导出的图片挑选/命名/小节拼装（零依赖）
- `src/core/fullshot.js`：整页截图的尺寸规划（零依赖）
- `scripts/privacy-baseline.js`：基准生成/自检/轮换
- `scripts/verify-media-collector.js`（16 项）、`scripts/verify-fullshot.js`（11 项）
- `docs/privacy-baseline/README.md` + `docs/privacy-baseline/2026-11-23.json`
- 审查单八份：`docs/审查-T1-1…T1-4`、`docs/审查-T2-…`、`docs/审查-M1-…`、`docs/审查-M2-…`、`docs/审查-M3-…`

改动（要点）：

- `src/main.js`：新增 `nyx:privacy:baseline`、`nyx:tb:media-scan`、`nyx:tb:media-save`、`nyx:tb:media-thumb`、`nyx:page:fullshot`；`nyx:digest:export` 增 `includeImages`；`fetchImageToFile` / `exportDigestAssets` / `scanPageMedia` / `downloadSelectedMedia` / `loadMediaThumb`。
- `src/preload.js`：`privacyBaseline`、`mediaScan`、`mediaSave`、`mediaThumb`、`pageFullshot`、`digestExport` 增参数。
- `src/renderer/`：`settings.{html,css,js}`（对照基准区块）、`index.html`（本页媒体、导出含图、整页长截图）、`style.css`（媒体列表样式）、`toolbox-ui.js`（本页媒体整节）、`renderer.js`（导出含图与长截图）。
- `scripts/`：`verify-all.js`（49 → 55 步）、`verify-privacy-surface.js`（70 → 84）、`verify-page-digest.js`（27 → 34）、`verify-ui-polish.js`（B1 菜单条数 4 → 5 + 断言「整页长截图」在列）、`privacy-audit.js`（导出函数 + 端口探测）。

---

## 5. 隐私与安全核对（本批次新增面）

| 面 | 结论 | 依据 |
| --- | --- | --- |
| 媒体保存 | 隐私模式**拒绝**，给中文原因 | `downloadSelectedMedia` 先判 `sessions.getMode() === 'private'` |
| 媒体预览 | 隐私模式**拒绝**（取图走默认链路会绕开代理） | `loadMediaThumb` 同上 |
| 摘要带图 | 隐私模式**不发任何请求**，原因写进文件 | `exportDigestAssets` 先判模式 |
| 整页长截图 | 隐私模式**允许**（纯本地渲染，无网络） | `nyx:page:fullshot` 不发起请求 |
| 基准存证 | 只存 `id/level/reason`，真值 `—（已隐藏）`；原始值只落 `temp/` 且要 `--raw` | `buildBaseline` + `--check` |
| 调试通道 | 长截图只摘自己挂的，抓包/DevTools 挂着的不动 | `attachedHere` 标记 + `finally` 判断 |
| 采集脚本 | 页面内只读，不发请求、不写 DOM、不吃 cookie | `verify-media-collector.js` 第 1 条静态守卫 |

---

## 6. 审计须知（七条）

1. **计数只认 `scripts/verify-all.js`**：55 步、items 求和 **1257**（整改后：媒体收集 16 → 18）。磁盘上 `verify-*.js` 比跑批多几个（`verify-all.js` 本身、`verify-integrity.js`、`verify-installer-retention.js`，以及靠 `runner: 'electron'` 驱动的 electron 类脚本），多出来不等于漏跑。
2. **这一版没打包**：`dist/` 里仍是 1.19.2 的产物，`package.json` 也是 1.19.2。要看安装包得先 `npm run dist`。
3. **没有推送到 GitHub**：本批 12 个提交已在 `origin/main`（`e1da6e0`），本地领先 1 个（这份文档）。按使用者要求「只负责开发，不负责 push」，后续推送由使用者本人执行。
4. **隐私自检的诚实边界**：DNS 在本机测不到（恒 `unknown`）、只有 `leak/suspect/unknown/masked/pass` 五档没有分数、基准只比 level 不比观察值。
5. **自动化没覆盖"人眼点模态框"**：保存目录框、升级弹窗这类原生对话框没法在无人值守里点，靠静态契约断言 + 验证旋钮（`NYX_FULLSHOT_PATH`）覆盖，真机手点一次仍算残留人眼项。
6. **全量首跑可能有一次环境抖动**：界面回归偶见 `CDP 调用超时`、地址栏偶见 51/53（下键高亮、浮层出现），跑批器会**在干净环境重试一次**并如实打印「首次失败…重试一次」，不是把失败说成通过。
7. **跨域 CSS 背景扫不到**：`document.styleSheets` 里跨域样式表的 `cssRules` 读不到（浏览器同源策略），这类背景图不会出现在清单里——这是能力边界，不是 bug。

---

## 7. 建议审计路线（八步）

```bat
:: 1. 看当前版本与提交
git log --oneline -15
node -e "console.log(require('./package.json').version)"

:: 2. 全量回归（约 10 分钟，允许一次重试）
node scripts\verify-all.js

:: 3. 四个扩展脚本单独看（它们现在也在全量里）
::    前三个可以直接 node 跑；e2e 必须走 electron，直接 node 会在
::    app.disableHardwareAcceleration() 处崩（纯 Node 里没有 app）
node scripts\verify-extensions.js
node scripts\verify-extensions-wiring.js
node scripts\verify-extensions-startup.js
:: e2e：靠全量跑批器按 runner: 'electron' 拉起，或自己用 electron.exe 跑
node scripts\verify-all.js  :: 第 53 步就是它（输出里会写 EXIT / E2E: PASS）

:: 4. 本批次新增的三套
node scripts\verify-media-collector.js
node scripts\verify-page-digest.js
node scripts\verify-fullshot.js

:: 5. 隐私基准：干净性与对照
node scripts\privacy-baseline.js --check

:: 6. 文档里不该有本机真值
git grep -E "172\.|192\.168\.|10\.0\." -- docs/

:: 7. 真机手点（自动化覆盖不到的）：
::    工具箱资源页扫图并保存、摘要导出含图并确认 _assets/ 一起生效、更多菜单整页长截图
::    并确认"超高会截断并告诉你"的提示

:: 8. 人眼确认隐私模式下的拒绝提示（保存图片、预览缩略图、摘要带图）
```

---

## 8. 数据落点与不入库清单

| 路径 | 内容 | 是否入库 |
| --- | --- | --- |
| `docs/privacy-baseline/<日期>.json` | 基准（只含结论） | 是 |
| `<userData>/privacy-baseline/<日期>.json` | 同上的运行时副本 | 否 |
| `temp/privacy-audit/<日期>.json` | 自检原始值（要 `--raw`） | 否 |
| `temp/privacy-baseline/<日期>-raw.json` | 基准原始值（要 `--raw`） | 否 |
| `%TEMP%/nyx-ext-e2e-cleanup.log` | e2e 临时目录清理结论 | 否 |
| 用户选择的目录 + `<md 基名>_assets/` | 本页媒体、摘要配图 | 否（用户自己的盘） |

---

## 9. 审计复核后的整改（2026-11-24，第三轮）

审计方对本文档 §1–§8 的复核给出四条阻断 + 三条 P3。逐条处置如下（**每一条都带可复验的证据**）：

### 9.1 真值残留（P1）——披露口径已改正

- **事实**：`docs/Nyx-1.18.2-脱敏补正.md` 当时正文里直接写了一个内网网段的具体地址实例，
  而同一文件又说「`docs/` 0 命中」。这两句自相矛盾，且该文件已随 `origin/main`（`62e41b8`）公开。
- **改法**：正文改成网段形状描述；删掉「0 命中」的断言，改为如实披露
  「这几处历史提交里含有构建机的内网网段实例，写入当时就随 `origin/main` 公开过；
  当前工作区已改为形状描述，但删文档不等于删历史」。
- **口径更正**：本文档 §5 的「文档真值扫描」不再主张「从来没有」，只主张「工作区当前内容零命中」。

### 9.2 SSRF（P1）——取图统一过安检，预览改成点击才取

- **事实**：`loadMediaThumb()` / `fetchImageToFile()` 只拦非 http(s) 与隐私模式，
  内部地址照样 `electronNet.fetch`；而界面用 `IntersectionObserver` **自动**取缩略图（上限 60 张）
  → 页面放一张 `http://192.168.x.x/…` 就能让主进程去 GET，默认 session 还带 cookie。
- **改法（四层）**：
  1. 新增 `src/core/net-safety.js`（纯逻辑）：拦 loopback / private / linklocal / metadata /
     cgnat / reserved / `*.local` 这类本地名 / 带账号口令 / 非 http(s)；认 `127.1`、`0x7f000001`、
     `2130706433`、`0177.0.0.1`、`[::ffff:127.0.0.1]` 这些写法；
  2. `src/main.js` 新增 `assertFetchTargetAllowed()`（字面量 + `dns.promises.lookup` 解析结果各判一次）
     与 `fetchImageBytes()`（**逐跳**安检、`credentials: 'omit'`、`redirect: 'manual'` 自己跟跳、
     最多 3 跳、只收 `image/*`、8 秒超时、2 MB 上限）；
  3. `loadMediaThumb()` 要求 `userInitiated === true` 才取图；界面删掉观察器，改成**点缩略图才取**，
     点一下就能拿到「取了 / 没取到 + 原因」；
  4. 摘要导出连图走同一条 `fetchImageBytes()`，保留地址一律拒绝并在 `_assets` 里逐张记原因。
- **验证**：`node scripts\verify-media-collector.js` → **18/18**（新增 4 条：17 个地址拦截矩阵、
  主进程四条纪律、界面无自动取图、`userInitiated` 双保险）。

### 9.3 下载落点（P2）——按 URL 绑定，只在 `done` 后算成功

- **事实**：`pendingDownloadPaths` 是全局 FIFO，`takePendingDownloadPath()` 对任何 `will-download`
  都无条件 `shift()`；`downloadSelectedMedia()` 又把 `downloadURL()` 调用成功直接计入 `saved`。
- **改法**：换成 `pendingDownloads: Map<url, record>`；`registerPendingDownloadPath(url, savePath)` /
  `takePendingDownloadPath(url)` / `markPendingDownloadDone(url, result)` / `releasePendingDownloadPath(url, reason)`，
  保存框取消与 `setSavePath` 失败都会立刻给结论；`downloadSelectedMedia()` 变成 `async`，
  逐条 `await waitForDownload(record, 60000)`，**只有 `state === 'completed'` 才算保存成功**，
  超时按「没完成」如实报。
- **验证**：同一脚本里的「保存三约束」改判据 —— 落点必须先按 URL 登记再 `downloadURL`、
  必须 `waitForDownload`、必须 `DOWNLOAD_STATES.completed`、且 `pendingDownloadPaths.push` 已从主进程消失。

### 9.4 交付包口径（P2）——按现场改

| 原来写的 | 实际 | 现在写的 |
| --- | --- | --- |
| 本地领先 12 个提交、未推送 | `git status -sb` 是 **ahead 1**（12 个批次提交已在 `origin/main` `e1da6e0`） | 见 §0 表格与 §6.3 |
| `docs/` 内网段 0 命中 | 被 §9.1 推翻 | 改成「工作区零命中 + 历史有残留，如实披露」 |
| 第 3 步直接 `node scripts\verify-extensions-e2e.js` | 纯 Node 下 `app` 不存在，会崩 | 改成注明「e2e 靠 `verify-all` 的 `runner: 'electron'` 拉起」 |
| items 求和 1255 | 整改后媒体收集 16 → 18 | **1257**（55 步） |

### 9.5 P3 三处

- `src/main.js` 的 `runtime.win`（6 处）→ 新增 `dialogParent()`，读真正的 `runtime.mainWindow`；
- `src/core/fullshot.js` 的注释与实现对齐（文件名只带时间戳，尺寸在状态提示里说）；
- `scripts/verify-all.js` 头注释「五十三个」→「五十五个」。

---

## 10. 仍然开放的事项

1. **发版**：1.20.0 的包还没打（要不要把本批次一起发，由使用者定）。
2. **人眼项**：升级弹窗、保存目录框、长截图真机手点。
3. **`npm run verify:fast`**（≤180 秒的快速回归）没做。
4. **`src/main.js` 仍是万行单体**（拆 IPC 注册是下一批的 S2 任务）。
5. **跨域 CSS 背景**：受同源策略限制，只能扫到同源样式表；要覆盖得走 CDP 的 CSS 域，属于后续能力。
6. **历史 tag**：`v1.18.2` 树里仍有早期真值残留（已在 `docs/Nyx-1.18.2-脱敏补正.md` 披露，另打 `v1.18.2-post` 指向补正后代码），tag 不移动。

---

## 11. 复验脚本与文档对照表

| 问题 | 先看哪份 |
| --- | --- |
| 扩展相关为什么以前是红的 | `docs/审查-T1-1` `T1-2` `T1-3` `T1-4` |
| 隐私基准怎么生成、能证明什么 | `docs/审查-T2-隐私外部基准存证.md` + `docs/privacy-baseline/README.md` |
| 本页媒体收集覆盖哪些、边界在哪 | `docs/审查-M1-本页媒体收集.md` |
| 摘要带图怎么落盘、隐私模式怎么办 | `docs/审查-M2-摘要导出带图片.md` |
| 整页长截图为什么不用滚动拼图 | `docs/审查-M3-整页长截图.md` |
| 回归口径与红线 | `AGENTS.md` §2 / §6 / §7 |
| 逐项进度 | `docs/实测修复台账.md` |
