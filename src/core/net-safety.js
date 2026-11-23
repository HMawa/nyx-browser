'use strict';

/**
 * 出站取图的目标地址安检（纯逻辑，零依赖）。
 *
 * 为什么要有这一层：媒体预览与「摘要导出连图」都会把**页面上的地址**交给
 * 主进程的网络栈去取图。页面是任意第三方内容，它完全可以放一张
 * `<img src="http://192.168.1.1/xxx">` 或指向云元数据 `169.254.169.254`。
 * 主进程取图与渲染层取图不是一回事：
 *   - 渲染层有 CORS / Private Network Access 限制，主进程没有；
 *   - 主进程默认带着 session 的 cookie，跟随 3xx 会一路跳进内网；
 *   - 用户的图省事换来的是一次内网探测（SSRF）。
 *
 * 所以任何"页面给的地址 → 主进程发请求"的路径，都必须先过这里：
 *   1. 只认 http/https，且不许带账号口令；
 *   2. 主机名不许是本机名（localhost / *.local / *.internal …）；
 *   3. IPv4 字面量（含 `127.1`、`0x7f000001`、`2130706433`、`0177.0.0.1`
 *      这些浏览器能接受、正则容易漏的写法）与 IPv6 字面量逐段判私网段；
 *   4. 域名交给调用方解析成 IP 再判一次（防 DNS 指向内网）；
 *   5. 重定向由调用方手工跟随，**每一跳都要重新过这一层**。
 *
 * 判定只返回"能取 / 不能取 + 中文原因"，不自己发请求，便于单测。
 */

/** 被拦下的种类（用于日志与断言，文案走 describeBlockedFetch） */
const BLOCK_KINDS = {
  protocol: '不是 http/https 链接',
  credentials: '地址里带账号口令',
  localname: '本机名或局域网专用域名',
  loopback: '回环地址（指向本机）',
  private: '私网地址',
  linklocal: '链路本地地址',
  metadata: '云元数据地址',
  cgnat: '运营商级 NAT 地址',
  reserved: '保留/组播地址',
};

/** 重定向最多跟几跳：正常图床 1–2 跳，再多就是可疑 */
const MAX_REDIRECT_HOPS = 3;

/** 这些状态码要手工跟随（fetch 里用 redirect: 'manual' 拿到的就是它们） */
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * 把 IPv4 的各种写法归一成 [a,b,c,d]（判不出来返回 null）。
 *
 * Chromium 接受 `127.1`、`0x7f.0.0.1`、`2130706433` 这类简写，安全正则只看
 * 点分四段会漏掉——攻击者只要写 `http://2130706433/` 就能进 127.0.0.1。
 */
function parseIpv4(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (!/^[0-9a-fx.]+$/i.test(raw)) return null;
  const parts = raw.split('.');
  if (!parts.length || parts.length > 4) return null;

  const nums = [];
  for (const part of parts) {
    if (!part) return null;
    let value = NaN;
    if (/^0x[0-9a-f]+$/i.test(part)) value = parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) value = parseInt(part.slice(1), 8);
    else if (/^\d+$/.test(part)) value = parseInt(part, 10);
    else return null;
    if (!Number.isFinite(value) || value < 0) return null;
    nums.push(value);
  }

  if (nums.length === 1) {
    const value = nums[0];
    if (value > 0xffffffff) return null;
    return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  }

  const last = nums.pop();
  const rest = nums;
  const room = 4 - rest.length;
  if (last >= 256 ** room) return null;
  for (const n of rest) if (n > 255) return null;

  const out = rest.slice();
  for (let i = 0; i < room; i += 1) {
    out.push((last >>> (8 * (room - 1 - i))) & 255);
  }
  return out;
}

/** [a,b,c,d] → 点分字符串 */
function joinIpv4(parts) {
  return parts.join('.');
}

/**
 * 判断一个**字面量**主机是否落在内网/保留段（域名返回空串，交给调用方解析）。
 * 返回：'' | 'loopback' | 'private' | 'linklocal' | 'metadata' | 'cgnat' | 'reserved'
 */
function classifyHostLiteral(host) {
  const raw = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!raw) return '';

  const v4 = parseIpv4(raw);
  if (v4) {
    const [a, b] = v4;
    const text = joinIpv4(v4);
    if (text === '169.254.169.254') return 'metadata';
    if (a === 127) return 'loopback';
    if (a === 10) return 'private';
    if (a === 172 && b >= 16 && b <= 31) return 'private';
    if (a === 192 && b === 168) return 'private';
    if (a === 169 && b === 254) return 'linklocal';
    if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
    if (a === 0) return 'reserved';
    if (a >= 224) return 'reserved';
    return '';
  }

  if (raw.includes(':')) {
    // IPv4 映射的 IPv6：::ffff:127.0.0.1 / ::ffff:7f00:1
    const mapped = raw.match(/^::ffff:(.+)$/);
    if (mapped) {
      const tail = mapped[1];
      if (tail.includes('.')) return classifyHostLiteral(tail) || '';
      const hex = tail.split(':');
      if (hex.length === 2) {
        const word = hex.map((h) => parseInt(h, 16));
        if (word.every((n) => Number.isFinite(n))) {
          const v4mapped = [(word[0] >> 8) & 255, word[0] & 255, (word[1] >> 8) & 255, word[1] & 255];
          return classifyHostLiteral(joinIpv4(v4mapped)) || '';
        }
      }
      return 'reserved';
    }
    const compact = raw.replace(/:0+/g, ':').replace(/::+$/, compactTail(raw));
    if (/^(0:){0,6}0?1$/.test(raw) || raw === '::1' || /^::ffff:7f00:1$/.test(raw)) return 'loopback';
    if (raw === '::' || compact === '::') return 'reserved';
    const first = parseInt(raw.split(':')[0] || '0', 16);
    if (/^f[cd]/.test(raw)) return 'private';
    if (/^fe[89ab]/.test(raw)) return 'linklocal';
    if (/^ff/.test(raw)) return 'reserved';
    if (Number.isFinite(first) && first >= 0xff00) return 'reserved';
    return '';
  }

  if (raw === 'localhost' || raw.endsWith('.localhost')) return 'loopback';
  if (raw.endsWith('.local') || raw.endsWith('.internal') || raw.endsWith('.home.arpa') || raw.endsWith('.lan')) {
    return 'localname';
  }
  return '';
}

/** 给 `::` 尾巴留个可读值（纯工具，避免上面正则太绕） */
function compactTail(raw) {
  return raw.startsWith('::') ? '::' : '';
}

/**
 * 判一个取图地址能不能交给主进程去取。
 * @param {string} rawUrl
 * @returns {{ok:boolean, kind:string, host:string, protocol:string, reason:string}}
 */
function classifyFetchTarget(rawUrl) {
  const text = String(rawUrl || '').trim();
  const deny = (kind, host, protocol) => ({
    ok: false,
    kind,
    host: host || '',
    protocol: protocol || '',
    reason: BLOCK_KINDS[kind] || '地址不安全',
  });

  if (!text) return deny('protocol', '', '');

  let parsed = null;
  try {
    parsed = new URL(text);
  } catch {
    return deny('protocol', '', '');
  }

  const protocol = String(parsed.protocol || '').toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') return deny('protocol', parsed.hostname, protocol);

  const host = String(parsed.hostname || '').toLowerCase();
  if (!host) return deny('protocol', '', protocol);

  // 带账号口令的地址：既可能是钓鱼，也可能被用来做解析混淆
  if (parsed.username || parsed.password) return deny('credentials', host, protocol);

  const literal = classifyHostLiteral(host);
  if (literal) return deny(literal, host, protocol);

  return { ok: true, kind: '', host, protocol, reason: '' };
}

/** 把判定结果翻成一句人话（界面与 Markdown 都直接显示这句） */
function describeBlockedFetch(result) {
  const host = (result && result.host) || '这个地址';
  const reason = (result && result.reason) || '地址不安全';
  return `${host} 不能取：${reason}。本页只允许取公网图片。`;
}

/** 判定“解析出来的 IP”是否该拦（域名解析后调用） */
function classifyResolvedAddress(address) {
  return classifyHostLiteral(address);
}

module.exports = {
  BLOCK_KINDS,
  MAX_REDIRECT_HOPS,
  REDIRECT_STATUS,
  classifyFetchTarget,
  classifyHostLiteral,
  classifyResolvedAddress,
  describeBlockedFetch,
  parseIpv4,
};
