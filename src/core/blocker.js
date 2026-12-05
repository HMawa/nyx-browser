'use strict';

/**
 * 拦截引擎的「档位 + 列表 + 站点放行」状态层（1.22 M1）
 *
 * 这个模块自己不碰 Electron，也不自己 require 东西：读写文件与算哈希都从外面传进来，
 * 这样纯 Node 就能把「哈希对不上」「档位是关的」「站点放行了」这些分支全测一遍。
 *
 * 三个档位：
 *   off      —— 不拦任何东西（默认值；装完不会突然少一堆东西，用户自己能察觉）
 *   standard —— 只拦随包列表
 *   strict   —— 随包列表 + 更宽的规则（1.22 只做「第三方来源也拦」这一条）
 *
 * 隐私分区恒为 strict，不受这个值影响（隐私优先是产品红线，不跟普通模式的设置走）。
 */

const MODES = Object.freeze(['off', 'standard', 'strict']);
const MODE_LABELS = Object.freeze({ off: '不拦截', standard: '标准', strict: '严格' });
const PREFS_MAX_ALLOW = 200;
const DEFAULT_PREFS = Object.freeze({ mode: 'off', allow: [], updatedAt: 0 });

/**
 * 归一化站点放行名单：只留能解析出主机的条目，去重、按域名排序、上限 200。
 * @param {string[]} list
 * @returns {string[]}
 */
function sanitizeAllow(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const item = String(raw || '').trim().toLowerCase();
    if (!item) continue;
    // 允许用户直接粘整条 URL：把 // 之后、/ 之前那一段当主机
    const host = item.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/^\.+|\.+$/g, '');
    if (!host || host.length > 253) continue;
    if (!/^[a-z0-9.-]+$/.test(host)) continue;
    if (seen.has(host)) continue;
    seen.add(host);
    out.push(host);
    if (out.length >= PREFS_MAX_ALLOW) break;
  }
  return out.sort();
}

/**
 * 把磁盘上的偏好整理成可用状态：任何脏值都退回默认，绝不因为文件坏了就自动开拦截。
 * @param {any} raw
 * @param {number} [now]
 * @returns {{ mode: 'off'|'standard'|'strict', allow: string[], updatedAt: number }}
 */
function sanitizePrefs(raw, now) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const mode = MODES.includes(input.mode) ? input.mode : DEFAULT_PREFS.mode;
  const allow = sanitizeAllow(input.allow);
  const updatedAt = Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : (now || 0);
  return { mode, allow, updatedAt };
}

/**
 * 读偏好。文件不存在算「第一次运行」，按默认值（关着）处理；读坏了要报出来，但不改档位。
 * @param {{ readFileSync: Function }} fsApi
 * @param {string} file
 * @returns {{ ok: boolean, prefs: object, existed: boolean, error?: string }}
 */
function readPrefs(fsApi, file) {
  try {
    const text = fsApi.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text);
    return { ok: true, prefs: sanitizePrefs(parsed), existed: true };
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOENT') return { ok: true, prefs: sanitizePrefs(null), existed: false };
    return {
      ok: false,
      prefs: sanitizePrefs(null),
      existed: true,
      error: `拦截设置读取失败（${(err && err.message) || '原因未知'}），先按「不拦截」运行。`,
    };
  }
}

/**
 * 写偏好。
 * @param {{ writeFileSync: Function }} fsApi
 * @param {string} file
 * @param {object} prefs
 * @param {number} [now]
 * @returns {{ ok: boolean, prefs?: object, error?: string }}
 */
function writePrefs(fsApi, file, prefs, now) {
  const safe = sanitizePrefs(prefs, now || Date.now());
  try {
    fsApi.writeFileSync(file, `${JSON.stringify(safe, null, 2)}\n`, 'utf8');
    return { ok: true, prefs: safe };
  } catch (err) {
    return { ok: false, error: `拦截设置没能保存到磁盘（${(err && err.message) || '原因未知'}）。` };
  }
}

/**
 * 载入随包列表并校验哈希。
 *
 * 为什么校验哈希：这个文件会随安装包分发，被改动意味着「拦什么」被改了，
 * 而用户看不见——所以要能在设置页明确说「列表校验失败，现在不拦」。
 *
 * @param {{ readFileSync: Function }} fsApi
 * @param {{ createHash: Function }} cryptoApi
 * @param {{ listFile: string, manifestFile: string }} paths
 * @returns {{ ok: boolean, index?: object|null, stats?: object|null, sha256?: string, manifest?: object|null, error?: string }}
 */
function loadBundled(fsApi, cryptoApi, paths) {
  let manifest = null;
  try {
    manifest = JSON.parse(fsApi.readFileSync(paths.manifestFile, 'utf8'));
  } catch (err) {
    return { ok: false, index: null, stats: null, manifest: null, error: `列表清单读不到（${(err && err.message) || '原因未知'}），拦截暂不可用。` };
  }
  let text = '';
  try {
    text = fsApi.readFileSync(paths.listFile, 'utf8');
  } catch (err) {
    return { ok: false, index: null, stats: null, manifest, error: `列表文件读不到（${(err && err.message) || '原因未知'}），拦截暂不可用。` };
  }
  const sha256 = cryptoApi.createHash('sha256').update(text, 'utf8').digest('hex');
  const expected = String((manifest && manifest.sha256) || '').toLowerCase();
  if (!expected || expected !== sha256) {
    return {
      ok: false,
      index: null,
      stats: null,
      manifest,
      sha256,
      error: '列表校验失败：文件和清单对不上，可能被改过或损坏。现在不会拦任何请求，重新安装可恢复。',
    };
  }
  // 这里延迟 require 会破坏「纯 Node 可测」，所以调用方把解析函数传进来即可
  return { ok: true, index: null, stats: null, manifest, sha256 };
}

/**
 * 组装一次请求的最终判定。
 *
 * 顺序与 risk-guard 的组合链一致：协议风控在最前（由调用方先判），这里只处理
 * 「站点放行 → 档位关 → 列表」。
 *
 * @param {{ mode: string, allow: string[] }} prefs
 * @param {object|null} index  blocklist 索引
 * @param {{ host: string, url: string, resourceType?: string }} req
 * @param {(index: object, req: object) => (null|{reason: string, source: string, rule?: string})} match
 * @returns {{ allow: boolean, blockedBy: 'list'|'allowlist'|null, reason?: string }}
 */
function decide(prefs, index, req, match) {
  const safe = sanitizePrefs(prefs);
  const host = String((req && req.host) || '').toLowerCase();
  if (safe.allow.some((item) => host === item || host.endsWith(`.${item}`))) {
    return { allow: true, blockedBy: 'allowlist', reason: `${host} 在站点放行名单里，这一站不拦。` };
  }
  if (safe.mode === 'off') return { allow: true, blockedBy: null };
  if (!index || typeof match !== 'function') return { allow: true, blockedBy: null };
  const hit = match(index, req);
  if (!hit) return { allow: true, blockedBy: null };
  return { allow: false, blockedBy: 'list', reason: hit.reason };
}

/**
 * 一句话说明当前状态（设置页与诊断都用它，避免两处措辞不一致）。
 * @param {{ mode: string, allow: string[] }} prefs
 * @param {{ ok: boolean, stats?: object|null, error?: string }|null} loaded
 * @returns {string}
 */
function describeState(prefs, loaded) {
  const safe = sanitizePrefs(prefs);
  const label = MODE_LABELS[safe.mode] || safe.mode;
  if (loaded && loaded.ok === false) return `拦截未生效：${loaded.error || '列表不可用'}`;
  if (safe.mode === 'off') return '拦截未开启：现在不会拦任何请求。';
  const stats = (loaded && loaded.stats) || null;
  const rules = stats ? stats.rules || (stats.blockHosts || 0) + (stats.blockPaths || 0) : 0;
  const allow = safe.allow.length ? `，站点放行 ${safe.allow.length} 个` : '';
  return `拦截已开启（${label}）：${rules} 条规则${allow}。`;
}

module.exports = {
  MODES,
  MODE_LABELS,
  PREFS_MAX_ALLOW,
  DEFAULT_PREFS,
  sanitizeAllow,
  sanitizePrefs,
  readPrefs,
  writePrefs,
  loadBundled,
  decide,
  describeState,
};
