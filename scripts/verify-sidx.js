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

/* ------------------------------ 拒绝路径 ------------------------------ */

check('分层索引（reference_type = 1）直接拒绝并说清原因', () => {
  const buffer = buildSidx({ segments: [{ size: 100, duration: 1000, type: 1 }] });
  const parsed = sidx.parseSidx(buffer);
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.reason.includes('分层'), parsed.reason);
});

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

const total = passed + failures.length;
console.log('');
console.log(`sidx 回归：共 ${total} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const item of failures) console.log(`  - ${item.name}：${item.message}`);
  process.exitCode = 1;
}
