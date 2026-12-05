'use strict';

/**
 * DASH（MPD）清单解析的回归（纯 Node，不启动 Electron、不联网）。
 *
 * 这一批断言覆盖《1.21.0 P0》里 DASH 解析最容易写错的几处：BaseURL 四层逐层拼接、
 * $Number$ / $Time$ 两种计数与 printf 补零、SegmentTimeline 的 r=-1 展开、
 * SegmentList / SegmentBase 的差别、直播与 DRM 拒绝、超上限保护。
 * 全部离线可复现：清单是字符串，解析是纯函数，不需要真网络。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const dash = require('../src/core/dash');

const ROOT = path.join(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/core/dash.js'), 'utf8');
const BASE = 'https://cdn.example.com/vod/movie/manifest.mpd';

let total = 0;
let failed = 0;
const failures = [];

/** 统一断言出口：只记结论与细节，不抛错，保证后面的项还能继续跑 */
function check(name, pass, detail) {
  total += 1;
  if (pass) {
    console.log(`  ✔ ${name}${detail ? `｜${detail}` : ''}`);
    return;
  }
  failed += 1;
  failures.push({ name, detail: detail || '' });
  console.log(`  ✘ ${name}${detail ? `｜${detail}` : ''}`);
}

/** 单条用例：抛错只算这一条失败，错误信息进 detail */
function test(name, fn) {
  try {
    const detail = fn();
    check(name, true, detail === undefined ? '' : String(detail));
  } catch (err) {
    check(name, false, err && err.message ? String(err.message) : String(err));
  }
}

/** 单条 Representation；attrs 是像 `id="v1" bandwidth="1000000"` 的属性串 */
function repBlock(attrs, body) {
  return `<Representation ${attrs}>${body}</Representation>`;
}

/** 拼一份常见形态的 MPD（带 MPD / Period / AdaptationSet 三层 BaseURL 的挂点） */
function wrapMpd(body, options) {
  const opts = options || {};
  const attrs = ['xmlns="urn:mpeg:dash:schema:mpd:2011"', `type="${opts.type || 'static'}"`];
  const duration = opts.duration === undefined ? 'PT24S' : opts.duration;
  if (duration) attrs.push(`mediaPresentationDuration="${duration}"`);
  attrs.push('minBufferTime="PT2S"');
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<MPD ${attrs.join(' ')}>`];
  if (opts.baseUrl) lines.push(`<BaseURL>${opts.baseUrl}</BaseURL>`);
  lines.push(`<Period id="p0"${opts.periodAttrs ? ` ${opts.periodAttrs}` : ''}>`);
  if (opts.periodBaseUrl) lines.push(`<BaseURL>${opts.periodBaseUrl}</BaseURL>`);
  lines.push(`<AdaptationSet ${opts.adaptationSetAttrs || 'mimeType="video/mp4"'}>`);
  if (opts.adaptationSetBaseUrl) lines.push(`<BaseURL>${opts.adaptationSetBaseUrl}</BaseURL>`);
  if (opts.contentProtection) lines.push(opts.contentProtection);
  lines.push(body);
  lines.push('</AdaptationSet>');
  lines.push('</Period>');
  lines.push('</MPD>');
  return lines.join('\n');
}

/** 最常用的一段 SegmentTemplate：每段 4 秒、$Number$ 从 1 起 */
const TEMPLATE = '<SegmentTemplate timescale="1" duration="4" media="seg-$RepresentationID$-$Number$.m4s" initialization="init-$RepresentationID$.mp4"/>';

/* ------------------------------ 夹具 ------------------------------ */

// 1：MPD 与 Period 两层相对 BaseURL；分辨率 / 编码从 AdaptationSet 继承
const SIMPLE_MPD = wrapMpd(
  repBlock(
    'id="v1080" bandwidth="5200000"',
    '<SegmentTemplate timescale="1" duration="4" startNumber="1" initialization="init-$RepresentationID$.mp4" media="seg-$RepresentationID$-$Number$.m4s"/>',
  ),
  {
    baseUrl: 'media/',
    periodBaseUrl: 'p0/',
    adaptationSetAttrs: 'mimeType="video/mp4" codecs="avc1.640028" width="1920" height="1080"',
  },
);

// 2：printf 补零与 $Bandwidth$
const PRINTF_MPD = wrapMpd(
  repBlock(
    'id="pf" bandwidth="5200000"',
    '<SegmentTemplate timescale="1" duration="4" initialization="init-$Bandwidth$.mp4" media="seg-$Number%05d$.m4s"/>',
  ),
  {},
);

// 3：$Time$ + SegmentTimeline（r 正数、r=-1 到下一段 t、单条）
const TIMELINE_MPD = wrapMpd(
  repBlock(
    'id="tl" bandwidth="3000000"',
    '<SegmentTemplate timescale="1000" media="t/$Time$.m4s" initialization="init.mp4">'
      + '<SegmentTimeline>'
      + '<S t="0" d="4000" r="2"/>'
      + '<S t="12000" d="2000" r="-1"/>'
      + '<S t="16000" d="1000"/>'
      + '</SegmentTimeline>'
      + '</SegmentTemplate>',
  ),
  { duration: 'PT17S' },
);

// 4：SegmentList + Initialization
const LIST_MPD = wrapMpd(
  repBlock(
    'id="list" bandwidth="900000"',
    '<BaseURL>list/</BaseURL>'
      + '<SegmentList timescale="1000" duration="4000">'
      + '<Initialization sourceURL="init.mp4"/>'
      + '<SegmentURL media="s1.m4s"/>'
      + '<SegmentURL media="s2.m4s"/>'
      + '<SegmentURL media="s3.m4s"/>'
      + '</SegmentList>',
  ),
  {},
);

// 5：SegmentBase 单文件索引式
const SEGMENT_BASE_MPD = wrapMpd(
  repBlock(
    'id="sb" bandwidth="1200000"',
    '<BaseURL>single/file.mp4</BaseURL>'
      + '<SegmentBase indexRange="0-999"><Initialization range="0-499"/></SegmentBase>',
  ),
  {},
);

// 6：动态清单（直播）
const LIVE_MPD = wrapMpd(
  repBlock(
    'id="live" bandwidth="2000000"',
    '<SegmentTemplate timescale="1000" media="live/$Number$.m4s" initialization="live/init.mp4">'
      + '<SegmentTimeline><S t="1000" d="2000" r="2"/></SegmentTimeline>'
      + '</SegmentTemplate>',
  ),
  { type: 'dynamic', duration: null },
);

// 7：DRM（Widevine / mp4protection）
const WIDEVINE_CP = '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="widevine"/>';
const MP4PROTECTION_CP = '<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>';
const DRM_BODY = repBlock(
  'id="drm" bandwidth="5200000"',
  '<SegmentTemplate timescale="1" duration="4" media="seg-$Number$.m4s" initialization="init.mp4"/>',
);
const DRM_MPD = wrapMpd(DRM_BODY, { contentProtection: WIDEVINE_CP });
const DRM_MP4_MPD = wrapMpd(DRM_BODY, { contentProtection: MP4PROTECTION_CP });

// 8：没有任何分片信息
const NO_SEG_MPD = wrapMpd(repBlock('id="bare" bandwidth="500000"', ''), {});

// 11：三档码率（界面要显示"几档"）
const MULTI_MPD = wrapMpd(
  [
    repBlock('id="low" bandwidth="800000" width="640" height="360"', TEMPLATE),
    repBlock('id="mid" bandwidth="2400000" width="1280" height="720"', TEMPLATE),
    repBlock('id="high" bandwidth="5200000" width="1920" height="1080"', TEMPLATE),
  ].join('\n'),
  {},
);

// 12：r=6000 的时间线（不真写 6001 个 <S>），以及 r=-1 没有终点时的上限兜底
const BIG_MPD = wrapMpd(
  repBlock(
    'id="big" bandwidth="1000000"',
    '<SegmentTemplate timescale="1" media="b/$Number$.m4s"><SegmentTimeline><S t="0" d="2" r="6000"/></SegmentTimeline></SegmentTemplate>',
  ),
  { duration: null },
);
const FALLBACK_MPD = wrapMpd(
  repBlock(
    'id="fallback" bandwidth="1000000"',
    '<SegmentTemplate timescale="1" media="f/$Number$.m4s"><SegmentTimeline><S t="0" d="2" r="-1"/></SegmentTimeline></SegmentTemplate>',
  ),
  { duration: null },
);

// 13：AdaptationSet 层相对 BaseURL；以及 AdaptationSet 层绝对 BaseURL 覆盖
const AS_BASE_MPD = wrapMpd(
  repBlock(
    'id="asbase" bandwidth="4000000"',
    '<BaseURL>rep/</BaseURL><SegmentTemplate timescale="1" duration="4" media="seg-$Number$.m4s" initialization="init.mp4"/>',
  ),
  { baseUrl: 'stream/', adaptationSetBaseUrl: 'asets/', duration: 'PT8S' },
);
const ABS_BASE_MPD = wrapMpd(
  repBlock('id="abs" bandwidth="1000000"', '<SegmentTemplate timescale="1" duration="4" media="a-$Number$.m4s"/>'),
  { adaptationSetBaseUrl: 'https://cdn2.example.com/abs/', duration: 'PT8S' },
);

// 14：实体还原 + 命名空间前缀
const ENTITY_MPD = wrapMpd(
  repBlock('id="amp" bandwidth="1000000"', TEMPLATE),
  { baseUrl: 'media&amp;x/', duration: 'PT8S' },
);
const NAMESPACE_MPD = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<mpd:MPD xmlns:mpd="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S">',
  '<mpd:Period>',
  '<mpd:AdaptationSet mimeType="video/mp4">',
  '<mpd:Representation id="ns" bandwidth="1000000">',
  '<mpd:SegmentTemplate timescale="1" duration="4" media="ns-$Number$.m4s" initialization="ns-init.mp4"/>',
  '</mpd:Representation>',
  '</mpd:AdaptationSet>',
  '</mpd:Period>',
  '</mpd:MPD>',
].join('\n');

// 19：自定义 startNumber
const START_NUMBER_MPD = wrapMpd(
  repBlock(
    'id="num5" bandwidth="1000000"',
    '<SegmentTemplate timescale="1" duration="4" startNumber="5" media="seg-$Number$.m4s"/>',
  ),
  { duration: 'PT20S' },
);

// 20：多 Period（只看第一个）
const MULTI_PERIOD_MPD = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT16S">',
  '<Period id="p1" duration="PT8S">',
  '<AdaptationSet mimeType="video/mp4">',
  repBlock('id="first" bandwidth="1000000"', '<SegmentTemplate timescale="1" duration="4" media="p1-$Number$.m4s"/>'),
  '</AdaptationSet>',
  '</Period>',
  '<Period id="p2" duration="PT8S">',
  '<AdaptationSet mimeType="video/mp4">',
  repBlock('id="second" bandwidth="2000000"', '<SegmentTemplate timescale="1" duration="4" media="p2-$Number$.m4s"/>'),
  '</AdaptationSet>',
  '</Period>',
  '</MPD>',
].join('\n');

// 22：缺 media / 缺总时长
const NO_MEDIA_MPD = wrapMpd(
  repBlock('id="nomedia" bandwidth="1000000"', '<SegmentTemplate initialization="init.mp4" timescale="1" duration="4"/>'),
  {},
);
const NO_DURATION_MPD = wrapMpd(
  repBlock('id="nodur" bandwidth="1000000"', '<SegmentTemplate timescale="1" duration="4" media="x-$Number$.m4s"/>'),
  { duration: null },
);

// 26：真实清单常见形态——SegmentTemplate 挂在 AdaptationSet 上，Representation 只给 id / 带宽
const AS_TEMPLATE_MPD = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT36S" minBufferTime="PT2S">',
  '<Period>',
  '<AdaptationSet mimeType="video/mp4" maxWidth="1920" maxHeight="1080">',
  '<SegmentTemplate timescale="90000" duration="90000" startNumber="1" media="video/$RepresentationID$/Seg-$Number$.m4s" initialization="video/$RepresentationID$/init.m4s"/>',
  repBlock('id="1" codecs="avc1.640028" width="1920" height="1080" bandwidth="4958119"', ''),
  repBlock('id="2" codecs="avc1.4d401f" width="1280" height="720" bandwidth="2000000"', ''),
  '</AdaptationSet>',
  '<AdaptationSet mimeType="audio/mp4" lang="eng">',
  '<SegmentTemplate timescale="48000" duration="192000" startNumber="1" media="audio/$RepresentationID$/Seg-$Number$.m4s" initialization="audio/$RepresentationID$/init.m4s"/>',
  repBlock('id="a1" codecs="mp4a.40.2" bandwidth="128000"', ''),
  '</AdaptationSet>',
  '</Period>',
  '</MPD>',
].join('\n');

/* -------- 四个缺口的夹具：SegmentList 补齐 / $$ 转义 / presentationTimeOffset -------- */

// 36：SegmentList 的 media 可缺省（这一段就在 BaseURL 指的那个文件里）+ mediaRange 区间
const LIST_RANGE_MPD = wrapMpd(
  repBlock(
    'id="ranged" bandwidth="800000"',
    '<BaseURL>ranged/all.mp4</BaseURL>'
      + '<SegmentList timescale="1000" duration="2000">'
      + '<Initialization range="0-999"/>'
      + '<SegmentURL mediaRange="1000-1999"/>'
      + '<SegmentURL media="part2.m4s" mediaRange="0-499"/>'
      + '<SegmentURL mediaRange="2000-4999"/>'
      + '</SegmentList>',
  ),
  { duration: 'PT6S' },
);

// 36b：只给起点的 mediaRange（"1000-"）——不知道文件多长，必须明确拒绝而不是当整文件下
const LIST_OPEN_RANGE_MPD = wrapMpd(
  repBlock(
    'id="openrange" bandwidth="600000"',
    '<BaseURL>open/all.mp4</BaseURL>'
      + '<SegmentList timescale="1000" duration="2000">'
      + '<Initialization range="0-999"/>'
      + '<SegmentURL mediaRange="1000-"/>'
      + '<SegmentURL mediaRange="3000-4999"/>'
      + '</SegmentList>',
  ),
  { duration: 'PT4S' },
);

// 36c：多个分片都没写 media 也没写 mediaRange —— 每段都会变成"整份文件"，必然拼错
const LIST_NO_RANGE_MPD = wrapMpd(
  repBlock(
    'id="norange" bandwidth="500000"',
    '<BaseURL>plain/all.mp4</BaseURL>'
      + '<SegmentList timescale="1000" duration="2000">'
      + '<SegmentURL/><SegmentURL/>'
      + '</SegmentList>',
  ),
  { duration: 'PT4S' },
);

// 37：SegmentList 同时给了 duration 与 SegmentTimeline —— 段长必须按 Timeline 走
const LIST_TIMELINE_MPD = wrapMpd(
  repBlock(
    'id="listtl" bandwidth="700000"',
    '<SegmentList timescale="1000" duration="9000">'
      + '<Initialization sourceURL="i.mp4"/>'
      + '<SegmentTimeline><S t="0" d="2000" r="1"/><S t="4000" d="1000"/></SegmentTimeline>'
      + '<SegmentURL media="a.m4s"/><SegmentURL media="b.m4s"/><SegmentURL media="c.m4s"/>'
      + '</SegmentList>',
  ),
  {},
);

// 38：media / initialization 里带 $$ 转义（$$ → 字面 $，不能当成占位符起点）
const DOLLAR_MPD = wrapMpd(
  repBlock(
    'id="dollar" bandwidth="600000"',
    '<SegmentTemplate timescale="1" duration="4" media="d/seg-$$-$Number$.m4s" initialization="d/init-$$.mp4"/>',
  ),
  { duration: 'PT8S' },
);

// 39/40：同一份 $Time$ 时间轴，分别不写 pto、只写 SegmentTemplate@pto、两级都写
function ptoMpd(options) {
  const opts = options || {};
  return wrapMpd(
    repBlock(
      'id="pto" bandwidth="3000000"',
      `<SegmentTemplate timescale="1000"${opts.templatePto ? ` presentationTimeOffset="${opts.templatePto}"` : ''} media="t/$Time$.m4s">`
        + '<SegmentTimeline><S t="12000" d="4000" r="1"/><S t="20000" d="2000"/></SegmentTimeline>'
        + '</SegmentTemplate>',
    ),
    {
      duration: 'PT10S',
      periodAttrs: opts.periodPto ? `presentationTimeOffset="${opts.periodPto}"` : '',
    },
  );
}
const PTO_NONE_MPD = ptoMpd({});
const PTO_MPD = ptoMpd({ templatePto: 12000 });
const PTO_BOTH_MPD = ptoMpd({ templatePto: 8000, periodPto: 4000 });

// 41：时长型（无 SegmentTimeline）也带 pto —— 段起点从 Period 起点数，不该再减一次
const PTO_DURATION_MPD = wrapMpd(
  repBlock(
    'id="ptod" bandwidth="1000000"',
    '<SegmentTemplate timescale="1000" duration="4000" presentationTimeOffset="12000" media="d/$Time$.m4s"/>',
  ),
  { duration: 'PT8S' },
);

console.log('\nDASH 清单解析');

test('1 简单 static + SegmentTemplate($Number$)：6 段、逐层 BaseURL、分辨率继承', () => {
  const parsed = dash.parseMpd(SIMPLE_MPD, BASE);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.isDash, true);
  assert.strictEqual(parsed.type, 'static');
  assert.strictEqual(parsed.live, false);
  assert.strictEqual(parsed.drm, false);
  assert.strictEqual(parsed.drmReason, '');
  assert.strictEqual(parsed.duration, 24);
  assert.strictEqual(parsed.minBufferTime, 2);
  assert.strictEqual(parsed.multiPeriod, false);
  assert.strictEqual(parsed.baseUrl, 'https://cdn.example.com/vod/movie/media/');
  const first = parsed.representations[0];
  assert.strictEqual(first.id, 'v1080');
  assert.strictEqual(first.bandwidth, 5200000);
  assert.strictEqual(first.width, 1920);
  assert.strictEqual(first.height, 1080);
  assert.strictEqual(first.mimeType, 'video/mp4');
  assert.strictEqual(first.codecs, 'avc1.640028');
  assert.strictEqual(first.segmentBase, false);
  assert.strictEqual(first.segmentCount, 6);
  assert.strictEqual(first.totalDuration, 24);
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/media/p0/init-v1080.mp4');
  assert.deepStrictEqual(
    first.segments.map((segment) => segment.url),
    [1, 2, 3, 4, 5, 6].map((number) => `https://cdn.example.com/vod/movie/media/p0/seg-v1080-${number}.m4s`),
  );
  assert.deepStrictEqual(first.segments.map((segment) => segment.index), [0, 1, 2, 3, 4, 5]);
  assert.strictEqual(first.segments[0].duration, 4);
  return '6 段 / 24 秒 / MPD+Period 两层 BaseURL';
});

test('2 $Number%05d$ 按宽度补零，$Bandwidth$ 正常替换', () => {
  const parsed = dash.parseMpd(PRINTF_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 6);
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/init-5200000.mp4');
  assert.strictEqual(first.segments[0].url, 'https://cdn.example.com/vod/movie/seg-00001.m4s');
  assert.strictEqual(first.segments[5].url, 'https://cdn.example.com/vod/movie/seg-00006.m4s');
  return '00001…00006';
});

test('3 $Time$ + SegmentTimeline：r 正数、r=-1 到下一段 t、单条都对', () => {
  const parsed = dash.parseMpd(TIMELINE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 6);
  assert.deepStrictEqual(
    first.segments.map((segment) => segment.url),
    [0, 4000, 8000, 12000, 14000, 16000].map((time) => `https://cdn.example.com/vod/movie/t/${time}.m4s`),
  );
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [4, 4, 4, 2, 2, 1]);
  assert.strictEqual(first.totalDuration, 17);
  return 't=0/4000/8000/12000/14000/16000';
});

test('4 SegmentList：Initialization sourceURL 与逐个 SegmentURL 都补全', () => {
  const parsed = dash.parseMpd(LIST_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/list/init.mp4');
  assert.deepStrictEqual(
    first.segments.map((segment) => segment.url),
    ['s1', 's2', 's3'].map((name) => `https://cdn.example.com/vod/movie/list/${name}.m4s`),
  );
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [4, 4, 4]);
  assert.strictEqual(first.totalDuration, 12);
  return '3 段 / init + SegmentURL';
});

test('5 SegmentBase + indexRange：标 segmentBase、记下索引区间，计划改成"先取索引再按区间取"', () => {
  const parsed = dash.parseMpd(SEGMENT_BASE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentBase, true);
  assert.strictEqual(first.segmentCount, 0);
  assert.deepStrictEqual(first.segments, []);
  // 单文件索引必须留下"文件在哪"，否则只能拒绝、说不出取哪个地址
  assert.strictEqual(typeof first.baseUrl, 'string');
  assert.match(first.baseUrl, /^https:\/\//);
  // 索引区间与初始化段区间都要留下来：一个决定去哪取索引，一个决定补不补 moov
  assert.deepStrictEqual(first.indexRange, { start: 0, end: 999 });
  assert.deepStrictEqual(first.init.range, { start: 0, end: 499 });
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.needsIndex, true);
  assert.strictEqual(plan.wholeFile, undefined);
  assert.deepStrictEqual(plan.indexRange, { start: 0, end: 999 });
  assert.match(plan.notice, /先取文件里的索引/);
  // 摘要要能看出"按区间取"而不是"整文件"
  assert.match(dash.describePlan(parsed, first), /单文件索引（按区间取）/);
  return `${plan.indexUrl} ${plan.indexRange.start}-${plan.indexRange.end}`;
});

test('5b SegmentBase 没有 indexRange：退回整文件一次取完并说清 64 MB 上限', () => {
  const bare = wrapMpd(repBlock('id="bare" bandwidth="900000"', '<BaseURL>single/bare.mp4</BaseURL><SegmentBase/>'), {});
  const parsed = dash.parseMpd(bare, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentBase, true);
  assert.strictEqual(first.indexRange, null);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.wholeFile, true);
  assert.strictEqual(plan.segments.length, 1);
  assert.match(plan.notice, /没有给出索引区间/);
  assert.match(plan.notice, /64 MB/);
  return plan.notice;
});

test('6 type="dynamic"：live:true，下载计划拒绝并点名直播', () => {
  const parsed = dash.parseMpd(LIVE_MPD, BASE);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.type, 'dynamic');
  assert.strictEqual(parsed.live, true);
  assert.strictEqual(parsed.duration, 0);
  const first = parsed.representations[0];
  assert.strictEqual(first.live, true);
  assert.strictEqual(first.segmentCount, 3);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /直播/);
  assert.match(plan.reason, /dynamic/);
  return plan.reason;
});

test('7 ContentProtection：widevine / mp4protection 都判 DRM 并拒绝（不破解）', () => {
  const widevine = dash.parseMpd(DRM_MPD, BASE);
  assert.strictEqual(widevine.drm, true);
  assert.match(widevine.drmReason, /DRM/);
  assert.match(widevine.drmReason, /widevine/);
  assert.strictEqual(widevine.representations[0].drm, true);
  const plan = dash.planDashDownload(widevine.representations[0]);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /DRM/);
  assert.ok(dash.describePlan(widevine, widevine.representations[0]).endsWith('（有 DRM 保护）'));
  const mp4 = dash.parseMpd(DRM_MP4_MPD, BASE);
  assert.strictEqual(mp4.drm, true);
  assert.match(mp4.drmReason, /mp4protection/);
  return widevine.drmReason;
});

test('8 没有任何分片信息：解析出原因，下载计划拒绝且理由是中文', () => {
  const parsed = dash.parseMpd(NO_SEG_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 0);
  assert.strictEqual(typeof first.reason, 'string');
  assert.match(first.reason, /分片/);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /[\u4e00-\u9fa5]/);
  assert.match(plan.reason, /分片/);
  return plan.reason;
});

test('9 parseIsoDuration：三种写法（含小数）与非法输入', () => {
  assert.strictEqual(dash.parseIsoDuration('PT1H2M3.5S'), 3723.5);
  assert.strictEqual(dash.parseIsoDuration('PT30S'), 30);
  assert.strictEqual(dash.parseIsoDuration('P1DT2H'), 93600);
  assert.strictEqual(dash.parseIsoDuration('PT0.5S'), 0.5);
  assert.strictEqual(dash.parseIsoDuration('nonsense'), 0);
  assert.strictEqual(dash.parseIsoDuration(''), 0);
  return '3723.5 / 30 / 93600 / 0.5';
});

test('10 pickRepresentation：默认最高、可指定最低、空清单给 null', () => {
  const parsed = dash.parseMpd(MULTI_MPD, BASE);
  assert.strictEqual(dash.pickRepresentation(parsed).bandwidth, 5200000);
  assert.strictEqual(dash.pickRepresentation(parsed, { prefer: 'lowest' }).bandwidth, 800000);
  assert.strictEqual(dash.pickRepresentation({ ok: true, representations: [] }), null);
  return '5200000 / 800000 / null';
});

test('11 所有档位都列出，describePlan 含分辨率、码率、段数与时长', () => {
  const parsed = dash.parseMpd(MULTI_MPD, BASE);
  assert.strictEqual(parsed.representations.length, 3);
  assert.deepStrictEqual(parsed.representations.map((item) => item.bandwidth), [800000, 2400000, 5200000]);
  const high = dash.pickRepresentation(parsed);
  const text = dash.describePlan(parsed, high);
  assert.strictEqual(text, 'DASH · 1920×1080 · 5.2 Mbps · 6 段 · 约 24 秒（未加密）');
  return text;
});

test('12 超过 MAX_SEGMENTS：只造一条 r=6000，展开到 5001 段后拒绝', () => {
  const parsed = dash.parseMpd(BIG_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, dash.MAX_SEGMENTS + 1);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /太多/);
  assert.match(plan.reason, /上限/);
  // r=-1 没有终点时按契约停在 MAX_SEGMENTS，不算超限
  const fallback = dash.parseMpd(FALLBACK_MPD, BASE);
  assert.strictEqual(fallback.representations[0].segmentCount, dash.MAX_SEGMENTS);
  assert.strictEqual(dash.planDashDownload(fallback.representations[0]).ok, true);
  return `${first.segmentCount} 段被拒 / ${dash.MAX_SEGMENTS} 段兜底`;
});

test('13 AdaptationSet 层相对 BaseURL 拼接，绝对 BaseURL 能覆盖', () => {
  const parsed = dash.parseMpd(AS_BASE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/stream/asets/rep/init.mp4');
  assert.strictEqual(first.segments[0].url, 'https://cdn.example.com/vod/movie/stream/asets/rep/seg-1.m4s');
  const absolute = dash.parseMpd(ABS_BASE_MPD, BASE);
  assert.strictEqual(absolute.representations[0].segments[0].url, 'https://cdn2.example.com/abs/a-1.m4s');
  return '三层相对地址 + 绝对地址覆盖';
});

test('14 编码容错：&amp; 还原成 &，带命名空间前缀的 <mpd:MPD> 也能解析', () => {
  const parsed = dash.parseMpd(ENTITY_MPD, BASE);
  assert.strictEqual(parsed.ok, true);
  assert.ok(parsed.baseUrl.includes('media&x/'), parsed.baseUrl);
  assert.strictEqual(parsed.representations[0].segments[0].url, 'https://cdn.example.com/vod/movie/media&x/seg-amp-1.m4s');
  const namespaced = dash.parseMpd(NAMESPACE_MPD, BASE);
  assert.strictEqual(namespaced.ok, true);
  assert.strictEqual(namespaced.isDash, true);
  assert.strictEqual(namespaced.representations.length, 1);
  assert.strictEqual(namespaced.representations[0].segments[0].url, 'https://cdn.example.com/vod/movie/ns-1.m4s');
  return '&amp; → & / mpd: 前缀';
});

test('15 空文本与非 XML：ok:false 且 isDash:false；坏 MPD 给 isDash:true', () => {
  const empty = dash.parseMpd('', BASE);
  assert.strictEqual(empty.ok, false);
  assert.strictEqual(empty.isDash, false);
  assert.match(empty.reason, /[\u4e00-\u9fa5]/);
  const junk = dash.parseMpd('this is not xml at all', BASE);
  assert.strictEqual(junk.ok, false);
  assert.strictEqual(junk.isDash, false);
  const html = dash.parseMpd('<html><body>hi</body></html>', BASE);
  assert.strictEqual(html.ok, false);
  assert.strictEqual(html.isDash, false);
  const broken = dash.parseMpd('<MPD foo="bar"', BASE);
  assert.strictEqual(broken.ok, false);
  assert.strictEqual(broken.isDash, true);
  return '3 条非 MPD / 1 条坏 MPD';
});

test('16 常量 MAX_SEGMENTS === 5000', () => {
  assert.strictEqual(dash.MAX_SEGMENTS, 5000);
  assert.strictEqual(Number.isInteger(dash.MAX_SEGMENTS), true);
});

test('17 静态守卫：不 require electron、不 fetch、源码里没有 http://', () => {
  assert.doesNotMatch(SOURCE, /require\s*\(\s*['"]electron['"]\s*\)/, '不许 require electron');
  assert.doesNotMatch(SOURCE, /\bfetch\s*\(/, '不许自己发请求');
  assert.strictEqual(SOURCE.includes('http://'), false, '源码里不许出现 http://');
});

test('18 module.exports 暴露全部约定函数', () => {
  const names = [
    'MAX_SEGMENTS',
    'parseMpd',
    'resolveTemplate',
    'parseIsoDuration',
    'planDashDownload',
    'describePlan',
    'pickRepresentation',
  ];
  for (const name of names) {
    assert.notStrictEqual(typeof dash[name], 'undefined', `缺少导出：${name}`);
  }
  assert.strictEqual(typeof dash.parseMpd, 'function');
  assert.strictEqual(typeof dash.planDashDownload, 'function');
  return names.length + ' 个导出';
});

test('19 startNumber 自定义：$Number$ 从 5 起，序号仍从 0 起', () => {
  const parsed = dash.parseMpd(START_NUMBER_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 5);
  assert.strictEqual(first.segments[0].url, 'https://cdn.example.com/vod/movie/seg-5.m4s');
  assert.strictEqual(first.segments[4].url, 'https://cdn.example.com/vod/movie/seg-9.m4s');
  assert.deepStrictEqual(first.segments.map((segment) => segment.index), [0, 1, 2, 3, 4]);
  assert.strictEqual(first.totalDuration, 20);
  return 'seg-5 … seg-9';
});

test('20 多 Period：只解析第一个并给出 multiPeriod:true，不报错', () => {
  const parsed = dash.parseMpd(MULTI_PERIOD_MPD, BASE);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.multiPeriod, true);
  assert.strictEqual(parsed.representations.length, 1);
  assert.strictEqual(parsed.representations[0].id, 'first');
  assert.strictEqual(parsed.representations[0].segmentCount, 2);
  assert.strictEqual(parsed.representations[0].totalDuration, 8);
  assert.strictEqual(parsed.duration, 16);
  return '只取第一个 Period';
});

test('21 describePlan：直播开头是"直播 · "，DRM 结尾换说法', () => {
  const live = dash.parseMpd(LIVE_MPD, BASE);
  const liveText = dash.describePlan(live, live.representations[0]);
  assert.ok(liveText.startsWith('直播 · '), liveText);
  assert.ok(liveText.includes('DASH'), liveText);
  const drm = dash.parseMpd(DRM_MPD, BASE);
  const drmText = dash.describePlan(drm, drm.representations[0]);
  assert.ok(drmText.endsWith('（有 DRM 保护）'), drmText);
  return liveText;
});

test('22 缺 media / 缺总时长：拒绝理由点名缺什么', () => {
  const noMedia = dash.parseMpd(NO_MEDIA_MPD, BASE);
  const noMediaRep = noMedia.representations[0];
  assert.strictEqual(noMediaRep.segmentCount, 0);
  assert.match(noMediaRep.reason, /media/);
  assert.match(dash.planDashDownload(noMediaRep).reason, /media/);
  const noDuration = dash.parseMpd(NO_DURATION_MPD, BASE);
  assert.match(noDuration.representations[0].reason, /总时长/);
  assert.strictEqual(dash.planDashDownload(noDuration.representations[0]).ok, false);
  return '缺少 media / 缺少总时长';
});

test('23 纯逻辑守卫：零 require，不碰磁盘', () => {
  const modules = [...SOURCE.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]);
  assert.deepStrictEqual(modules, [], '不应有任何 require（零依赖）');
  assert.doesNotMatch(SOURCE, /\bwriteFile|\breadFile|\bcreateWriteStream/, '不许碰磁盘');
});

test('24 计划成功时的返回形状：{ok, segments, totalDuration}', () => {
  const parsed = dash.parseMpd(SIMPLE_MPD, BASE);
  const plan = dash.planDashDownload(parsed.representations[0]);
  assert.strictEqual(plan.ok, true);
  assert.deepStrictEqual(Object.keys(plan).sort(), ['ok', 'segments', 'totalDuration']);
  assert.strictEqual(plan.segments.length, 6);
  assert.strictEqual(plan.totalDuration, 24);
  return '6 段 / 24 秒';
});

test('25 resolveTemplate 直接调用：四个占位符、printf、未知占位符原样', () => {
  const text = dash.resolveTemplate('$RepresentationID$/$Number%05d$/$Bandwidth$/$Time$', {
    RepresentationID: 'v1',
    Number: 7,
    Bandwidth: 5200000,
    Time: 12000,
  });
  assert.strictEqual(text, 'v1/00007/5200000/12000');
  assert.strictEqual(dash.resolveTemplate('$Unknown$', {}), '$Unknown$');
  assert.strictEqual(dash.resolveTemplate('', {}), '');
  return text;
});

test('26 AdaptationSet 级 SegmentTemplate：逐档展开，音频按自己的 timescale', () => {
  const parsed = dash.parseMpd(AS_TEMPLATE_MPD, BASE);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.representations.length, 3);
  const video = parsed.representations.filter((item) => item.mimeType === 'video/mp4');
  const audio = parsed.representations.filter((item) => item.mimeType === 'audio/mp4');
  assert.strictEqual(video.length, 2);
  assert.strictEqual(audio.length, 1);
  assert.deepStrictEqual(video.map((item) => item.segmentCount), [36, 36]);
  assert.strictEqual(video[0].segments[35].url, 'https://cdn.example.com/vod/movie/video/1/Seg-36.m4s');
  assert.strictEqual(video[1].init.url, 'https://cdn.example.com/vod/movie/video/2/init.m4s');
  assert.strictEqual(audio[0].segmentCount, 9);
  assert.strictEqual(audio[0].segments[8].url, 'https://cdn.example.com/vod/movie/audio/a1/Seg-9.m4s');
  assert.strictEqual(audio[0].segments[0].duration, 4);
  assert.strictEqual(audio[0].mimeType, 'audio/mp4');
  assert.strictEqual(dash.planDashDownload(video[0]).ok, true);
  return '视频 36+36 段 / 音频 9 段';
});

/* -------- 四个缺口：SegmentList 产分片 / $$ 转义 / presentationTimeOffset -------- */

test('36 SegmentList 的 media 可缺省（指回 BaseURL）+ mediaRange 转 {start,end} + Initialization range', () => {
  const parsed = dash.parseMpd(LIST_RANGE_MPD, BASE);
  const first = parsed.representations[0];
  const file = 'https://cdn.example.com/vod/movie/ranged/all.mp4';
  // Initialization 没写 sourceURL：初始化段就在 BaseURL 那个文件里，靠 range 定位
  assert.strictEqual(first.init.url, file);
  assert.deepStrictEqual(first.init.range, { start: 0, end: 999 });
  assert.strictEqual(first.segmentCount, 3);
  // 第 1、3 段没写 media → 指回同一个文件；第 2 段有自己的 media
  assert.deepStrictEqual(first.segments.map((segment) => segment.url), [
    file,
    'https://cdn.example.com/vod/movie/ranged/part2.m4s',
    file,
  ]);
  // mediaRange 是 {start,end}（和 SegmentBase 的 indexRange / init.range 同一套写法），不再是原始字符串
  assert.deepStrictEqual(first.segments.map((segment) => segment.byteRange), [
    { start: 1000, end: 1999 },
    { start: 0, end: 499 },
    { start: 2000, end: 4999 },
  ]);
  // 段长按 SegmentList@duration：2 秒 × 3 段
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [2, 2, 2]);
  assert.strictEqual(first.totalDuration, 6);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, true);
  assert.deepStrictEqual(plan.segments[2].byteRange, { start: 2000, end: 4999 });
  return `3 段 ${first.segments.map((item) => `${item.byteRange.start}-${item.byteRange.end}`).join(' / ')} → ${first.segments[0].url}`;
});

test('36b 只给起点的 mediaRange（"1000-"）必须明确拒绝：不能退化成"下整份文件"', () => {
  const parsed = dash.parseMpd(LIST_OPEN_RANGE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 0);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, false);
  // 提示要说清"只给了起点""不知道文件多长"，而不是笼统的"没有分片"
  assert.match(plan.reason, /只给了起点/);
  assert.match(plan.reason, /不知道文件多长/);
  assert.match(plan.reason, /内容全错/);
  return plan.reason;
});

test('36c 多个分片既不写 media 也不写区间：拒绝（否则每段都是整份文件，拼出来全错）', () => {
  const parsed = dash.parseMpd(LIST_NO_RANGE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.segmentCount, 0);
  const plan = dash.planDashDownload(first);
  assert.strictEqual(plan.ok, false);
  assert.match(plan.reason, /都指向同一个整文件/);
  assert.match(plan.reason, /没写字节区间/);
  return plan.reason;
});

test('37 SegmentList 同时有 duration 与 SegmentTimeline：段长按 Timeline（Timeline 优先）', () => {
  const parsed = dash.parseMpd(LIST_TIMELINE_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/i.mp4');
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [2, 2, 1]);
  // 若错按 @duration=9000 算，总时长会是 9×3 = 27 秒
  assert.strictEqual(first.totalDuration, 5);
  return '段长 2/2/1 秒，总 5 秒（@duration=9 秒/段 没被误用，否则会是 27 秒）';
});

test('38 $$ 转义成字面 $：先转义再替换，顺序反了会把 $$Number$ 解成「$ + 段号」', () => {
  // 直接喂 resolveTemplate：这几条能一眼看出顺序错没错
  assert.strictEqual(dash.resolveTemplate('a$$Number$b', { Number: 3 }), 'a$Number$b');
  assert.strictEqual(dash.resolveTemplate('$$$Number$', { Number: 3 }), '$3');
  assert.strictEqual(dash.resolveTemplate('seg-$$-$Number$.m4s', { Number: 7 }), 'seg-$-7.m4s');
  assert.strictEqual(dash.resolveTemplate('$$', {}), '$');
  // 再走真实清单：地址里必须出现字面 $，且 $Number$ 仍然展开
  const parsed = dash.parseMpd(DOLLAR_MPD, BASE);
  const first = parsed.representations[0];
  assert.strictEqual(first.init.url, 'https://cdn.example.com/vod/movie/d/init-$.mp4');
  assert.deepStrictEqual(first.segments.map((segment) => segment.url), [
    'https://cdn.example.com/vod/movie/d/seg-$-1.m4s',
    'https://cdn.example.com/vod/movie/d/seg-$-2.m4s',
  ]);
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [4, 4]);
  return `a$$Number$b → ${dash.resolveTemplate('a$$Number$b', { Number: 3 })}；段地址 ${first.segments[0].url}`;
});

test('39 $Time$ 减去 presentationTimeOffset：含 pto 与不含 pto 算出的地址必须不同且都对', () => {
  const plain = dash.parseMpd(PTO_NONE_MPD, BASE).representations[0];
  const shifted = dash.parseMpd(PTO_MPD, BASE).representations[0];
  const timesOf = (rep) => rep.segments.map((segment) => Number(/\/(\d+)\.m4s$/.exec(segment.url)[1]));
  // 不含 pto：$Time$ 就是 S@t 原值
  assert.deepStrictEqual(timesOf(plain), [12000, 16000, 20000]);
  // 含 pto=12000：$Time$ = S@t - pto
  assert.deepStrictEqual(timesOf(shifted), [0, 4000, 8000]);
  assert.notDeepStrictEqual(timesOf(plain), timesOf(shifted));
  assert.strictEqual(shifted.presentationTimeOffset, 12000);
  // 地址本身真的变了（不是只多了一个字段）
  assert.strictEqual(plain.segments[0].url, 'https://cdn.example.com/vod/movie/t/12000.m4s');
  assert.strictEqual(shifted.segments[0].url, 'https://cdn.example.com/vod/movie/t/0.m4s');
  // 段长 / 总时长不受 pto 影响（pto 只挪时间轴原点）
  assert.deepStrictEqual(shifted.segments.map((segment) => segment.duration), [4, 4, 2]);
  assert.strictEqual(shifted.totalDuration, 10);
  return `$Time$ ${timesOf(plain).join('/')}（无 pto）→ ${timesOf(shifted).join('/')}（pto=12000）`;
});

test('40 Period@ 与 SegmentTemplate@ 的 presentationTimeOffset 叠加（不是后者覆盖前者）', () => {
  const parsed = dash.parseMpd(PTO_BOTH_MPD, BASE);
  const both = parsed.representations[0];
  assert.strictEqual(both.presentationTimeOffset, 12000);
  // 8000（Template）+ 4000（Period）= 12000 → 首条 S@t=12000 归零；只认其中一个都算不出 0
  assert.deepStrictEqual(both.segments.map((segment) => segment.url), [
    'https://cdn.example.com/vod/movie/t/0.m4s',
    'https://cdn.example.com/vod/movie/t/4000.m4s',
    'https://cdn.example.com/vod/movie/t/8000.m4s',
  ]);
  assert.strictEqual(parsed.periods[0].presentationTimeOffset, 4000);
  return 'Period 4000 + Template 8000 = 12000 → $Time$ 0/4000/8000';
});

test('41 时长型（无 SegmentTimeline）的 $Time$ 不受 pto 影响：段起点从 Period 起点按序号数', () => {
  const parsed = dash.parseMpd(PTO_DURATION_MPD, BASE);
  const first = parsed.representations[0];
  // 若把 pto 也在这条路上减一次，第一段会变成 -12000，地址直接废掉
  assert.deepStrictEqual(first.segments.map((segment) => segment.url), [
    'https://cdn.example.com/vod/movie/d/0.m4s',
    'https://cdn.example.com/vod/movie/d/4000.m4s',
  ]);
  assert.deepStrictEqual(first.segments.map((segment) => segment.duration), [4, 4]);
  assert.strictEqual(first.presentationTimeOffset, 12000);
  return 'pto=12000 但 $Time$ 仍是 0/4000（时长型没有媒体时间轴原点，再减会出负数）';
});

/* ---------------- 接线守卫：解析对不代表主进程接上了（P0 第五步补 DASH） ---------------- */

const MAIN = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
const UI = fs.readFileSync(path.join(ROOT, 'src/renderer/toolbox-ui.js'), 'utf8');
const ALL = fs.readFileSync(path.join(ROOT, 'scripts/verify-all.js'), 'utf8');

test('27 主进程引了 dash 模块，并在跑 HLS 解析之前判 isDash', () => {
  assert.match(MAIN, /const dash = require\('\.\/core\/dash'\)/);
  const plan = MAIN.slice(MAIN.indexOf('async function planMediaDownload'), MAIN.indexOf('function planDashDownloadThroughTab'));
  const dashAt = plan.indexOf('dash.parseMpd(');
  const hlsAt = plan.indexOf('hls.parseMaster(');
  assert.ok(dashAt > -1, '没有调用 dash.parseMpd');
  assert.ok(hlsAt > dashAt, 'DASH 判定必须在 HLS 主清单判定之前，否则 .mpd 会被当坏 m3u8');
  assert.match(plan, /dashParsed\.isDash/);
  return 'isDash 先判';
});

test('28 DASH 分支沿用同一份载荷形状（kind / segmentsData / 段数）', () => {
  const body = MAIN.slice(MAIN.indexOf('function buildDashPieces'), MAIN.indexOf('async function startMediaDownload'));
  assert.match(body, /kind: 'dash'/);
  assert.match(body, /url: seg\.url/);
  assert.match(body, /sequence: Number\.isFinite\(seg\.index\)/);
  assert.match(body, /encrypted: false/, 'DASH 的加密只走 ContentProtection，不该再标 encrypted');
  assert.match(body, /drm: parsed\.drm === true/);
  assert.match(body, /multiPeriod: parsed\.multiPeriod === true/);
  // DRM / 直播在 parse 层，必须合进单档再判，否则 planDashDownload 会漏过
  assert.match(body, /drm: parsed\.drm === true,\s*\n\s*live: parsed\.live === true/);
  return 'kind=dash + segmentsData 同形';
});

test('28b 初始化段排在第一位（缺 moov 拼出来的 fMP4 播放器打不开）', () => {
  const body = MAIN.slice(MAIN.indexOf('function buildDashPieces'), MAIN.indexOf('function planDashDownloadThroughTab'));
  const initAt = body.indexOf("role: 'init'");
  const mediaAt = body.indexOf("role: 'media'");
  assert.ok(initAt > -1 && mediaAt > initAt, '初始化段必须先于媒体段推进数组');
  assert.match(MAIN, /initIncluded[,:]/);
  // 单文件索引（有 indexRange）那条路：初始化段要按它自己的区间取，不能整文件拉一遍
  assert.match(MAIN, /plan\.init\.range/);
  assert.match(MAIN, /sidx\.parseSidx\(/);
  return 'init 在前';
});

test('29 落盘扩展名：DASH 用 .mp4，HLS 仍用 .ts', () => {
  const start = MAIN.slice(MAIN.indexOf('async function startMediaDownload'), MAIN.indexOf('function readMediaHistory'));
  assert.match(start, /plan\.kind === 'dash'/);
  assert.match(start, /const fallbackExt = isDashPlan \? '\.mp4' : '\.ts'/);
  assert.match(start, /name: 'MP4 视频', extensions: \['mp4'\]/);
  return '.mp4 / .ts 分开';
});

test('30 界面会说明「多段清单已按顺序拼接」，且这条已进语言表', () => {
  assert.match(UI, /res\.multiPeriod/);
  assert.match(UI, /TB\('这是多段清单，已按顺序拼成一个文件'\)/);
  return '有提示且走 TB()';
});

test('32 多段清单（两个 Period）：各段分片按顺序接起来，只拼一次初始化段', () => {
  const twoPeriod = `<?xml version="1.0"?>
<MPD type="static" mediaPresentationDuration="PT20S">
  <Period id="p1" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401f">
      <Representation id="v1" bandwidth="1000000">
        <SegmentTemplate timescale="1" duration="5" startNumber="1"
          initialization="p1/init.mp4" media="p1/seg-$Number$.m4s" />
      </Representation>
    </AdaptationSet>
  </Period>
  <Period id="p2" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401f">
      <Representation id="v9" bandwidth="900000">
        <SegmentTemplate timescale="1" duration="5" startNumber="1"
          initialization="p2/init.mp4" media="p2/seg-$Number$.m4s" />
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
  const parsed = dash.parseMpd(twoPeriod, 'https://cdn.example.com/v/x.mpd');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.multiPeriod, true, '两个 Period 必须标记成多段');
  assert.equal(parsed.periods.length, 2, '每段都要留下列表，不能只留第一段');
  const plan = dash.planDashPeriods(parsed, { prefer: 'highest' });
  assert.equal(plan.ok, true);
  assert.equal(plan.totalSegments, 5, '第 1 段 2 片 + 第 2 段 2 片 + 初始化段 1 片');
  assert.equal(plan.initIncluded, true);
  const urls = plan.segments.map((item) => item.url);
  assert.equal(urls[0], 'https://cdn.example.com/v/p1/init.mp4', '初始化段必须排在最前');
  assert.equal(urls[urls.length - 1], 'https://cdn.example.com/v/p2/seg-2.m4s', '最后一段取最后一片');
  assert.equal(
    urls.filter((item) => item.includes('init.mp4')).length,
    1,
    '后续段的初始化段不能重复拼（多一份 moov 播放器会停住）',
  );
  assert.match(plan.notice || '', /多段清单/);
  return `${urls.length} 片，init 一次`;
});

test('33 多段清单里某段编码不一样：明确拒绝，不拼出放不出来的文件', () => {
  const mixed = `<?xml version="1.0"?>
<MPD type="static" mediaPresentationDuration="PT20S">
  <Period id="p1" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401f">
      <Representation id="v1" bandwidth="1000000">
        <SegmentTemplate timescale="1" duration="5" startNumber="1"
          initialization="p1/init.mp4" media="p1/seg-$Number$.m4s" />
      </Representation>
    </AdaptationSet>
  </Period>
  <Period id="p2" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="hvc1.1.6.L93.B0">
      <Representation id="v9" bandwidth="900000">
        <SegmentTemplate timescale="1" duration="5" startNumber="1"
          initialization="p2/init.mp4" media="p2/seg-$Number$.m4s" />
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
  const parsed = dash.parseMpd(mixed, 'https://cdn.example.com/v/x.mpd');
  const plan = dash.planDashPeriods(parsed, { prefer: 'highest' });
  assert.equal(plan.ok, false, '编码不同必须拒');
  assert.match(plan.reason, /同编码/, '理由要说清是编码对不上');
  return '明确拒绝';
});

test('34 多段清单里某段没有码率：解析阶段就拒，并指出是第几段', () => {
  const holey = `<?xml version="1.0"?>
<MPD type="static" mediaPresentationDuration="PT20S">
  <Period id="p1" duration="PT10S">
    <AdaptationSet mimeType="video/mp4" codecs="avc1.4d401f">
      <Representation id="v1" bandwidth="1000000">
        <SegmentTemplate timescale="1" duration="5" startNumber="1"
          initialization="p1/init.mp4" media="p1/seg-$Number$.m4s" />
      </Representation>
    </AdaptationSet>
  </Period>
  <Period id="p2" duration="PT10S"></Period>
</MPD>`;
  const parsed = dash.parseMpd(holey, 'https://cdn.example.com/v/x.mpd');
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /第 2 段/);
  return '指出第 2 段';
});

test('35 主进程多段清单走 planDashPeriods，单段仍走原路（不能互相顶掉）', () => {
  const body = MAIN.slice(MAIN.indexOf('async function planDashDownloadThroughTab'), MAIN.indexOf('async function startMediaDownload'));
  assert.match(body, /parsed\.multiPeriod === true/, '必须判多段');
  assert.match(body, /dash\.planDashPeriods\(/, '多段走新函数');
  assert.match(body, /dash\.planDashDownload\(\{/, '单段仍走原函数');
  assert.match(body, /多段清单：\$\{segmentCount\} 段已按顺序拼接/, '摘要要说清是拼起来的');
  return '多段/单段分开';
});

test('31 verify-all 挂了本脚本（没挂等于没门禁）', () => {
  assert.match(ALL, /verify-dash\.js/);
  return '已挂';
});

console.log(`\n[媒体 DASH 解析] ${total - failed} 项通过，${failed} 项失败`);
if (failed) {
  console.log('\n失败清单：');
  for (const item of failures) console.log(`  - ${item.name}${item.detail ? `：${item.detail}` : ''}`);
  process.exitCode = 1;
}
