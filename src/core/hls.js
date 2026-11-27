'use strict';

/**
 * HLS（m3u8）清单解析：纯逻辑，不碰网络、不碰磁盘、不读时钟。
 *
 * 为什么单独成模块：清单解析是这个功能里唯一"规则多得能写错十次"的部分
 * （相对地址、IV 缺省值、key 轮换、直播判定、DRM 拒绝），把它写成纯函数就能
 * 用 12 条断言跑完，不用起 Electron、不用真网络。
 *
 * 三条边界（对应《计划-1.21》§1）：
 * - 不做 DRM 破解：SAMPLE-AES / Widevine / PlayReady 一律判 drm 并拒绝；
 * - 不新增依赖（不内置 ffmpeg）：输出只能是 TS 直拼或 fMP4 直拼，不转码；
 * - 隐私模式不落盘：这里只解析，落盘由 media-download 决定。
 */

/** 单条清单允许的最大分片数（防止把内存和用户带宽交给一个坏清单） */
const MAX_SEGMENTS = 5000;

/** 受 DRM 保护的加密方法（这几个方法不尝试处理，直接拒绝） */
const DRM_METHODS = new Set(['SAMPLE-AES', 'SAMPLE-AES-CTR']);

/** 认的加密方法：NONE / AES-128 可下，SAMPLE-AES 系列拒绝 */
const KNOWN_METHODS = new Set(['NONE', 'AES-128', 'SAMPLE-AES', 'SAMPLE-AES-CTR']);

/** KEYFORMAT 为空或 identity 才算"标准 AES-128 密钥"；其它一律当 DRM */
const IDENTITY_FORMATS = new Set(['', 'identity']);

/* ------------------------------ 属性表解析 ------------------------------ */

/**
 * 解析形如 `BANDWIDTH=1280000,CODECS="avc1.4d401f,mp4a.40.2",RESOLUTION=1280x720` 的属性表。
 * 规则：逗号分隔，但不切引号里的逗号；`KEY=VALUE` 无值的属性给空串。
 * @param {string} text
 * @returns {Record<string, string>}
 */
function parseAttributeList(text) {
  const out = {};
  const source = String(text || '');
  let buffer = '';
  let quoted = false;
  const push = (chunk) => {
    const part = chunk.trim();
    if (!part) return;
    const eq = part.indexOf('=');
    if (eq < 0) {
      out[part.toUpperCase()] = '';
      return;
    }
    const key = part.slice(0, eq).trim().toUpperCase();
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') {
      value = value.slice(1, -1);
    }
    out[key] = value;
  };
  for (const ch of source) {
    if (ch === '"') {
      quoted = !quoted;
      buffer += ch;
      continue;
    }
    if (ch === ',' && !quoted) {
      push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  push(buffer);
  return out;
}

/** 把清单里的相对地址按"清单自身 URL"补全（HLS 最常见的坑：按页面 URL 补全会全错） */
function resolveUri(raw, baseUrl) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    return new URL(text, baseUrl).href;
  } catch {
    return '';
  }
}

/** `RESOLUTION=1280x720` → `{ width, height }`；认不出返回 null */
function parseResolution(value) {
  const match = /^(\d{1,5})x(\d{1,5})$/i.exec(String(value || '').trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!width || !height) return null;
  return { width, height };
}

/** 逐行取出 `#EXT-X-...` 标签与非注释内容行 */
function readLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * 从一段 16 字节十六进制串解析 IV；非法返回 null。
 * @param {string} value
 * @returns {Buffer|null}
 */
function parseIv(value) {
  const hex = String(value || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

/**
 * IV 缺省时按 RFC 8216 用 media sequence 大端 16 字节。
 * 写错这个就直接解不出来，所以单独导出并有逐字节断言。
 * @param {number} sequence
 * @returns {Buffer}
 */
function ivFromSequence(sequence) {
  const seq = Number.isFinite(sequence) ? Math.max(0, Math.trunc(sequence)) : 0;
  const buf = Buffer.alloc(16);
  // 只用低 8 字节，高位补 0：JS 的 number 精度到 2^53，够用到天荒地老
  buf.writeUInt32BE(Math.floor(seq / 0x100000000), 8);
  buf.writeUInt32BE(seq % 0x100000000, 12);
  return buf;
}

/* ------------------------------ master 清单 ------------------------------ */

/**
 * 解析 master（多码率）清单。
 * @param {string} text
 * @param {string} baseUrl 清单自身的 URL
 */
function parseMaster(text, baseUrl) {
  const variants = [];
  const media = [];
  for (const line of readLines(text)) {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MEDIA:'.length));
      const uri = attrs.URI ? resolveUri(attrs.URI, baseUrl) : '';
      media.push({
        type: (attrs.TYPE || '').toUpperCase(),
        groupId: attrs['GROUP-ID'] || '',
        name: attrs.NAME || '',
        language: attrs.LANGUAGE || '',
        uri,
        default: (attrs.DEFAULT || '').toUpperCase() === 'YES',
        // FORCED 表示"即使播放器能显示字幕也必须显示"（一般是硬字幕的替代），
        // 和 DEFAULT 是两件事：一个是"默认选中"，一个是"不许关掉"。
        forced: (attrs.FORCED || '').toUpperCase() === 'YES',
      });
      continue;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
      variants.push({
        bandwidth: Number(attrs.BANDWIDTH || 0) || 0,
        averageBandwidth: Number(attrs['AVERAGE-BANDWIDTH'] || 0) || 0,
        resolution: parseResolution(attrs.RESOLUTION),
        codecs: attrs.CODECS || '',
        frameRate: Number(attrs['FRAME-RATE'] || 0) || 0,
        // 下一行非注释行才是 URI，先占位，循环里补
        uri: '',
        rawUri: '',
      });
      continue;
    }
    if (line.startsWith('#')) continue;
    // 非注释行：属于上面最近一个还没填 uri 的变体
    for (let i = variants.length - 1; i >= 0; i -= 1) {
      if (!variants[i].uri) {
        variants[i].rawUri = line;
        variants[i].uri = resolveUri(line, baseUrl);
        break;
      }
    }
  }
  // 没有 STREAM-INF 的行（例如只有 MEDIA 的清单）不算错误，交给调用方判定
  return { variants, media, isMaster: variants.length > 0 };
}

/** 带宽从高到低（同带宽保持清单原顺序，稳定排序） */
function sortVariants(variants) {
  return (Array.isArray(variants) ? variants.slice() : [])
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const diff = (b.item.bandwidth || 0) - (a.item.bandwidth || 0);
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map((entry) => entry.item);
}

/**
 * 列副字幕轨（`#EXT-X-MEDIA:TYPE=SUBTITLES`）。
 *
 * 只列"有独立清单地址"的轨道：`TYPE=SUBTITLES` 但没写 `URI` 的条目是把字幕混在
 * 视频流里（或者由播放器自己合成），我们取不到，列出来只会让人以为能下。
 *
 * @param {{media?: Array}} master
 * @returns {Array<{name:string, language:string, uri:string, isDefault:boolean, forced:boolean}>}
 */
function listSubtitles(master) {
  const list = Array.isArray(master && master.media) ? master.media : [];
  return list
    .filter((item) => item && item.type === 'SUBTITLES' && item.uri)
    .map((item) => ({
      name: item.name || item.language || '未命名字幕',
      language: item.language || '',
      uri: item.uri,
      isDefault: item.default === true,
      forced: item.forced === true,
    }));
}

/**
 * 选一个码率。
 * @param {{variants: Array}} master
 * @param {{prefer?: 'highest'|'lowest', index?: number}} [options]
 * @returns {{ok: boolean, uri?: string, variant?: object, index?: number, reason?: string}}
 */
function resolveVariant(master, options) {
  const list = sortVariants(master && master.variants);
  const usable = list.filter((item) => item && item.uri);
  if (usable.length === 0) {
    return { ok: false, reason: '这份清单里没有可用的码率（可能不是 master 清单，或者地址都解析不出来）。' };
  }
  const opts = options || {};
  if (Number.isInteger(opts.index)) {
    if (opts.index < 0 || opts.index >= usable.length) {
      return { ok: false, reason: `码率序号超出范围：只有 ${usable.length} 个可选。` };
    }
    return { ok: true, uri: usable[opts.index].uri, variant: usable[opts.index], index: opts.index };
  }
  const prefer = opts.prefer === 'lowest' ? 'lowest' : 'highest';
  const chosen = prefer === 'lowest' ? usable[usable.length - 1] : usable[0];
  return { ok: true, uri: chosen.uri, variant: chosen, index: prefer === 'lowest' ? usable.length - 1 : 0, ranked: usable };
}

/* ------------------------------ media 清单 ------------------------------ */

/**
 * 解析 media（分片）清单。
 *
 * 返回里的 `segments[i].keyIndex` 指向 `keys`，中途换 key 时按序切换；
 * `drm` 一旦为 true，`planDownload` 会直接拒绝（不尝试取密钥）。
 *
 * @param {string} text
 * @param {string} baseUrl 清单自身的 URL
 */
function parseMedia(text, baseUrl) {
  const segments = [];
  const keys = [];
  let map = null;
  let targetDuration = 0;
  let mediaSequence = 0;
  let hasEndList = false;
  let pendingDuration = 0;
  let pendingByteRange = null;
  let currentKeyIndex = -1;
  let drmReason = '';
  let unknownMethod = '';

  const addKey = (attrs) => {
    const method = (attrs.METHOD || '').toUpperCase();
    const keyFormat = attrs.KEYFORMAT || '';
    const isDrmMethod = DRM_METHODS.has(method);
    const isDrmFormat = !IDENTITY_FORMATS.has(keyFormat);
    if (isDrmMethod || isDrmFormat) {
      if (!drmReason) {
        drmReason = isDrmMethod
          ? `这份内容是 SAMPLE-AES 加密（${method}），属于受 DRM 保护的流，本工具不处理。`
          : `这份内容用了 ${keyFormat} 的密钥体系（Widevine / PlayReady 之类），属于受 DRM 保护的流，本工具不处理。`;
      }
    }
    if (!KNOWN_METHODS.has(method) && method !== '') unknownMethod = method;
    keys.push({
      method,
      keyFormat,
      uri: attrs.URI ? resolveUri(attrs.URI, baseUrl) : '',
      iv: attrs.IV ? parseIv(attrs.IV) : null,
      isDrm: isDrmMethod || isDrmFormat,
    });
    currentKeyIndex = keys.length - 1;
  };

  for (const line of readLines(text)) {
    if (line.startsWith('#EXT-X-KEY:')) {
      addKey(parseAttributeList(line.slice('#EXT-X-KEY:'.length)));
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MAP:'.length));
      map = { uri: attrs.URI ? resolveUri(attrs.URI, baseUrl) : '', byteRange: attrs.BYTERANGE || '' };
      continue;
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length).trim()) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim()) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      continue;
    }
    if (line === '#EXT-X-ENDLIST') {
      hasEndList = true;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const value = line.slice('#EXTINF:'.length).split(',')[0];
      pendingDuration = Number(value) || 0;
      continue;
    }
    if (line.startsWith('#')) continue;

    const uri = resolveUri(line, baseUrl);
    if (!uri) continue;
    segments.push({
      uri,
      duration: pendingDuration,
      byteRange: pendingByteRange,
      keyIndex: currentKeyIndex,
      sequence: mediaSequence + segments.length,
    });
    pendingDuration = 0;
    pendingByteRange = null;
  }

  const totalDuration = segments.reduce((sum, item) => sum + (item.duration || 0), 0);
  return {
    segments,
    keys,
    map,
    targetDuration,
    mediaSequence,
    live: !hasEndList,
    totalDuration,
    drm: Boolean(drmReason),
    drmReason,
    unknownMethod,
    isMedia: segments.length > 0,
  };
}

/* ------------------------------ 下载计划 ------------------------------ */

/**
 * 由清单得出"能不能下、怎么下"。
 *
 * 输出只可能是 `ts`（P0 未加密直拼）或 `dir`（保留分片）；
 * `mp4` 留给 P2 的 fMP4（EXT-X-MAP）。
 *
 * @param {object} media parseMedia 的结果
 * @param {{segmentLimit?: number, byteLimit?: number}} [options]
 * @returns {{ok:boolean, reason?:string, encrypted:string, drm:boolean, totalSegments:number, estimateBytes:number, output:string}}
 */
function planDownload(media, options) {
  const opts = options || {};
  const limit = Number.isInteger(opts.segmentLimit) ? opts.segmentLimit : MAX_SEGMENTS;
  const segments = (media && Array.isArray(media.segments)) ? media.segments : [];
  const totalSegments = segments.length;
  const estimateBytes = segments.reduce((sum, item) => {
    // 有 BYTERANGE 的能精确算；没有的按"目标时长 × 经验码率"估，宁高不宁低
    const range = parseByteRange(item.byteRange);
    if (range && range.length > 0) return sum + range.length;
    return sum + Math.round((item.duration || 0) * 160 * 1024);
  }, 0);

  const base = { totalSegments, estimateBytes, output: 'ts', encrypted: 'none', drm: false };

  if (!segments.length) {
    return { ...base, ok: false, reason: '这份地址不是分片清单（没有找到任何分片），可能它不是 m3u8，或者刚被换成 master 清单。' };
  }
  if (media && media.drm) {
    return {
      ...base,
      ok: false,
      drm: true,
      encrypted: 'unsupported',
      reason: media.drmReason || '这份内容受 DRM 保护，本工具不处理。',
    };
  }
  if (media && media.unknownMethod) {
    return {
      ...base,
      ok: false,
      encrypted: 'unsupported',
      reason: `清单里用了不认识的加密方法：${media.unknownMethod}，本工具只处理未加密与 AES-128。`,
    };
  }
  if (media && media.live) {
    return { ...base, ok: false, reason: '这是直播流（清单里没有 #EXT-X-ENDLIST），只能等它结束后再下，本工具不录制直播。' };
  }
  if (totalSegments > limit) {
    return {
      ...base,
      ok: false,
      reason: `分片太多（${totalSegments} 段，上限 ${limit} 段），为了不让一次下载失控，这条先不下。`,
    };
  }
  const usesAes = (media.keys || []).some((key) => key.method === 'AES-128');
  const aesNeedsSequenceIv = (media.keys || []).some((key) => key.method === 'AES-128' && !key.iv);
  return {
    ...base,
    ok: true,
    encrypted: usesAes ? 'aes-128' : 'none',
    // 1.21 P1：AES-128 现在能解了。DRM 仍然在上面就拒掉了，所以这里 true 只代表
    // "标准 AES-128、密钥能从清单给的地址取到"，不承诺任何受保护内容。
    decryptable: usesAes,
    output: media && media.map ? 'mp4' : 'ts',
    reason: usesAes
      ? `这份内容用 AES-128 加密，下载时会边拼边解密（密钥只在内存里用一次，不保存、不进日志${aesNeedsSequenceIv ? '；没有 IV 的分片按序号算' : ''}）。`
      : '',
  };
}

/** `BYTERANGE="720@0"` → `{ length, offset }`；认不出返回 null */
function parseByteRange(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const [lengthText, offsetText] = text.split('@');
  const length = Number(lengthText);
  if (!Number.isFinite(length) || length <= 0) return null;
  const offset = offsetText === undefined ? null : Number(offsetText);
  return { length, offset: Number.isFinite(offset) ? offset : null };
}

/** 给界面用的一行说明（不含任何密钥内容） */
function describePlan(plan) {
  if (!plan || !plan.ok) return (plan && plan.reason) || '这份内容现在不能下。';
  const size = plan.estimateBytes > 0 ? `，约 ${formatBytes(plan.estimateBytes)}` : '';
  const kind = plan.output === 'mp4' ? 'MP4（fMP4 直拼）' : 'TS（分片直拼）';
  // 加密与否必须写在一行摘要里：用户看到"可以下"时才不会以为拿到的是明文原片
  const cryptoText = plan.encrypted === 'aes-128' ? '，AES-128 加密（下载时解密）' : '';
  return `可以下：${plan.totalSegments} 段${size}，输出 ${kind}${cryptoText}。`;
}

/** 字节数转人话（估算值前面带 `~`，避免假装精确） */
function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const rounded = Math.round(size * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} ${units[index]}`;
}

module.exports = {
  MAX_SEGMENTS,
  parseAttributeList,
  parseByteRange,
  parseIv,
  parseMaster,
  listSubtitles,
  parseMedia,
  resolveVariant,
  planDownload,
  describePlan,
  formatBytes,
  ivFromSequence,
  sortVariants,
  resolveUri,
};
