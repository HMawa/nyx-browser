# Nyx 1.21.1 发版记录

日期：2026-11-28　上一版：1.21.0（`8dccc9e1…`）　本版：1.21.1

---

## 1. 这一版想解决什么

1.21.0 大审计给出 3 条 P1、6 条 P2、5 条 P3。这一版**不新增功能**，只做审计收口：

- P1-1 沙箱收窄的第二步（应用页），第一步（首装引导）在 1.21.0 之后已单独提交；
- P1-2 / P1-3 关掉（IPC 能力分级、调试旋钮打包门控）——两项都已在 1.21.1 之前提交，随本版一起出厂；
- P2-1 单签名密钥按「接受 + 文档化」处置；P2-4 安装包堆积已归档处理；
- 顺手修掉三个**用户真能碰到**的问题（见下节）。

逐条状态见 `docs/Nyx-1.21.1-审计收口.md`。

## 2. 变更

| 位置 | 改了什么 |
| --- | --- |
| 应用页沙箱（P1-1 第二步） | `src/preload.js` 原先 `require` 了 `core/motion`、`core/font-scale`、`core/net-terms` 三个项目内模块，这才是它开不了沙箱的真实原因。三个纯函数模块挪进主进程，preload 改走 `nyx:core:call` 同步桥（七函数白名单 + 中文拒绝原因）；`src/core/tabs.js` 的 `appPreferences.sandbox` → `true` |
| IPC 能力分级（P1-2） | 新增 `src/core/ipc-capability.js`：13 类出处、网页标签只放页面上下文那 6 条、外壳与设置页全放行但排除页面通道、五个浮层各只放自己 preload 里出现过的通道、认不出出处一律拒 |
| 调试旋钮门控（P1-3） | 新增 `src/core/env-knobs.js`：20 个 `NYX_*` 打包后一个都不认，要开必须 `NYX_VERIFY=1`；未登记名字不漏值、敏感值脱敏；诊断页新增「调试旋钮」卡 |
| 单签名密钥（P2-1） | `scripts/build-signed.js` 没读到口令时打印三行中文（含「复制走 pfx 即可伪造同一签名」与恢复命令），`verify-signing` 把它当判据 |
| 扩展 IPC 克隆修复 | `nyx:ext:list` 发出去前先自检可克隆，失败点名具体字段并落 `EXT_LIST_UNCLONEABLE`；`nyx:ext:online-install` 只回白名单字段。之前界面只看到 `An object could not be cloned` |
| 安装包归档 | `dist` 里 27 个旧包归档为 `dist\archive\Nyx-old-installers-1.17.0-1.19.2.tar.gz`（3,419,486,247 字节），顶层只留 1.20.0 / 1.20.1 / 1.21.0 |

## 3. 验收

- 全量回归：**72 个脚本 / 72 通过 / 0 失败 / 0 跳过 / 1641 项 / 653 秒**
- 关键单跑：`verify-security-switches` 19/19、`verify-ipc-capability` 21/21、`verify-ui-polish` 150/150（真起 Electron 开设置页，验证沙箱 + 同步桥下英文词表照常）、`verify-onboard-e2e` 8/8、`verify-signing --no-artifact` 35/35
- 完整性 **9 / 9** ｜ 打包冒烟 **12 / 12**
- 安装器 e2e（升级基线 1.20.1）通过 ｜ 安装保留验证 **11 / 11**
- 产物：`dist\Nyx-Setup-1.21.1.exe` **127,495,552 字节**
  sha256 `42c7dd9d04f00e33a0bfbfcee5457938a3e6f2e06c88bc337511aa4ec9d86514`
  签名 `CN=Nyx Self-Signed`，`Status=Valid`，指纹 `256F208A5D31782DAF9DA041CF1D7A2A382931D0`
- 留档：1.21.1 / 1.21.0 / 1.20.1（`--prune` 自动轮换）

## 4. 踩的坑

1. **提交信息被自己写坏**：`Set-Content -Encoding ASCII` 写中文 message → 全变 `?`（`0fb5d0d`）。红线 8 不许改写历史，只能留着；以后 message 一律用 `write` 工具写 UTF-8。
2. **克隆崩溃换了个位置才暴露**：先修 `ext:online-install`，再打包，冒烟改成报 `ext:list`。根因在运行期的 live 对象，落盘索引里的条目全部可克隆——探针验证过。最终加了自检兜底，但**没有定位到最初那个字段**，如实写进审计收口文档。
3. **`dist\win-unpacked` 被 8 个残留进程锁住**：`build-signed` 报 `Access is denied: d3dcompiler_47.dll`。按**完整路径**匹配后用 `CloseMainWindow()` + `Stop-Process -Id` 清掉（不按进程名杀，红线 4）。
4. **三处既有断言锚在旧字面量上**（`verify-motion`、`verify-font-scale`、`verify-net-terms`）：preload 改走同步桥后 `motionCore.xxx` 字样消失。全部改成判「preload 经 `coreCall('<名>'` + 主进程用对应模块」——**更严不是放宽**。

## 5. 诚实边界

- **外壳（`index.html`）与「注入演示」窗口仍关沙箱**（P1-1 只走到第二步）。这是仍然开着的 P1，排 1.23。
- 沙箱收窄没有对**已安装的出厂包**做真机点按验证：验证是「真起 Electron 的界面回归 + 打包冒烟」，不是人手点一遍。
- 单签名密钥的取舍是「接受 + 告警」，没有上硬件令牌（成本与改造面另议）。
- IPC 能力分级只管「出处能不能调」，不判参数合法性；角色表写死，新增页面必须同时补 `ROLE_BY_FILE` 与 `ROLE_ALLOW`，否则会落到 `unknown` 被全拒（这是有意的失败方向）。
- 调试旋钮门控只管 `NYX_*`；`NYX_VERIFY=1` 是全开，没有细粒度白名单。
- 扩展清单的克隆自检是**防线不是根因**（见上）。

## 6. 升级与回退

- 升级：应用内「检查更新」，或直接运行 `dist\Nyx-Setup-1.21.1.exe`（覆盖安装，订阅 / 偏好 / 密码库都不丢）。
- 回退：留档里有 `Nyx-Setup-1.21.0.exe` 与 1.20.1，直接覆盖安装即可；更旧的版本在 `dist\archive` 的 tar.gz 里。
- 回退后注意：1.21.1 写的偏好键向前兼容，不会被旧版读坏；扩展索引格式未变。
