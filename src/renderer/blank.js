/*
 * 空白页的语言贴字（i18n-7）。
 *
 * 这一页原本没有脚本（CSP `default-src 'none'`），为了切语言只放开
 * `script-src 'self'`——仍然不允许内联脚本、不允许联网，只多加载同目录两个文件。
 */

(function initBlankPage() {
  if (!window.PageI18n || typeof window.PageI18n.initPageI18n !== 'function') return;
  if (!window.nyx) return;
  window.PageI18n.initPageI18n({ api: window.nyx }).catch(() => {
    /* 语言接口不可用就保持中文原文，页面本身不受影响 */
  });
})();
