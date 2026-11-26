'use strict';

/**
 * 媒体分片下载与合并（P0 第三步）。
 *
 * 这一层负责"把一堆分片变成用户能双击打开的一个文件"，但不自己认识 Electron：
 * 取数（fetchSegment）、文件读写（fsApi）、大文件确认（confirmLarge）全部由调用方注入。
 * 这样做有两个好处：
 *   1. 调度与落盘规则可以脱离 Electron 单测（用内存文件系统即可）；
 *   2. 主进程那边只需要提供"带当前标签 Cookie 的取数函数"，不用关心顺序与临时文件。
 *
 * 落盘策略（并发下载、顺序合并）：
 *   - 每个分片先落到 `<目标>.parts/<序号>.bin`，互不干扰；
 *   - 全部到手后按序号顺序读出来拼进 `<目标>.part`；
 *   - 拼完改名成 `<目标>`，再删掉 `.parts` 目录。
 *   - 失败或取消：删掉 `.parts` 与 `.part`，不把半截文件留在下载目录里
 *     （P1 要做断点续传时，再改成保留并记录已完成序号）。
 */

const { runSegments } = require('./media-tasks');

/** 超过这个大小先问一句（4 GB）。 */
const LARGE_FILE_BYTES = 4 * 1024 * 1024 * 1024;

/** 临时目录后缀与临时文件后缀，都跟着目标文件走，方便用户认出是谁的残留。 */
const PARTS_SUFFIX = '.parts';
const TEMP_SUFFIX = '.part';

/** 目标文件名里不许出现的字符（Windows 口径）。 */
const UNSAFE_NAME = /[\\/:*?"<>|\u0000-\u001f]/g;

/**
 * 把清单标题、页面标题之类整理成能落盘的文件名。
 * 空名给兜底名；超长截断；末尾的点与空格去掉（Windows 会吃掉它们）。
 */
function safeFileName(raw, fallback = '媒体') {
  const text = String(raw == null ? '' : raw)
    .replace(UNSAFE_NAME, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  const base = text || fallback;
  if (base.length <= 120) return base;
  const dot = base.lastIndexOf('.');
  if (dot > 0 && base.length - dot <= 8) {
    return base.slice(0, 120 - (base.length - dot)) + base.slice(dot);
  }
  return base.slice(0, 120);
}

/** 目标路径：目录 + 文件名（`.ts` 由调用方决定，这里只拼路径）。 */
function buildTarget(dir, name) {
  const folder = String(dir || '').replace(/[\\/]+$/, '');
  return `${folder}\\${safeFileName(name)}`;
}

/** 是否需要先确认（4 GB 以上）。 */
function needsConfirm(estimateBytes) {
  const value = Number(estimateBytes);
  return Number.isFinite(value) && value > LARGE_FILE_BYTES;
}

/** 一行中文描述，给"确认保存位置"的对话框用。 */
function describeTarget({ path = '', estimateBytes = 0, totalSegments = 0 } = {}) {
  const size = Number(estimateBytes) > 0 ? formatSize(estimateBytes) : '大小未知';
  return `${path || '（未选择位置）'} · ${totalSegments} 段 · ${size}`;
}

function formatSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 ? Math.round(size) : Math.round(size * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} ${units[unit]}`;
}

/** 把分片序号排成自然顺序（防止调用方传进来的顺序是字符串化的）。 */
function orderedIndexes(count) {
  return Array.from({ length: Math.max(0, Number(count) || 0) }, (_, i) => i);
}

/**
 * 下载并合并。
 *
 * @param {object} options
 * @param {Array} options.segments      分片数组（长度即段数；元素内容由 fetchSegment 解释）
 * @param {(segment:any, index:number) => Promise<{ok:boolean, bytes?:Buffer, reason?:string, status?:number}>} options.fetchSegment
 * @param {string} options.target       最终文件完整路径
 * @param {object} options.fsApi        文件系统接口（见下方 requiredFs）
 * @param {number} [options.estimateBytes]
 * @param {() => boolean} [options.shouldCancel]
 * @param {(progress:object) => void} [options.onProgress]
 * @param {(info:object) => Promise<boolean>} [options.confirmLarge]
 * @param {(ms:number) => Promise<void>} [options.sleep]
 */
async function downloadToFile({
  segments,
  fetchSegment,
  target,
  fsApi,
  estimateBytes = 0,
  shouldCancel = () => false,
  onProgress = () => {},
  confirmLarge = null,
  sleep,
} = {}) {
  const list = Array.isArray(segments) ? segments : [];
  const path = String(target || '');
  const fs = fsApi;

  if (!path) return { ok: false, reason: '没有选择保存位置。' };
  if (!list.length) return { ok: false, reason: '清单里没有分片，没什么可下的。' };
  if (!fs || typeof fs.writeFile !== 'function' || typeof fs.readFile !== 'function') {
    return { ok: false, reason: '下载器缺少文件读写能力（这是程序内部错误）。' };
  }

  if (needsConfirm(estimateBytes)) {
    const info = { path, estimateBytes, totalSegments: list.length };
    if (typeof confirmLarge !== 'function') {
      return { ok: false, reason: '文件超过 4 GB，需要先确认保存位置，但界面没有提供确认。' };
    }
    const agreed = await confirmLarge(info);
    if (!agreed) return { ok: false, reason: '已取消：文件超过 4 GB，你选择了不继续。' };
  }

  const partsDir = path + PARTS_SUFFIX;
  const tempPath = path + TEMP_SUFFIX;

  try {
    await fs.mkdir(partsDir, { recursive: true });
  } catch (err) {
    return { ok: false, reason: `建不了临时目录：${(err && err.message) || '未知错误'}` };
  }

  const partPath = (index) => `${partsDir}\\${String(index).padStart(5, '0')}.bin`;

  let written = 0;
  const result = await runSegments({
    items: list,
    estimateBytes,
    shouldCancel,
    onProgress,
    sleep,
    run: async (segment, index) => {
      const res = await fetchSegment(segment, index);
      if (!res || !res.ok) {
        return { ok: false, reason: (res && res.reason) || '取不到这一段', status: res && res.status };
      }
      const bytes = res.bytes;
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
      if (!buf.length) return { ok: false, reason: '这一段是空的', status: res && res.status };
      try {
        await fs.writeFile(partPath(index), buf);
      } catch (err) {
        return { ok: false, reason: `写不进临时文件：${(err && err.message) || '未知错误'}` };
      }
      written += buf.length;
      return { ok: true, bytes: buf.length };
    },
  });

  if (!result.ok) {
    await cleanup(fs, partsDir, tempPath);
    return { ok: false, reason: result.reason, progress: result.progress, failures: result.failures };
  }

  // 顺序合并：分片是并发下的，拼接必须按序号，否则视频会花。
  try {
    const chunks = [];
    for (const index of orderedIndexes(list.length)) {
      const buf = await fs.readFile(partPath(index));
      if (!buf || !buf.length) throw new Error(`第 ${index + 1} 段是空的`);
      chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    }
    const merged = Buffer.concat(chunks);
    await fs.writeFile(tempPath, merged);
    await fs.rename(tempPath, path);
    await cleanup(fs, partsDir, '');
    return {
      ok: true,
      path,
      bytes: merged.length,
      segments: list.length,
      reason: `已保存 ${list.length} 段，共 ${formatSize(merged.length)}。`,
    };
  } catch (err) {
    await cleanup(fs, partsDir, tempPath);
    return { ok: false, reason: `合并失败：${(err && err.message) || '未知错误'}` };
  }
}

async function cleanup(fs, partsDir, tempPath) {
  try {
    if (tempPath && typeof fs.rm === 'function') await fs.rm(tempPath, { force: true });
  } catch {
    /* 清不掉不影响结论：主流程已经把失败原因交给调用方 */
  }
  try {
    if (partsDir && typeof fs.rm === 'function') await fs.rm(partsDir, { recursive: true, force: true });
  } catch {
    /* 同上 */
  }
}

module.exports = {
  LARGE_FILE_BYTES,
  PARTS_SUFFIX,
  TEMP_SUFFIX,
  buildTarget,
  describeTarget,
  downloadToFile,
  formatSize,
  needsConfirm,
  orderedIndexes,
  safeFileName,
};
