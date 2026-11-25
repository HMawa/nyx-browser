'use strict';

/**
 * 脚本执行策略（三档 + 按站点例外）。
 *
 * 口径来自实际做法，不是自己发明的：
 * - Tor Browser 的 Standard / Safer / Safest：Safer 对非 HTTPS 页面禁用脚本，
 *   Safest 全站禁用；两者都能按站点临时放行，否则网银/支付类站点直接不可用。
 * - Chrome 的按站点控制（允许/阻止）证明「一刀切」不够用，例外名单是必需品。
 * - Brave Shields 的 Block scripts 可以全局也可以按站点，但误伤很常见——所以
 *   每次拦下来的页面都要能一眼看出「是策略拦的」，并给出放行入口。
 *
 * 本模块只做判定，不碰 Electron，也不写盘：
 * 判定顺序是「站点例外 → 非网页地址 → 档位」，站点例外永远优先于档位，
 * 因为用户手动加的那一条就是他此刻的真实意图。
 *
 * 边界（必须让用户看见）：关脚本减少的是「执行代码 / 被漏洞利用的面」，
 * 它不是反指纹措施。CSS、字体、TLS 握手指纹、IP 与时区照样能区分用户，
 * 这段说明由界面原样展示，不许被压缩成一句「更安全」。
 */

const LEVELS = ['allow', 'safer', 'block'];

const LEVEL_LABELS = {
  allow: '允许脚本（默认）',
  safer: '只在 HTTPS 页面允许脚本',
  block: '禁用脚本',
};

const LEVEL_NOTES = {
  allow: '页面脚本照常执行，兼容性最好。',
  safer: 'HTTPS 页面照常，HTTP 页面不执行脚本。多数站点都能用，纯 HTTP 的老站点会缺功能。',
  block: '所有网页都不执行脚本。最省心也最容易坏页面，登录、支付、评论多半不能用。',
};

const DEFAULT_POLICY = { level: 'allow', sites: [] };

const SITE_MODES = ['allow', 'block'];

const MAX_SITES = 200;

const MAX_HOST_LEN = 253;

/** 这些地址不是「网页」，脚本策略不参与判定（应用页自己要用脚本） */
const INTERNAL_SCHEMES = new Set([
  'file:',
  'chrome-extension:',
  'about:',
  'data:',
  'blob:',
  'chrome:',
  'nyx:',
]);

/**
 * 域名归一：小写、去掉端口与末尾点；不是域名就返回空串。
 * 空串不参与匹配——宁可判定不出来，也不要让一条脏规则命中整站。
 */
function normalizeHost(raw) {
  const text = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!text) return '';
  let host = text;
  if (host.includes('://')) {
    try {
      host = new URL(host).hostname;
    } catch {
      return '';
    }
  }
  host = host.replace(/^\[|\]$/g, '');
  const colon = host.indexOf(':');
  if (colon > 0 && host.indexOf(':', colon + 1) === -1) host = host.slice(0, colon);
  host = host.replace(/\.$/, '');
  if (!host || host.length > MAX_HOST_LEN) return '';
  if (host.includes('/') || host.includes(' ') || host.includes('@')) return '';
  if (!host.includes('.') && host !== 'localhost') return '';
  return host;
}

/** 归一一条站点例外；非法则返回 null（由调用方决定是丢弃还是报错） */
function normalizeSiteRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const host = normalizeHost(raw.host);
  if (!host) return null;
  const mode = SITE_MODES.includes(raw.mode) ? raw.mode : 'allow';
  const note = typeof raw.note === 'string' ? raw.note.slice(0, 80) : '';
  return { host, mode, note };
}

/** 脏策略整体兜底：坏条目逐条丢弃，绝不因为一条脏数据把整份策略变成「允许」 */
function normalizePolicy(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const level = LEVELS.includes(value.level) ? value.level : DEFAULT_POLICY.level;
  const list = Array.isArray(value.sites) ? value.sites : [];
  const seen = new Set();
  const sites = [];
  for (const item of list) {
    const rule = normalizeSiteRule(item);
    if (!rule || seen.has(rule.host)) continue;
    seen.add(rule.host);
    sites.push(rule);
    if (sites.length >= MAX_SITES) break;
  }
  return { level, sites };
}

/** 站点例外命中：host 相同或以 .host 收尾（子域继承），取最长的那条 */
function findSiteRule(sites, host) {
  if (!host || !Array.isArray(sites)) return null;
  let best = null;
  for (const rule of sites) {
    if (!rule || !rule.host) continue;
    if (host === rule.host || host.endsWith('.' + rule.host)) {
      if (!best || rule.host.length > best.host.length) best = rule;
    }
  }
  return best;
}

function schemeOf(raw) {
  const text = String(raw || '');
  const at = text.indexOf(':');
  if (at <= 0) return '';
  return text.slice(0, at + 1).toLowerCase();
}

function hostOf(raw) {
  try {
    return normalizeHost(new URL(String(raw)).hostname);
  } catch {
    return '';
  }
}

/**
 * 判定一个地址是否允许执行脚本。
 * 返回 { allowed, layer, reason }：
 * - layer = site-allow / site-block / internal / level-block / level-safer-http / level-allow
 * - reason 是给界面看的中文句子，不许为空
 */
function resolveScriptPolicy(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const policy = normalizePolicy(raw.policy);
  const url = String(raw.url || '');
  const scheme = schemeOf(url);

  if (INTERNAL_SCHEMES.has(scheme)) {
    return { allowed: true, layer: 'internal', reason: '本机页面（应用页）不受脚本策略影响。' };
  }

  const host = hostOf(url);
  const rule = findSiteRule(policy.sites, host);
  if (rule) {
    if (rule.mode === 'block') {
      return {
        allowed: false,
        layer: 'site-block',
        reason: `${host} 在「禁止脚本」名单里，脚本不会执行。`,
      };
    }
    return {
      allowed: true,
      layer: 'site-allow',
      reason: `${host} 在「允许脚本」名单里，不受档位限制。`,
    };
  }

  if (policy.level === 'block') {
    return { allowed: false, layer: 'level-block', reason: '当前档位是「禁用脚本」，所有网页都不执行脚本。' };
  }

  if (policy.level === 'safer') {
    if (scheme === 'https:') {
      return { allowed: true, layer: 'level-safer-https', reason: '当前档位是「只在 HTTPS 允许脚本」，这个页面是 HTTPS。' };
    }
    return {
      allowed: false,
      layer: 'level-safer-http',
      reason: '当前档位是「只在 HTTPS 允许脚本」，这个页面不是 HTTPS，脚本不会执行。',
    };
  }

  return { allowed: true, layer: 'level-allow', reason: '当前档位是「允许脚本」。' };
}

/** 加一条站点例外；同域名覆盖（后写生效），非法域名给出中文原因 */
function addSiteRule(rawList, rawRule) {
  const list = Array.isArray(rawList) ? rawList : [];
  const host = normalizeHost(rawRule && rawRule.host);
  if (!host) {
    return { ok: false, error: '「' + String((rawRule && rawRule.host) || '') + '」看起来不是一个域名。填站点根域名，例如 example.com。' };
  }
  const mode = SITE_MODES.includes(rawRule && rawRule.mode) ? rawRule.mode : 'allow';
  const next = list.filter((item) => item && item.host !== host);
  if (next.length >= MAX_SITES) {
    return { ok: false, error: `例外名单最多 ${MAX_SITES} 条，先删掉一些再加。` };
  }
  next.push({ host, mode, note: typeof rawRule.note === 'string' ? rawRule.note.slice(0, 80) : '' });
  next.sort((a, b) => a.host.localeCompare(b.host));
  return { ok: true, hosts: next.map((item) => item.host), sites: next };
}

function removeSiteRule(rawList, host) {
  const list = Array.isArray(rawList) ? rawList : [];
  const target = normalizeHost(host);
  if (!target) return { ok: false, error: '要删的域名读不出来。' };
  const next = list.filter((item) => item && item.host !== target);
  if (next.length === list.length) return { ok: false, error: `${target} 不在这张名单里。` };
  return { ok: true, hosts: next.map((item) => item.host), sites: next };
}

/**
 * 多行文本 ↔ 站点例外。
 * 每行一个域名；行首 `-` 表示「禁止脚本」，否则是「允许脚本」。空行与 # 注释忽略。
 * 解析失败的行走 error 返回（带行号），不会静默丢弃。
 */
function parseSitesText(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const sites = [];
  const errors = [];
  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const mode = line.startsWith('-') ? 'block' : 'allow';
    const host = normalizeHost(line.replace(/^[-+]\s*/, ''));
    if (!host) {
      errors.push({ line: index + 1, text: line });
      return;
    }
    const existing = sites.findIndex((item) => item.host === host);
    const rule = { host, mode, note: '' };
    if (existing >= 0) sites[existing] = rule;
    else sites.push(rule);
  });
  if (errors.length > 0) {
    const first = errors[0];
    return {
      ok: false,
      sites: [],
      errors,
      error: `第 ${first.line} 行「${first.text}」不是一个域名，整份名单没有保存。`,
    };
  }
  sites.sort((a, b) => a.host.localeCompare(b.host));
  return { ok: true, sites, errors: [] };
}

function formatSitesText(sites) {
  const list = Array.isArray(sites) ? sites : [];
  return list
    .map((item) => (item && item.mode === 'block' ? '-' : '') + (item && item.host ? item.host : ''))
    .filter(Boolean)
    .join('\n');
}

/** 一行话描述当前策略（设置页徽标与顶栏提示共用） */
function describePolicy(policy) {
  const value = normalizePolicy(policy);
  const allow = value.sites.filter((item) => item.mode === 'allow').length;
  const block = value.sites.filter((item) => item.mode === 'block').length;
  const extra = value.sites.length > 0 ? `，另有 ${allow} 个允许 / ${block} 个禁止的站点例外` : '';
  return `${LEVEL_LABELS[value.level]}${extra}`;
}

const DISCLAIMER =
  '关脚本减少的是「执行代码、被漏洞利用的面」，它不是反指纹措施：CSS、字体、TLS 握手指纹、IP 与时区仍然能区分你。';

module.exports = {
  LEVELS,
  LEVEL_LABELS,
  LEVEL_NOTES,
  DISCLAIMER,
  DEFAULT_POLICY,
  SITE_MODES,
  MAX_SITES,
  INTERNAL_SCHEMES,
  normalizeHost,
  normalizeSiteRule,
  normalizePolicy,
  findSiteRule,
  resolveScriptPolicy,
  addSiteRule,
  removeSiteRule,
  parseSitesText,
  formatSitesText,
  describePolicy,
};
