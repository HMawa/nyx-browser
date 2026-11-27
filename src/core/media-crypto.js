'use strict';

/**
 * HLS 的 AES-128 解密（`#EXT-X-KEY:METHOD=AES-128`）。
 *
 * 三条边界，先写清楚，免得后来人误以为是"能解所有加密"：
 *   1. **只解 AES-128**（密钥 16 字节、CBC、PKCS#7 补位）。SAMPLE-AES / Widevine /
 *      PlayReady 一律不碰——那是 DRM，破解不在本工具的范围里。
 *   2. **只用 Node 内置的 `node:crypto`**，不新增任何第三方依赖，也不内置 ffmpeg：
 *      解密只是把字节还原成明文，不做转码。
 *   3. **密钥只活在内存里**：从清单给的 URI 取一次，用完即丢，不写盘、不进诊断日志、
 *      不进下载历史（历史里只有 `encrypted` 这个布尔）。
 *
 * 这一层保持"纯函数 + 依赖注入"的样子：不碰网络、不碰磁盘，密钥字节由调用方取好传进来，
 * 于是自动验收可以直接喂人造密钥与向量，不用起真站点。
 */

const crypto = require('node:crypto');

/** AES 分组长度：16 字节，也是密钥长度（AES-128） */
const BLOCK_BYTES = 16;

/** 一把 HLS 密钥理论上是 16 字节；给到 64 已经说明对面不是标准实现，直接拒 */
const MAX_KEY_BYTES = 64;

/** 支持的解密方法；`NONE` 表示这一段其实没加密 */
const AES_METHOD = 'AES-128';

/**
 * 把清单里的一把 key 归一成"能用来解密的样子"。
 *
 * @param {object} key hls.parseMedia 收集的 key（`{uri, iv, method, keyFormat, isDrm}`）
 * @returns {{method:string, uri:string, iv:Buffer|null, isDrm:boolean}}
 */
function normalizeKey(key) {
  const source = key || {};
  const method = String(source.method || '').toUpperCase();
  const iv = Buffer.isBuffer(source.iv) ? source.iv : null;
  return {
    method,
    uri: String(source.uri || ''),
    iv: iv && iv.length === BLOCK_BYTES ? iv : null,
    isDrm: source.isDrm === true,
  };
}

/**
 * 需要取回哪些密钥：按 URI 去重，只留真正要解的 AES-128。
 *
 * 去重很重要——一份清单里同一把 key 会在每个分片前重复声明，
 * 逐个取会把网络请求放大到"分片数 × 1"。
 *
 * @param {Array} keys
 * @returns {Array<{uri:string, method:string, count:number}>}
 */
function planKeyFetches(keys) {
  const list = Array.isArray(keys) ? keys : [];
  const order = [];
  const seen = new Map();
  for (const raw of list) {
    const key = normalizeKey(raw);
    if (key.method !== AES_METHOD) continue;
    if (!key.uri) continue;
    const hit = seen.get(key.uri);
    if (hit) {
      hit.count += 1;
      continue;
    }
    const entry = { uri: key.uri, method: key.method, count: 1 };
    seen.set(key.uri, entry);
    order.push(entry);
  }
  return order;
}

/**
 * 这一批分片里到底有没有加密的：给"要不要显示锁"这类界面判断用。
 * @param {Array} keys
 */
function summarizeKeys(keys) {
  const list = Array.isArray(keys) ? keys : [];
  let aes = 0;
  let drm = 0;
  let none = 0;
  for (const raw of list) {
    const key = normalizeKey(raw);
    if (key.method === AES_METHOD) aes += 1;
    else if (key.isDrm) drm += 1;
    else none += 1;
  }
  return { total: list.length, aes, drm, none, encrypted: aes > 0 };
}

/**
 * 校验取回来的密钥字节。
 *
 * 密钥取小了（比如站点返回一段 HTML 错误页）如果照用，解密会报
 * `Invalid key length`，那句话对用户毫无意义——所以在这里就拦住并给出中文原因。
 *
 * @param {Buffer} bytes
 * @returns {{ok:true, key:Buffer}|{ok:false, reason:string}}
 */
function checkKeyBytes(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (!buf.length) return { ok: false, reason: '密钥是空的，这个站点没把解密密钥发下来。' };
  if (buf.length > MAX_KEY_BYTES) {
    return { ok: false, reason: `密钥有 ${buf.length} 字节，比 AES-128 允许的大得多，看起来不是密钥。` };
  }
  if (buf.length !== BLOCK_BYTES) {
    return { ok: false, reason: `密钥有 ${buf.length} 字节，AES-128 要 16 字节。可能它需要登录，或者被防盗链挡住了。` };
  }
  return { ok: true, key: buf };
}

/**
 * 一段分片该用哪个 IV：清单里写了就用清单的，没写就按 RFC 8216 用序号。
 *
 * @param {object} key
 * @param {number} sequence 这一段在清单里的 media sequence
 * @param {Buffer} fallbackIv 序号算出来的 IV（调用方用 hls.ivFromSequence 造好）
 * @returns {{iv:Buffer, source:string}}
 */
function pickIv(key, sequence, fallbackIv) {
  const normalized = normalizeKey(key);
  if (normalized.iv) return { iv: normalized.iv, source: '清单' };
  const iv = Buffer.isBuffer(fallbackIv) && fallbackIv.length === BLOCK_BYTES ? fallbackIv : null;
  if (iv) return { iv, source: '序号' };
  return { iv: crypto.randomBytes(BLOCK_BYTES), source: '随机' };
}

/**
 * 解一段 AES-128-CBC（自动去 PKCS#7 补位）。
 *
 * 拆成"只做事、不判断"的一层，是为了让已知向量断言能直接喂字节。
 *
 * @param {Buffer} ciphertext
 * @param {Buffer} key 16 字节
 * @param {Buffer} iv 16 字节
 * @returns {Buffer} 明文
 */
function decryptAes128(ciphertext, key, iv) {
  if (!Buffer.isBuffer(ciphertext)) throw new Error('密文不是字节');
  if (!Buffer.isBuffer(key) || key.length !== BLOCK_BYTES) throw new Error('密钥长度不对');
  if (!Buffer.isBuffer(iv) || iv.length !== BLOCK_BYTES) throw new Error('IV 长度不对');
  if (ciphertext.length === 0) return Buffer.alloc(0);
  if (ciphertext.length % BLOCK_BYTES !== 0) throw new Error('密文长度不是 16 的整数倍');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * 解密单个分片。这是下载层唯一会调的一层。
 *
 * 失败一律给中文原因 + 一句"接下来怎么办"，不把 OpenSSL 的原话抛给用户。
 *
 * @param {Buffer} bytes 从网络拿到的原始字节
 * @param {{keys?:Array, keyIndex?:number, sequence?:number, keyBytes?:Map<string,Buffer>, ivFromSequence?:Function}} options
 * @returns {{ok:true, bytes:Buffer, decrypted:boolean}|{ok:false, reason:string}}
 */
function decryptSegment(bytes, options) {
  const opts = options || {};
  const plain = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const index = Number.isInteger(opts.keyIndex) ? opts.keyIndex : -1;
  const keys = Array.isArray(opts.keys) ? opts.keys : [];

  // 没有 key 或者这一段用的是 `METHOD=NONE`：原样返回，不装作解过
  if (index < 0 || index >= keys.length) return { ok: true, bytes: plain, decrypted: false };
  const key = normalizeKey(keys[index]);
  if (!key.method || key.method === 'NONE') return { ok: true, bytes: plain, decrypted: false };

  if (key.method !== AES_METHOD) {
    return { ok: false, reason: `这一段用的是 ${key.method} 加密，只支持 AES-128，不处理受 DRM 保护的内容。` };
  }
  if (key.isDrm) {
    return { ok: false, reason: '这一段声明了受 DRM 保护的密钥体系，不做破解，已停止。' };
  }

  const keyBytes = opts.keyBytes instanceof Map ? opts.keyBytes.get(key.uri) : null;
  const checked = checkKeyBytes(keyBytes);
  if (!checked.ok) return { ok: false, reason: checked.reason };

  const sequence = Number.isFinite(opts.sequence) ? opts.sequence : 0;
  const fallback = typeof opts.ivFromSequence === 'function' ? opts.ivFromSequence(sequence) : null;
  const { iv, source } = pickIv(key, sequence, fallback);

  try {
    const plaintext = decryptAes128(plain, checked.key, iv);
    return { ok: true, bytes: plaintext, decrypted: true, ivSource: source };
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    // 这两类最常发生：密钥/IV 不对，或者对方发来的根本不是 AES-128 密文
    if (/bad decrypt|wrong final block/i.test(message)) {
      return { ok: false, reason: '解密失败：密钥或 IV 对不上（可能这个站点换了密钥）。这一页的清单是旧的，刷新后重试。' };
    }
    if (/key length|iv length|not a multiple/i.test(message)) {
      return { ok: false, reason: `解密失败：${message}。` };
    }
    return { ok: false, reason: `解密失败：${message}` };
  }
}

/** 给界面/日志用的一行说明（不含任何密钥内容） */
function describeCrypto(info) {
  const summary = info || {};
  if (summary.encrypted !== true) return '未加密，直接拼接。';
  const count = Number.isFinite(summary.keyCount) ? summary.keyCount : 0;
  const parts = [`AES-128 加密（${count} 把密钥）`, '下载时在内存里解密'];
  if (summary.ivBySequence === true) parts.push('没有 IV 的分片按序号算');
  return `${parts.join('，')}。`;
}

module.exports = {
  AES_METHOD,
  BLOCK_BYTES,
  MAX_KEY_BYTES,
  checkKeyBytes,
  decryptAes128,
  decryptSegment,
  describeCrypto,
  normalizeKey,
  pickIv,
  planKeyFetches,
  summarizeKeys,
};
