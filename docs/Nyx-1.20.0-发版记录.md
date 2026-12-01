# Nyx 1.20.0 发版记录

> 主题一句话：**界面语言能切了——简体中文 / English，先覆盖设置页与网络与代理分区。**
> 发布日期：2026-11-25 ｜ 本地提交 + tag `v1.20.0`（**未推送**，按用户口径「开发归我、push 由他做」）。

---

## 1. 这一版想解决什么

1.19.x 之前界面里所有文案都是写死的中文。1.20.0 把 i18n 从零搭起来，并且**只承认已经接上线的部分**：

- 设置页：导航分组、导航项、分区标题、48 个卡片标题、抓到的正文段落、富文本段落、徽标与按钮上的短词。
- 外壳：工具栏提示、地址栏占位符、标签栏无障碍名、「更多」菜单里的五项。
- 网络与代理：身份三档的词表、29 条状态整句、**代理中心 210 条文案**（含空态、过滤明细、测速汇总、出口自查说明、状态栏失败原因）。

**没做的**（写进更新说明，也写在这里）：外壳顶栏悬浮提示、主进程对话框、日志、内核输出、部分 `aria-label`、设置页里含等宽字体的那一段，仍是中文。

## 2. 怎么做到「切语言不用重启」

| 层 | 机制 |
| --- | --- |
| 偏好 | `ui-store` 的 `language`（`zh-CN` / `en-US`），经 `nyx:i18n:set` 写入后**广播** `nyx:i18n:changed`（用 `webContents.getAllWebContents()`，因为设置页是 `WebContentsView`，`BrowserWindow.getAllWindows()` 收不到） |
| 取词 | 主进程 `src/core/i18n.js` 提供 `resolveLocale/translate/compareDictionaries`；渲染层 `t()` / `tr(key, fallback, vars)` / `shellText()` 三套，缺键**回落中文原文**，绝不把键名漏到界面 |
| 贴字 | `settings.js` 的 `applySettingsLanguage(dict)`：`[data-i18n]` → `textContent`、`[data-i18n-title]` / `[data-i18n-placeholder]` → `setAttribute`、`[data-i18n-html]` → 白名单清洗后 `innerHTML`（`strong`/`code`/`br` 之外整体转义） |
| 动态句 | `{n}` 占位符，漏传变量保留 `{n}` 而不是静默变空串 |
| 代理中心 | `src/renderer/proxy-l10n.js` 210 条对照表 + `PC()` 包裹，六张标签表改 getter，语言变更后 `rerenderAfterLanguageChange()` 整块重铺 |

## 3. 提交范围

`v1.19.2..v1.20.0` 共 37 个提交，主体是四条线：

| 线 | 代表提交 | 内容 |
| --- | --- | --- |
| i18n 骨架与外壳 | `3a623b9`、`1447c47` | 语言包、偏好、取词通道；工具栏 / 更多菜单 / 标签栏接入 |
| 设置页文案 | `7d982cf`、`2102cd2`、`ee82cab`、`253b7b9`、`be028ef`、`b54cf0d`、`e2160fd`、`67cdf97`、`7cce7b6`、`0a93005`、`9740859` | 骨架 → 卡片标题三批 → 正文试点 → 动态句 → 富文本 → 下载/扩展 → 四区正文 → 短词 → 英文排版断言 |
| 网络与代理 | `a26d753`、`f260e0f` | 「换词 × 换语言」优先级（语言是外层、身份是里层）；代理中心 210 条对照表 |
| 顺带修的其它 | `2f208e1`、`3254666`、`8e7e1c0`、`ee7d4f7`、`7dd37ad`、`e1da6e0`、`8e34ce4` | 页面环境层空转 / 扩展工具栏图标 / 扩展权限分组 / 本页媒体收集 / 摘要带图 / 整页长截图 / 取图前置安检 |

## 4. 验收

| 项目 | 结果 |
| --- | --- |
| 全量回归 | **59 个脚本 / 59 通过 / 0 失败 / 0 跳过 / 1366 项 / 590 秒**（`temp\v-i18n6b.log`） |
| 代理中心对照表 | `verify-proxy-l10n.js` 15 / 15 |
| 界面体验（含 3 条语言端到端 + 1 条英文排版） | `verify-ui-polish.js` 149 / 149 |
| 语言包骨架与守卫 | `verify-i18n.js` 41 / 41 |
| 网络分区换词 | `verify-net-terms.js` 33 / 33 |
| 完整性校验 | `verify:integrity` **9 / 9**（清单 1.20.0，生成于 2026-11-25T04:46:43.479Z） |
| 打包冒烟 | `verify-packaged-smoke.js` **12 / 12** |
| 安装器 e2e | 通过（升级基线 1.19.2） |
| 安装保留验证（AUD-03） | **11 / 11** |
| 差分命中率 | 1.19.2 → 1.20.0：**244 块 / 命中 0 / 0.00%**（NSIS/LZMA 固实压缩决定，闸门 `DIFF_MIN_HIT_RATE = 0.2` 仍然保留） |
| 产物 | `dist\Nyx-Setup-1.20.0.exe` **127,419,488 字节**，sha256 `6d954593ef7ad9defab4ac1feadd66b964b674ce0c99ecde26bac6544a260860`，签名 `CN=Nyx Self-Signed` |
| 更新源 | `latest.json` version 1.20.0 / size 与 sha 一致 / `signature: true` / `keyId dc2cec223e6ea7c7` / notes 15 行 |
| 留档 | 1.20.0 / 1.19.2 / 1.19.1（删 1.19.0，释放 121.5 MB） |
| 本机安装 | `%LOCALAPPDATA%\Programs\Nyx\Nyx.exe` FileVersion **1.20.0**（安装器 e2e 之后留下的就是这一版） |

## 5. 这一版踩的坑

1. **`UiStore.get()` 不接受参数**：第一版写成 `uiStore.get('language')`，拿到的是整份偏好对象，`typeof` 不是字符串 → 永远回落 `zh-CN`。**静态断言全绿，是端到端断言抓出来的**（`setLanguage('en-US')` 返回 `ok:true` 但界面不变）。
2. **广播只发 `BrowserWindow`**：设置页是 `WebContentsView`，`BrowserWindow.getAllWindows()` 发不到，语言徽标不同步；改 `webContents.getAllWebContents()` 才对。
3. **`textContent` 会吃掉富文本**：含 `<strong>`/`<code>` 的段落必须走 `data-i18n-html` + 白名单清洗，否则样式丢、标签变文字。
4. **代理中心第一次包裹漏了 24 处**：模板串里嵌的中文（`` `${n} 个` `` 的「个」）在转换时被整段搬运。写了一条「文件里每条中文字面量都必须在表里」的断言才兜住。
5. **六张标签表必须改 getter**：不改的话，`pc()` 再正确，读到的也早在模块加载时被求值成中文常量。
6. **`Set-Content -Encoding UTF8` 会给文件加 BOM**：`scripts/verify-all.js` 被加过一次，`git checkout --` 回滚后只用 `edit` 改——这是红线 1 的现场复现。

## 6. 诚实边界

- **英文没覆盖全**：外壳顶栏悬浮提示、主进程对话框、日志、内核输出、部分 `aria-label`、设置页含等宽字体的那一段，仍是中文。
- **英文排版只做了自动断言**：设置页整体不横向溢出、47 张卡片各自不溢出；代理面板里长句子（过滤明细、出口自查说明）**没有逐格目视**。
- **翻译质量无母语审校**：英文是人写的直译/意译混合；`access channel` 这类替换词是产品口径，不是行业术语。
- **翻译功能不在浏览器里**：把别的程序英文界面翻成中文，按用户 2026-11-24 定的口径做成独立扩展单独维护，Nyx 只做自己的两语言界面。
- **差分命中率 0.00% 不是 bug**：补丁块命中率为零由安装包固实压缩决定，与内核版本无关。

## 7. 升级与回退

- 升级：应用内「检查更新」→ 1.20.0；或直接跑 `dist\Nyx-Setup-1.20.0.exe`（覆盖安装到当前目录，订阅、偏好、密码库都不丢）。
- 回退：`make-release.js --restore --version 1.19.2`（从留档回写更新源），或用 `updates-archive\1.19.2` 里的包重装。
- 切回中文：设置 → 外观 → 界面语言 → 简体中文；也可以直接删掉 `ui-preferences.json` 里的 `language` 键，走「跟随系统」。
