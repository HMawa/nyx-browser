# Nyx 1.21.3 审计收口（2026-11-28）

> 对象：**源码工作树（HEAD 见末尾提交号）+ 1.21.3 出厂安装包**。
> 前者用 `npm run verify` 与各审查文档证明，后者用 `node scripts\verify-packaged-provenance.js` 证明。
> 结论只说"证据支持到哪一步"，不说"应该没问题"。

---

## 1. P1 现状：三条全关

| 编号 | 事项 | 状态 | 证据 |
| --- | --- | --- | --- |
| P1-1 | 4 处窗口 `sandbox: false` | **已关闭（1.21.2 起进包）** | `src/main.js` 外壳与注入演示、`src/core/tabs.js` 应用页、首装引导都 `sandbox: true`；`WINDOW_ROLES` 12 个角色 `expect.sandbox` 全 true，`SANDBOX_OFF_ALLOWED` 为空；`verify-security-switches` 19/19；`verify-packaged-provenance` 11/11（包内代码级 `sandbox:false` = 0） |
| P1-2 | 263 个 IPC 无能力分级 | **已关闭** | `src/core/ipc-capability.js` 13 个角色；网页标签只放行页面上下文 6 条；五个浮层各只放自己 preload 里出现过的通道；`verify-ipc-capability` 21/21（含 271 条通道交叉校验） |
| P1-3 | 20 个 `NYX_*` 旋钮无打包门控 | **已关闭** | `src/core/env-knobs.js`；打包后 `read()` 一律空串、`has()` 一律 false，`NYX_VERIFY=1` 才放行；`verify-env-knobs` 18/18 |

## 2. P2 现状：四条已关、两条如实开放

| 编号 | 事项 | 状态 |
| --- | --- | --- |
| P2-1 | 单签名密钥 | **接受并文档化**：私钥仍在构建机（口令在 Windows 凭据管理器 `Nyx/SelfSignedCodeSigning`）；`build-signed.js` 在读不到口令时打印「本次用无口令私钥签名」与后果；不上硬件令牌 |
| P2-2 | DASH 能力缺口 | **本轮补掉四件事**：`SegmentList` 产分片（含 `mediaRange`）、`$$` 转义、`presentationTimeOffset`、分层 sidx 递归展开（主进程接 `expandByteRangeIndex`）。仍不支持：`SegmentURL@indexRange` 的片内子分段、`mediaRange` 开区间、`$SubNumber$`/`RemoteURL`/`EventStream` |
| P2-3 | 安装器 e2e 不在日常门禁 | **已关闭**：`verify-installer-gate.js` 14 项进回归；2026-11-28 真跑一次 `nightly-e2e --run`（57 项：56 通过 / 0 失败 / 1 跳过，504.4 秒，1.16.0 → 1.21.2） |
| P2-4 | 安装包堆积 | **已关闭**：27 个旧包从 tar.gz 解成独立存档目录（24 个新建、3 个已存在，3,046,187,498 字节），核对 SHA 后删除归档包，`dist` 从 4.95 GB 降到 1.66 GB |
| P2-5 | 无障碍 | **本轮首次实测**：`verify-accessibility.js` 14 项；修掉外壳无标题、设置页 3 个无名下拉。**仍开放的部分**：没有真人读屏（NVDA / 讲述人）实测，只到可访问性树这一层 |
| P2-6 | 文档治理 | **本轮收口**：`docs/README.md` 作为唯一索引（124 份 md / 约 1.39 MB），写明"一件事只有一个事实源"的四行表与清理顺序；历史文件名不改（避免打断既有链接） |

## 3. P3 现状

| 编号 | 事项 | 状态 |
| --- | --- | --- |
| P3-1 | 真实站点覆盖 | 仍只跑过一次未加密 HLS（Apple bipbop，181 段 / 338,711,892 字节）；其余全是本机自建源 |
| P3-2 | 回归耗时随负载波动 | 实测 586 / 604 / 613 / 653 / 681 / 737 / 954 秒（同一套 73–75 步），**不作为版本特征**，文档只写"当次实测" |
| P3-3 | 隐私自检是页面内观察 | 设计如此（不联网查自己），但报告里必须写明"这是页面视角" |
| P3-4 | 字幕不做时间轴重排 | 两段 vtt 只去重复的 `WEBVTT` 头，不按 `X-TIMESTAMP-MAP` 重排时间轴 |
| P3-5 | 门禁包装器把 stderr 当失败 | 已规避：一律 `cmd /c "node … > log 2>&1"`，只按日志结论行判 |

## 4. 本轮（1.21.2 → 1.21.3）新发现并修的真缺陷

1. **扩展清单不可克隆的根因**：`ExtensionManager.list()` 把 `capabilities` / `action` 两个内部对象原样透出，
   谁塞进 `Buffer`/`Error`/函数/循环引用就让 IPC 整条失败。改为在出口做 `jsonSafe()` 显式投影（`verify-extensions` 31/31）。
2. **`SegmentList` 的区间形状与下载层不一致**：`dash.js` 给 `{start,end}`，`media-fetch` 只认 `{length,offset}`，
   不转不报错、静默退化成整文件请求 → 每段都写成整份、拼出来是坏文件。主进程新增 `dashByteRange()`，并加静态守卫。
3. **分层索引会被静默当成 0 段**：`parseSidx` 改判为 `hierarchical: true` 后，主进程若不打这一层就是"0 段"，
   会下出空文件。新增 `expandByteRangeIndex()` 递归展开（≤2 层）。
4. **外壳没有一级标题、设置页 3 个下拉没有可访问名**（无障碍实测抓出，已修）。

## 5. 这一份不能证明什么

- 出厂包只证明了"包内 `src/main.js` 与审计过的源码一致、代码级 `sandbox:false` 为 0"，**没有逐窗口真机点按**。
- 无障碍只到可访问性树；`#btn-reload` 的可访问名是字形「⟳」，读屏会念符号。
- DASH 与媒体各形态全部用自建样例；`SegmentURL@indexRange` 等仍不支持。
- 第三方依赖链没有审计（运行时依赖 2 个、构建期依赖若干）。
- `C:\MY\01_Nyx项目\Nyx-版本存档` 是这些旧包的唯一副本，且不在任何备份范围内。

## 6. 下一步（不属于"没做完"，是要不要做）

1. 真实站点覆盖：多段 DASH、分层 sidx、加密 HLS 各找一个公开样例跑一遍（需要联网与授权）。
2. 无障碍真人读屏实测（NVDA）。
3. 依赖链审计（`npm audit` + 锁文件复核）。
4. 归档目录的异地备份。

---

对象与出处：源码结论见各 `docs/审查-*.md` 与 `docs/实测修复台账.md`；
交付包结论见 `docs/Nyx-1.21.3-发版记录.md` 与 `scripts/verify-packaged-provenance.js` 的实跑输出。
