'use strict';

/**
 * Nyx 一键回归：把八十六个验证脚本串成一条命令（npm run verify）。
 *
 * 依次执行：
 *  1. scripts/verify-address-suggest.js（地址栏建议，68 项）
 *  2. scripts/verify-ui-polish.js（界面体验，150 项；含接入外壳的声明豁免与 custom 逐字还原、换词 × 换语言的三种组合、界面语言切换与英文横向溢出、跑完的自检摘要不被语言切换打回空状态）
 *  3. scripts/verify-link-guard.js（出站链路守卫，14 项；纯 Node，不启动 Electron）
 *  4. scripts/verify-downloads.js（下载链路，16 项；纯 Node，不启动 Electron）
 *  5. scripts/verify-gpu-policy.js（图形性能策略，15 项；含「硬件信息 IPC 不会挂死」五条；纯 Node，不启动 Electron）
 *  6. scripts/verify-security-baseline.js（安全基线对照，20 项；纯 Node，不启动 Electron）
 *  7. scripts/verify-security-switches.js（外壳防护基线，19 项；纯 Node，不启动 Electron）
 *  8. scripts/verify-screen-watch.js（录屏 / 被远控检测，14 项；纯 Node，不启动 Electron）
 *  9. scripts/verify-agent-dispatch.js（agent 统一动作通道，20 项；纯 Node，不启动 Electron）
 * 10. scripts/verify-page-reader.js（页面读取与稳定元素 id、上限越界一律拒绝、截图前恢复窗口，34 项；纯 Node，不启动 Electron）
 * 11. scripts/verify-agent-audit.js（agent 审计面与急停，17 项；纯 Node，不启动 Electron）
 * 12. scripts/verify-agent-sites.js（站点三层授权与名单导入导出，34 项；纯 Node，不启动 Electron）
 * 13. scripts/verify-agent-mode.js（agent 接入模式与两步确认，16 项；纯 Node，不启动 Electron）
 * 14. scripts/verify-page-digest.js（页面摘要、拦截统计与 Markdown / CSV 导出，34 项；纯 Node，不启动 Electron）
 * 15. scripts/verify-tab-lifecycle.js（标签生命周期判定，18 项；纯 Node，不启动 Electron）
 * 16. scripts/verify-tab-sleep.js（标签休眠与唤醒端到端，10 项）
 * 17. scripts/verify-network-state.js（断网判定与断网横幅，10 项；纯 Node，不启动 Electron）
 * 18. scripts/verify-page-cache.js（离线页面缓存、快照块结构、隐私加密、两份站点名单（含各自的导入导出、「只存这些」与自定义模板及其导入导出、名单是否真生效、模板「并进/替换」与同时套到普通模式），坏条目清理，67 项；纯 Node，不启动 Electron）
 * 19. scripts/verify-packaged-smoke.js（打包产物冒烟，13 项；dist\win-unpacked 不存在时跳过）
 * 20. scripts/verify-runtime-compat.js（运行时兼容：剪贴板异步化、版本三处一致、加密可用性走异步探一次，10 项；纯 Node，不启动 Electron）
 * 21. scripts/verify-release-gate.js（发版门禁、安装器 e2e 接线、验签挑包、差分命中率实测与过期判定、asar 差分结论、夜间 e2e 注册计划任务与状态卡、计划任务改时间/删任务的界面入口、发版后自动量差分、安装后保留清单指向的安装包，48 项；纯 Node，不跑安装包）
 * 22. scripts/verify-signing.js（安装包签名、密码存凭据管理器、证书有效期、签名状态进界面与打包接线，38 项；不看签名包时只跑静态守卫）
 * 23. scripts/verify-agent-settings.js（agent 改设置：白名单 / 锁死 / 确认 / 限流 / 多步撤销 / 场景预设 / 改动聚合视图与按时间筛选、CSV 导出 / 动作聚合（按类型与站点、被拦下单独报数）、动作记录也导出 CSV，34 项；纯 Node）
 * 24. scripts/verify-process-args.js（进程可辨识：命令行身份参数、进程表与 PID、不承诺改映像名，11 项；纯 Node，不启动 Electron）
 * 25. scripts/verify-toolbox-follow.js（网络面板跟随 / 锁定、锁定标签关掉后如实回退、每标签 500 条上限、关闭即释放监听，13 项；纯 Node，不启动 Electron）
 * 26. scripts/verify-agent-lamp.js（agent 三色状态灯：只在动作执行时算"正在被驱动"、审计缺口不混进灯、窄面板只给看与急停，11 项；纯 Node，不启动 Electron）
 * 27. scripts/verify-toolbar.js（工具栏：四个主路径固定、「更多」独立浮层（v1.20.1：外壳不再加高、动作回执单一路径）、小字标签开关、截图落点顺序、四处接线，11 项；纯 Node，不启动 Electron）
 * 28. scripts/verify-motion.js（动效档位：两档时长与缓动同源、减少动效时降级、按住有反馈、不做外发光，8 项；纯 Node，不启动 Electron）
 * 29. scripts/verify-onboard.js（首次安装引导：四种判定口径、选"先不定"不落盘、"全部默认"一步落盘、接入方式一步只改叫法、非法取值整组拒绝、空白页不是 about:blank、安装标记容忍 BOM，14 项；纯 Node，不启动 Electron）
 * 30. scripts/verify-onboard-e2e.js（首次引导真机：全新安装弹一次、点默认后落盘并关窗、默认接入方式是校园、再启动与升级安装都不弹，8 项）
 * 31. scripts/verify-agent-doc.js（agent 接入说明：端点来自运行时、两种模式边界、会被拦下的四种情况、复制回读，9 项；纯 Node，不启动 Electron）
 * 32. scripts/verify-themes.js（主题：六套主题与枚举一一对应、新主题令牌齐全、对比度实算、不许有渐变、主题与显示分区，7 项；纯 Node，不启动 Electron）
 * 33. scripts/verify-shell-guard.js（外壳导航守卫：只许停在自己那份文档、网络地址与伪协议全拦、弹窗只放行 http(s)、不许内嵌 webview、接线与提示，13 项；纯 Node，不启动 Electron）
 * 34. scripts/verify-update-policy.js（更新通道准入：只许 https、本地目录必须显式确认、版本必须单调、缺 sha256 一律拒绝，10 项；纯 Node，不启动 Electron）
 * 35. scripts/verify-update-signature.js（更新签名：清单 Ed25519 签名往返、改任一受保护字段即失效、安装包六种验签结果、私钥不入库，17 项；纯 Node，不启动 Electron）
 * 36. scripts/verify-privacy-surface.js（隐私指纹面：加固脚本放进假页面世界真跑一遍核对 UA/语言/时区/Canvas/WebGL、显卡与字体统一上报值、CDP 五步顺序、userAgentMetadata、两个平台分开、完整版本号、语言去 q、Worker 版脚本与 Target.setAutoAttach 接管、文档就绪补打与接线可见、应用页也走新标签回调、隐私自检的接线与口径、应用页 WebRTC 策略、像素比取系统缩放、时区与语言同一地区、偏移符号、对外基准存证（只存结论不存真值、入库守卫、四种对照输出、离线守卫、读基准只读不写），84 项；纯 Node，不启动 Electron）
 * 37. scripts/verify-ipc-guard.js（IPC 发送方校验：只认同项目 renderer 下的 html、子框架与网络地址全拒、三个注册口都被包上、页面上下文通道单独列，10 项；纯 Node，不启动 Electron）
 * 38. scripts/verify-http-api-auth.js（本地接口鉴权：只认请求头 token、查询串不再接受、无 token 的 health 不泄露版本、请求体超限回 413，9 项；纯 Node，不启动 Electron）
 * 39. scripts/verify-audit-p2.js（安全审计 P2 批次：隐私模式 agent 内容边界、state 只读豁免、截图重试、密码框 name 抹除、limits 传参、设置只读不确认、MCP 参数转发、回归只清理自己那棵进程树，17 项；纯 Node，不启动 Electron）
 * 40. scripts/verify-permissions.js（站点设备授权白名单：设备项拆分、来源只收 http(s)、三档授权、隐私模式封死、撤销/清空与接线，22 项；纯 Node，不启动 Electron）
 * 41. scripts/verify-switch-cache.js（模式切换缓存：代理可达 30 秒、出口取不到 60 秒内复用、时钟回拨不认、计时文案点名最慢一步，以及主进程真的接上了，21 项；纯 Node，不启动 Electron）
 * 42. scripts/verify-tab-park.js（标签停靠：切模式不再销毁标签、视图摘下但不关页面、停靠时用 CDP 真正冻结页面、恢复时先解冻再挂回、只摘自己挂的调试通道、冻结失败留痕但不断停靠、退出私密时先摘调试通道再强制销毁私密标签、超出 12 个降级成只记地址并当面告知，26 项；纯 Node，不启动 Electron）
 * 43. scripts/verify-transition.js（切换动画：牛奶桶素材有效、页面无外联、进入＝从中心向外的黑色扩散、两套动画各 1 秒且时长与格子有上下限、减少动效降级、透明子窗口不抢焦点不开沙箱口子、开关默认开且可关，20 项；纯 Node，不启动 Electron）
 * 44. scripts/verify-agent-stop.js（agent 急停与恐慌快捷键：首选被占用时按候选列表换备用键并当面说明、三处状态显示实际注册上的键、全失败只剩按钮，12 项；纯 Node，不启动 Electron）
 * 45. scripts/verify-navigate-budget.js（agent 导航预算：默认 15 秒、3–60 秒边界、越界与小数一律拒绝不夹值、按站点的规则解析与最长匹配/子域继承、坏行整条拒收并点行号、动作执行器按目标地址挑预算、应用页 navigate 也按剩余预算等加载并回 tabId、主进程读写与留痕、设置页按秒填并带站点文本框，24 项；纯 Node，不启动 Electron）
 * 46. scripts/verify-font-scale.js（界面字号档位：四档倍率与中文名、未知值回标准档、style/settings/全部 theme-*.css 里字号全部乘 --font-scale 且不留裸 px、主窗口与设置页都会写到根元素、preload 三条同步 API、模块保持纯逻辑，15 项；纯 Node，不启动 Electron）
 * 47. scripts/verify-navigate-budget-e2e.js（应用页导航预算真机：从设置页出发，慢页按 3 秒预算返回 NAVIGATE_TIMEOUT 而不是 14ms 假成功、超时结果带 tabId、新标签确实开了、快页回 tabId/fromAppPage，7 项）
 * 48. scripts/verify-privacy-check.js（隐私自检判定引擎：五档各一例、矛盾即可疑、`truth=null` 一律测不到且不许拿观察值顶替、高熵版本号取不到即测不到、语言归一后比对、时区与地区双向对照、像素比不一致即可疑、报告默认脱敏（真实值与身份面观察值一并隐藏）、泄露与稳定画布的判定、报告里不许出现绝对化措辞与百分制评分、模块保持纯逻辑、报告 JSON 字段固定，每项都带「能不能修」与原因（可修四项、不可修必须说清为什么），37 项；纯 Node，不启动 Electron）
 * 49. scripts/verify-net-terms.js（接入外壳：词表纯字符串模块与三档身份、auto 推断（老用户 custom / 干净机器 campus）、custom 逐字冻结、校园与单位不许留「代理」等旧术语、**全渲染层语料全集换词零残留**、单位档只是同表的第二个标签（词条不许分叉）、缺词抛错不回退、uiStore 真写读回、两个 IPC 只碰偏好、三段式只在非 custom 生效且可原样搬回、动态句子换词零残留、三处接线齐全、外壳（地址栏/状态条/提示）也换词、关于页事实陈述与 GPL 声明豁免换词，29 项；纯 Node，不启动 Electron）
 * 50. scripts/verify-extensions.js（扩展装载：manifest 解析与 i18n、能力评级、权限按用途分组与装载失败中文化（E1-3）、ZIP/CRX 解包与目录穿越防护、管理器安装/启停/删除/更新复用条目、索引损坏时备份并拒绝覆盖、夹具与产品同用 session.extensions.* 新命名空间，30 项；纯 Node，不启动 Electron）
 * 51. scripts/verify-extensions-wiring.js（扩展接线：分区元素与导航配套、settings.js 调用的 nyx 接口都在 preload、preload 声明的扩展通道都在主进程注册、扩展管理器只面向普通分区，8 项；纯 Node，不启动 Electron）
 * 52. scripts/verify-extensions-startup.js（扩展启动自检：隔离 profile 预置扩展后真实启动主程序，核对主窗口、普通分区装载、隐私分区零扩展、索引仍为启用、子进程环境已清 ELECTRON_RUN_AS_NODE，10 项）
 * 53. scripts/verify-extensions-e2e.js（扩展注入 e2e：MV2/MV3 内容脚本真的注入页面、隐私分区零扩展且页面不被改写、停用后不再注入，7 项；必须由 Electron 二进制执行）
 * 54. scripts/verify-media-collector.js（本页媒体收集：采集脚本只读页面、地址补全与去重、drop 有理由、文件名能落 Windows、种类兜底、排序与截断、筛选与汇总、坏输入兜住、接线三条通道、保存按 URL 绑定落点且只在 done 后算成功、取图前的私网/元数据/重定向安检、预览只在用户点击时取「分」且要求 userInitiated，18 项；纯 Node）
 * 55. scripts/verify-fullshot.js（整页长截图：尺寸上限与截断交代、量不出就拒绝、总量超限按比例缩、文件名与提示、量尺寸脚本只读、主进程先弹框再截且只摘自己挂的调试通道、界面三处接线，11 项；纯 Node）
 * 56. scripts/verify-page-tools.js（页面环境能力层：默认设置不发任何 CDP 命令、通道晚到仍能把视口下发下去、通道始终不就绪给结论不抛异常且等待有上限、限速与禁用 JS 也算需要 CDP、UA 走原生接口、旧 toolbox 不被钉死、实现顺序约束，27 项；纯 Node）
 * 57. scripts/verify-extensions-toolbar.js（扩展工具栏入口：MV3/MV2 的 action 解析、图标多尺寸取最大并回落 manifest.icons、没有 action 时四字段全空、弹窗与选项页路径不许逃出扩展目录、主进程两条通道与普通分区沙箱窗口、只在自己源里导航、失败留痕、安全角色表登记、界面异步清单与首字母兜底、老索引补读 manifest，16 项；纯 Node）
 * 58. scripts/verify-i18n.js（界面语言骨架与落地：语言包键集合一致、缺键必须可见、英文包不许有中文、设置页 data-i18n* 全覆盖、{n} 占位符与漏传保留、富文本白名单、属性型文案（含 aria-label）、短词走 tr()、小页面（起始页/空白页/下载中心/地址建议/书签三件套/首装引导）键不被漏用且中文兜底逐字一致、各页面脚本兜底跟包内中文一致且不许残留中文、自检摘要与基准行不许挂 data-i18n（结果不被语言切换覆盖），47 项；纯 Node）
 * 59. scripts/verify-proxy-l10n.js（代理中心中英对照表：210 条中文串全部在表里且无死键、每条都被 PC(...) 包住、六张标签表用 getter、页面脚本顺序、语言变更事件接线、英文/中文/未知串/漏传占位符/脏 locale 五种取词行为，15 项；纯 Node）
 * 60. scripts/verify-toolbox-l10n.js（工具箱中英对照表：227 条纯文本短句在表里且无死键、每处都被 TB(...) 包住、未翻译预算 ≤140、脚本顺序、语言广播触发整块重铺、五种取词行为，13 项；纯 Node）
 * 61. scripts/verify-script-policy.js（脚本执行策略：三档 × HTTPS/HTTP 判定、站点例外优先于档位、子域最长匹配、本机页面不参与、脏数据兜底、名单增删与多行文本坏行给行号、建标签时落成 webPreferences.javascript、设置页与 preload 接线，18 项；纯 Node）
 * 62. scripts/verify-media-hls.js（媒体 HLS 清单解析：master 变体与相对地址、码率选择、分片与时长、直播判定、AES-128 与 key 轮换、DRM 三连拒绝、缺省 IV 按序号大端、BYTERANGE、>5000 段拒绝、副字幕轨、计划文案不含密钥、纯逻辑不碰网络磁盘，16 项；纯 Node）
 * 63. scripts/verify-media-tasks.js（媒体下载调度：并发 4 条上限、失败按 400/1200/3000 重试且 403/404/410 一次不重试、取消不再派发、进度只增不减、字节带「~」、四种中文收尾、run 抛异常按可重试、纯逻辑不碰网络磁盘，17 项；纯 Node）
 * 64. scripts/verify-media-download.js（媒体下载落盘：文件名净化、4 GB 确认、分段临时文件、乱序并发按序号合并、失败与取消清掉残留、空分片与写盘失败都不冒充成功、不碰 Electron 与网络，16 项；纯 Node）
 * 65. scripts/verify-media-fetch.js（媒体取数层：Range 头与三种 BYTERANGE 写法、隐式起点、站点安检、八种失败说法、密钥失败单独一类、五条 IPC 与隐私拒绝、合约守卫，34 项；纯 Node）
 * 66. scripts/verify-media-crypto.js（媒体解密层：密钥长度判据、IV 三来源、node:crypto 已知向量加解密、坏密钥的中文原因、只依赖 node:crypto，21 项；纯 Node）
 * 67. scripts/verify-media-e2e.js（媒体下载真机 e2e：本机源起 Electron，HLS 六段逐字节、进度单调、取消无残留、DASH 带初始化段、AES-128 解密成明文、BYTERANGE 三段同文件、码率可选、单文件索引按区间取、字幕拼成一份 vtt、防盗链放行与 403 中文原因，23 项；起 Electron，可用 --exe 跑已发布产物）
 * 68. scripts/verify-media-history.js（下载历史：字段整理、同路径去重、上限 50、隐私模式不写、两条 IPC 与界面接线，18 项；纯 Node）
 * 69. scripts/verify-dash.js（DASH 清单解析：SegmentTemplate/SegmentTimeline/SegmentList/SegmentBase、四层 BaseURL、直播与 DRM 拒绝、单文件索引与 indexRange、多段清单按顺序拼接与编码不一致必拒、SegmentList 产分片与 mediaRange、$$ 转义、presentationTimeOffset、开区间 mediaRange 与「多段都不写区间」必须明确拒绝、主进程接线守卫，45 项；纯 Node）
 * 70. scripts/verify-sidx.js（fMP4 分片索引：手工拼 sidx 盒的 v0/v1、first_offset、baseOffset 只加一次、分层索引递归展开与混排拒绝、截断与零引用、>5000 段、toByteRanges 形状，26 项；纯 Node）
 * 71. scripts/verify-env-knobs.js（调试旋钮门控：打包后 20 个 NYX_* 一个不认、NYX_VERIFY=1 才放行、敏感值脱敏、诊断页四件套与两个语言包接线，18 项；纯 Node）
 * 72. scripts/verify-ipc-capability.js（IPC 能力分级：网页标签只放页面上下文那 6 条、外壳与设置页全放行但排除页面通道、五个浮层各只放自己那一小块、引导/动画/自检页一律拒、认不出出处一律拒；再用每个 preload 里真实出现的通道做交叉校验，证明分级不会打断功能，21 项；纯 Node）
 * 73. scripts/verify-installer-gate.js（安装器 e2e 日常门禁：e2e 脚本支持 --cross/--from、四条链路齐、发版侧会跑、夜间链路与计划任务默认不提权、最近一次结论是通过且不超过 14 天、当前版本包与旧基线都在、能判定是否提权；`--run` 或 NYX_INSTALLER_E2E=1 才真跑，13 项通过 + 1 项按策略跳过（跳过项不计入通过数）；纯 Node）
 * 74. scripts/verify-packaged-provenance.js（交付物断言：从 app.asar 里抽出源码与 package.json，证明「包里跑的就是审计过的那份代码」——代码级 sandbox:false 必须为 0（注释单独列）、sandbox:true 处数与源码一致、版本号与工作区一致、main.js 与工作区 sha256 相等、包内 src/ 每个文件逐个比（只有注释行不同会单列，且该豁免自带反例）、已安装目录同样检查，13 项；纯 Node）
 * 75. scripts/verify-accessibility.js（无障碍实测：真起 Electron 打开外壳与设置页，用 CDP 取可访问性树——可交互控件必须念得出名字、图标按钮要念出词而不是符号（⟳ ✕ ☆ 这类必须给 aria-label）、没有「无角色却可聚焦」、标题层级 1–6、连按 5 次 Tab 焦点落在新的可朗读元素上、焦点元素必须有可见焦点环（WCAG 2.4.7）、设置页可见文字对比度不低于 AA（WCAG 1.4.3，正文 4.5 / 大字 3），17 项；必须由 Electron 运行）
 * 76. scripts/verify-risk-chain.js（风险组合链：协议白名单与拦截列表合成一个决策，优先级为 协议 > 站点放行 > 拦截列表，且全仓只有一个 onBeforeRequest，13 项；纯 Node）
 * 77. scripts/verify-blocklist.js（拦截列表：ABP 子集与 hosts 的解析、$ 选项与坏行必须报出、域名与子域匹配、路径通配、@@ 例外优先、合并去重、中文结论，设置页档位与站点放行的接线与落盘失败分支，拦截明细的脱敏与聚合，自定义列表的导入/启停/删除/导出与落盘失败，判定快路径，96 项；纯 Node）
 * 78. scripts/verify-blocker-e2e.js（拦截引擎真机：起 Electron 开一个真标签发一次真实广告域请求，用 CDP 的 Network.loadingFailed 证明「标准档被取消且原因是 ERR_BLOCKED_BY_CLIENT」、放行后立刻不再被取消、移除放行又恢复拦截、明细记下主机且不含查询串、清空后归零、自定义列表导入后进合并索引且停用即退出，26 项；起 Electron，断网也不会假红）
 * 79. scripts/verify-privacy-fix.js（自检一键修复：可修项与自检声明一致、规划器只产出三种动作且都带步骤、已是目标状态时拒绝乱改、不可修项统一拒绝、主进程切模式必过 ack 闸门、失败回中文原因并落诊断、界面只在可修项上放按钮且不自动重跑自检；分组重跑只判一组、修复历史只留五字段且导出不含真值、界面不许调用不存在的 toast()，27 项；纯 Node，不启动 Electron）
 * 80. scripts/verify-privacy-fix-e2e.js（一键修真机：真起 Electron 打开设置页跑完整自检、C1 确认后没有代理内核时如实失败且历史记 ok:false、取消则什么都不改、A4 改语言成功、分组重跑只判一组、导出文件不含真值与 UA/IP，25 项；自起 Electron，需要单实例锁空闲）
 * 81. scripts/verify-clipboard-link.js（剪贴板链接：整段就是链接才认、带文字的、超长、内网地址一律不认，托盘打开与粘贴即开共用同一套判定，32 项；纯 Node）
 * 82. scripts/verify-shortcuts.js（快捷键可绑：格式校验、系统保留组合不让抢、改完真重注册、界面把"实际生效的键"说出来，26 项；纯 Node）
 * 83. scripts/verify-protocol-open.js（nyx:// 协议：只认 open，目标只许 http/https，坏参数一律拒并给中文原因，18 项；纯 Node）
 * 84. scripts/verify-idle-close.js（隐私闲置自动关闭：到点才关、下载中不关、放声音不关、有人操作就续命，19 项；纯 Node）
 * 85. scripts/verify-open-on-demand-e2e.js（按需打开真机：改快捷键真的重注册、剪贴板里是链接才开新标签、页面拿不到原生入口，19 项；自起 Electron）
 * 86. scripts/verify-accept-e2e.js（验收级真机：冷启动与二次实例递 nyx://、隐私闲置到点关闭且有人操作不关、关窗留托盘 / 关窗即退出、真按一次恐慌清场键看进程退出；关窗行为与真实滚轮，34 项；自起 Electron，需单实例锁空闲）
 *
 * 行为约定：
 *   - 每个脚本跑在独立子进程里，stdio 直通（输出不捕获、不吞），一个失败不影响后续；
 *   - 跑每个脚本前先清理本仓库遗留的 Electron 进程，避免上一轮窗口占着单实例锁；
 *     只按「可执行文件完整路径」精确匹配本仓库的两个 exe：
 *       <仓库>\node_modules\electron\dist\electron.exe
 *       <仓库>\dist\win-unpacked\Nyx.exe
 *     **绝不**按进程名杀，因此不会误杀已安装的 D:\Nyx\Nyx.exe、VSCode、Trae 等。
 *   - 最后输出中文汇总，任一脚本失败 → 总退出码 1；全部通过（或有跳过）→ 0。
 *
 * 用法：
 *   npm run verify
 *   node scripts/verify-all.js
 *
 * 零第三方依赖，只用 Node 内置模块 + 系统自带 PowerShell（取进程路径）与 taskkill。
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** 本仓库允许清理的两个 Electron 可执行文件（完整路径精确匹配） */
const OWN_EXECUTABLES = [
  path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
  path.join(ROOT, 'dist', 'win-unpacked', 'Nyx.exe'),
].map((p) => path.resolve(p));

/**
 * 本次回归自己 spawn 出来的子进程 PID（每跑一个脚本往里加一个）。
 *
 * 为什么不信"基线快照"：那只挡住"开跑前就存在"的进程，回归跑起来之后你另开的
 * dist 实例照样会被杀。审计实机复测过——19:07 开跑、19:07:52 起一个隔离实例，
 * 19:10 第一个脚本收尾时它被清理掉了。所以改成记自己的根 PID，再顺着
 * ParentProcessId 找子孙：只可能命中"我们起的"，别的实例连关系都没有。
 */
const SPAWNED_ROOTS = new Set();

/** 开跑前就存在的进程：留作日志对照，不参与"要不要杀"的判断 */
const BASELINE_PIDS = new Set(
  listProcesses()
    .map((proc) => Number(proc.ProcessId))
    .filter((pid) => Number.isInteger(pid) && pid > 0),
);

/** 回归步骤：顺序、各自超时（留足余量，正常耗时约 40s / 40s / 5s / 20s） */
const STEPS = [
  {
    label: '地址栏建议回归',
    script: 'verify-address-suggest.js',
    items: '68 项',
    timeoutMs: 240000,
  },
  {
    label: '界面体验回归',
    script: 'verify-ui-polish.js',
    items: '150 项',
    timeoutMs: 360000,
  },
  {
    label: '出站链路守卫',
    script: 'verify-link-guard.js',
    items: '14 项',
    timeoutMs: 60000,
  },
  {
    label: '下载链路回归',
    script: 'verify-downloads.js',
    items: '16 项',
    timeoutMs: 60000,
  },
  {
    label: '图形性能策略',
    script: 'verify-gpu-policy.js',
    items: '15 项',
    timeoutMs: 60000,
  },
  {
    label: '安全基线对照',
    script: 'verify-security-baseline.js',
    items: '20 项',
    timeoutMs: 60000,
  },
  {
    label: '外壳防护基线',
    script: 'verify-security-switches.js',
    items: '19 项',
    timeoutMs: 60000,
  },
  {
    label: '录屏检测回归',
    script: 'verify-screen-watch.js',
    items: '14 项',
    timeoutMs: 60000,
  },
  {
    label: '动作通道回归',
    script: 'verify-agent-dispatch.js',
    items: '24 项',
    timeoutMs: 60000,
  },
  {
    label: '页面读取回归',
    script: 'verify-page-reader.js',
    items: '34 项',
    timeoutMs: 60000,
  },
  {
    label: 'agent 审计回归',
    script: 'verify-agent-audit.js',
    items: '17 项',
    timeoutMs: 60000,
  },
  {
    label: 'agent 站点授权回归',
    script: 'verify-agent-sites.js',
    items: '36 项',
    timeoutMs: 60000,
  },
  {
    label: 'agent 接入模式回归',
    script: 'verify-agent-mode.js',
    items: '16 项',
    timeoutMs: 60000,
  },
  {
    label: '页面摘要回归',
    script: 'verify-page-digest.js',
    items: '34 项',
    timeoutMs: 60000,
  },
  {
    label: '标签生命周期回归',
    script: 'verify-tab-lifecycle.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  {
    label: '标签休眠回归',
    script: 'verify-tab-sleep.js',
    items: '10 项',
    timeoutMs: 240000,
  },
  {
    label: '断网判定回归',
    script: 'verify-network-state.js',
    items: '10 项',
    timeoutMs: 60000,
  },
  {
    label: '离线页面缓存',
    script: 'verify-page-cache.js',
    items: '67 项',
    timeoutMs: 60000,
  },
  {
    label: '运行时兼容',
    script: 'verify-runtime-compat.js',
    items: '10 项',
    timeoutMs: 60000,
  },
  {
    label: '发版门禁接线',
    script: 'verify-release-gate.js',
    items: '52 项',
    timeoutMs: 60000,
  },
  {
    label: '代码签名',
    script: 'verify-signing.js',
    items: '38 项',
    timeoutMs: 60000,
    /** 没打签名包时只跑静态守卫（脚本自己会打印「跳过真实签名检查」） */
    args: ['--no-artifact'],
  },
  {
    label: 'agent 改设置回归',
    script: 'verify-agent-settings.js',
    items: '34 项',
    timeoutMs: 60000,
  },
  {
    label: '打包产物冒烟',
    script: 'verify-packaged-smoke.js',
    items: '13 项',
    timeoutMs: 240000,
    /** 依赖解包产物：不存在就跳过（跳过不算失败） */
    requires: path.join(ROOT, 'dist', 'win-unpacked', 'Nyx.exe'),
    skipHint: '请先 npm run dist:dir',
  },
  {
    label: '进程可辨识回归',
    script: 'verify-process-args.js',
    items: '11 项',
    timeoutMs: 60000,
  },
  {
    label: '网络面板跟随回归',
    script: 'verify-toolbox-follow.js',
    items: '13 项',
    timeoutMs: 60000,
  },
  {
    label: 'agent 状态灯回归',
    script: 'verify-agent-lamp.js',
    items: '11 项',
    timeoutMs: 60000,
  },
  {
    label: '工具栏回归',
    script: 'verify-toolbar.js',
    items: '11 项',
    timeoutMs: 60000,
  },
  {
    label: '动效档位回归',
    script: 'verify-motion.js',
    items: '8 项',
    timeoutMs: 60000,
  },
  {
    label: '首次引导回归',
    script: 'verify-onboard.js',
    items: '14 项',
    timeoutMs: 60000,
  },
  {
    label: '首次引导 e2e',
    script: 'verify-onboard-e2e.js',
    items: '8 项',
    timeoutMs: 240000,
  },
  {
    label: 'agent 接入说明回归',
    script: 'verify-agent-doc.js',
    items: '9 项',
    timeoutMs: 60000,
  },
  {
    label: '主题回归',
    script: 'verify-themes.js',
    items: '7 项',
    timeoutMs: 60000,
  },
  {
    label: '外壳导航守卫回归',
    script: 'verify-shell-guard.js',
    items: '13 项',
    timeoutMs: 60000,
  },
  {
    label: '更新通道准入回归',
    script: 'verify-update-policy.js',
    items: '10 项',
    timeoutMs: 60000,
  },
  {
    label: '更新签名回归',
    script: 'verify-update-signature.js',
    items: '17 项',
    timeoutMs: 60000,
  },
  {
    label: '隐私指纹面回归',
    script: 'verify-privacy-surface.js',
    items: '84 项',
    timeoutMs: 60000,
  },
  {
    label: 'IPC 发送方校验回归',
    script: 'verify-ipc-guard.js',
    items: '10 项',
    timeoutMs: 60000,
  },
  {
    label: '本地接口鉴权回归',
    script: 'verify-http-api-auth.js',
    items: '9 项',
    timeoutMs: 60000,
  },
  {
    label: '安全审计 P2 批次回归',
    script: 'verify-audit-p2.js',
    items: '17 项',
    timeoutMs: 60000,
  },
  {
    label: '站点设备权限回归',
    script: 'verify-permissions.js',
    items: '22 项',
    timeoutMs: 60000,
  },
  {
    label: '模式切换缓存回归',
    script: 'verify-switch-cache.js',
    items: '21 项',
    timeoutMs: 60000,
  },
  {
    label: '标签停靠回归',
    script: 'verify-tab-park.js',
    items: '26 项',
    timeoutMs: 60000,
  },
  {
    label: '切换动画回归',
    script: 'verify-transition.js',
    items: '20 项',
    timeoutMs: 60000,
  },
  {
    label: '急停快捷键回归',
    script: 'verify-agent-stop.js',
    items: '12 项',
    timeoutMs: 60000,
  },
  {
    label: 'agent 导航预算回归',
    script: 'verify-navigate-budget.js',
    items: '24 项',
    timeoutMs: 60000,
  },
  {
    label: '界面字号档位回归',
    script: 'verify-font-scale.js',
    items: '15 项',
    timeoutMs: 60000,
  },
  {
    label: '应用页导航预算 e2e',
    script: 'verify-navigate-budget-e2e.js',
    items: '7 项',
    timeoutMs: 180000,
  },
  {
    label: '隐私自检判定引擎回归',
    script: 'verify-privacy-check.js',
    items: '37 项',
    timeoutMs: 60000,
  },
  {
    label: '接入外壳回归',
    script: 'verify-net-terms.js',
    items: '29 项',
    timeoutMs: 60000,
  },
  {
    label: '扩展装载与启停回归',
    script: 'verify-extensions.js',
    items: '31 项',
    timeoutMs: 120000,
  },
  {
    label: '扩展接线回归',
    script: 'verify-extensions-wiring.js',
    items: '8 项',
    timeoutMs: 60000,
  },
  {
    label: '扩展启动自检',
    script: 'verify-extensions-startup.js',
    items: '11 项',
    timeoutMs: 180000,
  },
  {
    label: '扩展注入 e2e',
    script: 'verify-extensions-e2e.js',
    items: '7 项',
    // 这个脚本自己就调 app/BrowserWindow，必须由 Electron 二进制跑；
    // 用 node 跑会在 require('electron') 处拿到路径字符串，一上来就崩。
    runner: 'electron',
    timeoutMs: 180000,
  },
  {
    label: '本页媒体收集',
    script: 'verify-media-collector.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  {
    label: '整页长截图',
    script: 'verify-fullshot.js',
    items: '11 项',
    timeoutMs: 60000,
  },
  {
    label: '页面环境能力层',
    script: 'verify-page-tools.js',
    items: '27 项',
    timeoutMs: 60000,
  },
  {
    label: '扩展工具栏入口',
    script: 'verify-extensions-toolbar.js',
    items: '16 项',
    timeoutMs: 60000,
  },
  {
    label: '界面语言骨架',
    script: 'verify-i18n.js',
    items: '47 项',
    timeoutMs: 60000,
  },
  {
    label: '代理中心中英对照表',
    script: 'verify-proxy-l10n.js',
    items: '15 项',
    timeoutMs: 60000,
  },
  {
    label: '工具箱中英对照表',
    script: 'verify-toolbox-l10n.js',
    items: '13 项',
    timeoutMs: 60000,
  },
  {
    label: '脚本执行策略',
    script: 'verify-script-policy.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体 HLS 解析',
    script: 'verify-media-hls.js',
    items: '16 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体下载调度',
    script: 'verify-media-tasks.js',
    items: '17 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体下载落盘',
    script: 'verify-media-download.js',
    items: '16 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体取数与接线',
    script: 'verify-media-fetch.js',
    items: '34 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体 AES-128 解密',
    script: 'verify-media-crypto.js',
    items: '21 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体下载真机 e2e',
    script: 'verify-media-e2e.js',
    runner: 'electron',
    items: '23 项',
    // 单跑约 85 秒（HLS + DASH + AES + BYTERANGE + 码率 + 单文件索引 + 字幕 + 防盗链七类用例）；
    // 全量回归里机器被前面的脚本压得很重，给足余量，
    // 真挂死由脚本自己的 200 秒看门狗报「卡在哪个阶段」。
    timeoutMs: 300000,
  },
  {
    label: '媒体下载历史',
    script: 'verify-media-history.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  {
    label: '媒体 DASH 解析',
    script: 'verify-dash.js',
    items: '45 项',
    timeoutMs: 60000,
  },
  {
    label: 'fMP4 分片索引',
    script: 'verify-sidx.js',
    items: '26 项',
    timeoutMs: 60000,
  },
  {
    label: '调试旋钮门控',
    script: 'verify-env-knobs.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  {
    label: 'IPC 能力分级',
    script: 'verify-ipc-capability.js',
    items: '21 项',
    timeoutMs: 60000,
  },
  {
    label: '安装器 e2e 日常门禁',
    script: 'verify-installer-gate.js',
    items: '15 项',
    timeoutMs: 60000,
  },
  {
    // 2026-11-28 审计整改：包能启动不等于包里是收口后的代码。
    // 1.21.1 的包 sandbox 是关的，而冒烟 13/13 全绿——所以单开这一道。
    label: '交付物断言（包内代码 = 审计对象）',
    script: 'verify-packaged-provenance.js',
    // 2026-12-05：main.js 从「长度差 <1%」改成 sha256 相等，并新增「src/ 下每个文件逐个比」
    // 与「注释豁免自带反例」两项——长度近似会被"只重打 main.js"绕过去。
    // 项数是声明的上限：开发期包比源码旧时 7b 会显式跳过（12 通过 + 1 跳过），
    // 脚本自己会打印跳过原因；发版路径（NYX_RELEASE_CHECK=1）下它必须全绿。
    items: '13 项（不一致时 1 项跳过）',
    timeoutMs: 60000,
  },
  {
    // 2026-11-28 收口：无障碍此前只做过"可算的部分"，这一项是真的起 Electron、
    // 打开外壳与设置页、用 CDP 取可访问性树，再按 Tab 走一遍焦点顺序。
    label: '无障碍实测（可访问性树与焦点顺序）',
    script: 'verify-accessibility.js',
    // 2026-12-05 新增：图标按钮的内容是符号（⟳ ✕ ☆），Chromium 的名字计算里
    // 内容优先于 title，读屏会念「⟳」——要求这类按钮显式给念得懂的 aria-label；
    // 再加三项：键盘焦点必须有可见焦点环（2.4.7），设置页可见文字对比度不低于 AA（1.4.3），
    // 折叠卡片的 aria-expanded 形状正确且真按 Enter / 空格能翻转（读屏要能念对状态）。
    items: '19 项',
    // 注意：这里**不能**写 runner: 'electron'。这个脚本自己就 spawn 一个
    // node_modules/electron/dist/electron.exe 再走 CDP，用 Electron 去跑它等于
    // 套两层 Electron，全量里会卡住直到超时（单跑 69 秒、全量里 300s / 600s 都被撞过）。
    timeoutMs: 600000,
  },
  // 2026-12-05（1.22 M1 T1.1）：组合链改造。协议风控行为不变，新增「站点放行 → 拦截列表」
  // 两段合成，优先级为 协议 > 放行名单 > 拦截列表；并静态钉住「全仓只有一个 onBeforeRequest」。
  {
    label: '风险组合链（协议 > 放行 > 列表）',
    script: 'verify-risk-chain.js',
    items: '13 项',
  },
  // 2026-12-05（1.22 M1 T1.2）：拦截列表解析。只认 ABP 的一个子集，不支持的写法
  // （元素隐藏、正则、域名通配）必须进 badLines 报出来——静默丢弃会让用户以为已经拦住了。
  {
    label: '拦截列表解析与匹配',
    script: 'verify-blocklist.js',
    items: '96 项',
  },
  // 2026-12-05（1.22 M1 T1.3）：真机验证档位与站点放行。判据是 CDP 的
  // Network.loadingFailed 里出现 ERR_BLOCKED_BY_CLIENT——纯函数证明不了监听器真的挂上了。
  // 这一步不能写 runner: 'electron'：脚本自己 spawn electron.exe，套两层会挂到超时。
  {
    label: '拦截引擎真机（档位 / 放行 / 持久化）',
    script: 'verify-blocker-e2e.js',
    items: '26 项',
    timeoutMs: 180000,
  },
  {
    label: '自检一键修复（只改设置 + 切模式要确认）',
    script: 'verify-privacy-fix.js',
    items: '27 项',
    timeoutMs: 60000,
  },
  {
    label: '自检一键修真机（真起 Electron 点按钮、回答确认框、导出历史）',
    script: 'verify-privacy-fix-e2e.js',
    items: '25 项',
    timeoutMs: 240000,
  },
  // 2026-12-07（1.22 M3「按需打开」第一项）：剪贴板里那条链接能不能开。
  // 判定是纯函数（22 项），另外 10 项静态锁住"三个入口共用一套判定、粘贴不抢输入、关窗行为可关"。
  {
    label: '剪贴板链接（托盘打开 / 粘贴即开共用判定）',
    script: 'verify-clipboard-link.js',
    items: '32 项',
    timeoutMs: 60000,
  },
  // 2026-12-07（1.22 M3 第二项）：快捷键能不能改成自己的。
  // 19 项纯函数（格式/保留组合）+ 7 项静态接线（校验→落盘→重注册→托盘文案跟着变）。
  {
    label: '快捷键可绑（格式校验 + 实际生效的键要说出来）',
    script: 'verify-shortcuts.js',
    items: '26 项',
    timeoutMs: 60000,
  },
  // 2026-12-07（1.22 M3 第三项）：系统递过来的 nyx://open 只认一个动作，目标只许 http/https。
  // 入口是系统级的（任何程序都能弹一条过来），所以"认什么"必须钉在纯函数里测。
  {
    label: 'nyx:// 协议入口（只认 open，目标只许 http/https）',
    script: 'verify-protocol-open.js',
    items: '18 项',
    timeoutMs: 60000,
  },
  // 2026-12-07（1.22 M3 第四项）：隐私模式闲置太久自动关；下载中/放声音时不关。
  // 判定是纯函数，七种情形逐个钉死，另一半点检查主进程接线与文案。
  {
    label: '隐私闲置自动关闭（下载中与放声音时不关）',
    script: 'verify-idle-close.js',
    items: '19 项',
    timeoutMs: 60000,
  },
  // 2026-12-07（1.22 M3 收尾）：真机点一遍「按需打开」——改快捷键真的重注册、剪贴板里有链接才开新标签。
  // 托盘菜单项点不了（Tray 不走 CDP）、nyx:// 冷启动要打包版、隐私闲置要真进隐私模式，
  // 这三条在脚本头部的「边界」里写明，由对应纯函数脚本覆盖。
  {
    label: '按需打开真机（改快捷键 / 粘贴即开 / 接口不外露）',
    script: 'verify-open-on-demand-e2e.js',
    items: '19 项',
    timeoutMs: 180000,
  },
  // 2026-12-07（1.22.0 验收加固）：把手工验收里"看起来只能人手/打包版"的 C–F 变成自动断言——
  // 冷启动与二次实例递 nyx://、隐私闲置到点关闭 + 有人操作不关（含 1.22.1 的真实滚轮）、
  // 关窗留托盘 / 关窗即退出、隐私模式关窗真退出、真按一次恐慌清场键看进程退出。
  // 协议**注册**与托盘菜单**点击**仍只能人工，见脚本头部边界。
  {
    label: '验收级真机（协议 / 隐私闲置与滚轮 / 关窗行为 / 按一次清场键）',
    script: 'verify-accept-e2e.js',
    items: '34 项',
    timeoutMs: 420000,
  },
];

function nowMs() {
  return Date.now();
}

/** Electron 二进制路径：纯 Node 下 require('electron') 返回的就是 exe 的绝对路径 */
function electronBinary() {
  try {
    const value = require('electron');
    return typeof value === 'string' && value ? value : '';
  } catch {
    return '';
  }
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * 取进程列表（PID / 名称 / 完整路径）。
 * 用 PowerShell 的 Win32_Process 拿 ExecutablePath；结果用 Base64(UTF8) 回传，
 * 避免控制台代码页把路径里的中文毁掉。取不到就返回空数组 —— 宁可不清理，也不按名字乱杀。
 */
function listProcesses() {
  const command = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='electron.exe' or Name='Nyx.exe'\" | Select-Object ProcessId, Name, ExecutablePath)",
    'if ($procs.Count -gt 0) {',
    '  $json = ConvertTo-Json -InputObject $procs -Compress',
    '  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))',
    '}',
  ].join('\n');

  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return [];

  const line = String(result.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  if (!line) return [];
  try {
    const parsed = JSON.parse(Buffer.from(line, 'base64').toString('utf8'));
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/**
 * 从"我们自己 spawn 的根 PID"出发，顺着 ParentProcessId 收出整棵进程树的 PID 集合。
 * 单独抽出来是为了能被断言直接喂假数据测（不用真起进程）。
 * @param {Array<{ProcessId:number, ParentProcessId:number}>} procs
 * @param {Iterable<number>} roots
 * @returns {Set<number>}
 */
function collectOwnedPids(procs, roots) {
  const owned = new Set();
  for (const pid of roots) {
    const n = Number(pid);
    if (Number.isInteger(n) && n > 0) owned.add(n);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const proc of procs || []) {
      const ppid = Number(proc && proc.ParentProcessId);
      const pid = Number(proc && proc.ProcessId);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      if (owned.has(pid)) continue;
      if (owned.has(ppid)) {
        owned.add(pid);
        grew = true;
      }
    }
  }
  return owned;
}

/**
 * 结束本次回归自己 spawn 出来的 Electron 进程。
 * 只匹配完整路径（大小写不敏感），绝不按进程名杀；**而且只碰自己那一棵树**：
 * 从 SPAWNED_ROOTS（本次 spawn 的子脚本 PID）出发，顺着 ParentProcessId 收子孙，
 * 命中的才杀。并行跑的审计实例、人工开的 dist 实例与我们没有父子关系，不会被碰。
 *
 * 代价（如实写在注释里）：上一次回归崩掉后**留在机器上**的残留进程不会被这里清掉，
 * 因为没有人能证明它是"我们起的"。真要清就人工按完整路径关，或者跑一次
 * `NYX_VERIFY_CLEAN_ALL=1`（明确表示"这台机器上的本仓库实例都可以关"）。
 */
function cleanupLeftovers(tag) {
  if (String(process.env.NYX_VERIFY_NO_CLEANUP || '') === '1') {
    console.log(`[回归] ${tag}：NYX_VERIFY_NO_CLEANUP=1，跳过清理`);
    return 0;
  }
  const allow = new Set(OWN_EXECUTABLES.map((p) => p.toLowerCase()));
  const procs = listProcesses();
  const cleanAll = String(process.env.NYX_VERIFY_CLEAN_ALL || '') === '1';
  const owned = collectOwnedPids(procs, SPAWNED_ROOTS);

  const killed = [];
  for (const proc of procs) {
    const exePath = String(proc.ExecutablePath || '');
    if (!exePath) continue;
    if (!allow.has(path.resolve(exePath).toLowerCase())) continue;
    const pid = Number(proc.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!cleanAll && !owned.has(pid)) continue;
    // /T 连带子孙进程（renderer / gpu / utility），/F 强制结束
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 15000,
    });
    killed.push(`${proc.Name}(${pid})`);
  }

  if (killed.length) {
    console.log(`[回归] ${tag}：已清理本次回归自己起的进程 ${killed.join('、')}`);
  }
  return killed.length;
}

function runStep(step, index, total) {
  const first = runStepOnce(step, index, total);
  if (first.status === 'passed' || first.status === 'skipped') return first;
  if (first.reason === '脚本不存在' || first.reason.startsWith('超时（')) return first;

  // 一次重试，只为把「环境抖动」和「功能真的坏了」分开。
  //
  // 有实测依据：本机可用物理内存掉到 3 GB 上下时，第二个启动 Electron 的步骤
  // 会偶发 `CDP 调用超时：Runtime.enable / Runtime.evaluate`（同一脚本单跑必过，
  // 换台机器/隔几分钟也必过）。命令串本身没变、断言一条没动——重试一次还红，
  // 就按真失败报，绝不把两次失败说成通过。
  console.log('');
  console.log(`[回归] [${index}/${total}] 首次失败（${first.reason}），干净环境重试一次`);
  const second = runStepOnce(step, index, total);
  if (second.status === 'passed') {
    return { status: 'passed', ms: first.ms + second.ms, reason: '', retried: true };
  }
  return { status: 'failed', ms: first.ms + second.ms, reason: `重试后仍失败：${second.reason}`, retried: true };
}

function runStepOnce(step, index, total) {
  const scriptPath = path.join(__dirname, step.script);
  console.log('');
  console.log(`[回归] [${index}/${total}] ${step.label}（scripts/${step.script}，${step.items}）`);

  if (!fs.existsSync(scriptPath)) {
    console.log(`[回归] [${index}/${total}] 失败：脚本不存在 ${scriptPath}`);
    return { status: 'failed', ms: 0, reason: '脚本不存在' };
  }

  // 上一轮残留的窗口会占用单实例锁 / 端口，先清干净再跑
  cleanupLeftovers(`[${index}/${total}] 前置清理`);

  const started = nowMs();
  /* 默认用当前 Node 跑；`runner: 'electron'` 的步骤换成 Electron 二进制
   * （脚本自己 require('electron') 拿 app/BrowserWindow/session 的那种）。
   * 红线 10：spawn Electron 前必须删掉 ELECTRON_RUN_AS_NODE，否则它退化成纯 Node 直接崩。 */
  let command = process.execPath;
  let childEnv = process.env;
  if (step.runner === 'electron') {
    const electronPath = electronBinary();
    if (!electronPath) {
      console.log(`[回归] [${index}/${total}] 失败：找不到 Electron 二进制（请先 npm install）`);
      return { status: 'failed', ms: 0, reason: '找不到 Electron 二进制' };
    }
    command = electronPath;
    childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
  }
  // stdio 直通：子脚本的输出原样打到当前控制台，方便定位失败项
  const result = spawnSync(command, [scriptPath].concat(Array.isArray(step.args) ? step.args : []), {
    cwd: ROOT,
    stdio: 'inherit',
    timeout: step.timeoutMs,
    windowsHide: false,
    env: childEnv,
  });
  const ms = nowMs() - started;

  // 先记下"这是我们起的"再清理：spawnSync 给回的是子脚本自己的 PID，
  // 它拉起的 Electron 是它的子进程，清理时顺着 ParentProcessId 就能认出来。
  if (Number.isInteger(result.pid) && result.pid > 0) SPAWNED_ROOTS.add(result.pid);

  // 无论成败都再清一次，避免子脚本异常退出留下 Electron 进程
  cleanupLeftovers(`[${index}/${total}] 收尾清理`);

  if (result.error && result.error.code === 'ETIMEDOUT') {
    return { status: 'failed', ms, reason: `超时（${Math.round(step.timeoutMs / 1000)}s）` };
  }
  if (result.error) {
    return { status: 'failed', ms, reason: `启动失败：${result.error.message}` };
  }
  if (result.signal) {
    return { status: 'failed', ms, reason: `被信号 ${result.signal} 结束` };
  }
  if (result.status !== 0) {
    return { status: 'failed', ms, reason: `退出码 ${result.status}` };
  }
  return { status: 'passed', ms, reason: '' };
}

function main() {
  const totalStarted = nowMs();
  console.log('[回归] ===== Nyx 一键回归开始 =====');
  console.log(`[回归] 仓库：${ROOT}`);
  console.log(`[回归] 顺序执行 ${STEPS.length} 个验证脚本，单个失败不影响后续`);

  const results = [];
  for (let i = 0; i < STEPS.length; i += 1) {
    const step = STEPS[i];
    const index = i + 1;

    if (step.requires && !fs.existsSync(step.requires)) {
      console.log('');
      console.log(`[回归] [${index}/${STEPS.length}] ${step.label}（${step.items}）`);
      console.log(`[回归] [${index}/${STEPS.length}] 跳过：缺少 ${path.relative(ROOT, step.requires)}，${step.skipHint}`);
      results.push({ step, status: 'skipped', ms: 0, reason: step.skipHint });
      continue;
    }

    const outcome = runStep(step, index, STEPS.length);
    console.log(
      `[回归] [${index}/${STEPS.length}] ` +
        (outcome.status === 'passed'
          ? `通过（${formatDuration(outcome.ms)}）`
          : `失败：${outcome.reason}（${formatDuration(outcome.ms)}）`),
    );
    results.push({ step, ...outcome });
  }

  // 收尾：把整个回归过程中可能遗留的进程再清一遍
  cleanupLeftovers('最终清理');

  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const elapsed = nowMs() - totalStarted;

  console.log('');
  console.log('[回归] ===== 汇总 =====');
  console.log('[回归] 说明：下面「项数」是脚本声明的上限；脚本内部按状态跳过某些项时，会在自己那段输出里打印跳过原因。');
  for (const r of results) {
    const mark = r.status === 'passed' ? '✔ 通过' : r.status === 'failed' ? '✘ 失败' : '— 跳过';
    const tail = r.status === 'passed' ? formatDuration(r.ms) : r.status === 'failed' ? `${r.reason}（${formatDuration(r.ms)}）` : r.reason;
    console.log(`  ${mark}  ${r.step.label.padEnd(8, ' ')}  ${r.step.items.padEnd(6, ' ')}  ${tail}`);
  }
  console.log('');
  console.log(
    `[回归] 共 ${results.length} 个脚本：${passed} 通过 / ${failed} 失败 / ${skipped} 跳过，耗时 ${Math.round(elapsed / 1000)}s`,
  );

  if (failed > 0) {
    console.log('[回归] 结论：有脚本失败，见上方失败项输出。');
    process.exitCode = 1;
    return;
  }
  console.log('[回归] 结论：全部通过（跳过项需先构建解包产物）。');
  process.exitCode = 0;
}

// 只有直接跑这个文件才执行回归；被 require（断言里测 collectOwnedPids）时不动手
if (require.main === module) main();

/* 便于纯逻辑断言直接调用 */
module.exports = { collectOwnedPids };
