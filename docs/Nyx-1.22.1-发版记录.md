# Nyx 1.22.1 发版记录 · 关窗即退、滚动算活动、协议清理

- 版本：**1.22.1**（`package.json` 已改，`dist/win-unpacked` = 1.22.1）
- 日期：2026-12-07
- 定位：**学术交流版**（个人项目，非正式发行；自签名，SmartScreen 仍会提示）
- 安装包：`dist/Nyx-Setup-1.22.1.exe`，**127,513,592 字节**
- SHA256：`41e0ab5d9c45762e0cebec252fb687bfd313020c24ce3a0cffe662d254b1b8fb`
- 签名：`Get-AuthenticodeSignature` = **Valid**；`CN=Nyx Self-Signed, O=Nyx contributors, OU=local build`；证书指纹 `256F208A5D31782DAF9DA041CF1D7A2A382931D0`（自签名，不在公共信任链）
- 完整性：`npm run verify:integrity` = **9/9**（清单版本 1.22.1）

---

## 1. 这一版修了三件真问题

三件问题都来自 1.22.0 发出去之后的实测记录，不是推测。

| 编号 | 现象（用户视角） | 改动 | 证据 |
| --- | --- | --- | --- |
| P-01 | 隐私模式下点窗口 × 以后，进程还在托盘里，再打开仍是隐私模式——隐私会话没有随"关窗"结束 | `win.on('close')` 增加隐私分支：隐私模式直接 `app.quit()` 并留 `PRIVACY_CLOSE_QUIT` 诊断；普通模式仍按 `closeToTray` 常驻。设置页两处文案同步说明边界 | 验收脚本：隐私模式关窗后 `child.exitCode === 0`；同一隔离目录重启后 `mode === 'normal'`、`Partitions/nyx-private` 不存在 |
| P-02 | 隐私模式读长文，只用滚轮/触控滑动，会被闲置关闭误杀（只认键盘与外壳心跳） | `src/preload-tab.js` 把 `wheel` / `pointerdown` / `touchstart` 节流上报（1 秒最多一次），主进程只接受真正的网页标签；`PAGE_CONTEXT_CHANNELS`、`PAGE_CHANNELS` 与两套 IPC 测试同步 | 验收脚本：真实 CDP `Input.dispatchMouseEvent` 滚轮每 2 秒一次连滚 20 秒，仍 `mode=private`，`PRIVACY_IDLE_CLOSED` 计数不变（页内计数器同时证明滚轮确实进了页面） |
| P-03 | 卸载不清 `HKCU\Software\Classes\nyx`；运行解包版会把注册值改到 `dist\win-unpacked\Nyx.exe` | `build/installer.nsh` 的 `customUnInstall` 删除该键；`registerProtocolClient()` 检测路径含 `win-unpacked` 时跳过注册 | 静态断言：`verify-installer-gate` 15/15（含两条新增）；安装/卸载手工冒烟见第 5 节 |

发版口径同时统一：发版记录、审计文档、独立全量三处不再写三个不同的项数/耗时。

---

## 2. 验证

### 2.1 本次改动相关的单跑

| 脚本 | 结果 |
| --- | --- |
| `verify-ipc-capability.js` | **21/21**（页面通道 7 条，含 `nyx:tab:activity`） |
| `verify-ipc-guard.js` | **10/10** |
| `verify-i18n.js` | **47/47**（`settings.html` 兜底文本与 `zh-CN.json` 逐字一致） |
| `verify-installer-gate.js` | **15/15**（16 项中含 1 项按策略跳过） |
| `verify-privacy-fix-e2e.js` | **25/25**（单跑；混在全量里曾因实例竞争红一次，见第 4 节） |
| `verify-accept-e2e.js` | **34/34**（含真实滚轮、隐私关窗、协议冷启动/二次实例、合成清场键） |

### 2.2 全量回归

`node scripts/verify-all.js`：

```text
[回归] 共 86 个脚本：86 通过 / 0 失败 / 0 跳过，耗时 1246s
86 个脚本合计 **2053 项**断言（项数为各脚本自报「N 项」累加）。
```

耗时随机器负载波动，不作为版本特征。上一版 1.22.0 的口径是 86 脚本 / 2041 项 / 1297 秒。

### 2.3 打包与完整性

```text
npm run dist:signed        → dist-sign\Nyx-Setup-1.22.1.exe
复制到 dist\               → dist\Nyx-Setup-1.22.1.exe（127,513,592 字节）
npm run verify:integrity   → 9/9，清单版本 1.22.1
Get-AuthenticodeSignature  → Valid（自签证书）
```

---

## 3. 怎么复现这次验证

```powershell
# 依赖与内核（首次）
npm install
npm run setup-vendor

# 与本次改动直接相关的四个
node scripts\verify-ipc-capability.js
node scripts\verify-ipc-guard.js
node scripts\verify-installer-gate.js
node scripts\verify-accept-e2e.js      # 需要单实例锁空闲，约 2 分钟

# 全量（约 20 分钟）
& 'C:\Program Files\nodejs\npm.cmd' run verify

# 自签构建 + 完整性
& 'C:\Program Files\nodejs\npm.cmd' run dist:signed
node scripts\verify-integrity.js dist\win-unpacked
```

`verify-accept-e2e.js` 与 `verify-privacy-fix-e2e.js` 都会自起 Electron，必须**单独跑**、且本机不能有另一个 Nyx 在跑（单实例锁）。测试数据写在 `%TEMP%\nyx-accept-e2e-*` / `nyx-privacy-fix-e2e-*`，不碰 `%APPDATA%\Nyx`。

---

## 4. 两次失败与处理方式（不是"改断言凑绿"）

1. **滚轮断言一开始红**：报 `mode=normal｜滚轮 10 次、页面收到 10 次｜闲置关闭记录 1→2`。查下来是**脚本自己制造了空档**——它先发 12 秒外壳心跳，再去起本地页面、找 target、`Page.navigate`、等 1.2 秒，等滚轮发出时已经过去 8 秒以上，阈值只有 5 秒，早就被关掉了。改成：本地页面在切模式**之前**起好，进隐私模式后立刻 `createTab` + `activateTab` 再滚，滚完再做 12 秒心跳断言。产品代码没为这个断言让步。
2. **同一断言第二次红成 `CDP 调用超时`**：后台标签的渲染器不出帧，CDP 输入会一直等。修法是先 `activateTab` 再连 target（不是加超时掩盖）。
3. **`verify-privacy-fix-e2e` 在全量里红过一次**（`能从外壳打开设置页｜no-api`），单跑 **25/25** 通过。原因是两个真机脚本相邻执行时实例/端口竞争，属于测试编排问题，已在本文与发布说明里写明"必须单跑"。

---

## 5. 安装 / 卸载冒烟（手工）

装到**临时目录**（不动用户已安装的 1.2.9，也不动 `%APPDATA%\Nyx` 里的数据）：

```powershell
$dir = "$env:LOCALAPPDATA\Temp\nyx-inst-1221"
Start-Process 'D:\Nyx-src\dist\Nyx-Setup-1.22.1.exe' -ArgumentList '/S',"/D=$dir" -Wait
(Get-Item "$dir\Nyx.exe").VersionInfo.FileVersion        # → 1.22.1
```

实测顺序与结果：

| 步骤 | 观察 |
| --- | --- |
| 安装（`/S /D=临时目录`） | 退出码 0；`Nyx.exe` FileVersion **1.22.1** |
| 安装后先看注册表 | 仍是旧值 `"D:\Nyx-src\dist\win-unpacked\Nyx.exe" "%1"`（安装包不改别人的注册） |
| 运行一次已安装版（`NYX_USER_DATA` 指向隔离目录） | 注册值变成 `"%LOCALAPPDATA%\Temp\nyx-inst-1221\Nyx.exe" "%1"` —— 已安装版会把自己注册上 |
| 结束进程 → 静默卸载（`Uninstall Nyx.exe /S`） | 退出码 0；`reg query HKCU\Software\Classes\nyx` 返回"找不到"；安装目录已删除；`%APPDATA%\Nyx` 仍在（卸载不删用户数据） |

解包版行为单独确认过：短路逻辑已进包（`dist\win-unpacked\resources\app.asar` 内可检索到 `解包版跳过 nyx:// 协议注册` 文案，源码在 `src/main.js:13317`），所以再跑解包版不会把注册值改回解包路径。

---

## 6. 已知问题（1.22.1 仍存在）

| 编号 | 问题 | 说明 |
| --- | --- | --- |
| U-01 | 地址栏粘贴监听先 `preventDefault()` 再异步判断；图片、空内容或异常时粘贴会被吞掉 | 1.22.0 复核发现，本版未改 |
| R-03 | 自签名证书不在公共信任链，别人无法仅凭签名确认"这确实是作者发布的" | 只能靠 SHA256 + 指纹 + 来源核对；SmartScreen 仍提示 |
| E-01 | 两个真机 e2e 必须单跑，不能与其它 Nyx 实例并行 | 单实例锁；已写进发布说明 |

---

## 7. 回滚

```powershell
# 退回 1.22.0 安装包（更新源里仍保留）
%APPDATA%\Nyx\updates\Nyx-Setup-1.22.0.exe
```

覆盖安装会保留 `%APPDATA%\Nyx` 里的个人数据。协议注册在 1.22.1 卸载时会清理，回滚后如需保留注册请重装 1.22.1 或手动写回 `HKCU\Software\Classes\nyx`。
