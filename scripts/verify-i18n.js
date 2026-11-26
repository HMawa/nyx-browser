'use strict';

/**
 * i18n 骨架回归（纯 Node，不启动 Electron）。
 *
 * 覆盖四件事：
 * 1. 语言标识归一与选择顺序（偏好 → 系统 → 缺省）；
 * 2. 文案取值与占位符（缺键必须可见，不许静默变空）；
 * 3. 两个语言包的键集合必须对齐、英文包里不许混中文；
 * 4. 偏好接线（`ui-store` 里真有 language 这个键与枚举）。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const i18n = require('../src/core/i18n');
const { UI_PREF_DEFAULTS, UI_PREF_ENUMS } = require('../src/core/ui-store');

const LOCALE_DIR = path.join(__dirname, '..', 'src', 'locales');
const I18N_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'i18n.js'), 'utf8');
const UI_STORE_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'ui-store.js'), 'utf8');

const CJK = /[\u4e00-\u9fff]/;
const ALLOWED_NAMESPACES = [
  'app',
  'toolbar',
  'tab',
  'more',
  'start',
  'status',
  'common',
  'settings',
  // 小页面自己的命名空间（i18n-7）：起始页、空白页、下载中心，以及 page-i18n 的通用键
  'page',
  'blank',
  'downloads',
  // 地址栏建议浮层（i18n-9）：独立无边框窗口，自己读一次字典
  'addrSuggest',
  // 书签三件套（i18n-10）：下拉浮层、管理窗口、收藏浮层
  'bookmarks',
  // 首装引导（i18n-11）：五步设置页，自己在 render() 里拼文案
  'onboard',
];

let passed = 0;
const failures = [];

function check(label, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (error) {
    failures.push({ label, message: error.message });
    console.log(`  ✘ ${label}\n      ${error.message}`);
  }
}

console.log('i18n 骨架回归');

/* ------------------------- 1. 语言标识与选择顺序 ------------------------- */

check('支持的语言固定是简体中文与英文，缺省简体中文', () => {
  assert.deepStrictEqual([...i18n.SUPPORTED_LOCALES], ['zh-CN', 'en-US']);
  assert.strictEqual(i18n.DEFAULT_LOCALE, 'zh-CN');
});

check('语言标识归一：中文各种写法都认', () => {
  for (const raw of ['zh', 'zh-CN', 'zh_CN', 'zh-Hans-CN', 'zh-hans-cn', 'ZH-cn']) {
    assert.strictEqual(i18n.normalizeLocale(raw), 'zh-CN', `应该认出 ${raw}`);
  }
});

check('语言标识归一：英文各种写法都认，带权重与备选也能取到第一个', () => {
  for (const raw of ['en', 'en-US', 'en_GB', 'en-Latn-US', 'en-US,en;q=0.9']) {
    assert.strictEqual(i18n.normalizeLocale(raw), 'en-US', `应该认出 ${raw}`);
  }
});

check('认不出的语言返回空串（空串 = 没明确偏好，不等于不支持）', () => {
  for (const raw of ['ja-JP', 'fr', 'de-DE', '', '   ', null, undefined, 42, {}, []]) {
    assert.strictEqual(i18n.normalizeLocale(raw), '', `不该认出 ${String(raw)}`);
  }
  assert.strictEqual(i18n.isSupportedLocale('ja-JP'), false);
  assert.strictEqual(i18n.isSupportedLocale('en-US'), true);
  assert.strictEqual(i18n.isSupportedLocale('zh-CN'), true);
});

check('选择顺序：用户选择优先于系统语言', () => {
  const picked = i18n.resolveLocale('en-US', ['zh-CN', 'en-US']);
  assert.strictEqual(picked.locale, 'en-US');
  assert.strictEqual(picked.source, 'preference');
});

check('选择顺序：没有用户选择时看系统语言，第一个认得为准', () => {
  const picked = i18n.resolveLocale('', ['ja-JP', 'en-GB', 'zh-CN']);
  assert.strictEqual(picked.locale, 'en-US');
  assert.strictEqual(picked.source, 'system');
});

check('选择顺序：系统语言也不认得时回缺省，并如实说来源是 default', () => {
  const picked = i18n.resolveLocale('', ['ja-JP', 'fr-FR']);
  assert.strictEqual(picked.locale, 'zh-CN');
  assert.strictEqual(picked.source, 'default');
  const broken = i18n.resolveLocale(undefined, undefined);
  assert.strictEqual(broken.locale, 'zh-CN');
  assert.strictEqual(broken.source, 'default');
});

/* --------------------------- 2. 文案取值与格式化 --------------------------- */

check('占位符替换：认得 {name}、同一个占位符出现多次都换', () => {
  assert.strictEqual(i18n.formatMessage('{n} 张 / 共 {n} 张', { n: 3 }), '3 张 / 共 3 张');
  assert.strictEqual(i18n.formatMessage('你好，{who}', { who: 'world' }), '你好，world');
});

check('占位符替换：没给的名字原样留在文案里，不许静默变空', () => {
  assert.strictEqual(i18n.formatMessage('共 {count} 项', {}), '共 {count} 项');
  assert.strictEqual(i18n.formatMessage('共 {count} 项', { count: null }), '共 {count} 项');
  assert.strictEqual(i18n.formatMessage('共 {count} 项', null), '共 {count} 项');
  assert.strictEqual(i18n.formatMessage('', {}), '');
  assert.strictEqual(i18n.formatMessage(undefined, {}), '');
});

check('取文案：两种语言各自命中，且都做了占位符替换', () => {
  const zh = i18n.translate('zh-CN', 'toolbar.more');
  const en = i18n.translate('en-US', 'toolbar.more');
  assert.strictEqual(zh.ok, true);
  assert.strictEqual(en.ok, true);
  assert.strictEqual(zh.text, '更多');
  assert.strictEqual(en.text, 'More');
  assert.strictEqual(zh.missing, false);
  assert.strictEqual(en.missing, false);
});

check('取文案：缺键必须可见（ok:false、text 是键名），不许回空串', () => {
  const missing = i18n.translate('en-US', 'no.such.key');
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.missing, true);
  assert.strictEqual(missing.text, 'no.such.key');
});

check('取文案：不认识的语种回简体中文，并标出 fallback', () => {
  const fallback = i18n.translate('ja-JP', 'toolbar.more');
  assert.strictEqual(fallback.ok, true);
  assert.strictEqual(fallback.text, '更多');
  assert.strictEqual(fallback.locale, 'zh-CN');
  assert.strictEqual(fallback.fallback, false);
});

/* ------------------------- 3. 语言包文件本身的约束 ------------------------- */

check('两个语言包的键集合完全对齐（缺哪个键就点名）', () => {
  const diff = i18n.compareDictionaries();
  assert.deepStrictEqual(diff.missing['zh-CN'], [], `简体中文缺键：${diff.missing['zh-CN'].join(', ')}`);
  assert.deepStrictEqual(diff.missing['en-US'], [], `英文缺键：${diff.missing['en-US'].join(', ')}`);
  assert.deepStrictEqual(diff.extra['zh-CN'], [], `简体中文独有的键：${diff.extra['zh-CN'].join(', ')}`);
  assert.deepStrictEqual(diff.extra['en-US'], [], `英文独有的键：${diff.extra['en-US'].join(', ')}`);
});

check('英文语言包里不许出现中文', () => {
  const dict = i18n.dictionaryFor('en-US');
  const bad = Object.entries(dict).filter(([, value]) => CJK.test(String(value)));
  assert.deepStrictEqual(bad.map(([key]) => key), []);
});

check('文案不许是空串，也不许出现 undefined / null 字样', () => {
  for (const locale of i18n.SUPPORTED_LOCALES) {
    const dict = i18n.dictionaryFor(locale);
    for (const [key, value] of Object.entries(dict)) {
      assert.strictEqual(typeof value, 'string', `${locale} 的 ${key} 必须是字符串`);
      assert.notStrictEqual(value.trim(), '', `${locale} 的 ${key} 是空串`);
      assert.doesNotMatch(value, /\bundefined\b|\bnull\b/, `${locale} 的 ${key} 里混进了 undefined/null`);
    }
  }
});

check('键名都落在允许的命名空间里', () => {
  const dict = i18n.dictionaryFor('zh-CN');
  const bad = Object.keys(dict).filter((key) => !ALLOWED_NAMESPACES.includes(key.split('.')[0]));
  assert.deepStrictEqual(bad, []);
});

check('语言包是 UTF-8 无 BOM 的合法 JSON', () => {
  for (const name of ['zh-CN.json', 'en-US.json']) {
    const raw = fs.readFileSync(path.join(LOCALE_DIR, name));
    assert.notStrictEqual(raw[0], 0xef, `${name} 带了 BOM`);
    const text = raw.toString('utf8');
    assert.ok(!text.includes('\ufffd'), `${name} 解码出错（有替换字符）`);
    assert.doesNotThrow(() => JSON.parse(text), `${name} 不是合法 JSON`);
  }
});

check('设置页的两项语言名给出中文名（简体中文 / English）', () => {
  const choices = i18n.localeChoices();
  assert.deepStrictEqual(choices, [
    { value: 'zh-CN', label: '简体中文' },
    { value: 'en-US', label: 'English' },
  ]);
  assert.strictEqual(i18n.describeLocale('en-US'), 'English（en-US）');
  assert.strictEqual(i18n.describeLocale('ja-JP'), '简体中文（zh-CN）');
});

/* ---------------------------- 4. 偏好与静态约束 ---------------------------- */

check('偏好里真有 language 这个键，默认简体中文', () => {
  assert.strictEqual(UI_PREF_DEFAULTS.language, 'zh-CN');
  assert.deepStrictEqual(UI_PREF_ENUMS.language, ['zh-CN', 'en-US']);
});

check('偏好的合法取值与 i18n 支持的语言一一对应', () => {
  assert.deepStrictEqual([...UI_PREF_ENUMS.language], [...i18n.SUPPORTED_LOCALES]);
});

check('默认语言取到的就是简体中文那份（回归守卫）', () => {
  const dict = i18n.dictionaryFor(undefined);
  for (const [key, value] of Object.entries(i18n.dictionaryFor('zh-CN'))) {
    assert.strictEqual(dict[key], value, `${key} 在缺省语言下不一致`);
  }
});

check('i18n 不读文件系统、不联网、不碰 Electron', () => {
  assert.doesNotMatch(I18N_SOURCE, /require\(['"]node:fs['"]\)|require\(['"]fs['"]\)/);
  assert.doesNotMatch(I18N_SOURCE, /\bfetch\(|https?:\/\//);
  assert.doesNotMatch(I18N_SOURCE, /require\(['"]electron['"]\)/);
});

check('偏好默认值里 language 与注释都写明了只做两种语言', () => {
  assert.match(UI_STORE_SOURCE, /language: 'zh-CN'/);
  assert.match(UI_STORE_SOURCE, /只做简体中文与英文两种/);
});

/* ------------------- 5. 外壳接线（i18n-2：真的贴到界面上） ------------------- */

const MAIN_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
const PRELOAD_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
const RENDERER_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'renderer.js'), 'utf8');
const SHELL_HTML = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
const SETTINGS_HTML = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.html'), 'utf8');
const SETTINGS_JS = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.js'), 'utf8');

check('主进程：两条语言通道 + 取系统语言 + 变更广播', () => {
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('nyx:i18n:state'/);
  assert.match(MAIN_SOURCE, /ipcMain\.handle\('nyx:i18n:set'/);
  assert.match(MAIN_SOURCE, /app\.getPreferredSystemLanguages\(\)/);
  // 必须按 webContents 全量广播：设置页是 WebContentsView，按窗口发收不到
  assert.match(MAIN_SOURCE, /getAllWebContents\(\)/);
  assert.match(MAIN_SOURCE, /\.send\('nyx:i18n:changed'/);
  // 不支持的语言必须带中文原因拒绝，不许静默接受
  assert.match(MAIN_SOURCE, /不支持的语言：/);
});

check('preload 暴露三个接口，且 onLanguageChanged 能退订', () => {
  assert.match(PRELOAD_SOURCE, /languageState: \(\) => ipcRenderer\.invoke\('nyx:i18n:state'\)/);
  assert.match(PRELOAD_SOURCE, /setLanguage: \(value\) => ipcRenderer\.invoke\('nyx:i18n:set'/);
  assert.match(PRELOAD_SOURCE, /onLanguageChanged: \(handler\)/);
  assert.match(PRELOAD_SOURCE, /removeListener\('nyx:i18n:changed'/);
});

check('映射表里的每个键都同时存在于两个语言包', () => {
  const block = RENDERER_SOURCE.match(/const SHELL_I18N = \[([\s\S]*?)\n\];/);
  assert.ok(block, '没找到 SHELL_I18N 映射表');
  const keys = [...block[1].matchAll(/key: '([\w.-]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 15, `映射表只有 ${keys.length} 条，太少`);
  for (const locale of i18n.SUPPORTED_LOCALES) {
    const dict = i18n.dictionaryFor(locale);
    for (const key of keys) {
      assert.ok(typeof dict[key] === 'string' && dict[key], `${locale} 缺 ${key}`);
    }
  }
});

check('映射表指向的元素在外壳 HTML 里确实存在', () => {
  const block = RENDERER_SOURCE.match(/const SHELL_I18N = \[([\s\S]*?)\n\];/);
  const selectors = [...block[1].matchAll(/selector: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(selectors.length >= 15, `选择器只有 ${selectors.length} 条`);
  for (const selector of selectors) {
    const id = selector.split(/\s+/)[0];
    assert.ok(SHELL_HTML.includes(`id="${id.slice(1)}"`), `外壳 HTML 里没有 ${id}`);
  }
});

check('取词缺失时回原文，不许回空串', () => {
  assert.match(RENDERER_SOURCE, /function shellText\(key, fallback\)/);
  assert.match(RENDERER_SOURCE, /return fallback;/);
  // 每个 text 规则都必须给 fallback（否则缺键时按钮会变空白）
  assert.doesNotMatch(RENDERER_SOURCE, /shellText\('[\w.-]+'\)/);
});

check('外壳启动时读语言并订阅变更', () => {
  assert.match(RENDERER_SOURCE, /function loadShellLanguage\(\)/);
  // 允许链式写法（window.nyx 换行后 .languageState()），但必须真的走 preload
  assert.match(RENDERER_SOURCE, /\.languageState\(\)/);
  assert.match(RENDERER_SOURCE, /window\.nyx\.onLanguageChanged\(/);
  assert.match(RENDERER_SOURCE, /loadShellLanguage\(\);/);
});

check('设置页有语言下拉，且选项由主进程给的备选渲染', () => {
  assert.match(SETTINGS_HTML, /id="pref-language"/);
  assert.match(SETTINGS_HTML, /id="lang-state"/);
  assert.match(SETTINGS_JS, /languageState\(\)/);
  assert.match(SETTINGS_JS, /setLanguage\(value\)/);
  assert.match(SETTINGS_JS, /for \(const choice of languageState\.choices/);
  // 失败要回滚下拉，不许把界面停在"看起来改成了"的状态
  assert.match(SETTINGS_JS, /select\.value = previous/);
});

check('语言包里的扩展弹窗两条提示键都在（渲染层动态取词）', () => {
  for (const locale of i18n.SUPPORTED_LOCALES) {
    const dict = i18n.dictionaryFor(locale);
    assert.ok(dict['more.popupOpen'], `${locale} 缺 more.popupOpen`);
    assert.ok(dict['more.popupOptions'], `${locale} 缺 more.popupOptions`);
  }
  assert.match(RENDERER_SOURCE, /shellText\('more\.popupOpen'/);
  assert.doesNotMatch(RENDERER_SOURCE, /small\.textContent = item\.hasPopup \? '打开扩展弹窗'/);
});

/* --------------------- 设置页骨架（i18n-3） --------------------- */

// 文本型：data-i18n="key" → 贴 textContent
const SETTINGS_TEXT_KEYS = Array.from(SETTINGS_HTML.matchAll(/data-i18n="([^"]+)"/g), (m) => m[1]);
// 属性型：data-i18n-title / data-i18n-placeholder="key" → 贴 title / placeholder
const SETTINGS_ATTR_KEYS = Array.from(SETTINGS_HTML.matchAll(/data-i18n-(title|placeholder|aria-label)="([^"]+)"/g), (m) => m[2]);
// 富文本型：data-i18n-html="key" → 语言包存带 <strong>/<code> 的整句，白名单清洗后贴
const SETTINGS_HTML_KEYS = Array.from(SETTINGS_HTML.matchAll(/data-i18n-html="([^"]+)"/g), (m) => m[1]);
// 死键检测与命名空间检测要连属性型一起算，否则属性型键会被当成"没人用"
const SETTINGS_I18N_KEYS = [...SETTINGS_TEXT_KEYS, ...SETTINGS_ATTR_KEYS, ...SETTINGS_HTML_KEYS];
// 页面被折行排版，比对中文兜底字前先把连续空白压成一个空格
const SETTINGS_HTML_FLAT = SETTINGS_HTML.replace(/\s+/g, ' ');
// 中文句子可能被 HTML 折成两行，比对时报文里的空白一律不算数
const SETTINGS_HTML_TIGHT = SETTINGS_HTML.replace(/\s+/g, '');

check('设置页骨架带换词标记，且数量与分区数对得上', () => {
  assert.ok(SETTINGS_I18N_KEYS.length >= 20, `data-i18n 只有 ${SETTINGS_I18N_KEYS.length} 个，太少（至少要覆盖导航与分区标题）`);
  // 同一句话可以出现在多张卡上（「全部铺开 / 全部收回」「应用 / 恢复默认」「选择文件夹」这类
  // 通用按钮每个分区各一份），所以 settings.common.* 允许重复；其余键重复说明标错了地方。
  const sharedKeys = SETTINGS_I18N_KEYS.filter((key) => key.startsWith('settings.common.'));
  const uniqueKeys = SETTINGS_I18N_KEYS.filter((key) => !key.startsWith('settings.common.'));
  assert.strictEqual(new Set(uniqueKeys).size, uniqueKeys.length, '除 settings.common.* 外的 data-i18n 键不许重复');
  assert.ok(sharedKeys.length >= 8, `通用按钮只标了 ${sharedKeys.length} 处，太少`);
  // 四组 + 十项导航 + 九个分区标题
  for (const group of ['appearance', 'privacy', 'tools', 'about']) {
    assert.ok(SETTINGS_I18N_KEYS.includes(`settings.group.${group}`), `缺分组 settings.group.${group}`);
  }
  for (const nav of ['appearance', 'display', 'startup', 'privacy', 'network', 'downloads', 'extensions', 'agent', 'diagnostics', 'about']) {
    assert.ok(SETTINGS_I18N_KEYS.includes(`settings.nav.${nav}`), `缺导航 settings.nav.${nav}`);
  }
  for (const title of ['appearance', 'display', 'startup', 'privacy', 'downloads', 'extensions', 'diagnostics', 'agent', 'about']) {
    assert.ok(SETTINGS_I18N_KEYS.includes(`settings.title.${title}`), `缺分区标题 settings.title.${title}`);
  }
  // 第二、三批：全站 48 张卡片的标题
  const cardKeys = SETTINGS_I18N_KEYS.filter((key) => key.startsWith('settings.card.'));
  assert.ok(cardKeys.length >= 13, `卡片标题只标了 ${cardKeys.length} 个（三张分区共有 13 张卡片）`);
  for (const card of [
    'language', 'toolbarItems', 'addressPins', 'slowThreshold', 'navigateTimeout',
    'graphics', 'hardware', 'tabSleep', 'theme', 'motion', 'newTab', 'onStartup', 'currentState',
  ]) {
    assert.ok(cardKeys.includes(`settings.card.${card}`), `缺卡片标题 settings.card.${card}`);
  }
  for (const card of [
    'privacyCheck', 'privateEgress', 'screenWatch', 'offlineCache', 'hardening',
    'siteDecisions', 'sitePermissions', 'passwords', 'networkInterface', 'routing', 'egressInfo',
    'adblock', 'downloads', 'importExtension', 'extensionUpdates', 'extensionHistory',
    'installedExtensions', 'shellProtection', 'runtimeState', 'processDetail', 'recentErrors',
    'agentSites', 'agentDoc', 'agentMode', 'pageDigest', 'agentSettings', 'emergencyStop',
    'actionLog', 'license', 'softwareUpdate', 'updateSourceUsage', 'securityBaseline',
    'packageSignature', 'nightlyE2e', 'aboutNyx',
  ]) {
    assert.ok(cardKeys.includes(`settings.card.${card}`), `缺卡片标题 settings.card.${card}`);
  }
});

check('设置页每一个卡片标题都带换词标记（漏一个就是漏一屏中文）', () => {
  // 这条比"点名清单"更结实：以后新增卡片忘了标，会在这里红，而不是等用户看到中文
  const heads = Array.from(SETTINGS_HTML.matchAll(/<h3\b[^>]*>/g), (m) => m[0]);
  assert.ok(heads.length >= 40, `设置页只找到 ${heads.length} 个 <h3>，与预期不符`);
  const bare = heads.filter((tag) => !tag.includes('data-i18n='));
  assert.deepStrictEqual(bare, [], `有 ${bare.length} 个 <h3> 没带 data-i18n：${bare.slice(0, 3).join(' / ')}`);
});

check('设置页用到的每个键在两个语言包里都有，且中文包与页面兜底字逐字一致', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  for (const key of SETTINGS_TEXT_KEYS) {
    for (const [locale, dict] of [['zh-CN', zh], ['en-US', en]]) {
      assert.strictEqual(typeof dict[key], 'string', `${locale} 缺 ${key}`);
      assert.ok(dict[key].trim().length > 0, `${locale} 的 ${key} 是空串`);
    }
    // 中英文同值等于没翻
    assert.notStrictEqual(zh[key], en[key], `${key} 中英文取值相同`);
    // 中文包与 HTML 里的兜底字必须一致：否则「切到英文再切回来」会与初次进入时的字不同。
    // 空白不参与比对（HTML 是折行写的），文字本身必须逐字一致。
    assert.ok(
      SETTINGS_HTML_TIGHT.includes(`>${zh[key].replace(/\s+/g, '')}<`),
      `${key} 的中文取值「${zh[key]}」在 settings.html 里找不到逐字一致的兜底文本`,
    );
  }
});

check('设置页按语言包贴字：缺键保留中文原文，换词豁免子树跳过', () => {
  assert.match(SETTINGS_JS, /const applySettingsLanguage = \(dict\) =>/);
  assert.match(SETTINGS_JS, /document\.querySelectorAll\('\[data-i18n\]'\)/);
  assert.match(SETTINGS_JS, /if \(node\.closest\('\[data-net-keep\]'\)\) continue;/);
  // 缺键必须保留原文：不许写成 node.textContent = dict[key] 这种无条件赋值
  assert.doesNotMatch(SETTINGS_JS, /node\.textContent = dict\[key\];/);
  // 初次渲染与语言变更都要重贴（变更靠 onLanguageChanged → renderLanguage）
  assert.match(SETTINGS_JS, /applySettingsLanguage\(languageState\.dict\)/);
  assert.match(SETTINGS_JS, /window\.nyx\.onLanguageChanged\(\(payload\) => \{/);
});

check('设置页只取 settings.* 命名空间的键，外壳的键不许混进来', () => {
  const foreign = SETTINGS_I18N_KEYS.filter((key) => !key.startsWith('settings.'));
  assert.deepStrictEqual(foreign, [], `设置页用了非 settings.* 的键：${foreign.join('、')}`);
  // 反过来：settings.* 的键必须在设置页里真的被用到，否则就是死键。
  // 「用到」有两种：HTML 的 data-i18n* 标记（静态句子），或脚本里的 tr('键', …)（动态句子）。
  // 只查前者会把 tabSleepOff / tabSleepMinutes 这类动态句子的键误判成死键。
  const dict = i18n.dictionaryFor('zh-CN');
  const scriptKeys = [...SETTINGS_JS.matchAll(/'(settings\.[a-zA-Z0-9_.]+)'/g)].map((m) => m[1]);
  const usedKeys = new Set([...SETTINGS_I18N_KEYS, ...scriptKeys]);
  const orphans = Object.keys(dict).filter(
    (key) => key.startsWith('settings.') && !usedKeys.has(key),
  );
  assert.deepStrictEqual(orphans, [], `语言包里有设置页没用的死键：${orphans.join('、')}`);
});

check('属性型文案（title / placeholder）在两边都齐，且中文与页面属性逐字一致', () => {
  // 属性型没法用「>取值<」比对，单独按属性名取值比对：
  // 中文包与 HTML 里的 title="…" / placeholder="…" 必须一字不差，
  // 否则切英文再切回来，鼠标悬停提示会与刚进页面时不同。
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  assert.ok(SETTINGS_ATTR_KEYS.length >= 4, `属性型文案只找到 ${SETTINGS_ATTR_KEYS.length} 处，太少`);
  for (const [attr, pattern, group] of [
    ['title', /title="([^"]*)"[^>]*data-i18n-title="([^"]+)"/g, 2],
    ['title', /data-i18n-title="([^"]+)"[^>]*title="([^"]*)"/g, 1],
    ['placeholder', /placeholder="([^"]*)"[^>]*data-i18n-placeholder="([^"]+)"/g, 2],
    ['placeholder', /data-i18n-placeholder="([^"]+)"[^>]*placeholder="([^"]*)"/g, 1],
  ]) {
    const keyGroup = group === 1 ? 1 : 2;
    const textGroup = group === 1 ? 2 : 1;
    for (const match of SETTINGS_HTML.matchAll(pattern)) {
      const key = match[keyGroup];
      const original = match[textGroup];
      for (const [locale, dict] of [['zh-CN', zh], ['en-US', en]]) {
        assert.strictEqual(typeof dict[key], 'string', `${locale} 缺属性型键 ${key}`);
      }
      assert.strictEqual(zh[key], original, `${key} 的中文取值与页面 ${attr}="${original}" 不一致`);
      assert.notStrictEqual(zh[key], en[key], `${key} 中英文取值相同`);
    }
  }
});

check('占位符：带数字的句子用 {n} 模板，两种语言都渲染，且漏传变量时保留占位符而不是吞掉', () => {
  // 中英语序不同（「30 分钟」/「30 minutes」），所以这类句子不能拼死中文，
  // 必须走模板 + 变量。这里直接调 i18n.translate 验行为，不依赖界面。
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  for (const key of ['settings.body.tabSleepMinutes']) {
    assert.ok(zh[key].includes('{n}'), `zh-CN 的 ${key} 少了 {n} 占位符`);
    assert.ok(en[key].includes('{n}'), `en-US 的 ${key} 少了 {n} 占位符`);
    assert.strictEqual(i18n.translate('zh-CN', key, { n: 30 }).text, '30 分钟');
    assert.strictEqual(i18n.translate('en-US', key, { n: 30 }).text, '30 minutes');
    // 漏传变量时必须原样留 `{n}`：宁可让人看见没填的坑，也不许静默变成空串。
    assert.strictEqual(i18n.translate('en-US', key, {}).text, '{n} minutes');
  }
  // 不带占位符的短句也要两边都有，否则切英文时这一格会留在中文。
  for (const key of ['settings.body.tabSleepOff', 'settings.body.tabSleepNever']) {
    assert.strictEqual(typeof zh[key], 'string', `zh-CN 缺 ${key}`);
    assert.strictEqual(typeof en[key], 'string', `en-US 缺 ${key}`);
    assert.notStrictEqual(zh[key], en[key], `${key} 中英文一样，等于没翻`);
  }
});

check('设置页动态句子走 tr()，脚本里不许再拼死中文（拿标签休眠当样板）', () => {
  // tr() 的定义与「语言包存在哪个变量里」是这批的约定，缺了就等于动态句子翻不了。
  assert.match(SETTINGS_JS, /let settingsDict = null;/);
  assert.match(SETTINGS_JS, /const tr = \(key, fallback, vars\) => \{/);
  assert.match(SETTINGS_JS, /settingsDict = dict;/);
  // 标签休眠的状态徽标与候选文字必须走 tr()，否则切英文后这一格仍是中文。
  assert.match(SETTINGS_JS, /tr\('settings\.body\.tabSleepOff', '已关闭'\)/);
  assert.match(SETTINGS_JS, /tr\('settings\.body\.tabSleepMinutes', '\{n\} 分钟', \{ n: minutes \}\)/);
  assert.match(SETTINGS_JS, /tr\('settings\.body\.tabSleepNever', '不自动休眠'\)/);
  assert.match(SETTINGS_JS, /tr\('settings\.body\.tabSleepMinutes', '\{n\} 分钟', \{ n: value \}\)/);
  // 反例守卫：这两句原来就是拼死的，谁改回去谁红。
  assert.doesNotMatch(SETTINGS_JS, /`\$\{minutes\} 分钟`/);
  assert.doesNotMatch(SETTINGS_JS, /`\$\{value\} 分钟`/);
});

check('富文本段落走 data-i18n-html：中文兜底与页面逐字一致、英文有标签、清洗按白名单', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  assert.ok(SETTINGS_HTML_KEYS.length >= 3, `富文本段落只标了 ${SETTINGS_HTML_KEYS.length} 处，太少`);
  // 逐段把页面里的 innerHTML 取出来（按标记切到该段的结束标签），压掉空白后与中文包比对；
  // 标签顺序与文字一起比，才能抓到「中文改了、包没改」这种漂移。
  for (const key of SETTINGS_HTML_KEYS) {
    for (const [locale, dict] of [['zh-CN', zh], ['en-US', en]]) {
      assert.strictEqual(typeof dict[key], 'string', `${locale} 缺富文本键 ${key}`);
    }
    assert.notStrictEqual(zh[key], en[key], `${key} 中英文一样，等于没翻`);
    // 英文也要保留标签，否则切英文后强调与命令样式就没了
    if (/<(strong|code)>/.test(zh[key])) {
      assert.match(en[key], /<(strong|code)>/, `${key} 的英文丢了标签`);
    }
    const at = SETTINGS_HTML.indexOf(`data-i18n-html="${key}"`);
    assert.ok(at >= 0, `页面里找不到 ${key}`);
    const open = SETTINGS_HTML.lastIndexOf('<p', at);
    const close = SETTINGS_HTML.indexOf('</p>', at);
    const inner = SETTINGS_HTML.slice(SETTINGS_HTML.indexOf('>', open) + 1, close);
    assert.strictEqual(
      inner.replace(/\s+/g, ''),
      zh[key].replace(/\s+/g, ''),
      `${key} 的中文兜底与页面段落不一致（改了一处没改另一处）`,
    );
  }
  // 清洗必须只放行 strong / code / br，其余标签转义：语言包虽是本仓库静态文件，
  // 但贴 innerHTML 这件事本身要有闸门，否则哪天真混进 <img onerror> 就是执行面。
  assert.match(SETTINGS_JS, /const RICH_TAGS = new Set\(\['strong', 'code', 'br'\]\);/);
  assert.match(SETTINGS_JS, /const sanitizeRich = \(html\) => \{/);
  assert.match(SETTINGS_JS, /out \+= escapeHtml\(match\[0\]\);/);
});

check('短徽标与按钮文案都走 tr()，改回硬编码中文就红（覆盖 33 处）', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  /**
   * 这批是把「徽标 / 按钮」上反复出现的短词从硬编码改成 tr()。
   * 只锁这几句，是因为其余长句是一次性说明，翻它们要连语气一起改，
   * 属于另一批；这里至少保证「最显眼的那几个字」不会再退回中文。
   */
  const SHORT = [
    ['settings.dynamic.readFailed', '读取失败'],
    ['settings.dynamic.unsupported', '不支持'],
    ['settings.dynamic.unavailable', '不可用'],
    ['settings.dynamic.unreadable', '读不到'],
    ['settings.dynamic.applied', '已生效'],
    ['settings.dynamic.saving', '正在保存…'],
    ['settings.dynamic.updating', '更新中…'],
    ['settings.dynamic.rollingBack', '回滚中…'],
    ['settings.dynamic.delete', '删除'],
    ['settings.dynamic.undo', '撤销'],
    ['settings.dynamic.ready', '就绪'],
  ];
  for (const [key, text] of SHORT) {
    assert.strictEqual(typeof zh[key], 'string', `zh-CN 缺 ${key}`);
    assert.strictEqual(typeof en[key], 'string', `en-US 缺 ${key}`);
    assert.notStrictEqual(zh[key], en[key], `${key} 中英文一样，等于没翻`);
    // 反例守卫：谁把 tr(...) 改回硬编码，这里立刻红。
    assert.ok(
      SETTINGS_JS.includes(`tr('${key}', '${text}')`),
      `${key} 没有走 tr()：设置页里应出现 tr('${key}', '${text}')`,
    );
    assert.ok(
      !SETTINGS_JS.includes(`textContent = '${text}'`),
      `${text} 又变成硬编码了：应改成 textContent = tr('${key}', '${text}')`,
    );
  }
  // 覆盖面兜底：33 处替换如果被谁删回去，tr() 的调用次数会掉下来。
  const trCalls = (SETTINGS_JS.match(/tr\('settings\./g) || []).length;
  assert.ok(trCalls >= 33, `tr() 调用只有 ${trCalls} 处，少于这批改造的 33 处`);
});

check('小页面（起始页 / 空白页 / 下载中心 / 地址建议）的键都在各自文件里用到，中文兜底逐字一致', () => {
  const read = (name) =>
    fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8');
  const PAGE_FILES = {
    start: [read('start.html'), read('start.js')],
    blank: [read('blank.html'), read('blank.js')],
    downloads: [read('downloads.html'), read('downloads.js')],
    addrSuggest: [read('addr-suggest.html'), read('addr-suggest.js')],
    bookmarks: [
      read('bm-menu.html'),
      read('bm-menu.js'),
      read('bm-manage.html'),
      read('bm-manage.js'),
      read('bm-folder.html'),
      read('bm-folder.js'),
    ],
    onboard: [read('onboard.html'), read('onboard.js')],
    page: [read('page-i18n.js')],
  };
  const zh = i18n.dictionaryFor('zh-CN');
  const en = i18n.dictionaryFor('en-US');
  /**
   * 品牌名在两种语言里本来就一样（GitHub 不译），这一类**允许**中英取值相同；
   * 除了这几条，其余键必须真的翻过——否则等于漏翻还看不出来。
   */
  const SAME_OK = new Set(['start.tile.github']);
  /**
   * 从数据列表里拼出来的键（主题名按 id 循环取词），源码里只会出现前缀而不是完整键名，
   * 所以这类键只要前缀在文件里出现过就算"用到"。
   */
  const DYNAMIC_PREFIXES = ['onboard.theme.'];
  const orphans = [];
  for (const [namespace, files] of Object.entries(PAGE_FILES)) {
    const joined = files.join('\n');
    for (const key of Object.keys(zh)) {
      if (!key.startsWith(`${namespace}.`)) continue;
      // 用到 = 文件里出现这个键（HTML 标记或脚本里的字符串字面量都算）
      const dynamic = DYNAMIC_PREFIXES.some((prefix) => key.startsWith(prefix) && joined.includes(prefix));
      if (!dynamic && !joined.includes(key)) orphans.push(key);
      assert.strictEqual(typeof en[key], 'string', `en-US 缺 ${key}`);
      if (!SAME_OK.has(key)) {
        assert.notStrictEqual(zh[key], en[key], `${key} 中英文一样，等于没翻`);
      }
      assert.ok(!CJK.test(en[key]), `${key} 的英文里还有中文：${en[key]}`);
    }
  }
  assert.deepStrictEqual(orphans, [], `小页面语言包里有没用到的死键：${orphans.join('、')}`);

  // 中文兜底必须与页面上的原文一字不差：切英文再切回来才和进来时一样
  const START_HTML = read('start.html');
  const BLANK_HTML = read('blank.html');
  const tight = (text) => text.replace(/\s+/g, '');
  for (const [html, sample] of [
    [START_HTML, ['start.tagline', 'start.quickLinks', 'start.empty', 'start.actions']],
    [BLANK_HTML, ['blank.heading', 'blank.why']],
  ]) {
    for (const key of sample) {
      const value = tight(zh[key]);
      assert.ok(
        tight(html).includes(`>${value}<`) || tight(html).includes(`"${value}"`),
        `${key} 的中文取值与页面兜底不一致：页面里找不到 ${zh[key]}`,
      );
    }
  }

  // 页面必须真的接上共享贴字脚本，否则标记只是摆设
  assert.match(START_HTML, /<script src="page-i18n\.js"><\/script>/);
  assert.match(BLANK_HTML, /<script src="page-i18n\.js"><\/script>/);
  assert.match(BLANK_HTML, /script-src 'self'/);
  assert.match(read('downloads.html'), /<script src="page-i18n\.js"><\/script>/);
  assert.match(read('addr-suggest.html'), /<script src="page-i18n\.js"><\/script>/);
  for (const page of ['bm-menu.html', 'bm-manage.html', 'bm-folder.html']) {
    assert.match(
      read(page),
      /<script src="page-i18n\.js"><\/script>/,
      `${page} 没接 page-i18n.js`
    );
  }
  // 引导页的步骤是脚本拼出来的，静态标记只有六处，接不上脚本就等于白标
  assert.match(read('onboard.html'), /<script src="page-i18n\.js"><\/script>/);
  assert.match(read('onboard.html'), /data-i18n-aria-label="onboard\.stepsLabel"/);
});

check('下载中心脚本里的中文兜底与语言包中文逐字一致（切回中文不走样）', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'downloads.js'),
    'utf8'
  );
  // t('downloads.x', '中文兜底', …) —— 只取两类实参都写成字面量的调用
  const calls = [...source.matchAll(/t\(\s*'(downloads\.[a-zA-Z0-9_.]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g)];
  assert.ok(calls.length >= 20, `下载中心里的 t() 调用太少：${calls.length}`);
  const mismatched = [];
  for (const [, key, fallback] of calls) {
    if (typeof zh[key] !== 'string') {
      mismatched.push(`${key}（语言包没有）`);
      continue;
    }
    if (zh[key] !== fallback) mismatched.push(`${key}（包内「${zh[key]}」≠ 脚本「${fallback}」）`);
  }
  assert.deepStrictEqual(mismatched, [], `下载中心的兜底与语言包不一致：${mismatched.join('、')}`);
});

check('地址建议浮层脚本里的中文兜底与语言包中文逐字一致（且不许再写死中文）', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'addr-suggest.js'),
    'utf8'
  );
  const calls = [
    ...source.matchAll(/t\(\s*'(addrSuggest\.[a-zA-Z0-9_.]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g),
  ];
  assert.ok(calls.length >= 12, `地址建议里的 t() 调用太少：${calls.length}`);
  const mismatched = [];
  for (const [, key, fallback] of calls) {
    if (typeof zh[key] !== 'string') {
      mismatched.push(`${key}（语言包没有）`);
      continue;
    }
    if (zh[key] !== fallback) mismatched.push(`${key}（包内「${zh[key]}」≠ 脚本「${fallback}」）`);
  }
  assert.deepStrictEqual(
    mismatched,
    [],
    `地址建议的兜底与语言包不一致：${mismatched.join('、')}`
  );

  // 把 t('键', '中文兜底') 的兜底抹掉、去掉注释之后，脚本里不该还剩中文。
  // 这几个词当年是直接写在渲染函数里的（el('span','as-src','书签')、.title = '…'）。
  const withoutFallback = source.replace(
    /t\(\s*'(addrSuggest\.[a-zA-Z0-9_.]+)'\s*,\s*'(?:[^'\\]|\\.)*'/g,
    't($1, '
  );
  const codeOnly = withoutFallback
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.ok(
    !CJK.test(codeOnly),
    `地址建议里还写死着中文：${(codeOnly.match(/'[^'\n]*[\u4e00-\u9fa5][^'\n]*'/g) || [])
      .slice(0, 3)
      .join('、')}`
  );
});

check('书签三件套脚本里的中文兜底与语言包一致（切回中文不走样）', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const mismatched = [];
  let total = 0;
  for (const name of ['bm-menu.js', 'bm-manage.js', 'bm-folder.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8');
    const calls = [
      ...source.matchAll(/t\(\s*'(bookmarks\.[a-zA-Z0-9_.]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g),
    ];
    total += calls.length;
    for (const [, key, fallback] of calls) {
      if (typeof zh[key] !== 'string') {
        mismatched.push(`${name}: ${key}（语言包没有）`);
        continue;
      }
      if (zh[key] !== fallback) {
        mismatched.push(`${name}: ${key}（包内「${zh[key]}」≠ 脚本「${fallback}」）`);
      }
    }
    // 去掉 t() 的兜底参数与注释后，脚本里不该还剩中文。
    // console.* 那几行是开发者日志（本仓库日志一律中文），不算用户可见文案，放行。
    const codeOnly = source
      .replace(/t\(\s*'(bookmarks\.[a-zA-Z0-9_.]+)'\s*,\s*'(?:[^'\\]|\\.)*'/g, 't($1, ')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .split('\n')
      .filter((line) => !/console\.(warn|error|log|info)/.test(line))
      .join('\n');
    assert.ok(
      !CJK.test(codeOnly),
      `${name} 里还写死着中文：${(codeOnly.match(/'[^'\n]*[\u4e00-\u9fa5][^'\n]*'/g) || [])
        .slice(0, 3)
        .join('、')}`
    );
  }
  assert.ok(total >= 12, `书签三件套里的 t() 调用太少：${total}`);
  assert.deepStrictEqual(mismatched, [], `书签三件套的兜底与语言包不一致：${mismatched.join('、')}`);
});

check('首装引导脚本里的中文兜底与语言包一致，且步骤文案不许再写死', () => {
  const zh = i18n.dictionaryFor('zh-CN');
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'onboard.js'),
    'utf8'
  );
  const calls = [
    ...source.matchAll(/t\(\s*'(onboard\.[a-zA-Z0-9_.]+)'\s*,\s*'((?:[^'\\]|\\.)*)'/g),
  ];
  assert.ok(calls.length >= 20, `引导页里的 t() 调用太少：${calls.length}`);
  const mismatched = [];
  for (const [, key, fallback] of calls) {
    if (typeof zh[key] !== 'string') {
      mismatched.push(`${key}（语言包没有）`);
      continue;
    }
    if (zh[key] !== fallback) mismatched.push(`${key}（包内「${zh[key]}」≠ 脚本「${fallback}」）`);
  }
  assert.deepStrictEqual(mismatched, [], `引导页的兜底与语言包不一致：${mismatched.join('、')}`);

  // 抹掉 t() 的兜底、去掉注释后不许还剩中文；console.* 开发者日志照例放行。
  // THEME_NAMES 是主题 id → 中文名的兜底表，与 t() 的第二参同性质，一起抹掉再查。
  const codeOnly = source
    .replace(/t\(\s*'(onboard\.[a-zA-Z0-9_.]+)'\s*,\s*'(?:[^'\\]|\\.)*'/g, 't($1, ')
    .replace(/const THEME_NAMES = \{[\s\S]*?\};/, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .split('\n')
    .filter((line) => !/console\.(warn|error|log|info)/.test(line))
    .join('\n');
  assert.ok(
    !CJK.test(codeOnly),
    `引导页里还写死着中文：${(codeOnly.match(/'[^'\n]*[\u4e00-\u9fa5][^'\n]*'/g) || [])
      .slice(0, 3)
      .join('、')}`
  );

  // 步骤是 render() 里拼出来的：切语言必须整块重画，否则英文只换了标题、步骤还是中文
  assert.match(source, /onApplied:\s*\(result\)\s*=>\s*\{[\s\S]{0,200}pageDict/);
  assert.match(source, /if \(state\.info\) render\(state\.info\)/);
  assert.match(source, /\{name\}/); // 占位符替换口径写在注释里，缺了说明有人把 t() 改回拼串
});

// 第 47 项（复核后补的回归守卫）：跑完的结果不许被语言切换打回去。
// 复现路径：给 #privacy-check-summary 加 data-i18n 之后，applySettingsLanguage 会无条件覆盖
// textContent —— 用户跑完自检再切语言，摘要被打回「还没跑过」，但表格与徽标还在。
check('自检摘要与基准行不许挂 data-i18n（结果不能被语言切换覆盖），且空态由 localizePrivacyIdle 负责', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.html'), 'utf8');
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.js'), 'utf8');

  for (const id of ['privacy-check-summary', 'privacy-baseline-head']) {
    const tag = (html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`)) || [''])[0];
    assert.ok(tag, `设置页里没有 #${id}`);
    assert.ok(!/data-i18n=/.test(tag), `#${id} 又挂上 data-i18n 了——语言切换会把跑完的结果打回空状态`);
  }

  // 空态必须由专门的函数改写，而且只在「确实还没跑」时改写
  assert.match(source, /const localizePrivacyIdle = \(\) => \{/);
  assert.match(source, /localizePrivacyIdle\(\);/);
  assert.match(source, /if \(!privacyCheckReport\) \{[\s\S]{0,400}settings\.body\.checkIdle/);
  assert.match(source, /privacyBaselineState === 'idle'/);
  assert.match(source, /let privacyBaselineState = 'idle';/);

  // 属性型通道必须包含 aria-label 这一路（单选组的无障碍名字也要跟着切）
  assert.match(source, /\['aria-label', '\[data-i18n-aria-label\]'\]/);
  assert.match(html, /data-i18n-aria-label="settings\.body\.egressGroup"/);

  // 徽标与出站状态句必须走 tr()，不许再写死中文
  assert.ok(!/'经代理'\s*:\s*'真实 IP'/.test(source), '出站徽标又写死中文了');
  assert.match(source, /tr\('settings\.dynamic\.linkProxy'/);
  assert.match(source, /tr\('settings\.dynamic\.linkDirect'/);
});

console.log(`\n共 ${passed + failures.length} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  console.log('\n失败项：');
  for (const failure of failures) console.log(`  - ${failure.label}: ${failure.message}`);
  process.exitCode = 1;
}
