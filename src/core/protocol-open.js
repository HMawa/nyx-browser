'use strict';

/**
 * `nyx://open?...` 协议入口的解析与白名单（纯逻辑，零 Electron 依赖）。
 *
 * 为什么要有白名单：这个协议是**系统级**入口——任何网页/程序都能弹一条
 * `nyx://…` 给 Windows 让它转给我们。协议处理函数如果"照单全收"，
 * 就等于给外部开了一个"让浏览器打开任意地址"的后门（甚至是 `file:` / `javascript:`）。
 *
 * 所以这里的口径：
 *   - 只认 `nyx://open/…` 这一个动作；
 *   - 目标地址必须过 `parseClipboardLink` 那套判定（只放行 http/https，裸域名补 https）；
 *   - 认不出来的一律拒绝，并把原因原样交给上层去提示（不许静默丢）。
 */

const { parseClipboardLink, MAX_LINK_LENGTH } = require('./clipboard-link');

/** 协议名（注册到系统的那一个） */
const PROTOCOL = 'nyx';

/** 协议地址的长度上限：再长就不像人点的了 */
const MAX_PROTOCOL_URL_LENGTH = 4096;

/** 只允许的动作（`nyx://open?url=…` 里的 open）；其余一律拒绝 */
const ALLOWED_ACTIONS = ['open'];

/**
 * 解析一条 `nyx://…`。
 *
 * @param {string} raw 系统传进来的原始字符串，例如 `nyx://open?url=https%3A%2F%2Fexample.org`
 * @returns {{ok:true, action:string, url:string, guessedScheme:boolean}
 *          |{ok:false, code:string, reason:string}}
 */
function parseProtocolUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return fail('EMPTY', '这条协议地址是空的。');
  if (text.length > MAX_PROTOCOL_URL_LENGTH) {
    return fail('TOO_LONG', '这条协议地址太长了（超过 4096 个字符），多半不是正常的链接。');
  }

  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return fail('MALFORMED', '这条协议地址格式不对，没法解析。');
  }

  if (parsed.protocol !== `${PROTOCOL}:`) {
    return fail('BAD_PROTOCOL', `只认 ${PROTOCOL}:// 开头的地址，这条是 ${parsed.protocol || '未知协议'}。`);
  }

  // `nyx://open?url=…` 与 `nyx://open/?url=…` 都接受：host 与 path 谁先到都可能被系统改写
  const action = String(parsed.hostname || '').trim().toLowerCase() || String(parsed.pathname || '').replace(/^\/+/, '').toLowerCase();
  if (!action) {
    return fail('NO_ACTION', `这条协议地址没说要做什​么，应该是 ${PROTOCOL}://open?url=…。`);
  }
  if (!ALLOWED_ACTIONS.includes(action)) {
    return fail('BAD_ACTION', `不认识的协议动作「${action}」：目前只支持 open。`);
  }

  const target = parsed.searchParams.get('url') || parsed.searchParams.get('u') || '';
  if (!target.trim()) {
    return fail('NO_TARGET', '这条协议地址没带要打开的链接（缺 url 参数）。');
  }

  // 复用剪贴板那套判定：协议白名单、多行、裸域名补 https 的口径完全一致
  const link = parseClipboardLink(target);
  if (!link.ok) return fail(link.code, link.reason);

  return { ok: true, action, url: link.url, guessedScheme: Boolean(link.guessedScheme) };
}

/**
 * 从一串命令行参数里找出第一条 `nyx://…`（Windows 把协议地址放在 argv 里）。
 * @param {string[]} argv
 * @returns {string} 找到就返回原文，没有就空串
 */
function findProtocolArg(argv) {
  if (!Array.isArray(argv)) return '';
  for (const item of argv) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text) continue;
    if (text.toLowerCase().startsWith(`${PROTOCOL}://`)) return text;
  }
  return '';
}

function fail(code, reason) {
  return { ok: false, code, reason };
}

module.exports = {
  ALLOWED_ACTIONS,
  MAX_PROTOCOL_URL_LENGTH,
  PROTOCOL,
  findProtocolArg,
  parseProtocolUrl,
};
