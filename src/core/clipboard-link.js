'use strict';

/**
 * 剪贴板里"像链接的那一行"能不能打开——纯函数，不碰剪贴板、不碰窗口。
 *
 * 为什么单独抽出来：这条链路有三个入口（托盘菜单、粘贴即开、nyx://open），
 * 三个入口必须给同一套判断和同一句人话，否则"托盘能开、粘贴不能开"这种
 * 互相矛盾的行为迟早出现。窗口与剪贴板都留给调用方，这里只管判定。
 *
 * 红线：
 *   - 只放行 http / https；javascript: / data: / file: / chrome: / about: 一律拒绝；
 *   - 一段里有多行、或中间带空格的，不当成链接（那多半是复制了半篇文章）；
 *   - 长度设上限，避免把整份文档拿去解析。
 */

/** 一条链接的长度上限：再长就不像用户手动复制的地址了 */
const MAX_LINK_LENGTH = 4096;

/** 只允许的协议（小写比较） */
const ALLOWED_PROTOCOLS = ['http:', 'https:'];

/** 中文标点常被一起复制进来（微信/文档里"链接。"很常见），只剥这些，不碰 ASCII */
const TRAILING_CJK_PUNCT = /[。，、；：！？）》」』】]+$/;

/**
 * 失败结果。
 * @param {string} code 机器可读的原因码
 * @param {string} reason 给用户看的中文原因（能直接显示）
 */
function fail(code, reason) {
  return { ok: false, code, reason, url: '' };
}

/**
 * 从剪贴板文本里取出一条可打开的链接。
 *
 * @param {string} input 剪贴板原文（可以是多行、带引号、带中文标点）
 * @returns {{ok: boolean, url: string, guessedScheme?: boolean, code?: string, reason?: string}}
 *   ok 为真时 url 已归一化为绝对地址；guessedScheme 表示"原文没写协议，补了 https://"
 */
function parseClipboardLink(input) {
  if (typeof input !== 'string') return fail('NOT_TEXT', '剪贴板里不是文字，没有可打开的链接。');

  let text = input.trim();
  if (!text) return fail('EMPTY', '剪贴板是空的：先复制一条链接，再回来打开。');
  if (text.length > MAX_LINK_LENGTH) {
    return fail('TOO_LONG', `剪贴板里的文字太长（${text.length} 字），不像一条单独的链接。`);
  }

  // 有些程序复制链接会带尖括号或引号（Markdown、终端）
  text = text.replace(/^[<"'「『（(]+/, '').replace(/[>"'」』）)]+$/, '');
  text = text.replace(/^[\s]+|[\s]+$/g, '');
  // 多行 / 中间有空白：不是"一条链接"
  if (/\s/.test(text)) {
    return fail('MULTIPLE_LINES', '剪贴板里有多行或中间带空格的内容，不是单独一条链接。');
  }

  text = text.replace(TRAILING_CJK_PUNCT, '');
  if (!text) return fail('EMPTY', '剪贴板里没有可打开的链接。');

  let candidate = text;
  let guessedScheme = false;
  // 注意：不能只用 `/^[a-z][a-z0-9+.-]*:/` 判断"有没有协议"——`news.site.org:8443/today`
  // 里的 `news.site.org:` 也满足那个正则，会被误判成协议名。先认"裸域名（可带端口）"，
  // 认不出来才当协议处理；这也让 host:port 形式不用逼用户补 https://。
  const bareDomain = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?([/?#].*)?$/i.test(candidate);
  const schemeLike = /^[a-z][a-z0-9+.-]*:/i.test(candidate);

  if (!schemeLike || bareDomain) {
    // 裸域名：example.com / example.com/a?b=1 / example.com:8443/x
    if (!bareDomain) {
      return fail('NOT_A_LINK', '剪贴板里没有可打开的链接（看起来不像网址）。');
    }
    candidate = `https://${candidate}`;
    guessedScheme = true;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    return fail('UNPARSABLE', '这条链接解析不了：可能少了域名，或标点写错了。');
  }

  if (!ALLOWED_PROTOCOLS.includes(url.protocol.toLowerCase())) {
    return fail(
      'BAD_SCHEME',
      `只能打开 http / https 链接；${url.protocol} 这类地址不会被打开（本机文件、脚本地址都在此列）。`,
    );
  }
  if (!url.hostname) return fail('NO_HOST', '这条链接没有域名，打不开。');

  return { ok: true, url: url.href, guessedScheme };
}

/**
 * 「粘贴即开」用的判定：只有在**地址栏是空的时候**才接管，否则用户正在输入，
 * 拿剪贴板去打断他是帮倒忙。
 *
 * @param {{text: string, addressBarValue: string}} input
 */
function decidePasteOpen(input) {
  const addressBarValue = input && typeof input.addressBarValue === 'string' ? input.addressBarValue.trim() : '';
  if (addressBarValue) return { ok: false, code: 'ADDRESS_BUSY', url: '' };
  const parsed = parseClipboardLink(input && input.text);
  if (!parsed.ok) return { ok: false, code: parsed.code, reason: parsed.reason, url: '' };
  return parsed;
}

module.exports = {
  MAX_LINK_LENGTH,
  ALLOWED_PROTOCOLS,
  parseClipboardLink,
  decidePasteOpen,
};
