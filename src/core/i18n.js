'use strict';

/**
 * 界面文案与语言（1.24.0 i18n 骨架）。
 *
 * 两条约束决定了这个文件的形态：
 *
 * 1. **只做简体中文与英文两种语言**（用户 2026-11-24 决定）。不支持的语言参数
 *    一律落回简体中文，不做「跟随系统自动猜第三种」那种承诺。
 * 2. **零第三方依赖**。JSON 语言包用 require 直接读，格式化只认 `{name}` 这种
 *    最朴素的占位符——不用 ICU，也不做复数规则（中英都没有必要的复数分支；
 *    需要时在文案里写「N 个」即可，别把规则塞进格式化器）。
 *
 * 「把英文界面翻译成中文」那种词典翻译功能**不在这个模块的职责里**：它是独立
 * 扩展（用户 2026-11-24 决定单独维护），这里只管 Nyx 自己的界面语言。
 *
 * 纯逻辑：不读文件系统、不碰 Electron、不读系统区域设置（系统值由调用方传进来），
 * 这样断言可以在纯 Node 里直接跑。
 */

/** 支持的语言，顺序即设置页里的展示顺序 */
const SUPPORTED_LOCALES = Object.freeze(['zh-CN', 'en-US']);

/** 缺省语言：新装用户、语言包缺键、传入了不认识的取值时都用它 */
const DEFAULT_LOCALE = 'zh-CN';

/** 语言在设置页里的中文名（语言名字本身不翻译，两种界面下都这样显示） */
const LOCALE_LABELS = Object.freeze({
  'zh-CN': '简体中文',
  'en-US': 'English',
});

/** 占位符：只认 {name} 这种形式，名字允许字母开头、点与短横 */
const PLACEHOLDER = /\{([a-zA-Z][\w.-]*)\}/g;

const DICTIONARIES = Object.freeze({
  'zh-CN': require('../locales/zh-CN.json'),
  'en-US': require('../locales/en-US.json'),
});

/**
 * 把各种写法的语言标识归一成支持的那两个之一。
 *
 * 认得的写法：`zh`、`zh-CN`、`zh_CN`、`zh-Hans-CN`、`en`、`en-US`、`en-GB`、
 * `en-Latn-US`，以及 `en-US,en;q=0.9` 这种带权重与备选的首选项串（取第一个）。
 * 认不出来返回空串——**空串表示"没有明确偏好"，不是"不支持"**，调用方据此
 * 决定要不要去看系统语言。
 *
 * @param {unknown} raw
 * @returns {string} 'zh-CN' | 'en-US' | ''
 */
function normalizeLocale(raw) {
  if (typeof raw !== 'string') return '';
  const first = raw.split(',')[0].trim();
  if (!first) return '';
  // 去掉 ;q=0.9 之类的权重尾巴
  const tagOnly = first.split(';')[0].trim().replace(/_/g, '-').toLowerCase();
  if (!tagOnly) return '';

  const parts = tagOnly.split('-').filter(Boolean);
  const language = parts[0] || '';
  if (language === 'zh') return 'zh-CN';
  if (language === 'en') return 'en-US';
  return '';
}

/**
 * 决定这次用哪种语言：用户显式选择优先，其次系统语言，最后缺省。
 *
 * @param {unknown} preference 设置里存的值（可能是空串、可能是脏数据）
 * @param {unknown} systemLocales 系统语言列表（主进程从 app.getPreferredSystemLanguages() 取）
 * @returns {{locale: string, source: 'preference'|'system'|'default'}}
 */
function resolveLocale(preference, systemLocales) {
  const fromPreference = normalizeLocale(preference);
  if (fromPreference) return { locale: fromPreference, source: 'preference' };

  const list = Array.isArray(systemLocales) ? systemLocales : [];
  for (const entry of list) {
    const matched = normalizeLocale(entry);
    if (matched) return { locale: matched, source: 'system' };
  }

  return { locale: DEFAULT_LOCALE, source: 'default' };
}

/**
 * 取某语言的语言包。不认识的取值回缺省语言，**不抛错**——界面文案缺一个键
 * 不该把整个页面弄白。
 *
 * @param {unknown} locale
 * @returns {Record<string, string>}
 */
function dictionaryFor(locale) {
  const normalized = normalizeLocale(locale) || DEFAULT_LOCALE;
  return DICTIONARIES[normalized] || DICTIONARIES[DEFAULT_LOCALE];
}

/**
 * 是否真的支持这个语言（用于设置页展示与断言，避免与 normalize 混用语义）。
 *
 * @param {unknown} locale
 * @returns {boolean}
 */
function isSupportedLocale(locale) {
  return SUPPORTED_LOCALES.includes(normalizeLocale(locale));
}

/**
 * 把 `{name}` 换成实参。
 *
 * 三条纪律：
 * 1. 实参里没有的名字**原样留在文案里**（宁可让人看到 `{count}`，也不要静默变空）；
 * 2. 值为 null/undefined 视为没给；
 * 3. 同一个占位符出现多次，每处都换。
 *
 * @param {unknown} template
 * @param {Record<string, string|number>} [vars]
 * @returns {string}
 */
function formatMessage(template, vars) {
  if (typeof template !== 'string') return '';
  const values = vars && typeof vars === 'object' ? vars : {};
  return template.replace(PLACEHOLDER, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole;
    const value = values[name];
    if (value === null || value === undefined) return whole;
    return String(value);
  });
}

/**
 * 取一条界面文案。
 *
 * 返回 `ok:false` 时 `text` 是键名本身（方便在界面上直接看出缺哪条），
 * 同时 `missing:true`——**不静默回退成空串**（红线：失败必须可见）。
 *
 * @param {unknown} locale
 * @param {string} key
 * @param {Record<string, string|number>} [vars]
 * @returns {{ok: boolean, text: string, key: string, locale: string, fallback: boolean, missing: boolean}}
 */
function translate(locale, key, vars) {
  const normalized = normalizeLocale(locale) || DEFAULT_LOCALE;
  const dict = dictionaryFor(normalized);
  const own = typeof key === 'string' ? dict[key] : undefined;

  if (typeof own === 'string') {
    return { ok: true, text: formatMessage(own, vars), key, locale: normalized, fallback: false, missing: false };
  }

  const fellBack = normalized !== DEFAULT_LOCALE;
  const fromDefault = fellBack ? dictionaryFor(DEFAULT_LOCALE)[key] : undefined;
  if (typeof fromDefault === 'string') {
    return { ok: true, text: formatMessage(fromDefault, vars), key, locale: normalized, fallback: true, missing: false };
  }

  return { ok: false, text: typeof key === 'string' ? key : '', key, locale: normalized, fallback: fellBack, missing: true };
}

/**
 * 比较各语言包的键集合（断言与自检用）。
 *
 * 只比键、不比值：值的措辞由人定，键漏了才会在界面上看到键名。
 *
 * @returns {{missing: Record<string, string[]>, extra: Record<string, string[]>}}
 */
function compareDictionaries() {
  const keysByLocale = {};
  for (const locale of SUPPORTED_LOCALES) {
    keysByLocale[locale] = new Set(Object.keys(DICTIONARIES[locale] || {}));
  }

  const missing = {};
  const extra = {};
  for (const locale of SUPPORTED_LOCALES) {
    missing[locale] = [];
    extra[locale] = [];
    for (const other of SUPPORTED_LOCALES) {
      if (other === locale) continue;
      for (const key of keysByLocale[other]) {
        if (!keysByLocale[locale].has(key)) missing[locale].push(key);
      }
    }
    for (const key of keysByLocale[locale]) {
      const shared = SUPPORTED_LOCALES.some((other) => other !== locale && keysByLocale[other].has(key));
      if (!shared) extra[locale].push(key);
    }
    missing[locale] = missing[locale].sort();
    extra[locale] = extra[locale].sort();
  }

  return { missing, extra };
}

/**
 * 语言在界面上的显示名，带标识便于排查（「简体中文（zh-CN）」）。
 *
 * @param {unknown} locale
 * @returns {string}
 */
function describeLocale(locale) {
  const normalized = normalizeLocale(locale) || DEFAULT_LOCALE;
  const label = LOCALE_LABELS[normalized] || normalized;
  return `${label}（${normalized}）`;
}

/**
 * 设置页用的语言备选。
 *
 * @returns {Array<{value: string, label: string}>}
 */
function localeChoices() {
  return SUPPORTED_LOCALES.map((locale) => ({ value: locale, label: LOCALE_LABELS[locale] || locale }));
}

module.exports = {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  LOCALE_LABELS,
  normalizeLocale,
  resolveLocale,
  isSupportedLocale,
  dictionaryFor,
  formatMessage,
  translate,
  compareDictionaries,
  describeLocale,
  localeChoices,
};
