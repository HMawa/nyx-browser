'use strict';

/**
 * HLS 清单解析的回归（纯 Node，不启动 Electron、不联网）。
 *
 * 对应《计划-1.21-视音频抓取与HLS下载》§4 的 1–8 项，外加 4 条静态守卫与
 * 2 条"拒绝要响"的文案检查。这批断言的价值在于：清单解析的坑（相对地址、
 * IV 缺省、key 轮换、直播判定、DRM 拒绝）全部可以离线钉死，不需要真网络。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const hls = require('../src/core/hls');

const ROOT = path.join(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/core/hls.js'), 'utf8');

let passed = 0;
const failures = [];

function check(label, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (err) {
    failures.push({ label, message: err && err.message ? err.message : String(err) });
    console.log(`  ✘ ${label}`);
    console.log(`      ${err && err.message ? err.message : err}`);
  }
}

const BASE = 'https://cdn.example.com/vod/movie/master.m3u8';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="中文",LANGUAGE="zh",DEFAULT=YES,URI="audio/zh.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2"',
  'low/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
  'mid/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
  'high/index.m3u8',
].join('\n');

function mediaText(options) {
  const opts = options || {};
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0'];
  if (opts.key) lines.push(opts.key);
  for (let i = 0; i < (opts.count || 6); i += 1) {
    if (opts.rotateKeyAt === i && opts.secondKey) lines.push(opts.secondKey);
    if (opts.byteRangeAt === i) lines.push('#EXT-X-BYTERANGE:1024@' + (i * 1024));
    lines.push('#EXTINF:6.000,');
    lines.push(opts.segments ? opts.segments[i] : `seg/${String(i).padStart(3, '0')}.ts`);
  }
  if (!opts.live) lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

console.log('\nHLS 清单解析');

check('1 相对 URI 按清单自身 URL 补全（不是页面 URL）', () => {
  const master = hls.parseMaster(MASTER, BASE);
  assert.strictEqual(master.variants.length, 3);
  assert.strictEqual(master.variants[0].uri, 'https://cdn.example.com/vod/movie/low/index.m3u8');
  assert.strictEqual(master.isMaster, true);
  // 同一个相对路径换成别的清单地址，补全结果必须跟着变
  const other = hls.parseMaster(MASTER, 'https://a.b.test/x/y/list.m3u8');
  assert.strictEqual(other.variants[0].uri, 'https://a.b.test/x/y/low/index.m3u8');
});

check('2 变体带宽、分辨率、CODECS 里带引号的逗号都解析正确', () => {
  const master = hls.parseMaster(MASTER, BASE);
  assert.deepStrictEqual(master.variants.map((v) => v.bandwidth), [800000, 2400000, 5200000]);
  assert.deepStrictEqual(master.variants[2].resolution, { width: 1920, height: 1080 });
  assert.strictEqual(master.variants[2].codecs, 'avc1.640028,mp4a.40.2');
  assert.strictEqual(master.media.length, 1);
  assert.strictEqual(master.media[0].type, 'AUDIO');
  assert.strictEqual(master.media[0].uri, 'https://cdn.example.com/vod/movie/audio/zh.m3u8');
});

check('3 选码率：默认最高、可指定最低、序号越界给中文原因', () => {
  const master = hls.parseMaster(MASTER, BASE);
  const highest = hls.resolveVariant(master, {});
  assert.strictEqual(highest.ok, true);
  assert.strictEqual(highest.variant.bandwidth, 5200000);
  const lowest = hls.resolveVariant(master, { prefer: 'lowest' });
  assert.strictEqual(lowest.variant.bandwidth, 800000);
  const byIndex = hls.resolveVariant(master, { index: 1 });
  assert.strictEqual(byIndex.variant.bandwidth, 2400000);
  const bad = hls.resolveVariant(master, { index: 9 });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.reason, /超出范围/);
});

check('4 分片清单：段数、时长求和、序号连续', () => {
  const media = hls.parseMedia(mediaText({ count: 6 }), BASE);
  assert.strictEqual(media.segments.length, 6);
  assert.strictEqual(media.totalDuration, 36);
  assert.strictEqual(media.live, false);
  assert.strictEqual(media.segments[0].uri, 'https://cdn.example.com/vod/movie/seg/000.ts');
  assert.deepStrictEqual(media.segments.map((s) => s.sequence), [0, 1, 2, 3, 4, 5]);
});

check('5 缺 #EXT-X-ENDLIST 判成直播并拒绝下载', () => {
  const media = hls.parseMedia(mediaText({ count: 3, live: true }), BASE);
  assert.strictEqual(media.live, true);
  const plan = hls.planDownload(media);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /直播/);
});

check('6 AES-128：加密方式、key 地址补全、可下且可解密（P1 起支持）', () => {
  const media = hls.parseMedia(mediaText({ key: '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin",IV=0x000102030405060708090a0b0c0d0e0f' }), BASE);
  assert.strictEqual(media.keys.length, 1);
  assert.strictEqual(media.keys[0].method, 'AES-128');
  assert.strictEqual(media.keys[0].uri, 'https://cdn.example.com/vod/movie/keys/k1.bin');
  assert.strictEqual(media.drm, false);
  const plan = hls.planDownload(media);
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.encrypted, 'aes-128');
  // decryptable 是"下载时会不会真解"的唯一真相：界面与实际下载都读它
  assert.strictEqual(plan.decryptable, true);
  assert.match(plan.reason, /AES-128/);
  assert.match(plan.reason, /解密/);
  // 摘要里必须写出"下载时解密"，否则用户以为拿到的是明文原片
  assert.match(hls.describePlan(plan), /AES-128 加密（下载时解密）/);
  assert.strictEqual(media.segments.every((s) => s.keyIndex === 0), true);
});

check('7 DRM 三连拒绝：SAMPLE-AES / SAMPLE-AES-CTR / Widevine 都不下', () => {
  const cases = [
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"',
    '#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="skd://y"',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example.com/k",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example.com/k",KEYFORMAT="com.microsoft.playready"',
  ];
  for (const key of cases) {
    const media = hls.parseMedia(mediaText({ key }), BASE);
    assert.strictEqual(media.drm, true, `应判 DRM：${key}`);
    const plan = hls.planDownload(media);
    assert.strictEqual(plan.ok, false);
    assert.strictEqual(plan.drm, true);
    assert.match(plan.reason, /DRM/);
  }
});

check('8 中途换 key：每段记住用哪一把', () => {
  const media = hls.parseMedia(
    mediaText({
      count: 4,
      key: '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin"',
      rotateKeyAt: 2,
      secondKey: '#EXT-X-KEY:METHOD=AES-128,URI="keys/k2.bin"',
    }),
    BASE,
  );
  assert.strictEqual(media.keys.length, 2);
  assert.deepStrictEqual(media.segments.map((s) => s.keyIndex), [0, 0, 1, 1]);
  assert.strictEqual(media.keys[1].uri, 'https://cdn.example.com/vod/movie/keys/k2.bin');
});

check('9 无 IV：按 media sequence 生成 16 字节大端 IV', () => {
  assert.strictEqual(hls.ivFromSequence(0).toString('hex'), '00000000000000000000000000000000');
  assert.strictEqual(hls.ivFromSequence(1).toString('hex'), '00000000000000000000000000000001');
  assert.strictEqual(hls.ivFromSequence(258).toString('hex'), '00000000000000000000000000000102');
  // 跨 2^32 也要对（高位在 8..12 字节）
  assert.strictEqual(hls.ivFromSequence(0x100000000).toString('hex'), '00000000000000000000000100000000');
  assert.strictEqual(hls.ivFromSequence(-5).toString('hex'), '00000000000000000000000000000000');
  // 显式 IV 能解析，非法 IV 给 null（由调用方回落到序号）
  assert.strictEqual(hls.parseIv('0x000102030405060708090A0B0C0D0E0F').toString('hex'), '000102030405060708090a0b0c0d0e0f');
  assert.strictEqual(hls.parseIv('1234'), null);
});

check('10 EXT-X-BYTERANGE 被解析进分片（P0 只解析不下载）', () => {
  const media = hls.parseMedia(mediaText({ count: 2, byteRangeAt: 1 }), BASE);
  assert.strictEqual(media.segments[0].byteRange, null);
  assert.deepStrictEqual(hls.parseByteRange(media.segments[1].byteRange), { length: 1024, offset: 1024 });
  assert.deepStrictEqual(hls.parseByteRange('2048'), { length: 2048, offset: null });
  assert.strictEqual(hls.parseByteRange('abc'), null);
});

check('11 分片超过 5000 段：拒绝并给中文原因', () => {
  const many = ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-ENDLIST'];
  for (let i = 0; i < 5001; i += 1) {
    many.splice(many.length - 1, 0, '#EXTINF:2.000,', `s/${i}.ts`);
  }
  const media = hls.parseMedia(many.join('\n'), BASE);
  assert.strictEqual(media.segments.length, 5001);
  const plan = hls.planDownload(media);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /分片太多/);
  assert.strictEqual(hls.MAX_SEGMENTS, 5000);
});

check('12 计划文案：TS 不等于 MP4，且不透露任何密钥内容', () => {
  const media = hls.parseMedia(mediaText({ count: 6 }), BASE);
  const plan = hls.planDownload(media);
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.output, 'ts');
  const text = hls.describePlan(plan);
  assert.match(text, /6 段/);
  assert.match(text, /TS/);
  assert.doesNotMatch(text, /key|密钥|IV=/, '计划文案里不许出现密钥相关内容');
  assert.strictEqual(hls.formatBytes(0), '0 B');
  assert.strictEqual(hls.formatBytes(1024), '1 KB');
  assert.match(hls.formatBytes(1536), /^1\.5 KB$/);
});

check('13 接线守卫：模块不碰网络与磁盘，也没有第三方依赖', () => {
  assert.doesNotMatch(SOURCE, /\brequire\(['"](node:)?(https?|net|fs|child_process)['"]\)/, '纯逻辑模块不许 require 网络/磁盘模块');
  assert.doesNotMatch(SOURCE, /\bfetch\(/, '不许自己发请求（取数据由 media-download 负责）');
  assert.doesNotMatch(SOURCE, /\bwriteFile|\breadFile|\bcreateWriteStream/, '不许碰磁盘');
  const mods = [...SOURCE.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(mods, [], '不应有任何 require（零依赖）');
});

check('14 拒绝必须响：五条拒绝理由都是中文且不含空串', () => {
  // 注意：这里不能复用 mediaText({count:0})——那个辅助函数把 0 当成"默认 6 段"
  const emptyText = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-ENDLIST'].join('\n');
  const reasons = [
    hls.planDownload(hls.parseMedia(emptyText, BASE)).reason,
    hls.planDownload(hls.parseMedia(mediaText({ count: 3, live: true }), BASE)).reason,
    hls.planDownload(hls.parseMedia(mediaText({ key: '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="x"' }), BASE)).reason,
    hls.planDownload(hls.parseMedia(mediaText({ count: 1, key: '#EXT-X-KEY:METHOD=FOO,URI="x"' }), BASE)).reason,
    hls.resolveVariant({ variants: [] }).reason,
  ];
  for (const reason of reasons) {
    assert.strictEqual(typeof reason, 'string');
    assert.ok(reason.length >= 8, `原因太短：${reason}`);
    assert.match(reason, /[\u4e00-\u9fa5]/, `原因必须是中文：${reason}`);
  }
});

check('15 副字幕轨：列出 SUBTITLES 的清单地址，DEFAULT / FORCED 分开算', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="中文",LANGUAGE="zh",DEFAULT=YES,FORCED=NO,URI="subs/zh.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,FORCED=YES,URI="subs/en.m3u8"',
    // 没有 URI 的（字幕混在视频流里）列出来也没法取，必须过滤掉
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="内嵌",LANGUAGE="zh"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="音轨",LANGUAGE="zh",DEFAULT=YES,URI="aud.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    'low/index.m3u8',
  ].join('\n');
  const master = hls.parseMaster(text, BASE);
  const tracks = hls.listSubtitles(master);
  assert.strictEqual(tracks.length, 2);
  assert.strictEqual(tracks[0].name, '中文');
  assert.strictEqual(tracks[0].language, 'zh');
  assert.strictEqual(tracks[0].isDefault, true);
  assert.strictEqual(tracks[0].forced, false);
  assert.match(tracks[0].uri, /\/vod\/movie\/subs\/zh\.m3u8$/);
  assert.strictEqual(tracks[1].isDefault, false);
  assert.strictEqual(tracks[1].forced, true);
  // 没有副字幕就回空数组（界面据此把按钮整排藏起来）
  assert.deepStrictEqual(hls.listSubtitles({ media: [] }), []);
  assert.deepStrictEqual(hls.listSubtitles(null), []);
  return `${tracks.length} 条`;
});

check('16 接线守卫：主进程带回 subtitles、IPC 与 preload 都齐、界面走 TB()', () => {
  const mainSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const preloadSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  const uiSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'renderer', 'toolbox-ui.js'), 'utf8');
  const l10nSource = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'renderer', 'toolbox-l10n.js'), 'utf8');
  assert.match(mainSource, /subtitles: master \? hls\.listSubtitles\(master\) : \[\]/);
  assert.match(mainSource, /async function saveMediaSubtitle\(/);
  assert.match(mainSource, /sessions\.getMode\(\) === 'private'[\s\S]{0,200}不落盘/);
  assert.match(mainSource, /ipcMain\.handle\('nyx:media:subtitle'/);
  assert.match(preloadSource, /mediaSubtitle: \(payload\) => ipcRenderer\.invoke\('nyx:media:subtitle'/);
  assert.match(uiSource, /renderMediaSubtitles\(/);
  assert.match(uiSource, /TB\('字幕'\)/);
  assert.match(l10nSource, /"字幕": "Subtitles"/);
  return '主进程 + preload + 界面 + 语言表';
});

console.log(`\n[媒体 HLS 解析] 共 ${passed + failures.length} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log('\n失败清单：');
  for (const item of failures) console.log(`  - ${item.label}：${item.message}`);
  process.exitCode = 1;
}
