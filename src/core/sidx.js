'use strict';

/**
 * ISO BMFF 的 `sidx`（Segment Index Box）解析——纯逻辑，不读文件、不发请求。
 *
 * 为什么需要它：DASH 的单文件索引式（`SegmentBase` + `indexRange`）把一个长片的
 * 所有分片都塞在**同一个文件**里，分片边界只有文件里的 `sidx` 知道。没有它，
 * 我们只能「整文件一次取完」（64 MB 以上就得拒绝）；有了它，就能按 `Range`
 * 一段一段取，行为和 `SegmentTemplate` 那一路完全一样。
 *
 * 字节布局（ISO/IEC 14496-12 §8.16.3）：
 *   4  size | 4  'sidx' | 1 version | 3 flags
 *   v0: 4 reference_ID, 4 timescale, 4 earliest_presentation_time, 4 first_offset
 *   v1: 4 reference_ID, 4 timescale, 8 earliest_presentation_time, 8 first_offset
 *   2  reference_count
 *   每项 12 字节：1 bit reference_type + 31 bit referenced_size（bytes 2..4 拼）
 *                | 4 subsegment_duration | 4 SAP 位
 *
 * 我们不关心时长精度，只要「每段从哪开始、多长」——那是唯一能喂给 Range 的东西。
 */

const BOX_HEADER_BYTES = 8;
const REFERENCE_BYTES = 12;
const MAX_REFERENCES = 5000; // 与 hls/dash 的分片上限保持一致

/** 在缓冲区里找第 n 个指定类型的 box（顶层扫描，不做嵌套理解）。 */
function findBox(buffer, type, from = 0) {
  let offset = from;
  while (offset + BOX_HEADER_BYTES <= buffer.length) {
    const size = buffer.readUInt32BE(offset);
    const name = buffer.toString('latin1', offset + 4, offset + 8);
    if (size < BOX_HEADER_BYTES) {
      // size === 0 表示"一直到文件末尾"，size === 1 表示 64 位长度——这两种都很罕见，
      // 这里退回"从当前位置到缓冲区末尾"，比直接报错更接近用户想要的结果。
      if (size === 0 || size === 1) {
        if (name === type) return { start: offset, size: buffer.length - offset };
        return null;
      }
      return null;
    }
    if (name === type) return { start: offset, size: Math.min(size, buffer.length - offset) };
    offset += size;
  }
  return null;
}

/**
 * 解析一个 `sidx`。
 *
 * @param {Buffer} buffer 至少包含一个完整 `sidx` 的字节（可以是文件的一段）
 * @param {{baseOffset?: number}} [options]
 *   `baseOffset` 是这段字节在**整个文件**里的起始偏移（用 Range 取 0-2047 时是 0）。
 *   每段最终的绝对偏移 = baseOffset + sidx 起点 + box 长度 + first_offset + 前面所有段大小之和。
 * @returns {{ok: true, timescale: number, earliest: number, firstOffset: number,
 *            segments: Array<{offset: number, size: number, duration: number}>}
 *          | {ok: false, reason: string}}
 */
function parseSidx(buffer, options = {}) {
  const baseOffset = Number.isFinite(options.baseOffset) ? Number(options.baseOffset) : 0;
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < BOX_HEADER_BYTES) {
    return { ok: false, reason: '索引字节太短，读不出分片表。' };
  }
  const box = findBox(buffer, 'sidx');
  if (!box) {
    return { ok: false, reason: '这段字节里没有 sidx（索引盒），可能服务端返回的不是索引区间。' };
  }

  const body = box.start + BOX_HEADER_BYTES;
  if (body + 12 > box.start + box.size) {
    return { ok: false, reason: 'sidx 盒被截断，读不到版本与计数。' };
  }
  const version = buffer.readUInt8(body);
  let cursor = body + 4; // version(1) + flags(3)
  cursor += 4; // reference_ID
  const timescale = buffer.readUInt32BE(cursor);
  cursor += 4;
  if (timescale <= 0) {
    return { ok: false, reason: 'sidx 的 timescale 是 0，时长无法换算。' };
  }
  let earliest = 0;
  let firstOffset = 0;
  if (version === 0) {
    earliest = buffer.readUInt32BE(cursor);
    firstOffset = buffer.readUInt32BE(cursor + 4);
    cursor += 8;
  } else if (version === 1) {
    earliest = Number(buffer.readBigUInt64BE(cursor));
    firstOffset = Number(buffer.readBigUInt64BE(cursor + 8));
    cursor += 16;
  } else {
    return { ok: false, reason: `sidx 的版本号是 ${version}，不认识。` };
  }

  if (cursor + 2 > box.start + box.size) {
    return { ok: false, reason: 'sidx 盒被截断，读不到引用条数。' };
  }
  const count = buffer.readUInt16BE(cursor);
  cursor += 2;
  if (count === 0) {
    return { ok: false, reason: 'sidx 里没有任何分片引用。' };
  }
  if (count > MAX_REFERENCES) {
    return { ok: false, reason: `sidx 里给了 ${count} 段，超过上限 ${MAX_REFERENCES} 段。` };
  }
  if (cursor + count * REFERENCE_BYTES > box.start + box.size) {
    return { ok: false, reason: 'sidx 的分片表被截断，读不全。' };
  }

  const segments = [];
  // 第一段从「box 之后 + first_offset」开始：sidx 自己也占字节，漏掉这一项，
  // 每段都会整体前移一个 sidx 的长度，播放器能打开但音画全错。
  // 这里先按"相对这段字节"算，最后统一加 baseOffset —— 只加一次，
  // 否则 baseOffset 会在加减中各算一遍，正好抵消（实测过一次）。
  let offset = box.start + box.size + firstOffset;
  for (let i = 0; i < count; i += 1) {
    const word = buffer.readUInt32BE(cursor);
    const referenceType = (word & 0x80000000) >>> 31;
    const size = word & 0x7fffffff;
    const duration = buffer.readUInt32BE(cursor + 4);
    cursor += REFERENCE_BYTES;
    if (size <= 0) {
      return { ok: false, reason: `sidx 第 ${i + 1} 段长度是 0，这份索引不可用。` };
    }
    segments.push({ offset: baseOffset + offset, size, duration, referenceType });
    offset += size;
    if (referenceType === 1) {
      // reference_type=1 表示"这一段其实是另一个 sidx"（层级索引）。按字节取回来还是索引，
      // 不是媒体数据，拼进输出会毁掉文件——宁可拒绝，也不生成一个放不了的文件。
      return {
        ok: false,
        reason: '这份索引是分层的（里面还嵌了索引），1.21 还不支持分层索引。',
      };
    }
  }

  return {
    ok: true,
    timescale,
    earliest,
    firstOffset,
    totalDuration: segments.reduce((sum, item) => sum + item.duration, 0) / timescale,
    segments: segments.map(({ offset: start, size, duration }) => ({ offset: start, size, duration })),
  };
}

/** 把 sidx 的段变成下载层要的形状（`byteRange` 用我们既有的 `{length, offset}` 约定）。 */
function toByteRanges(parsed) {
  if (!parsed || parsed.ok !== true) return [];
  return parsed.segments.map((item, index) => ({
    index,
    byteRange: { length: item.size, offset: item.offset },
  }));
}

module.exports = {
  MAX_REFERENCES,
  findBox,
  parseSidx,
  toByteRanges,
};
