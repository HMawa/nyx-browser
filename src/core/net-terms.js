'use strict';

/**
 * 接入外壳文案唯一真源（VPN 接入外壳改造清单 §3）。
 *
 * 为什么要有这个文件：同一句话以前散落在 settings.html、proxy-center.js、main.js 三处，
 * 换一种叫法要改一地三份，漏一处就出现"半新半旧"的界面。这里把词条收成一份表，
 * 三档身份（校园 / 单位 / 自定义）各自取一套，界面只许从 `termsFor()` 拿字，不许自己写死。
 *
 * 三条不可越的边界：
 *   1. 只改字，不改行为——内核、订阅、端口、分流、已有偏好键一律不动。
 *   2. `custom` 一档逐字等于今天的界面：切回它等于回到旧版外观，老用户不会被悄悄改词。
 *   3. 校园 / 单位两档里不出现"代理"二字（合规要求见清单 §5），词条缺字直接抛错，
 *      绝不静默回退到 `custom` 的字——那样会悄悄露出旧术语。
 *
 * 本模块是纯字符串表，不 require electron / fs / path，故界面侧（preload）也能同步取用。
 */

/** 三档身份：校园网络接入 / 单位网络接入 / 自定义服务端（= 今天的界面） */
const IDENTITIES = ['campus', 'enterprise', 'custom'];

/** 「跟随默认」：新装默认 campus、老用户首次升级默认 custom，由 resolveIdentity 决定 */
const IDENTITY_AUTO = 'auto';

/** 干净机器（没有历史配置）的默认身份 */
const DEFAULT_IDENTITY = 'campus';

/** 有历史配置的机器（升级用户）的默认身份 */
const UPGRADE_IDENTITY = 'custom';

const IDENTITY_LABELS = {
  campus: '校园网络接入',
  enterprise: '单位网络接入',
  custom: '自定义服务端',
};

/** 设置页选择器里的一句话说明：只描述"该怎么填"，不替任何机构背书 */
const IDENTITY_NOTES = {
  campus: '按学校网络中心给的说明填写服务端地址与接入配置；具体以学校通知为准。',
  enterprise: '按单位网络管理员给的说明填写服务端地址与接入配置；具体以单位通知为准。',
  custom: '自己配置服务端与订阅，术语与旧版完全一致。',
};

/** 关于页与设置页都要能看到的定位声明（合规：不暗示官方背书） */
const SHELL_STATEMENT =
  'Nyx 是通用网络代理工具：不内置任何学校或单位的地址、标识与配色，也不代表任何机构认可或授权。';

/** 换身份只影响界面，这句话必须让用户看见，避免以为换了网络实现 */
const IDENTITY_SCOPE_NOTE = '换接入方式只改界面叫法与默认文案，不改网络、内核或已有配置。';

/* ---------------------------- 英文（i18n 第二语言） ---------------------------- */

/**
 * 语言与身份的优先级（2026-11-24 定）：
 *   **语言是外层，身份是里层的"用词"**。
 *
 * 也就是说：先把整句按语言包 / 英文表换成英文，再让身份那一层把词换成它自己的叫法。
 * 校园 / 单位两档在英文下同样不许出现 "proxy" 这个旧词（合规要求不随语言变），
 * 只换成英文的 "access channel" / "access component" 一类说法；
 * custom 一档的英文就是普通代理词（Proxy / Subscription / Node），与中文档"逐字等于旧版"同构。
 */
const IDENTITY_LABELS_EN = {
  campus: 'Campus network access',
  enterprise: 'Organisation network access',
  custom: 'Custom server',
};

const IDENTITY_NOTES_EN = {
  campus: 'Fill in the server address and access config using the instructions from your campus network centre.',
  enterprise: 'Fill in the server address and access config using the instructions from your network administrator.',
  custom: 'Configure the server and subscriptions yourself; wording is identical to the previous version.',
};

const SHELL_STATEMENT_EN =
  'Nyx is a general-purpose network proxy tool: it ships with no school or organisation address, branding or colour scheme, and implies no endorsement or authorisation by any institution.';

const IDENTITY_SCOPE_NOTE_EN =
  'Switching the access type only changes the wording and default copy in the interface; it does not change the network, the core or your existing configuration.';

/** custom 一档的英文：普通代理词，与中文那一档"逐字等于旧版"同构 */
const CUSTOM_TERMS_EN = {
  sectionLabel: 'Network & proxy',
  channelTitle: 'Built-in proxy core',
  channelStateLabel: 'Current subscription',
  channelConnect: 'Start built-in proxy',
  channelDisconnect: 'Stop',
  channelRefetch: 'Refetch config',
  channelDown: 'Proxy unreachable',
  channelForce: 'Force through proxy',
  serverTitle: 'Server & subscription',
  subscriptionTitle: 'Subscription',
  subscriptionAdd: 'Add subscription',
  subscriptionCurrent: 'Current subscription',
  subscriptionHint: 'The enabled subscription decides where nodes come from; switching restarts the core.',
  subscriptionEmpty: 'No subscriptions yet — add one below.',
  subscriptionNameHint: 'Note (optional)',
  subscriptionUrlHint: 'Subscription URL, starting with https://',
  advancedTitle: 'Advanced',
  coreTitle: 'Built-in proxy core',
  nodeTerm: 'Node',
  latencyTerm: 'Latency test',
  ruleTerm: 'Routing rules',
  exitIpTerm: 'Exit IP',
  selfHealTerm: 'Self-healing',
  localPortTerm: 'Mixed port',
  directTerm: 'Direct',
  upstreamTerm: 'Egress path',
  onboardTitle: 'Choose how to connect',
  onboardSkip: 'Decide later',
};

/** 校园 / 单位两档的英文外壳词：与中文那份一一对应，只是说法换成英文 */
const SHELL_TERMS_EN = {
  sectionLabel: 'Access',
  channelTitle: 'Access component',
  channelStateLabel: 'Current access config',
  channelConnect: 'Connect access channel',
  channelDisconnect: 'Disconnect',
  channelRefetch: 'Refetch access config',
  channelDown: 'Channel unreachable',
  channelForce: 'Force through access channel',
  serverTitle: 'Server & access config',
  subscriptionTitle: 'Access config',
  subscriptionAdd: 'Add access config',
  subscriptionCurrent: 'Current access config',
  subscriptionHint: 'The enabled access config decides which lines are available; switching restarts the access component.',
  subscriptionEmpty: 'No access configs yet — add one below.',
  subscriptionNameHint: 'Note (optional)',
  subscriptionUrlHint: 'Access config URL, starting with https://',
  advancedTitle: 'Advanced',
  coreTitle: 'Access component',
  nodeTerm: 'Line',
  latencyTerm: 'Line quality test',
  ruleTerm: 'Access rules',
  exitIpTerm: 'Exit address',
  selfHealTerm: 'Line self-healing',
  localPortTerm: 'Local port',
  directTerm: 'Direct access',
  upstreamTerm: 'Egress path',
  onboardTitle: 'Choose how to connect',
  onboardSkip: 'Decide later',
};

/**
 * custom 一档：逐字等于今天的界面，**改动这里的任何一个字都等于改老用户的界面**。
 * 键的顺序即界面上出现的顺序，便于逐条核对。
 */
const CUSTOM_TERMS = {
  sectionLabel: '网络与代理',
  channelTitle: '内置代理内核',
  channelStateLabel: '当前订阅',
  channelConnect: '启动内置代理',
  channelDisconnect: '停止',
  channelRefetch: '重新拉取配置',
  channelDown: '代理不可达',
  channelForce: '强制走代理',
  serverTitle: '服务端与订阅',
  subscriptionTitle: '订阅',
  subscriptionAdd: '添加订阅',
  subscriptionCurrent: '当前订阅',
  subscriptionHint: '启用的订阅决定节点来源，切换订阅会自动重启内核。',
  subscriptionEmpty: '暂无订阅，请在下方添加。',
  subscriptionNameHint: '备注名（可留空）',
  subscriptionUrlHint: '订阅地址，以 https:// 开头',
  advancedTitle: '高级',
  coreTitle: '内置代理内核',
  nodeTerm: '节点',
  latencyTerm: '测速',
  ruleTerm: '分流规则',
  exitIpTerm: '出口 IP',
  selfHealTerm: '智能巡航',
  localPortTerm: '混合端口',
  directTerm: '直连',
  upstreamTerm: '出站链路',
  onboardTitle: '选择接入方式',
  onboardSkip: '先不定',
};

/** 校园 / 单位两档共用的外壳词：只换词，不新增功能 */
const SHELL_TERMS = {
  sectionLabel: '接入通道',
  channelTitle: '接入通道',
  channelStateLabel: '当前接入配置',
  channelConnect: '连接接入通道',
  channelDisconnect: '断开',
  channelRefetch: '重新获取接入配置',
  channelDown: '通道不可达',
  channelForce: '强制经接入通道',
  serverTitle: '服务端与接入配置',
  subscriptionTitle: '接入配置',
  subscriptionAdd: '添加接入配置',
  subscriptionCurrent: '当前接入配置',
  subscriptionHint: '启用的接入配置决定可用线路来源，切换会自动重启接入组件。',
  subscriptionEmpty: '暂无接入配置，请在下方添加。',
  subscriptionNameHint: '备注名（可留空）',
  subscriptionUrlHint: '接入配置地址，以 https:// 开头',
  advancedTitle: '高级',
  coreTitle: '接入组件',
  nodeTerm: '线路',
  latencyTerm: '线路质量检测',
  ruleTerm: '访问规则',
  exitIpTerm: '出口地址',
  selfHealTerm: '线路自愈',
  localPortTerm: '本地端口',
  directTerm: '直接访问',
  upstreamTerm: '出站链路',
  onboardTitle: '选择接入方式',
  onboardSkip: '先不定',
};

/** 词条键全集：任何一档取字前都先按这份清单校验，缺键直接报错 */
const TERM_KEYS = Object.keys(CUSTOM_TERMS);

/** 校园 / 单位两档不许出现的旧术语（出现即视为漏改，宁可报错也不静默） */
const LEGACY_WORDS = [
  '代理中心',
  '内置代理内核',
  '订阅',
  '节点',
  '测速',
  '分流规则',
  '混合端口',
  '智能巡航',
  '直连',
  '出口 IP',
  '代理',
];

/** custom 档里允许出现「接入」的键：引导页本身就叫「选择接入方式」，属通用说法 */
const SHELL_WORD_ALLOW = ['onboardTitle'];

/**
 * 动态句子的换词表（清单 §3 映射表）：长短优先，一次只跑一遍，避免替换结果被二次改写。
 * 状态条、空态提示、按钮 title 里那些整句文案不适合逐条做成词条，用这张表在**显示层**换成外壳叫法；
 * custom 档一个字都不换（界面与旧版逐项一致）。
 */
const SHELL_REPLACEMENTS = [
  ['内置代理内核', '接入组件'],
  ['启动内置代理', '连接接入通道'],
  ['启动代理', '连接接入通道'],
  ['强制走代理', '强制经接入通道'],
  ['代理不可达', '通道不可达'],
  ['代理中心', '接入通道'],
  ['代理内核', '接入组件'],
  ['智能巡航', '线路自愈'],
  ['智能分流', '访问规则'],
  ['分流规则', '访问规则'],
  ['混合端口', '本地端口'],
  ['出口 IP', '出口地址'],
  ['出口IP', '出口地址'],
  ['策略组', '线路组'],
  ['订阅', '接入配置'],
  ['节点', '线路'],
  ['测速', '线路质量检测'],
  ['直连', '直接访问'],
  ['代理', '接入通道'],
  ['内核', '接入组件'],
];

/** 换词前先看有没有命中：绝大多数文本不含旧术语，直接原样返回，不让 Observer 空转 */
const SHELL_WATCH_WORDS = SHELL_REPLACEMENTS.map(([from]) => from);

/**
 * 英文的动态句换词表：与中文那张表同一个思路（长的先换、只跑一遍），
 * 但**不能**出现 "proxy" 之外还要小心大小写——英文句子里 Proxy 常在句首。
 * 只换校园 / 单位两档；custom 的英文保持普通代理词。
 */
const SHELL_REPLACEMENTS_EN = [
  ['Built-in proxy core', 'Access component'],
  ['built-in proxy core', 'access component'],
  ['Proxy core', 'Access component'],
  ['proxy core', 'access component'],
  ['Start built-in proxy', 'Connect access channel'],
  ['start built-in proxy', 'connect access channel'],
  ['Start proxy', 'Connect access channel'],
  ['start proxy', 'connect access channel'],
  ['Force through proxy', 'Force through access channel'],
  ['Proxy unreachable', 'Channel unreachable'],
  ['proxy unreachable', 'channel unreachable'],
  ['Proxy centre', 'Access'],
  ['Proxy center', 'Access'],
  ['Routing rules', 'Access rules'],
  ['routing rules', 'access rules'],
  ['Mixed port', 'Local port'],
  ['mixed port', 'local port'],
  ['Exit IP', 'Exit address'],
  ['exit IP', 'exit address'],
  ['Self-healing', 'Line self-healing'],
  ['Subscription', 'Access config'],
  ['subscription', 'access config'],
  ['Node', 'Line'],
  ['node', 'line'],
  ['Latency test', 'Line quality test'],
  ['latency test', 'line quality test'],
  ['Direct', 'Direct access'],
  ['Proxy', 'Access channel'],
  ['proxy', 'access channel'],
  ['Core', 'Access component'],
  ['core', 'access component'],
];

/** 英文替换表里"值得先看一眼"的词，逻辑同中文那份 */
const SHELL_WATCH_WORDS_EN = SHELL_REPLACEMENTS_EN.map(([from]) => from);

/** 英文里同样不许出现的旧词（合规要求不随语言变） */
const LEGACY_WORDS_EN = [
  'Proxy',
  'proxy',
  'Subscription',
  'subscription',
  'Node',
  'node',
  'Mixed port',
  'Routing rules',
  'Exit IP',
];

/** 只认这两种语言；不认识的输入按中文处理，绝不抛错（界面不能因为语言值脏就白屏） */
const LOCALES = ['zh-CN', 'en-US'];

function normalizeLocale(locale) {
  return locale === 'en-US' ? 'en-US' : 'zh-CN';
}

function assertIdentity(identity) {
  if (!IDENTITIES.includes(identity)) {
    throw new Error(`接入外壳接入方式不存在：${identity}`);
  }
  return identity;
}

/**
 * 某档身份的完整词表（浅拷贝，调用方改不到真源）。
 * @param {string} identity 具体身份
 * @param {string} [locale] 'zh-CN'（默认）或 'en-US'
 */
function termsFor(identity, locale) {
  assertIdentity(identity);
  const en = normalizeLocale(locale) === 'en-US';
  const base = en ? CUSTOM_TERMS_EN : CUSTOM_TERMS;
  const shell = en ? SHELL_TERMS_EN : SHELL_TERMS;
  return identity === 'custom' ? Object.assign({}, base) : Object.assign({}, base, shell);
}

/**
 * 取一个词条。
 * @param {string} key     词条键（见 TERM_KEYS）
 * @param {string} identity 具体身份；传 auto 属于调用方错误，直接抛
 * @param {string} [locale] 语言
 */
function t(key, identity, locale) {
  const terms = termsFor(identity, locale);
  if (!Object.prototype.hasOwnProperty.call(terms, key)) {
    throw new Error(`接入外壳词条不存在：${key}`);
  }
  const value = terms[key];
  if (!value) throw new Error(`缺少「${identity}」的取值：${key}`);
  return value;
}

/**
 * 决定当前该用哪一档身份。
 *
 * 规则（清单 §2 默认值）：用户显式选过就用选的；没选过（auto）时，
 * 老用户 → custom（升级后界面维持原样），新装 → campus（走引导选）。
 *
 * **判据由调用方给，这里不猜**。审计 F4 定的口径：不能用「当前有几条订阅」判断老用户——
 * 那个数会变（用户后来加一条订阅，界面口径就翻），而迁移判断只能发生一次。
 * 主进程的做法是首次解析时落一个持久化的 `netIdentityResolved`，之后一直用它。
 * 不传 ctx 时按"新装"处理（= campus），异常情况由调用方自己保守决定。
 *
 * @param {string} saved 偏好里存的值（可能是 auto、空或脏数据）
 * @param {{isUpgrade?: boolean}} [ctx]
 */
function resolveIdentity(saved, ctx) {
  if (IDENTITIES.includes(saved)) return saved;
  const isUpgrade = Boolean(ctx && ctx.isUpgrade);
  return isUpgrade ? UPGRADE_IDENTITY : DEFAULT_IDENTITY;
}

/**
 * 网络分区里由脚本拼出来的**状态句子**：中文原句 → 英文原句。
 *
 * 为什么要这张表：`proxy-center.js` 里的状态条、空态、徽标是 `textContent = '中文'` 直写的，
 * 它们不走语言包（那是设置页自己的键）。换词层只懂"把词换掉"，翻不了整句，
 * 所以这里给已经能看见的那批状态句一份对照——**没列进来的长句仍然保持中文**，
 * 这是本批的诚实边界（诊断类长句留给网络分区正式 i18n 的那一批）。
 *
 * 键必须是界面上会原样出现的整句（含标点）；查表前会先 trim。
 */
const SENTENCES_EN = new Map([
  ['暂无订阅，请在下方添加。', 'No subscriptions yet — add one below.'],
  ['暂无接入配置，请在下方添加。', 'No access configs yet — add one below.'],
  ['正在拉取配置…', 'Fetching config…'],
  ['正在测速…', 'Testing speed…'],
  ['未测（内核未运行）', 'Not tested (core not running)'],
  ['内核运行中', 'Core running'],
  ['内核未启动', 'Core not started'],
  ['内核状态', 'Core status'],
  ['内核异常', 'Core error'],
  ['未配置', 'Not configured'],
  ['未检测', 'Not checked'],
  ['未测速', 'Not tested'],
  ['未取到', 'Not available'],
  ['未测', 'Not tested'],
  ['待测', 'Queued'],
  ['待定', 'Pending'],
  ['可用', 'Available'],
  ['不可用', 'Unavailable'],
  ['偏慢', 'Slow'],
  ['超时', 'Timed out'],
  ['运行中', 'Running'],
  ['未启动', 'Stopped'],
  ['已关闭', 'Off'],
  ['巡检中', 'Checking'],
  ['待启动', 'Waiting to start'],
  ['未知原因', 'Unknown reason'],
  ['未知', 'Unknown'],
  ['（暂无日志）', '(no log yet)'],
]);

/** 查一次整句对照（只认完全相等，避免把包含关系当句子翻译） */
function localizeSentence(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.replace(/^\s+|\s+$/g, '');
  if (!trimmed) return null;
  const hit = SENTENCES_EN.get(trimmed);
  if (hit === undefined) return null;
  // 保留原字符串前后的空白，避免把排版用的缩进吃掉
  return text.replace(trimmed, hit);
}

/**
 * 把一句今天界面的文案换成外壳叫法（清单 §3 映射表的显示层实现）。
 *
 * 为什么整句换而不是逐条登记词条：状态条、空态提示、按钮 title 是拼出来的句子，
 * 逐条登记会膨胀成几百个键，而且以后新增的句子还会漏。这里用有序替换表兜住所有动态句子；
 * custom 档原样返回（老用户界面一个字不变），没有命中就直接返回（不让 MutationObserver 空转）。
 *
 * 英文下先用 `SENTENCES_EN` 把中文状态句换成英文，再按英文词表把 proxy 一类旧词换掉——
 * 顺序不能反：先换词会得到"暂无接入配置"，那张表里没有它。
 *
 * @param {string} text 原始文案
 * @param {string} identity 具体身份（auto 属于调用方错误）
 * @param {string} [locale] 语言；英文走英文替换表
 */
function shellize(text, identity, locale) {
  if (typeof text !== 'string' || !text) return text;
  assertIdentity(identity);
  const en = normalizeLocale(locale) === 'en-US';
  /**
   * 整句翻译是**语言**的事，跟身份无关：英文界面里 custom 档也得是英文，
   * 只是它不换词（Proxy 就叫 Proxy）。所以句子先翻、词后换，custom 在中间就返回。
   */
  let out = text;
  if (en) {
    const sentence = localizeSentence(text);
    if (sentence !== null) out = sentence;
    if (identity === 'custom') return out;
  } else if (identity === 'custom') {
    return text;
  }
  const table = en ? SHELL_REPLACEMENTS_EN : SHELL_REPLACEMENTS;
  const watch = en ? SHELL_WATCH_WORDS_EN : SHELL_WATCH_WORDS;
  if (!watch.some((word) => out.includes(word))) return out;
  for (const [from, to] of table) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

/** 选择器要展示的三档：label 中文名、note 一句话说明 */
function describeIdentities(locale) {
  const en = normalizeLocale(locale) === 'en-US';
  const labels = en ? IDENTITY_LABELS_EN : IDENTITY_LABELS;
  const notes = en ? IDENTITY_NOTES_EN : IDENTITY_NOTES;
  return IDENTITIES.map((id) => ({ id, label: labels[id], note: notes[id] }));
}

/**
 * 自检：三档都必须齐全、非空，且不越边界。
 * 返回问题列表（空数组 = 通过）；不抛错，便于回归脚本一次打印全部问题。
 */
function assertCoverage(locale) {
  const problems = [];
  const en = normalizeLocale(locale) === 'en-US';
  const TAG = en ? 'en-US ' : '';
  for (const identity of IDENTITIES) {
    const terms = termsFor(identity, locale);
    for (const key of TERM_KEYS) {
      const value = terms[key];
      if (typeof value !== 'string' || !value.trim()) {
        problems.push(`${TAG}${identity} 缺少词条 ${key}`);
      }
    }
    for (const key of Object.keys(terms)) {
      if (!TERM_KEYS.includes(key)) problems.push(`${TAG}${identity} 多出未登记词条 ${key}`);
    }
  }

  if (en) {
    // 英文本里不该出现汉字：混进中文说明是"漏翻"，不是风格问题
    for (const identity of IDENTITIES) {
      const terms = termsFor(identity, 'en-US');
      for (const key of TERM_KEYS) {
        if (/[\u4e00-\u9fa5]/.test(terms[key])) problems.push(`en-US 的 ${identity}.${key} 混入中文：${terms[key]}`);
      }
    }
    // 校园 / 单位两档在英文下同样不许出现旧术语
    for (const identity of ['campus', 'enterprise']) {
      const terms = termsFor(identity, 'en-US');
      for (const key of TERM_KEYS) {
        for (const word of LEGACY_WORDS_EN) {
          if (terms[key].includes(word)) problems.push(`en-US ${identity} 的 ${key} 残留旧术语「${word}」：${terms[key]}`);
        }
      }
    }
    return problems;
  }

  // custom 是"今天的界面"，除引导标题外不许冒出「接入」
  for (const key of TERM_KEYS) {
    if (SHELL_WORD_ALLOW.includes(key)) continue;
    if (CUSTOM_TERMS[key].includes('接入')) problems.push(`custom 的 ${key} 混入外壳词：${CUSTOM_TERMS[key]}`);
  }

  // 校园 / 单位两档不许留旧术语，尤其不许出现「代理」
  for (const identity of ['campus', 'enterprise']) {
    const terms = termsFor(identity);
    for (const key of TERM_KEYS) {
      const value = terms[key];
      for (const word of LEGACY_WORDS) {
        if (value.includes(word)) problems.push(`${identity} 的 ${key} 残留旧术语「${word}」：${value}`);
      }
    }
  }

  return problems;
}

module.exports = {
  IDENTITIES,
  IDENTITY_AUTO,
  DEFAULT_IDENTITY,
  UPGRADE_IDENTITY,
  IDENTITY_LABELS,
  IDENTITY_LABELS_EN,
  IDENTITY_NOTES,
  IDENTITY_NOTES_EN,
  IDENTITY_SCOPE_NOTE,
  IDENTITY_SCOPE_NOTE_EN,
  SHELL_STATEMENT,
  SHELL_STATEMENT_EN,
  TERM_KEYS,
  LEGACY_WORDS,
  LEGACY_WORDS_EN,
  SHELL_REPLACEMENTS,
  SHELL_REPLACEMENTS_EN,
  SENTENCES_EN,
  localizeSentence,
  LOCALES,
  normalizeLocale,
  termsFor,
  t,
  shellize,
  resolveIdentity,
  describeIdentities,
  assertCoverage,
};
