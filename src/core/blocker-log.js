'use strict';

/**
 * 拦截记录（1.22 M1 T1.4）
 *
 * 只记「哪一页、哪个主机、什么类型的请求、为什么被拦」这四件事。
 * **不记页面内容、不记 Cookie、不记请求头、不记完整查询串**——查询串里经常带
 * 会话令牌与追踪参数，把整条 URL 存下来等于自己造了一份浏览记录。所以入口处
 * 只保留 host 与 path（去掉 query 与 hash），并且限长。
 *
 * 纯函数、零依赖：环形缓冲的上限、去重、汇总都在这里定，主进程只负责喂数据。
 */

const MAX_ENTRIES = 200;
const MAX_PATH_LEN = 120;

/** 把一条 URL 削到「主机 + 截断后的路径」，查询串与哈希一律丢掉 */
function scrubUrl(rawUrl) {
  const input = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!input) return { host: '', path: '' };
  let host = '';
  let pathPart = '';
  try {
    const parsed = new URL(input);
    host = String(parsed.host || '').toLowerCase();
    pathPart = String(parsed.pathname || '');
  } catch {
    // 不是标准 URL：只留能看出「哪个站点」的部分，不要整串回显。
    // 还要再验一次形状——`not a url` 这种切出来是带空格的一串，
    // 直接当主机写进明细等于把垃圾数据塞给界面。
    const stripped = input.split('?')[0].split('#')[0];
    const candidate = stripped.replace(/^[a-z]+:\/\//i, '').split('/')[0].toLowerCase();
    host = /^[a-z0-9.-]+(?::\d+)?$/.test(candidate) && candidate.includes('.') ? candidate : '';
    pathPart = '';
  }
  if (pathPart.length > MAX_PATH_LEN) pathPart = `${pathPart.slice(0, MAX_PATH_LEN - 1)}…`;
  return { host, path: pathPart };
}

/**
 * @param {{ url?: string, reason?: string, resourceType?: string, blockedBy?: string, mode?: string, tabId?: number|null, ts?: number }} raw
 * @param {number} now
 */
function normalizeEntry(raw, now) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const scrub = scrubUrl(input.url);
  if (!scrub.host) return null;
  const tabId = Number.isInteger(input.tabId) && input.tabId >= 0 ? input.tabId : null;
  return {
    ts: Number.isFinite(input.ts) && input.ts > 0 ? Math.trunc(input.ts) : now,
    host: scrub.host,
    path: scrub.path,
    resourceType: typeof input.resourceType === 'string' ? input.resourceType.slice(0, 24) : '',
    reason: typeof input.reason === 'string' ? input.reason.slice(0, 160) : '',
    blockedBy: typeof input.blockedBy === 'string' ? input.blockedBy.slice(0, 16) : 'list',
    mode: input.mode === 'private' ? 'private' : 'normal',
    tabId,
  };
}

/** 追加一条；满了就从最旧的丢。返回新数组（不改入参） */
function appendEntry(list, raw, now) {
  const entry = normalizeEntry(raw, now);
  const kept = Array.isArray(list) ? list.slice() : [];
  if (!entry) return { list: kept, added: null };
  kept.push(entry);
  while (kept.length > MAX_ENTRIES) kept.shift();
  return { list: kept, added: entry };
}

/** 一行的中文说法：`10:02:11 · ads.example.com/report.js · 脚本 · 命中拦截列表：example.com` */
function describeEntry(entry, options) {
  if (!entry) return '';
  const opts = options || {};
  const time = typeof opts.formatTime === 'function' ? opts.formatTime(entry.ts) : new Date(entry.ts).toTimeString().slice(0, 8);
  const site = entry.path && entry.path !== '/' ? `${entry.host}${entry.path}` : entry.host;
  const kind = entry.resourceType ? ` · ${entry.resourceType}` : '';
  const why = entry.reason ? ` · ${entry.reason}` : '';
  const where = entry.mode === 'private' ? '（隐私）' : '';
  return `${time} · ${site}${kind}${why}${where}`;
}

/**
 * 汇总：总数、按主机的前几名、按标签页的计数、最近若干条（默认 50）。
 * 最近条目用新到旧，界面上直接从上往下排。
 */
function summarizeLog(list, options) {
  const opts = options || {};
  const recentLimit = Number.isInteger(opts.recentLimit) && opts.recentLimit > 0 ? opts.recentLimit : 50;
  const entries = Array.isArray(list) ? list.filter(Boolean) : [];
  const byHost = new Map();
  const byTab = new Map();
  for (const entry of entries) {
    byHost.set(entry.host, (byHost.get(entry.host) || 0) + 1);
    if (entry.tabId != null) byTab.set(entry.tabId, (byTab.get(entry.tabId) || 0) + 1);
  }
  const hosts = Array.from(byHost.entries())
    .map(([host, count]) => ({ host, count }))
    .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
    .slice(0, 8);
  const total = entries.length;
  const recent = entries
    .slice(Math.max(0, entries.length - recentLimit))
    .reverse()
    .map((entry) => ({ ...entry, line: describeEntry(entry, opts) }));
  return {
    total,
    hosts,
    byTab: Array.from(byTab.entries()).map(([tabId, count]) => ({ tabId, count })).sort((a, b) => b.count - a.count),
    recent,
    cap: MAX_ENTRIES,
  };
}

/** 界面上的一句话总结 */
function describeSummary(summary) {
  const data = summary || {};
  const total = Number(data.total) || 0;
  if (total === 0) return '这一段时间没有拦到任何请求。';
  const hosts = Array.isArray(data.hosts) ? data.hosts : [];
  const top = hosts.slice(0, 3).map((item) => `${item.host}（${item.count}）`).join('、');
  const more = hosts.length > 3 ? ` 等 ${hosts.length} 个站点` : '';
  return `共拦下 ${total} 个请求，主要来自 ${top}${more}。`;
}

module.exports = {
  MAX_ENTRIES,
  MAX_PATH_LEN,
  scrubUrl,
  normalizeEntry,
  appendEntry,
  describeEntry,
  summarizeLog,
  describeSummary,
};
