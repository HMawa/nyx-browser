'use strict';

/**
 * `src/core/sidx.js`（ISO BMFF 的 Segment Index Box）回归。
 *
 * 纯 Node，不启动 Electron：这份代码只处理字节，出了问题一定能在内存里复现。
 * 构造方式是真的按 ISO/IEC 14496-12 §8.16.3 的布局拼字节，
 * 而不是 mock 一个对象——mock 出来的"段"证明不了偏移算对没有。
 */

const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const sidx = require(path.join(ROOT, 'src', 'core', 'sidx.js'));

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, message: err && err.message ? err.message : String(err) });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message ? err.message : err}`);
  }
}

/** 拼一个 sidx 盒：`segments` 是 `[{ size, duration, type? }]` */
function buildSidx(options = {}) {
  const version = options.version === 1 ? 1 : 0;
  const segments = Array.isArray(options.segments) ? options.segments : [];
  const timescale = Number.isFinite(options.timescale) ? options.timescale : 1000;
  const firstOffset = Number.isFinite(options.firstOffset) ? options.firstOffset : 0;
  const earliest = Number.isFinite(options.earliest) ? options.earliest : 0;
  const count = Number.isFinite(options.count) ? options.count : segments.length;

  const headBytes = version === 1 ? 4 + 4 + 8 + 8 : 4 + 4 + 4 + 4;
  const size = 8 + 4 + headBytes + 2 + segments.length * 12;
  const buffer = Buffer.alloc(size, 0);
  buffer.writeUInt32BE(size, 0);
  buffer.write('sidx', 4, 'latin1');
  buffer.writeUInt8(version, 8);
  let cursor = 12;
  buffer.writeUInt32BE(options.trackId || 1, cursor); // reference_ID
  cursor += 4;
  buffer.writeUInt32BE(timescale, cursor);
  cursor += 4;
  if (version === 1) {
    buffer.writeBigUInt64BE(BigInt(earliest), cursor);
    buffer.writeBigUInt64BE(BigInt(firstOffset), cursor + 8);
    cursor += 16;
  } else {
    buffer.writeUInt32BE(earliest, cursor);
    buffer.writeUInt32BE(firstOffset, cursor + 4);
    cursor += 8;
  }
  buffer.writeUInt16BE(count, cursor);
  cursor += 2;
  for (const item of segments) {
    const type = item.type === 1 ? 1 : 0;
    // 1 bit reference_type + 31 bit referenced_size
    buffer.writeUInt32BE(((type << 31) >>> 0) + (item.size >>> 0), cursor);
    buffer.writeUInt32BE(item.duration || 0, cursor + 4);
    buffer.writeUInt32BE(0, cursor + 8); // SAP
    cursor += 12;
  }
  return buffer;
}

/* ------------------------------ 正常路径 ------------------------------ */

check('v0 单段：偏移从 sidx 盒之后 + first_offset 算起', () => {
  const buffer = buildSidx({ segments: [{ size: 900, duration: 2000 }] });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.segments.length, 1);
  // 盒长 = 8 + 4 + 16 + 2 + 12 = 42；first_offset = 0 → 第一段从 42 开始
  assert.strictEqual(parsed.segments[0].offset, 42);
  assert.strictEqual(parsed.segments[0].size, 900);
});

check('v0 多段：每段偏移等于上一段结束位置', () => {
  const buffer = buildSidx({
    segments: [
      { size: 100, duration: 1000 },
      { size: 250, duration: 1000 },
      { size: 400, duration: 1000 },
    ],
  });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, true);
  // 盒长 = 8 + 4 + 16 + 2 + 12×3 = 66，所以第一段从 66 起
  assert.deepStrictEqual(parsed.segments.map((item) => item.offset), [66, 166, 416]);
  assert.deepStrictEqual(parsed.segments.map((item) => item.size), [100, 250, 400]);
});

check('first_offset 非 0 时整体后移', () => {
  const buffer = buildSidx({ firstOffset: 64, segments: [{ size: 500, duration: 1000 }] });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.segments[0].offset, 42 + 64);
});

check('baseOffset 把"这段字节在文件里的起始位置"算进去', () => {
  const buffer = buildSidx({ segments: [{ size: 300, duration: 1000 }] });
  const parsed = sidx.parseSidx(buffer, { baseOffset: 2048 });
  assert.strictEqual(parsed.segments[0].offset, 2048 + 42);
});

check('v1（64 位 earliest / first_offset）也能解析', () => {
  const buffer = buildSidx({ version: 1, firstOffset: 12, segments: [{ size: 700, duration: 3000 }] });
  const parsed = sidx.parseSidx(buffer);
  // v1 盒长 = 8 + 4 + 24 + 2 + 12 = 50
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.segments[0].offset, 50 + 12);
  assert.strictEqual(parsed.totalDuration, 3);
});

check('sidx 前面还有别的盒（ftyp/moov）时能找到它', () => {
  const ftyp = Buffer.alloc(16, 0);
  ftyp.writeUInt32BE(16, 0);
  ftyp.write('ftyp', 4, 'latin1');
  const index = buildSidx({ segments: [{ size: 100, duration: 1000 }] });
  const parsed = sidx.parseSidx(Buffer.concat([ftyp, index]));
  assert.strictEqual(parsed.ok, true);
  // 第一段 = ftyp(16) + 盒长(42)
  assert.strictEqual(parsed.segments[0].offset, 16 + 42);
});

check('size = 0 的盒按"到缓冲区末尾"处理', () => {
  const index = buildSidx({ segments: [{ size: 100, duration: 1000 }] });
  const buffer = Buffer.from(index);
  buffer.writeUInt32BE(0, 0); // 故意写成 0
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.segments[0].size, 100);
});

check('toByteRanges 给出下载层要的形状（length/offset）', () => {
  const buffer = buildSidx({ segments: [{ size: 120, duration: 1000 }, { size: 80, duration: 1000 }] });
  const ranges = sidx.toByteRanges(sidx.parseSidx(buffer));
  assert.strictEqual(ranges.length, 2);
  // 两段的盒长 = 8 + 4 + 16 + 2 + 24 = 54，所以第一段从 54 起
  assert.deepStrictEqual(ranges[0], { index: 0, byteRange: { length: 120, offset: 54 } });
  assert.deepStrictEqual(ranges[1], { index: 1, byteRange: { length: 80, offset: 174 } });
});

check('解析不改传入的字节', () => {
  const buffer = buildSidx({ segments: [{ size: 100, duration: 1000 }] });
  const copy = Buffer.from(buffer);
  sidx.parseSidx(buffer);
  assert.strictEqual(Buffer.compare(buffer, copy), 0);
});

/* ------------------------------ 分层索引 ------------------------------ */

/**
 * 拼一份真实的三层字节布局（ISO/IEC 14496-12 §8.16.3 的层级索引）：
 *   [root sidx 54][子索引 A 42][子索引 B 42][A 的媒体 300][B 的媒体 200] = 638
 *
 * 子索引盒是「一层接一层铺在文件头」的，所以 A 的 first_offset 要跳过 B（= 42），
 * B 的 first_offset 要跳过 A 的媒体（= 300）——这是分层索引唯一能自洽的排法：
 * 每层的 first_offset 只负责从「自己盒尾」跳到「自己的第一段媒体」。
 */
function buildHierarchicalFile() {
  const subB = buildSidx({ firstOffset: 300, segments: [{ size: 200, duration: 500 }] }); // 盒长 42
  const subA = buildSidx({ firstOffset: subB.length, segments: [{ size: 300, duration: 1000 }] }); // 盒长 42
  const root = buildSidx({
    segments: [
      { size: subA.length, duration: 1000, type: 1 },
      { size: subB.length, duration: 500, type: 1 },
    ],
  }); // 盒长 8 + 4 + 16 + 2 + 24 = 54
  const mediaA = Buffer.alloc(300, 0xaa);
  const mediaB = Buffer.alloc(200, 0xbb);
  return { file: Buffer.concat([root, subA, subB, mediaA, mediaB]), root, subA, subB };
}

check('分层索引（reference_type = 1）不再拒绝：给出 subIndexes 的绝对偏移', () => {
  const buffer = buildSidx({
    segments: [
      { size: 120, duration: 2000, type: 1 },
      { size: 80, duration: 2000, type: 1 },
    ],
  });
  const parsed = sidx.parseSidx(buffer);
  // 盒长 = 8 + 4 + 16 + 2 + 12×2 = 54，所以两个子索引在 54 / 54+120=174
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.hierarchical, true);
  assert.strictEqual(parsed.depth, 0);
  assert.deepStrictEqual(parsed.segments, []);
  assert.deepStrictEqual(parsed.subIndexes, [{ offset: 54, size: 120 }, { offset: 174, size: 80 }]);
  assert.strictEqual(parsed.totalDuration, 4);
  console.log(`      子索引偏移 ${parsed.subIndexes.map((item) => `${item.offset}+${item.size}`).join(' / ')}`);
});

check('分层索引：baseOffset 也只加一次（不重复平移）', () => {
  const buffer = buildSidx({ segments: [{ size: 100, duration: 1000, type: 1 }] });
  const parsed = sidx.parseSidx(buffer, { baseOffset: 2048 });
  assert.deepStrictEqual(parsed.subIndexes, [{ offset: 2048 + 42, size: 100 }]);
  console.log(`      baseOffset 2048 → 子索引 ${2048 + 42}（= 2048 + 盒长 42，只加一次）`);
});

check('分层索引：同一层混排 reference_type=0/1 时明确拒绝（不静默丢掉媒体段）', () => {
  const buffer = buildSidx({
    segments: [
      { size: 100, duration: 1000, type: 1 },
      { size: 300, duration: 1000 },
    ],
  });
  const parsed = sidx.parseSidx(buffer);
  // 只取 type=1 会把 300 字节的媒体段悄悄丢掉；只当普通分片表又会把子索引字节拼进输出——
  // 两种都不可接受，所以只能报错，且理由要说清是"混排顺序"没实现。
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('混排'), parsed.reason);
  console.log(`      混排理由：${parsed.reason}`);
});

check('分层索引递归：按 plan 取回子索引，媒体段落在真实字节位置', () => {
  const { file } = buildHierarchicalFile();
  assert.strictEqual(file.length, 638);
  const root = sidx.parseSidx(file);
  assert.deepStrictEqual(root.subIndexes, [{ offset: 54, size: 42 }, { offset: 96, size: 42 }]);

  const plan = sidx.planHierarchicalIndex(root);
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.done, false);
  assert.deepStrictEqual(plan.ranges.map((item) => [item.offset, item.size, item.depth]), [
    [54, 42, 1],
    [96, 42, 1],
  ]);
  assert.deepStrictEqual(plan.ranges[0].byteRange, { offset: 54, length: 42 });

  // 按计划把那两个子索引的字节取回来（subarray 等价于 Range 取数），再解析
  const a = plan.ranges[0];
  const leafA = sidx.parseSidx(file.subarray(a.offset, a.offset + a.size), { baseOffset: a.offset, depth: a.depth });
  assert.strictEqual(leafA.hierarchical, false);
  assert.strictEqual(leafA.depth, 1);
  // A：baseOffset 54 + 盒长 42 + first_offset 42 → 138（正好是 A 的媒体起点）
  assert.deepStrictEqual(leafA.segments, [{ offset: 138, size: 300, duration: 1000 }]);
  const planA = sidx.planHierarchicalIndex(leafA);
  assert.strictEqual(planA.ok, true);
  assert.strictEqual(planA.done, true);
  assert.deepStrictEqual(planA.ranges, []);
  assert.deepStrictEqual(sidx.toByteRanges(leafA), [{ index: 0, byteRange: { length: 300, offset: 138 } }]);

  const b = plan.ranges[1];
  const leafB = sidx.parseSidx(file.subarray(b.offset, b.offset + b.size), { baseOffset: b.offset, depth: b.depth });
  // B：baseOffset 96 + 盒长 42 + first_offset 300 → 438（A 的媒体 138+300 正好结束在这里）
  assert.deepStrictEqual(leafB.segments, [{ offset: 438, size: 200, duration: 500 }]);
  assert.strictEqual(leafA.segments[0].offset + leafA.segments[0].size, leafB.segments[0].offset);

  // 按算出的偏移回切真实字节：偏移错一位就会切到别的段（0xaa / 0xbb 是两段各自的填充）
  assert.strictEqual(file[leafA.segments[0].offset], 0xaa);
  assert.strictEqual(file[leafA.segments[0].offset - 1], 0x00);
  assert.strictEqual(file[leafB.segments[0].offset], 0xbb);
  assert.strictEqual(file[leafB.segments[0].offset + 199], 0xbb);
  console.log(`      root 54 → A@54(42) → 段 ${leafA.segments[0].offset}(300)；B@96(42) → 段 438(200)；文件 638 字节`);
});

check('planHierarchicalIndex：叶子索引 done=true、ranges 空、segments 原样给出', () => {
  const parsed = sidx.parseSidx(
    buildSidx({
      segments: [
        { size: 120, duration: 1000 },
        { size: 80, duration: 1000 },
      ],
    }),
  );
  const plan = sidx.planHierarchicalIndex(parsed);
  assert.deepStrictEqual(plan, {
    ok: true,
    hierarchical: false,
    depth: 0,
    maxDepth: 2,
    done: true,
    ranges: [],
    segments: [
      { offset: 54, size: 120, duration: 1000 },
      { offset: 174, size: 80, duration: 1000 },
    ],
  });
});

check('planHierarchicalIndex：嵌套超过 maxDepth 时明确拒绝并报出层数', () => {
  const buffer = buildSidx({ segments: [{ size: 100, duration: 1000, type: 1 }] });
  const deep = sidx.parseSidx(buffer, { depth: 2 });
  const plan = sidx.planHierarchicalIndex(deep);
  assert.strictEqual(plan.ok, false);
  assert.ok(plan.reason.includes('第 2 层'), plan.reason);
  assert.ok(plan.reason.includes('2 层'), plan.reason);
  assert.strictEqual(sidx.DEFAULT_MAX_DEPTH, 2);
  // 显式放宽上限才允许继续下潜：同一层索引、maxDepth=3 → 还能再取一层
  const looser = sidx.planHierarchicalIndex(deep, { maxDepth: 3 });
  assert.strictEqual(looser.ok, true);
  assert.strictEqual(looser.done, false);
  assert.strictEqual(looser.ranges[0].depth, 3);
  console.log(`      默认上限 ${sidx.DEFAULT_MAX_DEPTH} 层：第 2 层被拒；放宽到 3 层 → 还能取 ${looser.ranges.length} 个`);
});

check('toByteRanges 对分层索引明确返回空数组（不把子索引当媒体段）', () => {
  const parsed = sidx.parseSidx(buildSidx({ segments: [{ size: 100, duration: 1000, type: 1 }] }));
  assert.strictEqual(parsed.hierarchical, true);
  assert.deepStrictEqual(sidx.toByteRanges(parsed), []);
});

check('planHierarchicalIndex 的拒绝路径：解析失败 / 分层却没有子索引', () => {
  const failed = sidx.planHierarchicalIndex({ ok: false, reason: '索引字节太短，读不出分片表。' });
  assert.strictEqual(failed.ok, false);
  assert.ok(failed.reason.includes('索引字节太短'), failed.reason);
  const nulled = sidx.planHierarchicalIndex(null);
  assert.strictEqual(nulled.ok, false);
  assert.ok(nulled.reason.length > 0);
  const empty = sidx.planHierarchicalIndex({ ok: true, hierarchical: true, depth: 0, subIndexes: [], segments: [] });
  assert.strictEqual(empty.ok, false);
  assert.ok(empty.reason.includes('没有子索引'), empty.reason);
});

/* ------------------------------ 拒绝路径 ------------------------------ */

check('字节太短时给出原因而不是抛异常', () => {
  const parsed = sidx.parseSidx(Buffer.from([0, 0, 0, 1]));
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.length > 0);
});

check('没有 sidx 盒时说"这段不是索引区间"', () => {
  const other = Buffer.alloc(16, 0);
  other.writeUInt32BE(16, 0);
  other.write('moof', 4, 'latin1');
  const parsed = sidx.parseSidx(other);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('sidx'), parsed.reason);
});

check('sidx 盒被截断时拒绝', () => {
  const full = buildSidx({ segments: [{ size: 100, duration: 1000 }, { size: 100, duration: 1000 }] });
  const parsed = sidx.parseSidx(full.subarray(0, 30));
  assert.strictEqual(parsed.ok, false);
});

check('引用条数为 0 时拒绝（没东西可下）', () => {
  const buffer = buildSidx({ segments: [], count: 0 });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('没有'), parsed.reason);
});

check('条数超过上限时拒绝', () => {
  const buffer = buildSidx({ segments: [], count: sidx.MAX_REFERENCES + 1 });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes(String(sidx.MAX_REFERENCES)), parsed.reason);
});

check('timescale 为 0 时拒绝（时长无法换算）', () => {
  const buffer = buildSidx({ timescale: 0, segments: [{ size: 100, duration: 1000 }] });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('timescale'), parsed.reason);
});

check('段长为 0 时拒绝（这种索引不可用）', () => {
  const buffer = buildSidx({ segments: [{ size: 0, duration: 1000 }] });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('长度是 0'), parsed.reason);
});

/* ------------------------------ 静态守卫 ------------------------------ */

check('静态守卫：不联网、不读盘、不写盘', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'core', 'sidx.js'), 'utf8');
  assert.ok(!/require\('node:(fs|http|https|net)'\)/.test(source), 'sidx.js 不应依赖 fs / 网络模块');
  assert.ok(!/\bfetch\s*\(/.test(source), 'sidx.js 不应发请求');
});

check('静态守卫：分层索引的拒绝分支已删、planHierarchicalIndex 已导出', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'core', 'sidx.js'), 'utf8');
  assert.ok(!source.includes('还不支持分层索引'), 'sidx.js 不该再有"不支持分层索引"的拒绝语');
  assert.ok(/planHierarchicalIndex\s*,/.test(source), 'sidx.js 应在 module.exports 里导出 planHierarchicalIndex');
  assert.strictEqual(typeof sidx.planHierarchicalIndex, 'function');
  assert.strictEqual(typeof sidx.DEFAULT_MAX_DEPTH, 'number');
});

const total = passed + failures.length;
console.log('');
console.log(`sidx 回归：共 ${total} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const item of failures) console.log(`  - ${item.name}：${item.message}`);
  process.exitCode = 1;
}
