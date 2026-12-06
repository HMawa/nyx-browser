'use strict';

/**
 * 拦截列表的自定义来源（1.22 M1 T1.5）。
 *
 * 用户能做的事：贴一份列表进来（导入）、停用/启用、导出、删掉（回滚到只剩随包那份）。
 * 这个模块只管「多份列表」这件事：存什么、谁生效、坏行怎么说清。
 * 真正的解析与匹配在 `src/core/blocklist.js`，落盘由调用方注入 fs。
 *
 * 三条边界（写在这里，免得以后改松了）：
 *   1. 单份列表 512 KB、最多 10 份——拦截列表是纯文本，这已经够大；不设限等于让
 *      一个粘贴动作把内存和启动时间拖垮。
 *   2. 坏行不静默丢弃：每份列表都带着自己那份 badLines（行号 + 原因），界面要能看见。
 *   3. 停用不是删除：enabled=false 仍然留在列表里，可以再打开。
 */

const MAX_LISTS = 10;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_NAME_LEN = 60;
const STORE_VERSION = 1;
const SUGGESTED_NAME = '自定义列表';

function byteLength(text) {
  return Buffer.byteLength(String(text || ''), 'utf8');
}

function normalizeName(raw, fallback) {
  const text = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!text) return fallback;
  return text.length > MAX_NAME_LEN ? `${text.slice(0, MAX_NAME_LEN - 1)}…` : text;
}

/**
 * @param {{ id?: string, name?: string, text?: string, enabled?: boolean, addedAt?: number }} raw
 * @param {number} now
 */
function normalizeList(raw, now) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const text = String(input.text || '');
  if (!text.trim()) return null;
  const id = String(input.id || '').trim();
  return {
    id: id || `list-${Math.max(1, Math.round(Number(now) || Date.now()))}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: normalizeName(input.name, SUGGESTED_NAME),
    text,
    enabled: input.enabled !== false,
    bytes: byteLength(text),
    addedAt: Number.isFinite(Number(input.addedAt)) ? Number(input.addedAt) : Number(now) || Date.now(),
  };
}

function sanitizeStore(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const lists = [];
  const seen = new Set();
  for (const item of Array.isArray(input.lists) ? input.lists : []) {
    const list = normalizeList(item, Date.now());
    if (!list || seen.has(list.id)) continue;
    if (byteLength(list.text) > MAX_TEXT_BYTES) continue;
    seen.add(list.id);
    lists.push(list);
    if (lists.length >= MAX_LISTS) break;
  }
  return { version: STORE_VERSION, lists };
}

/**
 * 导入一份列表。namesake 重名不合并——合并会让「我到底删了哪份」变得不直观，
 * 用户真想做合并，删掉旧的再导入就行。
 *
 * @param {Array} lists
 * @param {{ name?: string, text?: string }} input
 * @param {number} now
 * @returns {{ ok: boolean, lists?: Array, list?: object, error?: string }}
 */
function addList(lists, input, now) {
  const current = Array.isArray(lists) ? lists.slice() : [];
  const text = String((input && input.text) || '');
  if (!text.trim()) return { ok: false, error: '这份内容是空的，没有可导入的规则。' };
  if (byteLength(text) > MAX_TEXT_BYTES) {
    return { ok: false, error: `这份内容 ${Math.round(byteLength(text) / 1024)} KB，超过单份 512 KB 的上限。` };
  }
  if (current.length >= MAX_LISTS) {
    return { ok: false, error: `最多存 ${MAX_LISTS} 份自定义列表，先删掉一份再导入。` };
  }
  const list = normalizeList({ name: input && input.name, text }, now);
  if (!list) return { ok: false, error: '这份内容里没有可识别的行。' };
  return { ok: true, lists: current.concat([list]), list };
}

function toggleList(lists, id, enabled) {
  const target = String(id || '');
  let found = false;
  const next = (Array.isArray(lists) ? lists : []).map((list) => {
    if (list.id !== target) return list;
    found = true;
    return Object.assign({}, list, { enabled: enabled !== false });
  });
  return found ? { ok: true, lists: next } : { ok: false, error: `没有这份列表：${target || '(空)'}` };
}

function removeList(lists, id) {
  const target = String(id || '');
  const current = Array.isArray(lists) ? lists : [];
  const next = current.filter((list) => list.id !== target);
  if (next.length === current.length) return { ok: false, error: `没有这份列表：${target || '(空)'}` };
  return { ok: true, lists: next };
}

/** 返回所有启用的列表（顺序即导入顺序） */
function enabledLists(lists) {
  return (Array.isArray(lists) ? lists : []).filter((list) => list && list.enabled !== false && String(list.text || '').trim());
}

/** 导出用的文本：带一行注释头，别把来源搞丢 */
function exportText(list) {
  const item = list && typeof list === 'object' ? list : {};
  const header = `! Nyx 自定义拦截列表：${item.name || SUGGESTED_NAME}（导出 ${new Date().toISOString().slice(0, 10)}）`;
  return `${header}\n${String(item.text || '').trimEnd()}\n`;
}

/** 给界面看的一份摘要（坏行数与规则数来自 blocklist.parseList 的结果） */
function describeList(list, stats) {
  const item = list && typeof list === 'object' ? list : {};
  const s = stats && typeof stats === 'object' ? stats : {};
  const bad = Array.isArray(s.badLines) ? s.badLines.length : 0;
  const parts = [
    item.enabled === false ? '已停用' : '已启用',
    `规则 ${Number(s.rules) || 0} 条`,
    bad ? `有 ${bad} 行没看懂` : '没有坏行',
  ];
  return `${item.name || SUGGESTED_NAME} · ${parts.join(' · ')}`;
}

function storePayload(store, parsedByList) {
  const lists = (store && Array.isArray(store.lists)) ? store.lists : [];
  const parsed = parsedByList && typeof parsedByList === 'object' ? parsedByList : {};
  return lists.map((list) => ({
    id: list.id,
    name: list.name,
    enabled: list.enabled !== false,
    bytes: list.bytes,
    addedAt: list.addedAt,
    line: describeList(list, parsed[list.id]),
    badLines: (parsed[list.id] && Array.isArray(parsed[list.id].badLines)) ? parsed[list.id].badLines : [],
  }));
}

function readStore(fsApi, filePath) {
  try {
    const raw = JSON.parse(fsApi.readFileSync(filePath, 'utf8'));
    return { ok: true, store: sanitizeStore(raw) };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: true, store: { version: STORE_VERSION, lists: [] } };
    return { ok: false, error: (err && err.message) || '读不出来', store: { version: STORE_VERSION, lists: [] } };
  }
}

function writeStore(fsApi, filePath, store) {
  try {
    fsApi.writeFileSync(filePath, `${JSON.stringify(sanitizeStore(store), null, 2)}\n`, 'utf8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '写不进去' };
  }
}

module.exports = {
  MAX_LISTS,
  MAX_TEXT_BYTES,
  MAX_NAME_LEN,
  STORE_VERSION,
  SUGGESTED_NAME,
  byteLength,
  normalizeList,
  sanitizeStore,
  addList,
  toggleList,
  removeList,
  enabledLists,
  exportText,
  describeList,
  storePayload,
  readStore,
  writeStore,
};
