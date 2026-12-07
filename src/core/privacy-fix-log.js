'use strict';

/**
 * 修复历史（1.22 M2 T2.3）：只记「谁被修了、改成了什么、成没成」，不记真值。
 *
 * 三条硬规则：
 * 1. **不存观察值与真实值**——这份文件会被导出给人看，甚至贴进问题单，真值进去就等于泄漏；
 * 2. **只认三种动作**（切模式 / 换语言 / 改出站），跟 `privacy-fix.js` 的动作类型保持一致，
 *    多出来的 kind 一律当脏数据丢掉（宁可少记，不可记错）；
 * 3. 目标值只写"档位名"，不写"从什么改成什么"——后者容易把旧值（可能含本机信息）带出来。
 */

const MAX_ENTRIES = 50;
const KINDS = ['mode', 'language', 'privacy-link'];
const KIND_LABEL = { mode: '切模式', language: '换界面语言', 'privacy-link': '改出站方式' };

/** 目标值白名单：只允许这几个确定值，其它一律清空 */
function normalizeTarget(kind, raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (kind === 'mode') return value === 'private' ? 'private' : '';
  if (kind === 'privacy-link') return value === 'proxy' ? 'proxy' : '';
  if (kind === 'language') return /^[a-z]{2}(?:-[A-Za-z]{2})?$/.test(value) ? value : '';
  return '';
}

function normalizeEntry(raw, now) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().toUpperCase() : '';
  if (!id) return null;
  const kind = typeof raw.kind === 'string' ? raw.kind : '';
  if (!KINDS.includes(kind)) return null;
  const ts = Number.isFinite(Number(raw.ts)) && Number(raw.ts) > 0 ? Math.floor(Number(raw.ts)) : (Number(now) || Date.now());
  return { ts, id, kind, target: normalizeTarget(kind, raw.target), ok: raw.ok !== false };
}

/** 新记录放最前面；超过上限丢最旧的。 */
function appendEntry(list, raw, now) {
  const entry = normalizeEntry(raw, now);
  const base = Array.isArray(list) ? list.slice() : [];
  if (!entry) return { list: base, added: false };
  const next = [entry, ...base].slice(0, MAX_ENTRIES);
  return { list: next, added: true };
}

function describeTarget(entry) {
  if (!entry) return '';
  if (entry.kind === 'mode') return entry.target === 'private' ? '隐私模式' : '模式';
  if (entry.kind === 'privacy-link') return entry.target === 'proxy' ? '经代理' : '出站方式';
  return entry.target || '界面语言';
}

function describeEntry(entry, options) {
  if (!entry) return '';
  const opts = options || {};
  const when = typeof opts.formatTime === 'function' ? opts.formatTime(entry.ts) : new Date(entry.ts).toLocaleString('zh-CN', { hour12: false });
  const kind = KIND_LABEL[entry.kind] || entry.kind;
  const ok = entry.ok === false ? '失败' : '成功';
  return `${when} · ${entry.id} · ${kind} → ${describeTarget(entry)} · ${ok}`;
}

function summarizeLog(list, options) {
  const opts = options || {};
  const entries = Array.isArray(list) ? list.filter(Boolean) : [];
  const limit = Number.isInteger(opts.recentLimit) && opts.recentLimit > 0 ? opts.recentLimit : 5;
  return {
    total: entries.length,
    failed: entries.filter((entry) => entry.ok === false).length,
    recent: entries.slice(0, limit).map((entry) => ({ ...entry, line: describeEntry(entry, opts) })),
    cap: MAX_ENTRIES,
  };
}

/**
 * 导出成 Markdown：给人看、能贴进问题单，所以自带一句"这份文件里没有真值"。
 * 真值这一层不是靠自觉——上游记录时就没有存，这里也没有字段可写。
 */
function exportMarkdown(list, meta) {
  const info = meta || {};
  const entries = Array.isArray(list) ? list.filter(Boolean) : [];
  const lines = [];
  lines.push('# Nyx 隐私自检修复历史');
  lines.push('');
  lines.push(`- 导出时间：${info.at || new Date().toISOString()}`);
  lines.push(`- 版本：${info.version || '未知'}`);
  lines.push(`- 记录条数：${entries.length}（上限 ${MAX_ENTRIES}）`);
  lines.push('- 说明：这里只有「哪一项、改成了哪一类设置、成没成」，没有观察值、没有真实值、没有本机硬件信息。');
  lines.push('');
  if (!entries.length) {
    lines.push('还没有修复记录。');
    return `${lines.join('\n')}\n`;
  }
  lines.push('| 时间 | 项 | 动作 | 目标 | 结果 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const entry of entries) {
    const when = new Date(entry.ts).toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`| ${when} | ${entry.id} | ${KIND_LABEL[entry.kind] || entry.kind} | ${describeTarget(entry)} | ${entry.ok === false ? '失败' : '成功'} |`);
  }
  return `${lines.join('\n')}\n`;
}

module.exports = {
  MAX_ENTRIES,
  KINDS,
  KIND_LABEL,
  normalizeTarget,
  normalizeEntry,
  appendEntry,
  describeTarget,
  describeEntry,
  summarizeLog,
  exportMarkdown,
};
