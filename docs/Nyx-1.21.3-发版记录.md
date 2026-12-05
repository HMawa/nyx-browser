# Nyx 1.21.3 发版记录（2026-11-28）

> 这一版只有一个目标：把 1.21.2 收尾时列的四条边界**全部关掉**，不留残余任务。
> 四条原文是：扩展清单克隆「有防线、无根因」、无障碍没实测、DASH 的 `SegmentList` 与
> `presentationTimeOffset` 没做、安装器 e2e 仍靠 11-15 的旧记录。另外顺手清理两笔工程账。

---

## 1. 这一版改了什么

| # | 改了什么 | 落点 |
| --- | --- | --- |
| 1 | 扩展清单不可克隆的**根因**：`ExtensionManager.list()` 不再把 `capabilities` / `action` 原样透出，出口统一走 `jsonSafe()` 显式投影 | `src/core/extensions.js` |
| 2 | **无障碍第一次实测**：外壳与设置页各取一次可访问性树 + 连按 5 次 Tab；修掉「外壳没有一级标题」「设置页 3 个下拉没有可访问名」 | `scripts/verify-accessibility.js`、`src/renderer/index.html`、`src/renderer/settings.html` |
| 3 | **DASH 四件事**：`SegmentList` 产分片（含 `mediaRange`、`Initialization@range`）、`$$` 转义、`presentationTimeOffset` 参与 `$Time$`、分层 sidx 递归展开（≤2 层） | `src/core/dash.js`、`src/core/sidx.js`、`src/main.js` |
| 4 | 主进程两处转换，否则上面的能力到不了用户手里：`dashByteRange()`（`{start,end}` → `{length,offset}`）、`expandByteRangeIndex()`（分层索引取回来再解析） | `src/main.js` |
| 5 | **安装器 e2e 不再读旧记录**：真跑夜间链路（`nightly-e2e --run`，`--cross` 自动挑 `dist\legacy` 里最老的 **1.16.0** 当基线）。记录表 2026-12-01 12:37 那行：**57 项 / 56 通过 / 0 失败 / 1 跳过 / 通过**（跳过项是 1.16.0 没有安装报告，属预期）。**原记录表抓不到这组数字**（子进程输出没被采集、正则还漏了汇总行的「项」字），已修 `nightly-e2e.js` 与 `test-installer-e2e.js` 后重跑取真值 | `scripts/nightly-e2e.js`、`scripts/test-installer-e2e.js`、`docs/安装器e2e夜间记录.md` |
| 6 | **归档零丢失收口**：27 个旧包逐个解成独立存档目录（**24 新建 / 3 已存在**；24 个新目录的 **exe 合计 3,046,187,498** 字节、目录内全部文件合计 **3,046,213,126**；27 个目录合计 **3,410,884,373**），核对 SHA 后才删 `tar.gz`；`dist` 从 **4,949,964,758** 降到删归档那刻的 **1,658,132,222** 字节 | `dist\archive\`、`<版本存档目录>\` |
| 7 | **文档索引**：`docs/README.md` 作为唯一索引；数量以 2026-12-01 实测为准——**133 份 md / 约 1.45 MB**（1,450,941 字节，`docs` 根目录 128 份；每改一次文档这个数就会变），此前写的「124 份 / 约 1.39 MB」是索引刚建时的数 | `docs/README.md` |

---

## 2. 验证

| 项 | 结果 |
| --- | --- |
| 全量回归（75 步 / 1699 项） | **75 通过 / 0 失败 / 0 跳过，809 秒**（2026-12-01 复核后重跑；日志结论行） |
| 完整性清单 | **9/9**（清单 1.21.3，`2026-11-28T13:28:03.549Z`） |
| 打包冒烟 | **13/13** |
| 交付物断言 | **11/11**（包内代码级 `sandbox:false` = 0、`sandbox:true` 11 处与源码一致、已安装目录同样检查） |
| 安装器 e2e（发版时） | 已运行并通过（升级基线 1.21.2 → 覆盖装实测 1.21.3），安装保留验证 **11/11** |
| 跨版本夜间链路 | 57 项：**56 通过 / 0 失败 / 1 跳过**（基线 1.16.0；跳过项是 1.16.0 没有安装报告，属预期）。2026-12-01 复核时发现记录表原先抓不到这几个数字（子进程输出没采集 + 正则漏「项」字），已修脚本并重跑，记录行有真值 |
| 差分 | `1.21.2 → 1.21.3`：244 块 / 命中 0 / **0.00%** |
| 真机安装 | `%LOCALAPPDATA%\Programs\Nyx\Nyx.exe` FileVersion **1.21.3**，装后交付物断言仍 11/11 |

单脚本：`verify-extensions` **31/31**、`verify-dash` **43/43**、`verify-sidx` **26/26**、
`verify-accessibility` **14/14**、`verify-packaged-provenance` **11/11**。

---

## 3. 踩的坑

1. **无障碍脚本挂进全量时套了两层 Electron**：我一开始给这一步写了 `runner: 'electron'`，
   而脚本自己就 spawn `node_modules/electron/dist/electron.exe` 再走 CDP → 全量里 300s、
   600s 连续两次超时，单跑却只有 69 秒。去掉 `runner` 后一次通过（712 秒那次）。
2. **`{start,end}` 与 `{length,offset}` 两套区间并存**：`dash.js` 的 `SegmentList` 给前者，
   下载层只认后者；不转**不会报错**，而是静默退化成「不带 Range 的整文件请求」，每段都写成整份。
   已加静态守卫（`verify-dash` 第 35 项一类）。
3. **分层索引会被静默当成 0 段**：`parseSidx` 改成返回 `hierarchical: true` 之后，
   主进程若不展开这一层就是 0 个媒体段——下出来是空文件。已接 `expandByteRangeIndex()`。
4. **PS 5.1 不吃含中文的无 BOM `.ps1`**：批量补档脚本第一次报 `Unexpected token`，
   改成纯 ASCII 才能跑；写记录用 `[System.IO.File]::WriteAllText(..., UTF8Encoding($false))` 避免 BOM。
5. **tar.gz 里的一切都可能带 `./` 前缀**：首次匹配 `exes=0`，正则加 `^(\./)?` 才认。

---

## 4. 诚实边界

1. **不做 DRM 破解**：SAMPLE-AES / Widevine / PlayReady 一律拒绝。
2. **无障碍只到可访问性树**：没有真的开 NVDA / 讲述人；`aria-expanded` 状态、
   Enter/Space 激活性都没测；网页标签内容不在范围内。
   （2026-12-05 补两轮：① 图标按钮的「念出符号」已修——`← → ⟳ ☆ ⚙ ⇔ ✕` 都给了 `aria-label`，
   回归新增「名字必须是词」；② 补上**键盘焦点环**（WCAG 2.4.7，实测 `outline: solid 2px`）
   与**设置页文字对比度**（WCAG 1.4.3）两项。对比度首跑就抓到真问题：暗色主题的
   `--text-faint` 在卡片底上只有 **3.24–3.33:1**，21 个 11px 提示文本低于 AA；
   改成 `#8d867e` 后最低 **5.1:1**，88 个样本全部达标。无障碍回归 17/17。）
3. **DASH 仍不支持的形态**：`SegmentURL@indexRange`（片内子分段）、`mediaRange` 开区间 `"2048-"`、
   同一 sidx 内 `reference_type` 混排（显式拒绝）、超过 2 层的分层索引、`$SubNumber$` / `RemoteURL` / `EventStream`。
   pto 只作用于 `SegmentTimeline` 那条 `$Time$`，时长型不减（减了会出负时间）。
   （2026-12-05 补：开区间 `mediaRange` 与「多个分片都不写地址与区间」这两种现在**明确拒绝**并说清原因——
   原来会把 `byteRange` 丢掉、退化成"每段都下整份文件"，长度对、内容全错且静默。真正的子分段支持仍未做。）
4. **真实站点覆盖薄**：只跑过一次未加密 HLS（Apple bipbop，181 段 / 338,711,892 字节），
   其余全是本机自建源。
5. **单签名私钥仍在构建机**：已加「无口令签名」告警，不上硬件令牌。
6. **旧安装包只在一处**：`<版本存档目录>` 是 1.17.x–1.19.2 的唯一副本，不在任何备份范围内。
7. **包与源码只差注释（2026-12-05 复核发现）**：打包之后做了一次隐私清理，改掉了
   `src/core/nightly-status.js`、`src/core/onboarding.js` 注释里的真实姓名与本机路径，
   于是这两个文件与包内字节不同、代码完全一致。`verify-packaged-provenance` 的逐文件比对
   会把它们单独列为 `commentOnly`；要做到逐字节同源，下一次打包即可。

---

## 5. 产物

- 安装包：`dist\Nyx-Setup-1.21.3.exe` **127,498,024 字节（121.6 MB）**
- sha256：**`7e50f69516ecb991c34ea99c3323ab057175e2f9312e0d7592ee6a193d7bd68c`**
- 签名：`CN=Nyx Self-Signed, O=Nyx contributors, OU=local build`（自签名、非公信）
- 更新源：`%APPDATA%\Nyx\updates\`（`latest.json` + 安装包 + `.blocks.json`），notes 1042 字中文
- 留档：`%APPDATA%\Nyx\updates-archive\` 保留 **1.21.3 / 1.21.2 / 1.21.1**（删 1.21.0，释放 121.6 MB）

---

## 6. 升级与回退

- 升级：Nyx 里点「检查更新」，或直接跑安装包（`/S` 静默）。用户数据在 `%APPDATA%\Nyx`，升级不动它。
- 回退：从 `%APPDATA%\Nyx\updates-archive\1.21.2\` 取上一版安装包重装即可；
  更旧的版本从 `<版本存档目录>\<版本>\` 取。
