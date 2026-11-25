/*
 * 小页面的多语言贴字（i18n-7）。
 *
 * 为什么单独一份：起始页、空白页、下载中心、引导页、地址栏建议、书签三件套
 * 都是各自独立加载的页面，不共享外壳（index.html）那一套 `tr()`；但它们要贴的
 * 东西是同一类——`data-i18n` 文本、`data-i18n-title` 提示、`data-i18n-placeholder`
 * 占位符、`data-i18n-html` 富文本（只放行 strong/code/br）。
 *
 * 取词方式：各页面把自己的桥接对象传进来（外壳页有 `window.nyx`，下载中心是
 * `window.nyxDownloads`，书签浮层是 `window.bmFolder`……）。这里不猜全局名，
 * 谁传谁负责，找不到接口就保持中文原样——绝不把键名漏到界面上。
 *
 * 约束：本文件不联网、不读文件、不碰 Node 能力，只做 DOM 贴字。
 */

(function installPageI18n(global) {
  'use strict';

  /** 富文本只放行这几个标签，其余整体转义（与 settings.js 的 sanitizeRich 同口径，多一个 kbd） */
  const RICH_TAGS = new Set(['strong', 'code', 'br', 'kbd']);
  const RICH_PATTERN = /<\/?([a-zA-Z][\w-]*)\s*\/?>/g;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 白名单外的标签一律转义成文本：宁可看见 `<em>` 这种字面量，也不要注入 */
  function sanitizeRich(html) {
    let out = '';
    let last = 0;
    for (const match of String(html).matchAll(RICH_PATTERN)) {
      out += escapeHtml(String(html).slice(last, match.index));
      const tag = match[1].toLowerCase();
      if (RICH_TAGS.has(tag)) out += match[0];
      else out += escapeHtml(match[0]);
      last = match.index + match[0].length;
    }
    out += escapeHtml(String(html).slice(last));
    return out;
  }

  /**
   * 把一份字典贴到页面上。
   * @param {Record<string, string>} dict 键 → 目标语言文案
   * @returns {{changed: number, missing: string[]}} 贴了几处、缺哪些键
   */
  function applyPageI18n(dict) {
    const table = dict && typeof dict === 'object' ? dict : {};
    const missing = new Set();
    let changed = 0;

    const lookup = (key) => {
      const value = table[key];
      if (typeof value === 'string' && value) return value;
      missing.add(key);
      return '';
    };

    for (const node of document.querySelectorAll('[data-i18n]')) {
      if (node.closest('[data-net-keep]')) continue;
      const value = lookup(node.getAttribute('data-i18n'));
      if (!value) continue;
      node.textContent = value;
      changed += 1;
    }

    for (const [attr, selector] of [
      ['title', '[data-i18n-title]'],
      ['placeholder', '[data-i18n-placeholder]'],
      // 无障碍名（引导页的分步区域靠 aria-label 说明用途），读屏也要跟着换语言
      ['aria-label', '[data-i18n-aria-label]'],
    ]) {
      for (const node of document.querySelectorAll(selector)) {
        if (node.closest('[data-net-keep]')) continue;
        const value = lookup(node.getAttribute(`data-i18n-${attr}`));
        if (!value) continue;
        node.setAttribute(attr, value);
        changed += 1;
      }
    }

    for (const node of document.querySelectorAll('[data-i18n-html]')) {
      if (node.closest('[data-net-keep]')) continue;
      const value = lookup(node.getAttribute('data-i18n-html'));
      if (!value) continue;
      node.innerHTML = sanitizeRich(value);
      changed += 1;
    }

    if (table['page.lang']) document.documentElement.lang = table['page.lang'];
    const titleKey = document.documentElement.getAttribute('data-i18n-document');
    if (titleKey && table[titleKey]) document.title = table[titleKey];

    return { changed, missing: [...missing] };
  }

  /**
   * 启动：先取一次当前语言，再订阅变化。
   * @param {{api?: object, onApplied?: (result: object) => void}} options
   *   api 需要提供 `languageState()` 与（可选）`onLanguageChanged(handler)`
   */
  async function initPageI18n(options) {
    const api = options && options.api;
    if (!api || typeof api.languageState !== 'function') {
      // 没有接口不是错误：保持页面上的中文原文，功能照常可用
      return { ok: false, error: '这个页面没有语言接口，界面保持中文。' };
    }

    const finish = (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const result = applyPageI18n(payload.dict);
      result.locale = payload.resolved && payload.resolved.locale;
      // 页面自己的动态句子（计数、失败原因）要拿这份字典去拼，所以原样带出来
      result.dict = payload.dict && typeof payload.dict === 'object' ? payload.dict : {};
      if (options && typeof options.onApplied === 'function') options.onApplied(result);
    };

    try {
      finish(await api.languageState());
    } catch (err) {
      return { ok: false, error: `读取语言失败：${(err && err.message) || err}` };
    }

    if (typeof api.onLanguageChanged === 'function') {
      api.onLanguageChanged((payload) => finish(payload));
    }

    return { ok: true };
  }

  global.PageI18n = { applyPageI18n, initPageI18n, sanitizeRich };
})(window);
