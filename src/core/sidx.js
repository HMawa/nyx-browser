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
/** 分层索引最多连续下潜几层（根算第 0 层）：真实文件 1 层常见、2 层少见，再多基本是刻意构造或算错了 */
const DEFAULT_MAX_DEPTH = 2;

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
 * @param {{baseOffset?: number, depth?: number}} [options]
 *   `baseOffset` 是这段字节在**整个文件**里的起始偏移（用 Range 取 0-2047 时是 0）。
 *   每段最终的绝对偏移 = baseOffset + sidx 起点 + box 长度 + first_offset + 前面所有段大小之和。
 *   `depth` 是这一层索引在分层索引树里的深度（顶层 0），只给 `planHierarchicalIndex` 判断还能不能再往下取用。
 * @returns {{ok: true, hierarchical: boolean, depth: number, timescale: number, earliest: number,
 *            firstOffset: number, totalDuration: number,
 *            segments: Array<{offset: number, size: number, duration: number}>,
 *            subIndexes: Array<{offset: number, size: number}>}
 *          | {ok: false, reason: string}}
 *
 * 分层索引（`reference_type === 1`，ISO/IEC 14496-12 §8.16.3）：这种引用的目标**不是媒体数据，
 * 而是另一个 sidx**。这里不再整体拒绝，而是回 `hierarchical: true` + `subIndexes`：
 * 偏移算法与普通段完全一样（同一条累加线，baseOffset 也只加一次），只是不放进 `segments`——
 * 把它当媒体段拼进输出会毁掉文件。要继续展开就按 `planHierarchicalIndex` 再取回子索引解析。
 * 唯一例外：同一层里 type=0 与 type=1 混排时返回 `ok:false`（混排的拼接顺序没实现，
 * 静默丢掉媒体段比报错更糟）。
 */
function parseSidx(buffer, options = {}) {
  const baseOffset = Number.isFinite(options.baseOffset) ? Number(options.baseOffset) : 0;
  const depth = Number.isInteger(options.depth) && Number(options.depth) >= 0 ? Number(options.depth) : 0;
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

  const references = [];
  // 第一段从「box 之后 + first_offset」开始：sidx 自己也占字节，漏掉这一项，
  // 每段都会整体前移一个 sidx 的长度，播放器能打开但音画全错。
  // 这里先按"相对这段字节"算，最后统一加 baseOffset —— 只加一次，
  // 否则 baseOffset 会在加减中各算一遍，正好抵消（实测过一次）。
  // 分层索引也走同一条累加线：子索引盒在文件里是紧挨着的，位置就是这么算出来的。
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
    references.push({ offset: baseOffset + offset, size, duration, referenceType });
    offset += size;
  }

  const totalDuration = references.reduce((sum, item) => sum + item.duration, 0) / timescale;
  const indexCount = references.filter((item) => item.referenceType === 1).length;
  if (indexCount > 0 && indexCount < references.length) {
    // 同一层既有子索引（type=1）又有媒体段（type=0）：规范允许，但"谁排在谁前面"的拼接语义
    // 我们没实现。按分层处理会把 type=0 的媒体段静默丢掉（下出来的文件缺段），
    // 反过来当普通分片表又会把子索引字节拼进输出（文件直接废），所以只能明确拒绝。
    return {
      ok: false,
      reason: '这份索引里既有子索引（reference_type=1）又有媒体段（reference_type=0），混排顺序还没实现，这条先不下，避免拼出缺段的文件。',
    };
  }
  const subIndexes = references
    .filter((item) => item.referenceType === 1)
    .map((item) => ({ offset: item.offset, size: item.size }));
  if (subIndexes.length) {
    // 纯分层索引：这一层列的不是媒体数据，而是子索引，所以 segments 一定是空的。
    return {
      ok: true,
      hierarchical: true,
      depth,
      timescale,
      earliest,
      firstOffset,
      totalDuration,
      subIndexes,
      segments: [],
    };
  }

  return {
    ok: true,
    hierarchical: false,
    depth,
    timescale,
    earliest,
    firstOffset,
    totalDuration,
    subIndexes: [],
    segments: references.map(({ offset: start, size, duration }) => ({ offset: start, size, duration })),
  };
}

/**
 * 把 sidx 的段变成下载层要的形状（`byteRange` 用我们既有的 `{length, offset}` 约定）。
 *
 * 分层索引这里**明确返回空数组**——在「返回 []」和「抛明确错误」之间选了前者：
 * 它这一层本来就没有可下载的媒体段（`segments` 空、列的是子索引），空数组正好就是事实，
 * 调用方按"段数 0 → 先去取索引"处理即可；抛错只会让上层多一条 try 路径，还容易把
 * "索引正常、只是要再展开一层"误报成失败。要继续展开就用 planHierarchicalIndex(parsed)。
 */
function toByteRanges(parsed) {
  if (!parsed || parsed.ok !== true) return [];
  const segments = Array.isArray(parsed.segments) ? parsed.segments : [];
  return segments.map((item, index) => ({
    index,
    byteRange: { length: item.size, offset: item.offset },
  }));
}

/**
 * 分层索引的下一步取数计划——纯函数，只算"还需要再取哪些字节"，不读文件、不发请求。
 *
 * 为什么需要它：`reference_type = 1` 的子索引里还套着分片表，顶层只告诉我们子索引在哪
 * （offset/size），里面的段边界要真把那些字节取回来再 `parseSidx` 才知道；子索引自己也
 * 可能还是分层的，所以上层要按这个计划一层层递归取，直到某一层不再是分层索引。
 *
 * @param {object} parsed `parseSidx(...)` 的返回值
 * @param {{maxDepth?: number}} [options] maxDepth：最多允许下潜到第几层（根是第 0 层，默认 2）
 * @returns {{ok: true, hierarchical: boolean, depth: number, maxDepth: number, done: boolean,
 *            ranges: Array<{index: number, depth: number, offset: number, size: number,
 *                          byteRange: {offset: number, length: number}}>,
 *            segments: Array<{offset: number, size: number, duration: number}>}
 *          | {ok: false, reason: string}}
 *   `done: true` = 这一层已经是叶子，`segments` 就是可以直接按 Range 取的媒体数据（`ranges` 为空）；
 *   `done: false` = 还要把 `ranges` 里的字节取回来、逐个 `parseSidx(bytes, {baseOffset: range.offset,
 *   depth: range.depth})`，对返回的每一层再调一次本函数，直到 done 或超限。
 */
function planHierarchicalIndex(parsed, options = {}) {
  const requested = Number(options && options.maxDepth);
  const maxDepth = Number.isInteger(requested) && requested > 0 ? requested : DEFAULT_MAX_DEPTH;
  if (!parsed || parsed.ok !== true) {
    return { ok: false, reason: (parsed && parsed.reason) || '索引还没解析成功，算不出下一步要取哪些字节。' };
  }
  const depth = Number.isInteger(parsed.depth) && parsed.depth >= 0 ? parsed.depth : 0;
  if (parsed.hierarchical !== true) {
    return {
      ok: true,
      hierarchical: false,
      depth,
      maxDepth,
      done: true,
      ranges: [],
      segments: Array.isArray(parsed.segments) ? parsed.segments.map((item) => ({ ...item })) : [],
    };
  }
  if (depth >= maxDepth) {
    return {
      ok: false,
      reason: `这份索引是分层索引，嵌套已经到第 ${depth} 层、超过上限 ${maxDepth} 层，再往下取索引可能停不下来，这条先不下。`,
    };
  }
  const subIndexes = Array.isArray(parsed.subIndexes) ? parsed.subIndexes : [];
  if (!subIndexes.length) {
    return { ok: false, reason: '这份分层索引里没有子索引（subIndexes 为空），算不出下一步该取哪些字节。' };
  }
  const ranges = subIndexes.map((item, index) => ({
    index,
    depth: depth + 1,
    offset: item.offset,
    size: item.size,
    byteRange: { offset: item.offset, length: item.size },
  }));
  return { ok: true, hierarchical: true, depth, maxDepth, done: false, ranges, segments: [] };
}

module.exports = {
  MAX_REFERENCES,
  DEFAULT_MAX_DEPTH,
  findBox,
  parseSidx,
  planHierarchicalIndex,
  toByteRanges,
};
