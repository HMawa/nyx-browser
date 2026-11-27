# Nyx 1.20.1 发版记录

> 主题一句话：**媒体下载第一批——HLS 与 DASH 的清单能解析、能下载、能取消、能回查；顺带把「更多」菜单顶飞页面的老毛病和英文覆盖补齐。**
> 发布日期：2026-11-27 ｜ 本地提交 + tag `v1.20.1`（**未推送**，按用户口径「开发归我、push 由他做」）。

---

## 1. 这一版想解决什么

1.20.0 交付了 i18n 第一版。用户实测后提了两条（「英文覆盖不全」「点更多后整个界面被顶下去」），
再加上原定排期的 1.21 视音频抓取第一步，构成这一版：

1. **「更多」菜单不再顶页面**：改成独立无边框浮层窗口，外壳高度一动不动。
2. **英文覆盖补齐**：下载中心、地址栏建议、书签三件套、起始页与空白页、首装引导、设置页隐私分区、
   整个工具箱面板（227 条对照表）。切语言不再把跑完的隐私自检结果打回空白。
3. **脚本执行三档**（允许 / 更安全 / 关闭）+ 按站点例外，Tor 式的中间档。
4. **媒体下载第一批（1.21.0 P0 的八步）**：HLS 与 DASH 清单解析、调度、落盘合并、取数与 IPC、
   工具箱「媒体」页签、真机 e2e、下载历史、DASH 初始化段。

## 2. 媒体下载是怎么分步落地的

| 步 | 提交 | 落点 | 一句话 |
| --- | --- | --- | --- |
| 一 | `76eb052` | `src/core/hls.js` | 主清单 / 媒体清单解析、DRM 与直播拒绝、IV 按序号、≤5000 段 |
| 二 | `6fe0cf4` | `src/core/media-tasks.js` | 并发 4、失败按 400/1200/3000 重试、403/404/410 一次不重试、取消只停派发 |
| 三 | `e720d5b` | `src/core/media-download.js` | 每段写 `.parts/0000N.bin` → 按序号 `Buffer.concat` → `.part` → `rename`；失败与取消同一条清理 |
| 四 | `9d1fd06` | `src/core/media-fetch.js` + `src/main.js` | 请求带页面 Referer 与 Cookie（不手拼 Cookie 头）、复用 `net-safety` 安检、八种中文失败说法、隐私模式取数之前就拒 |
| 五 | `6cdb659` | `src/renderer/toolbox-ui.js` | 工具箱「媒体」页签：列表、另存、解析、开始、取消、定位 |
| 六 | `00eb4f8` | `scripts/verify-media-e2e.js` | 真机 e2e：六段拼出来的文件与源逐字节一致 |
| 七 | `37c0fcc` | `src/core/media-history.js` | 最近 50 条下载记录，能定位、能清空，隐私模式一条都不写 |
| 八 | `1083442` | `src/core/dash.js` | `.mpd` 解析与下载，**初始化段排在第 0 位**（缺 moov 拼出来放不出来） |

## 3. 提交范围

`v1.20.0..v1.20.1` 共 21 个提交，三条线：

| 线 | 代表提交 | 内容 |
| --- | --- | --- |
| 界面与英文 | `eb22b70`、`6b23b8a`、`b9823e1`、`ba74781`、`f59bb3b`、`a7bf55e`、`4e6e9a6`、`8837e63`、`86919b2` | 更多菜单浮层；起始页 / 空白页 / 下载中心 / 地址建议 / 书签三件套 / 首装引导 / 工具箱 / 隐私分区；P2 切语言打回结果与 P3 徽标 `aria-label` |
| 隐私 | `5c94524` | 脚本执行三档 + 站点例外（关 JS ≠ 反指纹的免责写进界面） |
| 媒体下载 | `76eb052` … `1083442` | 上面那张表的八步 |

## 4. 验收

| 项目 | 结果 |
| --- | --- |
| 全量回归 | **68 个脚本 / 68 通过 / 0 失败 / 0 跳过 / 1543 项 / 577 秒**（`temp\v-dash-all.log`） |
| 媒体清单解析 | `verify-media-hls.js` 14 / 14、`verify-dash.js` 32 / 32 |
| 下载调度与落盘 | `verify-media-tasks.js` 17 / 17、`verify-media-download.js` 16 / 16 |
| 取数与接线 | `verify-media-fetch.js` 28 / 28（含四条接线契约守卫） |
| 真机 e2e | `verify-media-e2e.js` **12 / 12**：HLS 六段 7455 字节 sha256 一致；DASH 1687 字节 = 初始化段 + 三段 |
| 下载历史 | `verify-media-history.js` 18 / 18 |
| 工具箱中英对照 | `verify-toolbox-l10n.js` 13 / 13；界面体验 150 / 150 |
| 完整性校验 | `verify:integrity` **9 / 9**（清单 1.20.1，生成于 2026-11-27T12:23:21.297Z） |
| 打包冒烟 | `verify-packaged-smoke.js` **12 / 12**（工具箱页签 9 个） |
| 安装器 e2e | 通过（升级基线 1.20.0；覆盖装完实测 1.20.1） |
| 安装保留验证（AUD-03） | **11 / 11**（保留包 sha256 与 `latest.json` 一致、旧包已清） |
| 差分命中率 | 1.20.0 → 1.20.1：**244 块 / 命中 0 / 0.00%**（固实压缩决定，闸门 `DIFF_MIN_HIT_RATE = 0.2` 仍保留） |
| 产物 | `dist\Nyx-Setup-1.20.1.exe` **127,487,536 字节**，sha256 `4e164e184ac9fa5f8dd1f11754452430493d4f14baadf3b8f92cdacadad9372a`，签名 `CN=Nyx Self-Signed`（Status=Valid） |
| 更新源 | `latest.json` version 1.20.1 / size 与 sha 一致 / `signature: true` / `keyId dc2cec223e6ea7c7` / notes 中文本地写入 |
| 留档 | 1.20.1 / 1.20.0 / 1.19.2（删 1.19.1，释放 121.5 MB） |
| 本机安装 | `%LOCALAPPDATA%\Programs\Nyx\Nyx.exe` FileVersion **1.20.1**（安装器 e2e 收尾留下的就是这一版） |

## 5. 这一版踩的坑

1. **`fs` 不能直接喂给下载器**：`downloadToFile` 里全是 `await fs.mkdir/writeFile/...`，传回调版 `fs` 会在真机第一步报
   `The "cb" argument must be of type function`——纯逻辑断言用的是内存文件系统，看不见这类接线错，是 e2e 抓出来的。
2. **清单解析顺序**：`hls.parseMedia` 的 `isMedia` 判据是 `segments.length > 0`，`.mpd` 的 XML 行也会被算成分片，
   于是"多码率 mpd"被报成「这是直播流」。必须**先判 dash，再落到 HLS**。
3. **`fetchSegment` 的返回形状**：返回裸 `Buffer` 时 `res.ok` 恒 `undefined`，六段全「取不到这一段」；契约是 `{ ok, bytes }`，
   且失败**不要 throw**（throw 会被调度层当可重试）。
4. **进度百分比**：`progress` 里没有 `percent` 字段，界面读 `progress.percent || 0` 永远是 0；要用 `percentOf(progress)` 现算。
5. **e2e 跑完不退进程**：Electron 的 keep-alive 连接会让事件循环不空，单跑 5 秒却在全量里挂到超时；
   修法是 `closeAllConnections()` + `process.exit()` + 阶段标记与看门狗。
6. **`npm run dist` 报 `Access is denied: d3dcompiler_47.dll`**：`dist\win-unpacked` 里躺着上轮冒烟留下的 8 个进程；
   按**完整路径**匹配本仓库 exe 后关闭才打得出来（红线 4：不许按进程名杀）。
7. **`Set-Content -Encoding UTF8` 加 BOM 且合并成一行**：改 `verify-all.js` 时撞了一次，`git checkout --` 回滚后只用 `edit`。

## 6. 诚实边界

- **DRM 一律不碰**：SAMPLE-AES / CENC / Widevine / PlayReady 全部拒绝并给中文原因；不做解密。
- **不转码、不内置 ffmpeg**：只把分片按字节拼起来。TS 拼出来是 `.ts`，fMP4 拼出来是 `.mp4`，能否播放取决于源。
- **只支持静态清单**：直播（缺 `#EXT-X-ENDLIST`）直接拒；DASH 只解析第一个 Period，`SegmentBase`/`SegmentList` 只做到能识别。
- **AES-128 只解析不解密**：界面如实写「下回来是密文」。
- **一次只跑一个任务**：任务账本并行跑多片会抢带宽，P0 不放开。
- **隐私模式不下载**：取数之前就拒，理由写清楚；下载历史在隐私模式下也一条不写。
- **没有在真实站点的清单上验过**：所有用例都是本机自建源；线上防盗链、`ContentProtection` 变体只能靠保守兜底。
- **英文覆盖仍不全**：主进程对话框、日志、内核输出、部分 `aria-label` 仍是中文。

## 7. 升级与回退

- 升级：应用内「检查更新」→ 1.20.1；或直接跑 `dist\Nyx-Setup-1.20.1.exe`（覆盖安装到当前目录，订阅、偏好、密码库都不丢）。
- 回退：`node scripts/make-release.js --restore --version 1.20.0`（从留档回写更新源），或用 `updates-archive\1.20.0` 里的包重装。
- 下载落点：媒体页签点「开始下载」会先弹保存框，用户自己选目录；文件名为清单地址末段推出来的名字。
