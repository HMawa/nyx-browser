# Nyx 1.21.0 发版记录

- 版本：1.21.0（上一版 1.20.1）
- 产物：`dist/Nyx-Setup-1.21.0.exe`，127,494,392 字节，sha256 `8dccc9e1e3e6742a241d8e46fdf3ca877f3278b79d1896475cef757720855a45`
- 签名：自签名有效（`CN=Nyx Self-Signed, O=Nyx contributors, OU=local build`，指纹 `256F208A5D31782DAF9DA041CF1D7A2A382931D0`）
- 运行时：Electron 45.3.2 / Chromium 156.0.8078.100 / Node 24.22.2

---

## 1. 这一版想解决什么

1.20.1 的媒体下载只能下「未加密、整段直链」的 HLS/DASH。真实站点常见三种情况它都应付不了：
分片加密（AES-128）、同一份文件多段靠字节区间切（BYTERANGE / fMP4 单文件索引）、主清单有多档码率。
再加上网页里副字幕轨（`EXT-X-MEDIA:TYPE=SUBTITLES`）完全没被认出来。

这一版把这四件事补上，同时把设置页英文覆盖收尾。

---

## 2. 三件事

### 2.1 P1：解密 / 码率选择 / 按区间取（`003e7b6`）

| 能力 | 落点 | 说法 |
| --- | --- | --- |
| AES-128 解密 | `src/core/media-crypto.js` | 密钥只在内存里用一次，不写盘、不进日志；没写 IV 的分片按 RFC 8216 的序号规则算 |
| 码率选择 | `src/main.js` 的 `variantList` + 工具箱下拉 | 选哪档就解析哪档的子清单，界面与真正下载的是同一档 |
| 按区间取 | `media-fetch.js` 的 `normalizeByteRange` / `resolveByteRange` | 清单顺序里把隐式起点算死（留给并发乱序现算会错） |
| 失败说法 | `describeFetchFailure` / `describeKeyFailure` | 403 说防盗链、404 说清单过期、解密失败说「密钥或 IV 对不上，清单可能旧了」 |

### 2.2 P2：单文件索引 + 副字幕 + 防盗链（`0410f02`）

| 能力 | 落点 | 说法 |
| --- | --- | --- |
| fMP4 单文件索引 | `src/core/sidx.js` | 先取文件里的 sidx，再按字节区间分段取；`baseOffset` 只加一次 |
| 初始化段 | `src/core/dash.js` 的 `parseRange` + `plan.init.range` | 排在所有媒体段之前；没有 range 就明说「拼出来可能放不出来」 |
| 副字幕 | `hls.listSubtitles` + `nyx:media:subtitle` | 拼成一个 `.vtt`；每段自带的 `WEBVTT` 头去掉，只留一个 |
| 防盗链 | `fetchSegment` 带页面 Referer | 只认 Referer 的站点照常能下；403 给中文原因 |

### 2.3 英文覆盖收尾（`2a27f03`）

`src/renderer/settings.js` 剩下的 479 处含中文字面量全部走 `tr()`（960 条调用、全部带中文兜底、0 处嵌套）；
`src/locales/zh-CN.json` 与 `en-US.json` 各 **1103** 条（+372），键集合一致、英文 0 个 CJK。

跳过 69 处并写明理由：载入期求值的数据表 56、`console.*` 8、net-terms 换词兜底 2、以及 3 处被既有断言锁死原文的模板源码。

---

## 3. 验证

| 项目 | 数字 |
| --- | --- |
| `verify-media-crypto.js` | 21（含用 `node:crypto` 加密人造明文再解回来的逐字节比对） |
| `verify-sidx.js` | 18（手工拼 v0/v1 盒、`first_offset`、`baseOffset`、分层索引拒绝） |
| `verify-dash.js` | 33 |
| `verify-media-hls.js` | 16（含副字幕解析与接线守卫） |
| `verify-media-fetch.js` | 34（Range 头、三种 BYTERANGE 写法、隐式起点、密钥失败说法） |
| `verify-media-e2e.js` | 23（八类：HLS 六段 / DASH / AES / BYTERANGE / 码率 / 单文件索引 / 字幕 / 防盗链） |
| 全量 `npm run verify` | **70 个脚本 / 1602 项 / 70 通过 / 0 失败 / 0 跳过 / 613 秒** |
| 打包冒烟 | 12/12（`tbPanes=9`） |
| 完整性 | 9/9（清单 1.21.0，生成于 2026-11-27T14:32:00.968Z） |
| 真实站点（手工，不进回归） | Apple bipbop：181 段 / 338,711,892 字节 / 落盘成功 |

---

## 4. 踩的坑（都留了原因）

1. **`baseOffset` 一加一减正好抵消**：第一版 `box.start - baseOffset + box.size` 再 `baseOffset + offset`，`baseOffset: 2048` 实测仍回 42。改为先算相对偏移、最后统一加一次。
2. **`parseMaster` 之前要先判 `isMedia`**：主清单里两行码率地址会被当成分片，多码率清单被误判成「直播 + 2 段」。
3. **`fs` 是回调版**：`mediaTasksRun` 传 `fsApi: fs` 会让下载第一步就报 `The "cb" argument must be of type function`。要从 `node:fs/promises` 取。
4. **`fetchSegment` 契约**：回裸 `Buffer` 会被当失败（`res.ok` 恒 undefined）；必须 `{ ok, bytes }`，且失败不要 `throw`（会被调度层当可重试）。
5. **进度字段**：`progress.percent` 不存在，要 `mediaTasksApi.percentOf(progress)` 现算。
6. **源站不理 Range**（回 200 整文件）：要在本地按 `range.offset + range.length` 切，否则每段都写整份。
7. **`variant.resolution` 是对象**：直接拼进标签会显示 `[object Object]`。
8. **每段 vtt 都带 `WEBVTT` 头**：不去掉，播放器只认第一段。
9. **验收源的相对路径**：`low/index.m3u8` 在 `/subs/` 下会解析成 `/subs/low/...`，取子清单 404 → 第 20 项 detail 只有 `{}`。
10. **e2e 起来不退进程**：`webServer` 的 keep-alive 连接 + 子进程句柄让事件循环不空，单跑 64 秒、全量永远超时。修法：`closeAllConnections()`、关日志 fd、末尾 `process.exit`，并加阶段打印与 200 秒看门狗。
11. **中文在 pwsh 命令行里必炸**：本轮再次确认 `Set-Content -replace` 会给文件加 BOM 并把数组压成一行（已 `git checkout --` 回滚，全部改用 `edit`/`write`）。

---

## 5. 诚实边界

- **不做 DRM 破解**：SAMPLE-AES / Widevine / PlayReady 一律拒绝，并且在界面上说明原因。
- **只支持 AES-128-CBC**：SAMPLE-AES、CENC 不碰；密钥只在内存，不做多密钥轮换的持久化。
- **DASH 只解析第一个 Period**；分层索引（`reference_type=1`）直接拒绝；`SegmentList` 只识别不产分片。
- **字幕只认 HLS 的 `EXT-X-MEDIA`**，不做时间轴重排（`X-TIMESTAMP-MAP` 丢弃），DASH 字幕未做。
- **加密下载只在自建源验过**：公网公开样例多是 DRM，跑不通不代表功能坏了，但也不能说「实测过公网加密流」。
- **防盗链只验 Referer 一种**：靠 Cookie 之外的手段（签名 URL、时间戳）没做特殊处理，取不到就说中文原因。
- **码率选择只对主清单生效**：单个媒体清单没有档位概念。

---

## 6. 升级与回退

- 升级：应用内「检查更新」→ 1.21.0；或直接运行 `Nyx-Setup-1.21.0.exe`（覆盖安装，订阅/偏好/密码库不动）。
- 回退：留档保留 1.21.0 / 1.20.1 / 1.20.0，装上上一版即可；回退后 1.21 的新功能（解密、码率选择、索引分段、字幕）不可用，但下载历史文件仍在 `<userData>/media-history.json`。
