#!/usr/bin/env node
/**
 * 媒体解密层回归（1.21 P1）。
 *
 * 这一层只做一件事：把 HLS 的 AES-128 分片还原成明文。它有三个"不能错"的地方，
 * 每一条都用断言钉住：
 *
 *   1. 密钥长度的判据 —— 16 字节是 AES-128 的密钥，不是密钥的东西必须拒绝，
 *      而且要说清"为什么不是"（空 / 不是 16 字节 / 太长像是错误页）；
 *   2. IV 的来源 —— 清单里写了就用清单的，没写才按序号算，两个都没有才随机；
 *   3. 解密本身 —— 用 node:crypto 加密一段人造明文再解回来逐字节比对，
 *      不是"函数有返回就算过"。
 *
 * 纯 Node，不启动 Electron，不联网，不写盘。
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const mediaCrypto = require(path.join(__dirname, '..', 'src', 'core', 'media-crypto.js'));

const results = [];
function check(label, fn) {
  try {
    const detail = fn();
    results.push({ ok: true, label, detail: detail === undefined ? '' : String(detail) });
  } catch (err) {
    results.push({ ok: false, label, detail: err && err.message ? err.message : String(err) });
  }
}

/** 造一段"看起来像视频分片"的明文：够长、能跨多个 16 字节块 */
function samplePlaintext(tag) {
  const parts = [];
  for (let i = 0; i < 40; i += 1) parts.push(`${tag}-${String(i).padStart(3, '0')}|`);
  return Buffer.from(parts.join(''), 'utf8');
}

/** 用 node:crypto 自己加密（PKCS#7 是默认行为），模拟源站的密文 */
function encrypt(plain, key, iv) {
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

/* ---------------- 1. 密钥清单 ---------------- */

check('planKeyFetches 按地址去重、只留 AES-128', () => {
  const keys = [
    { method: 'AES-128', uri: 'https://k.example.com/a.bin' },
    { method: 'AES-128', uri: 'https://k.example.com/a.bin' },
    { method: 'AES-128', uri: 'https://k.example.com/b.bin' },
    { method: 'NONE', uri: '' },
  ];
  const plan = mediaCrypto.planKeyFetches(keys);
  assert.strictEqual(plan.length, 2);
  assert.deepStrictEqual(plan.map((item) => item.uri), ['https://k.example.com/a.bin', 'https://k.example.com/b.bin']);
  // 同一把 key 被两段共用时要能看出"用了几次"（界面不说，但排查时有意义）
  assert.strictEqual(plan[0].count, 2);
  assert.strictEqual(plan[1].count, 1);
  return `${plan.length} 个地址，首个用 ${plan[0].count} 次`;
});

check('summarizeKeys 分清 aes / drm / none', () => {
  const summary = mediaCrypto.summarizeKeys([
    { method: 'AES-128', uri: 'https://k/1' },
    { method: 'SAMPLE-AES', uri: 'skd://x', isDrm: true },
    { method: 'NONE', uri: '' },
  ]);
  assert.strictEqual(summary.aes, 1);
  assert.strictEqual(summary.drm, 1);
  assert.strictEqual(summary.none, 1);
  assert.strictEqual(summary.encrypted, true);
  const plain = mediaCrypto.summarizeKeys([{ method: 'NONE', uri: '' }]);
  assert.strictEqual(plain.encrypted, false);
  return 'aes=1 drm=1 none=1';
});

check('normalizeKey：方法名大写、IV 只认 16 字节 Buffer', () => {
  const good = mediaCrypto.normalizeKey({ method: 'aes-128', uri: 'https://k/1', iv: Buffer.alloc(16, 1) });
  assert.strictEqual(good.method, 'AES-128');
  assert.strictEqual(good.iv.length, 16);
  // 15 字节的 IV 不能"凑够 16 就用"：凑出来的 IV 解出来必是乱码
  const badIv = mediaCrypto.normalizeKey({ method: 'AES-128', uri: 'https://k/1', iv: Buffer.alloc(15, 1) });
  assert.strictEqual(badIv.iv, null);
  // 空输入不抛异常，只交回一个"什么都认不出"的条目（调用方自己判 method）
  const empty = mediaCrypto.normalizeKey(null);
  assert.strictEqual(empty.method, '');
  assert.strictEqual(empty.iv, null);
  return 'AES-128 / iv=16 / 15 字节丢弃';
});

/* ---------------- 2. 密钥长度的判据 ---------------- */

check('checkKeyBytes：空的不算密钥', () => {
  const result = mediaCrypto.checkKeyBytes(Buffer.alloc(0));
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /空/);
  return result.reason;
});

check('checkKeyBytes：不是 16 字节就不算密钥（说清拿到多少）', () => {
  const result = mediaCrypto.checkKeyBytes(Buffer.alloc(12, 7));
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /12/);
  assert.match(result.reason, /16/);
  return result.reason;
});

check('checkKeyBytes：太长的更像错误页，也不能当密钥', () => {
  const result = mediaCrypto.checkKeyBytes(Buffer.alloc(mediaCrypto.MAX_KEY_BYTES + 1, 7));
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /不是密钥|错误页|太大/);
  return result.reason;
});

check('checkKeyBytes：16 字节通过并原样返回', () => {
  const key = Buffer.from('0123456789abcdef', 'utf8');
  const result = mediaCrypto.checkKeyBytes(key);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.key.length, 16);
  assert.strictEqual(result.key.toString('utf8'), '0123456789abcdef');
  return '16 字节';
});

/* ---------------- 3. IV 的来源 ---------------- */

check('pickIv：清单写了 IV 就用清单的（不按序号重算）', () => {
  const iv = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const picked = mediaCrypto.pickIv({ method: 'AES-128', iv }, 7, () => Buffer.alloc(16, 9));
  assert.strictEqual(picked.source, '清单');
  assert.strictEqual(picked.iv.toString('hex'), iv.toString('hex'));
  return `来源=${picked.source}`;
});

check('pickIv：没写 IV 就按序号算（大端写在低 8 字节）', () => {
  // 契约：第三个参数是"由序号算出来的 IV 值"，不是函数——
  // 算序号的那一步在 hls.ivFromSequence 里，这一层只负责挑。
  const fromSequence = (seq) => {
    const buf = Buffer.alloc(16);
    buf.writeUInt32BE(Math.floor(seq / 0x100000000), 8);
    buf.writeUInt32BE(seq % 0x100000000, 12);
    return buf;
  };
  const picked = mediaCrypto.pickIv({ method: 'AES-128', iv: null }, 258, fromSequence(258));
  assert.strictEqual(picked.source, '序号');
  assert.strictEqual(picked.iv.readUInt32BE(12), 258);
  assert.strictEqual(picked.iv.readUInt32BE(0), 0);
  return `seq=258 → ${picked.iv.toString('hex')}`;
});

check('pickIv：连序号函数都没有才随机，且仍返回 16 字节', () => {
  const picked = mediaCrypto.pickIv({ method: 'AES-128', iv: null }, 3, null);
  assert.strictEqual(picked.source, '随机');
  assert.strictEqual(picked.iv.length, 16);
  return `来源=${picked.source}`;
});

/* ---------------- 4. 解密本身（已知向量） ---------------- */

check('decryptAes128：加密一段人造明文再解回来，逐字节一致', () => {
  const key = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const plain = samplePlaintext('SEG');
  const cipherText = encrypt(plain, key, iv);
  // 密文必须比明文长（PKCS#7 至少补 1 块），否则说明"加密"这一步本身没生效
  assert.strictEqual(cipherText.length > plain.length, true);
  assert.strictEqual(cipherText.length % 16, 0);
  const decrypted = mediaCrypto.decryptAes128(cipherText, key, iv);
  assert.strictEqual(decrypted.length, plain.length);
  assert.strictEqual(decrypted.equals(plain), true);
  return `${plain.length} 字节 → 密文 ${cipherText.length} 字节 → 还原一致`;
});

check('decryptAes128：PKCS#7 填充被去掉（长度正好回到明文）', () => {
  const key = Buffer.alloc(16, 3);
  const iv = Buffer.alloc(16, 4);
  // 明文长度刚好是 16 的整数倍时，PKCS#7 会补满一整块；解回来不能多出 16 个字节
  const plain = Buffer.alloc(64, 0x41);
  const decrypted = mediaCrypto.decryptAes128(encrypt(plain, key, iv), key, iv);
  assert.strictEqual(decrypted.length, 64);
  assert.strictEqual(decrypted[63], 0x41);
  return '64 → 64';
});

check('decryptSegment：清单有 IV 时整套走通，decrypted=true', () => {
  const key = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const plain = samplePlaintext('FULL');
  const keys = [{ method: 'AES-128', uri: 'https://k/1', iv }];
  const keyBytes = new Map([['https://k/1', key]]);
  const result = mediaCrypto.decryptSegment(encrypt(plain, key, iv), {
    keys,
    keyIndex: 0,
    sequence: 0,
    keyBytes,
    ivFromSequence: () => Buffer.alloc(16),
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.decrypted, true);
  assert.strictEqual(result.bytes.equals(plain), true);
  return `${result.bytes.length} 字节`;
});

check('decryptSegment：没写 IV 时按序号解也能解对', () => {
  const key = crypto.randomBytes(16);
  const sequence = 5;
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(sequence, 12);
  const plain = samplePlaintext('SEQIV');
  const keys = [{ method: 'AES-128', uri: 'https://k/x', iv: null }];
  const keyBytes = new Map([['https://k/x', key]]);
  const result = mediaCrypto.decryptSegment(encrypt(plain, key, iv), {
    keys,
    keyIndex: 0,
    sequence,
    keyBytes,
    ivFromSequence: (seq) => {
      const buf = Buffer.alloc(16);
      buf.writeUInt32BE(seq, 12);
      return buf;
    },
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.bytes.equals(plain), true);
  return `seq=${sequence} 还原一致`;
});

check('decryptSegment：METHOD=NONE 原样返回（不装作解过）', () => {
  const raw = Buffer.from('plain-ts-bytes', 'utf8');
  const result = mediaCrypto.decryptSegment(raw, {
    keys: [{ method: 'NONE', uri: '' }],
    keyIndex: 0,
    sequence: 0,
    keyBytes: new Map(),
    ivFromSequence: null,
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.decrypted, false);
  assert.strictEqual(result.bytes.equals(raw), true);
  return '未加密原样返回';
});

check('decryptSegment：没有 keyIndex 的视频段原样返回（不是错误）', () => {
  const raw = Buffer.from('no-key-here', 'utf8');
  const result = mediaCrypto.decryptSegment(raw, {
    keys: [{ method: 'AES-128', uri: 'https://k/1', iv: null }],
    keyIndex: -1,
    sequence: 0,
    keyBytes: new Map(),
    ivFromSequence: null,
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.decrypted, false);
  return 'keyIndex=-1 原样';
});

check('decryptSegment：密钥没取到就给中文原因，不抛异常', () => {
  const raw = Buffer.alloc(32, 1);
  const result = mediaCrypto.decryptSegment(raw, {
    keys: [{ method: 'AES-128', uri: 'https://k/1', iv: null }],
    keyIndex: 0,
    sequence: 0,
    keyBytes: new Map(),
    ivFromSequence: () => Buffer.alloc(16),
  });
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /密钥/);
  return result.reason;
});

check('decryptSegment：密钥不对时给"换个清单重试"的说法，而不是崩掉', () => {
  const key = Buffer.alloc(16, 1);
  const iv = Buffer.alloc(16, 2);
  const wrongKey = Buffer.alloc(16, 3);
  const cipherText = encrypt(samplePlaintext('BAD'), key, iv);
  const result = mediaCrypto.decryptSegment(cipherText, {
    keys: [{ method: 'AES-128', uri: 'https://k/1', iv }],
    keyIndex: 0,
    sequence: 0,
    keyBytes: new Map([['https://k/1', wrongKey]]),
    ivFromSequence: null,
  });
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /解密失败/);
  assert.match(result.reason, /刷新|重试/);
  return result.reason;
});

/* ---------------- 5. 界面文案 ---------------- */

check('describeCrypto：加密时说清密钥只在内存里用一次', () => {
  const text = mediaCrypto.describeCrypto({ encrypted: true, keyCount: 1, ivBySequence: false });
  assert.match(text, /AES-128/);
  assert.match(text, /内存/);
  // 未加密时必须给一句"不涉及解密"，否则面板上这一行会空着
  const plain = mediaCrypto.describeCrypto({ encrypted: false, keyCount: 0, ivBySequence: false });
  assert.strictEqual(plain.length > 0, true);
  return text;
});

check('describeCrypto：没写 IV 时要说明按序号算（用户要能看见这个差别）', () => {
  const text = mediaCrypto.describeCrypto({ encrypted: true, keyCount: 2, ivBySequence: true });
  assert.match(text, /序号/);
  return text;
});

/* ---------------- 6. 静态守卫 ---------------- */

check('静态守卫：只依赖 node:crypto，不碰网络与磁盘', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'media-crypto.js'), 'utf8');
  const requires = source.match(/require\('([^']+)'\)/g) || [];
  // 这一层不允许出现任何第三方依赖：解密是纯计算，不该有网络/磁盘的入口
  assert.deepStrictEqual(requires, ["require('node:crypto')"]);
  assert.doesNotMatch(source, /\bfetch\(/, '不许自己发请求');
  assert.doesNotMatch(source, /writeFile|createWriteStream/, '不许把密钥或明文写盘');
  assert.doesNotMatch(source, /console\.log/, '密钥不能进日志');
  return requires.join(', ');
});

/* ---------------- 汇总 ---------------- */

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log(`  ✔ ${r.label}${r.detail ? `｜${r.detail}` : ''}`);
  else console.log(`  ✘ ${r.label}\n      ${r.detail}`);
}
console.log(`\n[媒体解密] 共 ${results.length} 项，失败 ${failed.length} 项。`);
process.exitCode = failed.length ? 1 : 0;
