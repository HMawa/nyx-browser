/**
 * 媒体下载历史（1.21.0 P0 第七步）。
 *
 * 只做「下载成功之后，记一条」这件事，不碰磁盘、不碰 Electron：
 * 读写交给调用方，这样断言可以直接跑。
 *
 * 三条口径：
 * 1. 只记成功（`done`）的。部分失败、已取消都不进历史 —— 历史是"下过什么"，
 *    不是"试过什么"，混进半截记录只会让人以为文件还在。
 * 2. 隐私模式一次都不写。那个模式的承诺是不落盘，历史也算落盘。
 * 3. 上限 50 条，按 `at` 从新到旧；同一条路径只留最新那次（重下不叠加）。
 */

/** 历史条数上限。再多用户也翻不动，且这只是"最近下过什么"的备忘。 */
const MAX_ENTRIES = 50;

/** 名字太长会把列表撑坏，落盘前就截断（保留尾部扩展名尽量靠 safeFileName 那边做）。 */
const MAX_NAME_LEN = 120;

/** 路径太长同上；Windows 上限 260，这里留余量给前缀。 */
const MAX_PATH_LEN = 240;

function toText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function toNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : 0;
}

/**
 * 把一条任意输入整理成可落盘的记录。
 *
 * @param {object} raw 原始输入（可能来自旧版本文件、可能字段缺失）
 * @param {number} [now] 毫秒时间戳，缺省取当前时间
 * @returns {object|null} 路径为空则返回 null（没有落点的记录没有意义）
 */
function sanitizeEntry(raw, now) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const targetPath = toText(input.path);
  if (!targetPath) return null;

  const name = toText(input.name) || targetPath.split(/[\\/]/).pop() || '未命名';
  const at = toNumber(input.at) || (Number.isFinite(now) ? now : Date.now());

  return {
    id: toText(input.id) || `${at}-${name}`,
    name: name.slice(0, MAX_NAME_LEN),
    path: targetPath.slice(0, MAX_PATH_LEN),
    bytes: toNumber(input.bytes),
    segments: toNumber(input.segments),
    sourceUrl: toText(input.sourceUrl).slice(0, 2048),
    live: input.live === true,
    encrypted: input.encrypted === true,
    at,
  };
}

/** 按 at 从新到旧排，同路径只留最新的那条。 */
function trimHistory(list) {
  const rows = Array.isArray(list) ? list : [];
  const seen = new Set();
  const kept = [];
  for (const row of rows) {
    const entry = sanitizeEntry(row);
    if (!entry) continue;
    const key = entry.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  kept.sort((a, b) => b.at - a.at);
  return kept.slice(0, MAX_ENTRIES);
}

/**
 * 追加一条。
 *
 * @param {Array} list 现有历史
 * @param {object} entry 新记录
 * @returns {{list: Array, added: boolean, reason: string}}
 */
function appendHistory(list, entry) {
  const clean = sanitizeEntry(entry);
  if (!clean) return { list: trimHistory(list), added: false, reason: '没有文件落点，不记这一条。' };
  const merged = trimHistory([clean, ...(Array.isArray(list) ? list : [])]);
  return { list: merged, added: merged.some((row) => row.path === clean.path && row.at === clean.at), reason: '' };
}

/** 清空：不是把数组清掉就完事，得让调用方知道清了几条。 */
function clearHistory(list) {
  const rows = Array.isArray(list) ? list : [];
  const valid = rows.filter((row) => sanitizeEntry(row));
  return { list: [], removed: valid.length };
}

/** 一行中文描述，给工具箱的「最近下载」用。 */
function describeEntry(entry) {
  const row = sanitizeEntry(entry);
  if (!row) return '';
  const parts = [row.name];
  if (row.bytes > 0) parts.push(formatBytes(row.bytes));
  if (row.segments > 0) parts.push(`${row.segments} 段`);
  if (row.live) parts.push('直播（未录制）');
  if (row.encrypted) parts.push('加密流');
  parts.push(formatTime(row.at));
  return parts.join(' · ');
}

/** 字节数用两位有效数字就够了，历史列表里不需要精确到个位。 */
function formatBytes(bytes) {
  const value = toNumber(bytes);
  if (value <= 0) return '大小未知';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const text = unit === 0 ? String(size) : size.toFixed(size >= 10 ? 0 : 1);
  return `${text} ${units[unit]}`;
}

/** 时间只到分钟：历史是备忘，不需要秒。 */
function formatTime(at) {
  const value = toNumber(at);
  if (!value) return '时间未知';
  const date = new Date(value);
  const pad = (num) => String(num).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 汇总：条数与总字节，给界面一行说明用。 */
function summarizeHistory(list) {
  const rows = trimHistory(list);
  const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
  return {
    count: rows.length,
    bytes,
    text: rows.length ? `最近存了 ${rows.length} 个文件，共 ${formatBytes(bytes)}` : '还没有下载记录。',
  };
}

/** 给界面的载荷：列表 + 汇总 + 上限（界面据此决定要不要显示"只留最近 50 条"）。 */
function historyPayload(list) {
  const rows = trimHistory(list);
  return { ok: true, entries: rows.map((row) => ({ ...row, line: describeEntry(row) })), summary: summarizeHistory(rows), limits: { maxEntries: MAX_ENTRIES } };
}

module.exports = {
  MAX_ENTRIES,
  MAX_NAME_LEN,
  MAX_PATH_LEN,
  appendHistory,
  clearHistory,
  describeEntry,
  formatBytes,
  formatTime,
  historyPayload,
  sanitizeEntry,
  summarizeHistory,
  trimHistory,
};
