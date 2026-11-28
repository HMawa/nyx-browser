# Nyx 1.21.1 大审计报告（2026-11-28）

> 审计对象：`D:\Nyx-src` 工作树，版本 `package.json` = **1.21.1**，含提交 `965e6e7`
> （四处沙箱收口 / 扩展清单克隆防线 / DASH 多段 / 安装器 e2e 进日常门禁）。
> 上一份报告：`docs/Nyx-1.21.0-大审计报告.md`（2026-11-27，按独立复核修订）。
> 本报告只写**可复核的事实**；每个数字都能用 §8 的命令重跑出来。

---

## 1. 结论

> **审计对象：源码工作树（HEAD `571391b`）。**
> **不是出厂安装包。** 1.21.1 的安装包是 14:58 打的，四处沙箱是 16:21 才收口的，
> 所以「源码已收口」与「出厂的 1.21.1 包未收口」两件事同时成立，见 §1.1。

- **源码侧：P1 级问题 0 条仍开**（1.21.0 报告的三条已全部关闭，见 §4）。
- **交付侧：出厂包 1.21.1 仍带 2 处代码级 `sandbox: false`**（`probe` 与 `shell` 的 prefs），
  按同一张表它**仍然是 P1-1 未关闭**。已安装目录 `%LOCALAPPDATA%\Programs\Nyx` 同样 2 处。
  → 结论：**这个版本的包不能作为「沙箱已收口」的交付物。**
- **P2 级：4 条仍开**（单签名密钥、DASH 剩余缺口、无障碍、文档治理），每条都给了 owner 与验收命令（§5.1）。
- **P3 级：4 条仍开 / 1 条已缓解**（见 §5.2）。

一句话：**源码是可内部使用的诚实实现；出厂包比源码旧一轮，所以现在还不能按源码的结论发布。**

### 1.1 审计对象与交付物的差别（2026-11-28 复查，实证据）

| 检查 | 源码 | `dist\win-unpacked\resources\app.asar`（1.21.1） | 已安装目录（1.21.1） |
| --- | --- | --- | --- |
| 代码级 `sandbox: false` | **0** | **2**（`src/main.js` 内 `probe` 与 `shell` 的 prefs） | **2** |
| `sandbox: true` 处数 | 11 | 9 | 9 |
| 版本号 | 1.21.1 | 1.21.1 | 1.21.1 |
| `src/main.js` 大小 | 488,267 字符 | 487,519 字符 | 487,519 字符 |

复现命令：

```powershell
node scripts/verify-packaged-provenance.js
```

该脚本（2026-11-28 新增，进 `npm run verify`）会从 asar 里抽出 `src/main.js` 与
`package.json`，比对代码级 `sandbox: false`、`sandbox: true` 处数、版本号与文件大小；
已安装目录存在时同样检查。对当前 1.21.1 包它是**红的**（8 通过 / 3 失败），
这是它有意的失败方向——**包不换，它就一直红**。


---

## 2. 审计范围与方法

| 维度 | 这次做了什么 |
| --- | --- |
| 静态 | 读 `src/main.js`（12,119 行）关键路径、`src/core/*.js` 87 个模块、`src/preload*.js` 与 8 个浮层 preload、`src/core/security-switches.js` 的 12 个窗口角色 |
| 计数 | 用 `grep` / `node -e` 数「危险原语」「直读环境变量」「沙箱开关」「IPC 注册点」，不靠记忆（§8 给命令） |
| 动态 | 全量回归 `npm run verify` 真跑 73 个脚本，其中 5 个真起 Electron（CDP 驱动） |
| 打包面 | `verify:integrity`、`verify-packaged-smoke`（13 项，含扩展装载后 IPC 可克隆）、安装器 e2e 门禁记录 |
| 交付面 | 更新源 `latest.json`（版本 / 体积 / 签名 / 说明长度）逐项核对 |

**这次没有做的事**（也不假装做了）：没有做第三方渗透测试；没有对已安装的出厂包做手工点按；没有读屏器实测；没有真实多段 DASH 站点样本。

---

## 3. 事实台账（本次实测）

| 项 | 数值 |
| --- | --- |
| 版本 / 安装包 | `1.21.1` / `dist\Nyx-Setup-1.21.1.exe` **127,495,552** 字节，sha256 `42c7dd9d04f00e33a0bfbfcee5457938a3e6f2e06c88bc337511aa4ec9d86514` |
| 更新源 | `latest.json`：`version=1.21.1`、`size=127495552`、`signature=true`、`keyId=dc2cec223e6ea7c7`、`notes` 752 字中文 |
| 回归 | **73 个脚本 / 1660 项 / 73 通过 / 0 失败 / 0 跳过 / 737 秒** |
| 源码规模 | `src` 递归 **149** 文件（代码文件 **145**）；`src/main.js` **12,119** 行；`src/core/*.js` **87** |
| 脚本 / 文档 | `scripts/*.js` **94**；`docs/*.md` **122**（其中 `docs/审查-*.md` 50 份） |
| `dist` 占用 | **4,949,964,758** 字节（4.61 GiB，含 3.26 GB 旧包归档与 `win-unpacked`） |
| 运行时依赖 | 只有 `@modelcontextprotocol/sdk`、`zod`（MCP server 用）；devDeps 3 个 |
| 危险原语 | `eval(` **0**；`new Function(` **2**（只在 `src/core/security-switches.js` 的"关沙箱会怎样"自检探针里） |
| 沙箱 | 12 个登记角色 `expect.sandbox` **全部 true**；`src/main.js` 与 `src/core/tabs.js` 里 `sandbox: false` 的真实代码点 **0**（唯一的字符串命中在 `src/main.js:4492` 的注释里） |
| IPC | `ipcMain.handle/on/once` **264** 处（全在 `src/main.js`）；能力分级 13 个角色 / 6 条页面通道 |
| 调试旋钮 | `src` 里 `process.env.NYX_` 直读 **0**（20 个旋钮统一过 `src/core/env-knobs.js`，打包后一律不认，除非 `NYX_VERIFY=1`） |

---

## 4. 已关闭项（对账 1.21.0 报告）

| 编号 | 原问题 | 现在的事实 | 落点 |
| --- | --- | --- | --- |
| P1-1 | 4 处 `sandbox:false`（外壳 / 应用页 / 引导 / 注入演示） | **4 处全部 `sandbox: true`**；`SANDBOX_OFF_ALLOWED` 为空数组；每个角色都被断言 `expect.sandbox === true` | `src/main.js`、`src/core/tabs.js`、`src/core/security-switches.js`；`84e7fa6`、`0dd8953`、`965e6e7` |
| P1-2 | 263 个 IPC 无能力分级，只判发送方是不是本地页面 | 264 个注册点按**出处**分级：网页标签只允许 6 条页面通道；五个浮层各只放自己 preload 里出现过的通道；引导页只放自己 3 条；切换动画与自检页一律拒；认不出出处一律拒。用 8 个 preload 里真实出现的 271 条通道做交叉校验，证明确实不打断现有功能 | `src/core/ipc-capability.js`、`src/main.js` 的 `checkIpcSender`；`08d5edb` |
| P1-3 | 20 个 `NYX_*` 调试旋钮在打包版里照样生效 | 一律读不到（`read()` 恒空、`has()` 恒 false），除非显式 `NYX_VERIFY=1`；未登记的变量名不再漏值；敏感项在诊断页脱敏；诊断分区有「调试旋钮」卡告诉你本次有没有旋钮生效 | `src/core/env-knobs.js`、诊断页；`f9b688f` |
| 本轮新增 | 扩展清单/IPC 返回值不可克隆；DASH 只解析第一个 Period；安装器 e2e 不在日常门禁 | ① `nyx:ext:online-install` 只回白名单字段，`nyx:ext:list` 加克隆自检与诊断兜底（冒烟 12 → 13 项）；② DASH 多段按顺序拼接、编码不一致必拒、单文件索引段拒绝（`verify-dash` 33 → 37）；③ 新增 `verify-installer-gate.js` 14 项，最近一次 e2e 结论必须"通过"且不超过 14 天 | `965e6e7` |

**顺带修掉的真缺陷（都是分级/门控做出来之后才暴露的）**

1. `nyx:vault:offer-save` 一直漏在页面通道清单外 → 网页里登录时**从来没提示过"要不要存这个网站的密码"**。
2. 能力分级第一版把首装引导写成"一条通道都不给" → 引导点"全部默认"不能关窗、`doneAt` 不写、下次启动又弹（e2e 红 4 项）。
3. `nyx:ext:online-install` 回传原生 `Extension` 实例 → 界面只看到一句英文 `An object could not be cloned.`。

---

## 5. 仍未关闭的风险

### 5.1 P2（4 条）

| 编号 | 问题 | 为什么还在 | 建议 |
| --- | --- | --- | --- |
| P2-1 | **单签名私钥在构建机**，口令存 Windows 凭据管理器；同一台机器被拿下即可签出"看起来合法"的包 | 用户已决定「接受 + 文档化」，不上硬件令牌 | 已做到：无口令签名时会打印三行中文告警（`1bb10da`）。真要加强需 HSM/云签名，属成本问题 |
| P2-2 | DASH 剩余缺口：`SegmentList` 只识别不产分片、`presentationTimeOffset` 未实现、`$$` 转义未实现、分层索引直接拒绝 | 这些是"少见的清单写法"，做了没有验收样本就无法证明正确 | 有真实样本再补；现在遇到会**明确拒**而不是静默出错 |
| P2-5 | 无障碍（读屏）没有实测 | 只做过「可比对的对比度实算」与焦点环断言，没对着 NVDA/讲述人跑过 | 装读屏器做一次实测，或明确写"未支持" |
| P2-6 | 文档治理成本：`docs/*.md` 122 份、台账 300+ KB、`AGENTS.md` 单文件 35 KB | 每次 `edit` 大文件都会挤占上下文；历史口径链很长 | 建议定期把旧批次折进索引表（9.2–9.13 已这么做过一次） |

### 5.2 P3（4 条仍开）

1. 媒体 e2e 全部用**本机自建源**；真实 CDN 只手工跑过一次（Apple bipbop，181 段 / 338,711,892 字节），不进回归。
2. 全量耗时随机器负载波动（545–801 秒），不能当版本特征。
3. 隐私自检是**页面内观察**，不是网络侧取证；代理内核一侧没有独立审计。
4. 字幕不做时间轴重排，`X-TIMESTAMP-MAP` 只被剥掉不参与计算。

### 5.3 未关闭项的欠账表（2026-11-28 审计批评第 2 条整改）

「已接受」「排 1.23」「本次没跑」这类状态从今天起必须带 owner、口径与验收命令，
否则不算状态、只算欠账。

| 编号 | 事项 | owner | 何时 | 验收命令（贴出来就必须能跑） |
| --- | --- | --- | --- | --- |
| 交付 | 1.21.1 包内 2 处 `sandbox: false` | 主开发 | **1.21.2 必关** | `node scripts/verify-packaged-provenance.js` 必须全绿 |
| 交付 | 安装器 e2e 本次未真跑 | 主开发 | 1.21.2 发版前 | `node scripts/test-installer-e2e.js --from=dist\Nyx-Setup-1.21.1.exe` 必须 56/56 |
| P2-1 | 单签名私钥在构建机 | 用户决策 / 主开发执行 | 1.23 前 | `node scripts/verify-signing.js --no-artifact`（已有告警文案） |
| P2-2 | DASH `SegmentList` / `presentationTimeOffset` / `$$` 转义 | 主开发 | 有真实样本时 | `node scripts/verify-dash.js`，新增用例必须先有样本文件 |
| P2-5 | 无障碍未实测 | 主开发 | 1.23 前 | 新增 `docs/无障碍实测-<日期>.md`，含读屏器名称与三条操作路径 |
| P2-6 | 文档治理成本（122 份 md / 台账 300+ KB） | 主开发 | 每周一次 | 台账只保留最近两个版本详述，更早折成索引表 |

### 5.4 已缓解（1 条）

- 门禁包装器把 Electron 的 stderr 当失败（`Manifest version 2 is deprecated` 会让 `2>&1 | Tee-Object` 的后台任务 exit 1，而脚本自身全绿）→ 现在一律用 `cmd /c "node scripts\verify-all.js > log 2>&1"` 并按日志结论行判定。

---

## 6. 结构性判断（不是缺陷清单，是定位）

1. **外壳与应用页现在是同一档强度**：都开沙箱、都只 `require('electron')`、都靠主进程 IPC 拿数据。这是一次真实的收敛，不是文案。
2. **IPC 分级解决的是"谁能调"，不是"参数合不合法"**。参数校验仍在各 handler 里，逐个自己判。这是下一层要做的事。
3. **「不做内置 AI / 不做 DRM 破解 / 隐私模式不落盘」三条产品红线在代码里是可验证的**：`page-digest.js` 没有任何网络调用（有静态守卫）；`hls.js` / `dash.js` 遇到 DRM 一律拒；隐私模式在媒体、快照、字幕、历史四条路径上都先拒后做。
4. **这套代码最可信的部分是回归**：73 个脚本会把"你以为还在的能力"逐条重算，包括"某条通道被拦了会不会打断引导流程"这种真会踩的坑。

---

## 7. 优先级建议

| 顺序 | 事项 | 量级 |
| --- | --- | --- |
| 1 | 发 1.21.2，把四处沙箱、DASH 多段、克隆防线、安装器门禁打进安装包（现在出厂包还是沙箱前的） | 半天 |
| 2 | 装读屏器做一次无障碍实测，把结论写进文档（P2-5） | 半天 |
| 3 | IPC 参数层：给 264 个 handler 里真正接受外部输入的（约 40 个）加统一 schema 校验（P2 新项） | 1–2 天 |
| 4 | DASH 补齐 `SegmentList` 产分片与 `presentationTimeOffset`（P2-2） | 1 天（需样本） |
| 5 | 归档与 `dist` 体积治理（4.61 GiB，其中 3.26 GB 是旧包归档） | 半天 |

---

## 8. 附录 A：本报告数字的复现命令

```powershell
cd D:\Nyx-src

# 回归项数与步数（1660 / 73）
node -e "const fs=require('fs');const s=fs.readFileSync('scripts/verify-all.js','utf8');const re=/script:\s*'([^']+)'[\s\S]{0,120}?items:\s*'([0-9]+)/g;let m,n=0,sum=0;while((m=re.exec(s))){n++;sum+=Number(m[2]);}console.log('steps',n,'sum',sum);"

# 全量回归（按日志结论行判定，不要看 pwsh 退出码）
cmd /c "node scripts\verify-all.js > temp\v-audit.log 2>&1"
Select-String -Path temp\v-audit.log -Pattern '^\[回归\]'

# 规模
(Get-ChildItem src -Recurse -File | Measure-Object).Count                      # 149
(Get-ChildItem src -Recurse -File -Include *.js,*.html,*.css | Measure-Object).Count  # 145
(Get-Content src\main.js | Measure-Object -Line).Lines                          # 12119
(Get-ChildItem scripts -File -Filter *.js | Measure-Object).Count               # 94
(Get-ChildItem docs -File -Filter *.md | Measure-Object).Count                  # 122

# 危险原语与沙箱
(Select-String -Path src\*.js,src\core\*.js,src\renderer\*.js -Pattern '(?<![A-Za-z_.])eval\(' | Measure-Object).Count   # 0
(Select-String -Path src\*.js,src\core\*.js,src\renderer\*.js -Pattern 'new Function\(' | Measure-Object).Count          # 2
(Select-String -Path src\main.js,src\core\tabs.js -Pattern 'sandbox:\s*false' | Measure-Object).Count                    # 1（注释）

# IPC 与旋钮
(Select-String -Path src\main.js -Pattern 'ipcMain\.(handle|on|once)\(' | Measure-Object).Count                          # 264
(Select-String -Path src\*.js,src\core\*.js,src\mcp\*.js -Pattern 'process\.env\.NYX_' | Measure-Object).Count           # 0

# 产物与更新源
(Get-Item dist\Nyx-Setup-1.21.1.exe).Length                                    # 127495552
(Get-FileHash dist\Nyx-Setup-1.21.1.exe -Algorithm SHA256).Hash
$env:APPDATA + '\Nyx\updates\latest.json' | ForEach-Object { Get-Content $_ -Raw }
```

## 9. 附录 B：本报告不能证明的事

1. **不能证明出厂包安全**：审计对象是源码工作树；`dist\Nyx-Setup-1.21.1.exe` 是四处沙箱**之前**打的包（沙箱收口在本报告涉及的 `965e6e7` 里）。
2. **不能证明没有别的不可克隆字段**：`nyx:ext:list` 那处根因仍未定位，只是加了防线；同类问题可能在别的通道上还没被发现。
3. **不能证明真实站点表现**：媒体下载的加密、防盗链、单文件索引、多段 DASH 全部用本机自建源验收；真实 CDN 只跑过一次未加密 HLS。
4. **不能证明无障碍可用**：没有读屏器实测。
5. **不能证明第三方依赖安全**：`node_modules` 只核对了"运行时依赖只有两个"，没做依赖链审计。

---

*本报告由主开发自查生成，不是第三方审计。判断"能不能对外发布"时，请把它当作自证材料，而不是独立结论。*
