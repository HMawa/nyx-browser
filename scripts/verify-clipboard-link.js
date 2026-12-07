'use strict';

/**
 * 剪贴板链接判定回归（纯 Node，不启动 Electron）。
 *
 * 测什么：`src/core/clipboard-link.js` 的 `parseClipboardLink()` / `decidePasteOpen()`。
 * 这条链路有三个入口（托盘菜单、粘贴即开、nyx://open），判定必须只有一套：
 * 只放行 http/https，多行文本不算链接，裸域名补 https 并在结果里标记"是我补的"。
 *
 * 用法：
 *   node scripts/verify-clipboard-link.js
 *
 * 零第三方依赖。
 */

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { MAX_LINK_LENGTH, parseClipboardLink, decidePasteOpen } = require(
  path.join(ROOT, 'src', 'core', 'clipboard-link.js'),
);

const results = [];
function check(label, fn) {
  let ok = false;
  let detail = '';
  try {
    const out = fn();
    ok = out === true || (out && out.ok === true);
    detail = out && typeof out === 'object' ? JSON.stringify(out.detail ?? out) : String(out);
  } catch (err) {
    ok = false;
    detail = `抛异常：${err.message}`;
  }
  results.push({ label, ok, detail });
  console.log(`${ok ? '[Nyx] ✔' : '[Nyx] ✘'} ${label}${detail ? `　｜${detail}` : ''}`);
}

/** 断言"被拒绝且原因码正确" */
function rejected(input, code) {
  const r = parseClipboardLink(input);
  return {
    ok: r.ok === false && r.code === code && typeof r.reason === 'string' && r.reason.length > 4,
    detail: { code: r.code, reason: r.reason },
  };
}

console.log('[Nyx] 剪贴板链接判定回归');

check('1. 空剪贴板：不动，给一句人话', () => {
  const r = parseClipboardLink('');
  return { ok: r.ok === false && r.code === 'EMPTY' && r.reason.includes('剪贴板是空的'), detail: { code: r.code, reason: r.reason } };
});

check('2. 只有空白也算空', () => rejected('   \n\t ', 'EMPTY'));

check('3. 非字符串输入不崩（数字 / null / 对象）', () => {
  const a = parseClipboardLink(null);
  const b = parseClipboardLink(42);
  const c = parseClipboardLink({ url: 'https://example.com' });
  return { ok: [a, b, c].every((r) => r.ok === false && r.code === 'NOT_TEXT'), detail: { a: a.code, b: b.code, c: c.code } };
});

check('4. 标准 https 链接原样放行，规范化成绝对地址', () => {
  const r = parseClipboardLink('https://example.com/a/b?c=1#d');
  return {
    ok: r.ok === true && r.url === 'https://example.com/a/b?c=1#d' && r.guessedScheme === false,
    detail: { url: r.url, guessedScheme: r.guessedScheme },
  };
});

check('5. http 也放行（不做 https 升级，尊重原文）', () => {
  const r = parseClipboardLink('http://127.0.0.1:8080/x');
  return { ok: r.ok === true && r.url === 'http://127.0.0.1:8080/x', detail: { url: r.url } };
});

check('6. 裸域名补 https://，并标记是我补的', () => {
  const r = parseClipboardLink('example.com/a?b=1');
  return {
    ok: r.ok === true && r.url === 'https://example.com/a?b=1' && r.guessedScheme === true,
    detail: { url: r.url, guessedScheme: r.guessedScheme },
  };
});

check('7. 裸域名带端口与路径', () => {
  const r = parseClipboardLink('news.site.org:8443/today');
  return { ok: r.ok === true && r.url === 'https://news.site.org:8443/today', detail: { url: r.url } };
});

check('8. javascript: 一律拒绝，理由里点名它', () => {
  const r = parseClipboardLink('javascript:alert(1)');
  return {
    ok: r.ok === false && r.code === 'BAD_SCHEME' && r.reason.includes('javascript:') && /不会|不碰/.test(r.reason),
    detail: { code: r.code, reason: r.reason },
  };
});

check('9. file: / data: / about: / chrome: 全部拒绝', () => {
  const codes = ['file:///C:/Windows/notepad.exe', 'data:text/html,<b>x', 'about:blank', 'chrome://settings/'].map(
    (t) => parseClipboardLink(t).code,
  );
  return { ok: codes.every((c) => c === 'BAD_SCHEME'), detail: { codes } };
});

check('10. 多行内容不当成链接（复制了半篇文章）', () => rejected('https://a.com\nhttps://b.com', 'MULTIPLE_LINES'));

check('11. 中间带空格的不当链接', () => rejected('https://a.com/x y', 'MULTIPLE_LINES'));

check('12. Markdown / 尖括号包着的链接能剥掉外层', () => {
  const r = parseClipboardLink('<https://example.com/z>');
  return { ok: r.ok === true && r.url === 'https://example.com/z', detail: { url: r.url } };
});

check('13. Markdown 语法 [文字](链接) 不硬猜，直接说不像网址', () => rejected('[点我](https://example.com)', 'NOT_A_LINK'));

check('14. 结尾带中文句号/顿号能剥掉（"链接。"很常见）', () => {
  const r = parseClipboardLink('https://example.com/a。');
  return { ok: r.ok === true && r.url === 'https://example.com/a', detail: { url: r.url } };
});

check('15. 纯数字 / 一句话不当成链接', () => {
  const a = parseClipboardLink('12345');
  const b = parseClipboardLink('今天天气不错');
  return { ok: a.code === 'NOT_A_LINK' && b.code === 'NOT_A_LINK', detail: { a: a.code, b: b.code } };
});

check(`16. 超过 ${MAX_LINK_LENGTH} 字直接拒绝，并说清字数量级`, () => {
  const long = `https://example.com/${'a'.repeat(MAX_LINK_LENGTH)}`;
  const r = parseClipboardLink(long);
  return { ok: r.ok === false && r.code === 'TOO_LONG' && r.reason.includes(String(long.length)), detail: { code: r.code, len: long.length } };
});

check('17. 粘贴即开：地址栏空 + 有效链接 → 接管', () => {
  const d = decidePasteOpen({ text: 'example.com/x', addressBarValue: '' });
  return { ok: d.ok === true && d.url === 'https://example.com/x', detail: { url: d.url } };
});

check('18. 粘贴即开：地址栏非空时绝不接管（不打断用户输入）', () => {
  const d = decidePasteOpen({ text: 'https://example.com/x', addressBarValue: '正在输入' });
  return { ok: d.ok === false && d.code === 'ADDRESS_BUSY' && !d.reason, detail: { code: d.code } };
});

check('19. 粘贴即开：剪贴板不是链接时给出与托盘一致的理由', () => {
  const d = decidePasteOpen({ text: '随便一段话', addressBarValue: '' });
  const t = parseClipboardLink('随便一段话');
  return { ok: d.ok === false && d.code === t.code && d.reason === t.reason, detail: { code: d.code } };
});

/* ------------------------- 接线（静态断言） ------------------------- */

const fs = require('node:fs');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

check('20. 主进程用的是这个模块判定，而不是自己写一条正则', () => {
  const main = read('src/main.js');
  return {
    ok: /require\('\.\/core\/clipboard-link'\)/.test(main) && /clipboardLink\.parseClipboardLink\(/.test(main),
  };
});

check('21. 托盘菜单里有「打开剪贴板里的链接」这一项，并且接的是同一执行点', () => {
  const main = read('src/main.js');
  const at = main.indexOf('打开剪贴板里的链接');
  return { ok: at > 0 && /label: '打开剪贴板里的链接', click: \(\) => void openClipboardLink\(\)/.test(main), detail: { at } };
});

check('22. 开不了要当面说原因；成功才开标签页，且先把窗口叫出来', () => {
  const main = read('src/main.js');
  const fn = main.slice(main.indexOf('async function openClipboardLink'), main.indexOf('async function openClipboardLink') + 1800);
  const notify = /if \(!parsed\.ok\)[\s\S]{0,400}notifyNotice\(\{[\s\S]{0,200}parsed\.reason/.test(fn);
  const order = fn.indexOf('showMainWindow()') > 0 && fn.indexOf('showMainWindow()') < fn.indexOf('openInNewTab(parsed.url)');
  const successNotice = /code: 'CLIPBOARD_LINK_OPENED'/.test(fn);
  return { ok: notify && order && successNotice, detail: { notify, order, successNotice } };
});

check('23. IPC 不接受渲染层传地址：链接一律从剪贴板现读', () => {
  const main = read('src/main.js');
  const preload = read('src/preload.js');
  return {
    ok:
      /ipcMain\.handle\('nyx:clipboard:open-link', \(\) => openClipboardLink\(\)\)/.test(main) &&
      /clipboardOpenLink: \(\) => ipcRenderer\.invoke\('nyx:clipboard:open-link'\)/.test(preload),
  };
});

check('24. 「关闭到托盘」默认开；关掉时关窗会真退出（不是藏起来）', () => {
  const ui = read('src/core/ui-store.js');
  const main = read('src/main.js');
  return {
    ok:
      /closeToTray: true/.test(ui) &&
      /win\.on\('close', \(event\) => \{[\s\S]{0,520}runtime\.uiStore\.get\(\)\.closeToTray !== false[\s\S]{0,220}app\.quit\(\)/.test(main),
  };
});

check('25. 设置页有这张卡：开关、徽标、保存后立刻反映', () => {
  const html = read('src/renderer/settings.html');
  const js = read('src/renderer/settings.js');
  return {
    ok:
      /id="pref-close-to-tray"/.test(html) &&
      /id="tray-state"/.test(html) &&
      /function applyTrayState\(prefs\)/.test(js) &&
      /key === 'closeToTray'/.test(js),
  };
});

check('26. 两个语言包都有这批新键（各 10 条），键集合一致', () => {
  const zh = JSON.parse(read('src/locales/zh-CN.json').replace(/^\uFEFF/, ''));
  const en = JSON.parse(read('src/locales/en-US.json').replace(/^\uFEFF/, ''));
  const need = [
    'settings.card.trayWindow',
    'settings.badge.trayStay',
    'settings.badge.trayQuit',
    'settings.body.trayHeadTitle',
    'settings.body.trayIntro',
    'settings.body.closeToTrayTitle',
    'settings.body.closeToTrayDesc',
    'settings.body.closeToTraySwitch',
    'settings.dynamic.closeToTrayOn',
    'settings.dynamic.closeToTrayOff',
  ];
  const missingZh = need.filter((k) => typeof zh[k] !== 'string');
  const missingEn = need.filter((k) => typeof en[k] !== 'string');
  return { ok: !missingZh.length && !missingEn.length, detail: { missingZh, missingEn } };
});

check('粘贴即开：地址栏空着、剪贴板是链接 → 打开', () => {
  const out = decidePasteOpen({ text: 'https://example.org/a', addressBarValue: '' });
  return { ok: out.ok === true && out.url === 'https://example.org/a', detail: out };
});

check('粘贴即开：地址栏有字就不抢（粘贴是编辑动作，不能被猜链接打断）', () => {
  const out = decidePasteOpen({ text: 'https://example.org/a', addressBarValue: 'nyx' });
  return { ok: out.ok === false && out.code === 'ADDRESS_BUSY', detail: out };
});

check('粘贴即开：不是链接时把原文回给渲染层，不许吞', () => {
  const text = '这是一段普通文字';
  const out = decidePasteOpen({ text, addressBarValue: '' });
  return { ok: out.ok === false && out.code === 'NOT_A_LINK', detail: out };
});

check('主进程：粘贴即开的 IPC 复用 decidePasteOpen，失败时把 text 原样回传', () => {
  const main = read('src/main.js');
  const start = main.indexOf("ipcMain.handle('nyx:clipboard:paste-open'");
  if (start < 0) return { ok: false, detail: '没找到 IPC' };
  const body = main.slice(start, start + 1400);
  return {
    ok:
      /clipboardLink\.decidePasteOpen\(\{ text, addressBarValue: '' \}\)/.test(body) &&
      /opened: false[\s\S]{0,120}text: typeof text === 'string' \? text : ''/.test(body) &&
      body.includes('openInNewTab(decision.url)'),
    detail: { hasDecide: /decidePasteOpen/.test(body), hasText: /text: typeof text/.test(body) },
  };
});

check('preload：粘贴即开接口在，且不带任何地址参数', () => {
  const preload = read('src/preload.js');
  return {
    ok: /clipboardPasteOpen: \(\) => ipcRenderer\.invoke\('nyx:clipboard:paste-open'\)/.test(preload),
  };
});

check('渲染层：只在地址栏空且无选区时接管粘贴，非链接用 insertText 放回', () => {
  const js = read('src/renderer/renderer.js');
  const start = js.indexOf("els.address.addEventListener('paste'");
  if (start < 0) return { ok: false, detail: '没找到 paste 监听' };
  const body = js.slice(start, start + 900);
  return {
    ok:
      /String\(els\.address\.value \|\| ''\)\.trim\(\)\) return/.test(body) &&
      /selectionStart !== els\.address\.selectionEnd\) return/.test(body) &&
      body.includes('event.preventDefault()') &&
      body.includes("document.execCommand('insertText', false, text)"),
    detail: { body: body.slice(0, 200) },
  };
});

const failed = results.filter((r) => !r.ok);
console.log('');
console.log(`[剪贴板链接] 共 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  for (const f of failed) console.log(`  · 失败：${f.label}｜${f.detail}`);
  process.exit(1);
}
