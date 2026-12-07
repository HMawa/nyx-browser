# Nyx 1.22.0 发版记录 · 按需打开

- 版本：**1.22.0**（`package.json` 已改，`dist/win-unpacked` = 1.22.0）
- 日期：2026-12-07
- 安装包：`dist/Nyx-Setup-1.22.0.exe`，**127,470,043 字节**
- sha256：`335c9ad81144ef8965999596cd39e294a68e41d3e68cb7c7f10840d5914ae36a`
- 上一版：1.21.4（`127,498,368` 字节 / `37a45b22…`）
- 主题：**平时不占着你，你一伸手它就在。**

---

## 1. 这一版做了什么（三个里程碑）

| 里程碑 | 内容 | 落点 |
| --- | --- | --- |
| M1 拦截列表（1.22 前半） | 自定义拦截列表能导入 / 停用 / 导出 / 删除；每页拦截明细只留主机与截断路径，明细在内存里可刷新可清空；拦截链路开销实测并去掉一次重复解析 | `src/core/blocker*.js`、`src/renderer/settings.*` |
| M2 自检可修（1.22 中段） | 自检每一项标「能不能修」、不可修的必须给原因；能修的点一次就修（只改设置，切模式必须先确认）；支持分组重跑；每次修复留痕（项/动作/目标/时间/结果）可导出；真机 e2e 会真的点按钮、答确认框 | `src/core/privacy-fix*.js`、`scripts/verify-privacy-fix*.js` |
| M3 按需打开（1.22 后半） | 托盘「打开剪贴板里的链接」；关闭到托盘可改成真退出；恐慌清场 / agent 急停快捷键可绑；地址栏空着时粘贴链接直接开；`nyx://open?url=` 白名单；隐私闲置 15 分钟自动退回普通模式 | `src/core/clipboard-link.js`、`shortcut-prefs.js`、`protocol-open.js`、`idle-close.js` |

M3 的完整说明、边界与实测证据在 **`docs/审查-按需打开-1.22M3.md`**；
M2 的在 **`docs/审查-自检重跑与修复历史-1.22M2.md`**。

---

## 2. 变更清单（按用户能看到的行为）

| 位置 | 改了什么 |
| --- | --- |
| 托盘 | 右键菜单多「打开剪贴板里的链接」；菜单里的快捷键文案读**实际注册上的**键，不读配置 |
| 关窗 | 新增「关闭窗口时退出 / 收进托盘」偏好；收进托盘时点关闭不退出，托盘菜单里的退出才是真退出 |
| 快捷键 | 设置 → 外观 → 快捷键：清场与 agent 急停各一个输入框，留空用默认；九条系统保留组合直接拒绝并说明；被别的程序占用时界面写「实际：xxx」 |
| 地址栏 | 空着时粘贴：链接立刻开新标签；不是链接就把原文放回输入框（不吞粘贴）。带选区或有内容时保持原生行为 |
| 系统协议 | `nyx://open?url=…` 只认 `open` 一个动作，目标只许 `http/https`；拒绝时原地说明原因并留诊断（不落原文） |
| 隐私模式 | 闲置 15 分钟自动退回普通模式，可改 5 / 15 / 30 / 60 分钟或关掉；**下载中、有声标签时不关**；关闭前后都有前台提示与诊断 |
| 自检 | 每一项都能修 / 不可修（带原因）；一键修只改设置，切模式必须确认；分组重跑；修复历史五字段、最多 50 条、可导出 Markdown |
| 拦截列表 | 导入 / 停用 / 导出 / 删除；每页明细只留主机与截断路径；判定链路去掉一次重复 URL 解析 |

---

## 3. 验收（本轮实测）

### 3.1 全量回归

```
[回归] 共 85 个脚本：85 通过 / 0 失败 / 0 跳过，耗时 918s
```

85 个脚本合计 **2017 项**断言（项数为各脚本自报「N 项」累加）。上一版 1.21.4 是 75 个脚本 / 1706 项 / 832 秒。

### 3.2 各里程碑的专项数字

| 脚本 | 项数 | 说明 |
| --- | --- | --- |
| `verify-blocklist.js` | 96 | 拦截列表解析与匹配（本版新增判定快路径 +2 项） |
| `verify-blocklist-e2e.js` | 26 | 档位 / 放行 / 持久化真机 |
| `verify-privacy-fix.js` | 27 | 自检可修性、一键修只改设置、切模式要确认 |
| `verify-privacy-fix-e2e.js` | 25 | 真起 Electron 点按钮、答确认框、取消路径、分组重跑、导出历史 |
| `verify-clipboard-link.js` | 32 | 链接判定 + 三个入口共用同一套判定 |
| `verify-shortcuts.js` | 26 | 格式校验、九条系统保留、候选表、托盘文案读实际键 |
| `verify-protocol-open.js` | 18 | 只认 open、目标只许 http/https、拒绝码、开发态短路 |
| `verify-idle-close.js` | 19 | 七种情形 + 20 秒采样 + 诊断时序 |
| `verify-open-on-demand-e2e.js` | 19 | 真机：改键真的重注册、剪贴板是链接才开标签、接口不外露 |

### 3.3 包体

- 完整性清单：`npm run verify` 里的 `verify-integrity` 步骤 **9/9** 与清单一致（版本 1.22.0）。
- 打包冒烟：**13/13**（解包版能启动、关键界面与 API 都在）。
- 发版门禁：`make-release --release --prune --clean-updates` 通过，`latest.json` 的 notes 复核为正常中文（14 行）。
- 差分：`--prune` 为 dry-run（未加 `--yes`），列出可回收 16 个旧文件 / 121.8 MB，真实更新源未删。

---

## 4. 坑与决策

1. **首选快捷键被占用不是失败**：真机上 `Ctrl+Shift+X` 已被占用，注册自动退到 `Ctrl+Alt+Shift+Q`。
   所以状态里同时给 `pref` 与 `effective`，界面显示 `effective`；断言也只要求"实际生效非空"，
   不写死字面值（否则换台机器就红）。
2. **`esc` 归一化后保留组合漏判**：`normalizeKey` 把 `esc` → `Escape`，规则却写 `\+esc$`，
   于是 `Ctrl+Shift+Esc` 能通过校验、注册必然失败。规则改 `\+escape$`。
3. **单键 F11 被"至少要两个键"误杀**：单段输入先看是不是 F1–F24，再判修饰键。
4. **`Number('') === 0`**：闲置关闭的档位里 0 = 关闭，而空串也被 `Number` 成 0，
   于是"没设过"变成"关掉了"。`idleCloseMsFromPref` 先挡 `undefined/null/''` 再转数字。
5. **全量回归抓了三处陈旧断言**：T3.2 把 `shortcutCandidates(AGENT_STOP_SHORTCUT)` 改成多参数形式后，
   `verify-agent-stop.js` / `verify-agent-audit.js` 的正则没跟上；`NYX_IDLE_CLOSE_MS` 让旋钮总数 21 → 22，
   `verify-env-knobs.js` 写死的 21 变红。三处都是"断言没跟上实现"，不是功能坏。
6. **界面回归在压测下偶发 60 秒超时**：设置页被挡到后台时 Chromium 降频，语言切换那组 `sleep` 被拉长。
   加 `evalRetry`（只对这一组，超时重试一次，**断言一条没改**），单跑 150 项稳定通过、全量也过。
7. **`AGENTS.md` 已不在仓库里**（本轮确认 `D:\Nyx-src\AGENTS.md` 不存在）。本文件与
   `docs/CHANGELOG.md` 是当前唯一的进度与口径来源；若之后重建 AGENTS.md，基线数字用本文件第 3 节。

---

## 5. 发版命令（按仓库门禁顺序）

```
node temp/bump-version.js                    # 1.21.4 -> 1.22.0
& 'C:\Program Files\nodejs\npm.cmd' run dist # electron-builder --win nsis
npm run verify                               # 85 个脚本全绿才算数
node temp/do-release-1220.js                 # spawnSync 传中文 notes，避免代码页乱码
git add -A && git commit && git tag v1.22.0  # 推送由用户自己来
```

`temp/` 下的两个脚本用完即删；`--notes` 中文绝不能直接写在 PowerShell 命令行里。
