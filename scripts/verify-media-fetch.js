'use strict';

/**
 * 媒体取数层的回归：不启动 Electron，直接跑 src/core/media-fetch.js。
 *
 * 这一层守的是"请求该带什么、失败怎么说人话"——两类事一旦写错，
 * 单看代码看不出来，只有真站点 403 或者用户看到「取这一段失败」这种废话时才发现。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const mediaFetch = require('../src/core/media-fetch');

const results = [];
function check(label, fn) {
  try {
    fn();
    results.push({ ok: true, label });
  } catch (err) {
    results.push({ ok: false, label, error: err && err.message ? err.message : String(err) });
  }
}

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'media-fetch.js'), 'utf8');

/* ---------------- 请求参数 ---------------- */

check('请求带 Cookie（credentials include）且跟随重定向', () => {
  const init = mediaFetch.buildRequestInit({ referer: 'https://a.example/watch' });
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'include');
  assert.equal(init.redirect, 'follow');
  assert.equal(init.headers.accept, '*/*');
  assert.equal(init.headers.referer, 'https://a.example/watch');
});

check('没有 referer / origin 时不写空头', () => {
  const init = mediaFetch.buildRequestInit({});
  assert.equal('referer' in init.headers, false);
  assert.equal('origin' in init.headers, false);
});

check('取消信号会透传给 fetch', () => {
  const controller = new AbortController();
  const init = mediaFetch.buildRequestInit({ signal: controller.signal });
  assert.equal(init.signal, controller.signal);
});

check('自定义 accept 生效（清单与切片可以不同）', () => {
  const init = mediaFetch.buildRequestInit({ accept: 'application/vnd.apple.mpegurl' });
  assert.equal(init.headers.accept, 'application/vnd.apple.mpegurl');
});

/* ---------------- 地址判定 ---------------- */

check('本机 / 内网 / 云元数据地址一律不取', () => {
  for (const url of [
    'http://127.0.0.1:8080/a.ts',
    'http://localhost:3000/a.ts',
    'http://192.168.1.5/a.ts',
    'http://10.0.0.9/a.ts',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/a.ts',
  ]) {
    const verdict = mediaFetch.checkTarget(url);
    assert.equal(verdict.ok, false, `${url} 本该被拒`);
    assert.match(verdict.error, /不能取/);
  }
});

check('公网 https 切片放行', () => {
  assert.equal(mediaFetch.checkTarget('https://cdn.example.com/hls/seg-1.ts').ok, true);
  assert.equal(mediaFetch.checkTarget('https://cdn.example.com:8443/a/b.ts?token=1').ok, true);
});

check('验证旋钮只放行回环，不放内网与云元数据', () => {
  // 隔离 e2e 只能用本机 HTTP 源；旋钮必须窄到"只有 loopback"，否则就是 SSRF 后门
  assert.equal(mediaFetch.checkTarget('http://127.0.0.1:8080/a.ts', { allowLoopback: true }).ok, true);
  assert.equal(mediaFetch.checkTarget('http://localhost:3000/a.ts', { allowLoopback: true }).ok, true);
  for (const url of ['http://192.168.1.5/a.ts', 'http://10.0.0.9/a.ts', 'http://169.254.169.254/latest/meta-data/']) {
    assert.equal(mediaFetch.checkTarget(url, { allowLoopback: true }).ok, false, `${url} 不该被旋钮放行`);
  }
  // 不传选项时仍然一律拒绝（默认路径不能被旋钮改变）
  assert.equal(mediaFetch.checkTarget('http://127.0.0.1:8080/a.ts').ok, false);
});

check('非 http(s) 协议拒绝', () => {
  assert.equal(mediaFetch.checkTarget('file:///C:/a.ts').ok, false);
  assert.equal(mediaFetch.checkTarget('javascript:alert(1)').ok, false);
});

/* ---------------- 失败原因 ---------------- */

check('403 / 404 / 410 各有各的说法，不混成一句', () => {
  const forbidden = mediaFetch.describeFetchFailure({ status: 403 });
  const missing = mediaFetch.describeFetchFailure({ status: 404 });
  const gone = mediaFetch.describeFetchFailure({ status: 410 });
  assert.match(forbidden, /防盗链/);
  assert.match(missing, /过期/);
  assert.match(gone, /不再提供/);
  assert.notEqual(forbidden, missing);
  assert.notEqual(missing, gone);
});

check('超时与网络中断分开说', () => {
  assert.match(mediaFetch.describeFetchFailure({ timeout: true }), /超时/);
  assert.match(mediaFetch.describeFetchFailure({ message: 'net::ERR_CONNECTION_RESET' }), /网络中断/);
});

check('5xx 与 416 有专门文案，兜底也不空', () => {
  assert.match(mediaFetch.describeFetchFailure({ status: 503 }), /源站出错/);
  assert.match(mediaFetch.describeFetchFailure({ status: 416 }), /范围/);
  assert.match(mediaFetch.describeFetchFailure({}), /没有拿到原因/);
});

check('清单失败的文案和切片不一样', () => {
  const manifest = mediaFetch.describeManifestFailure({ timeout: true });
  assert.match(manifest, /清单/);
  assert.match(mediaFetch.describeManifestFailure({ status: 404 }), /清单地址已失效/);
});

/* ---------------- 进度与收尾 ---------------- */

check('进度行给出段数与百分比，没有总量时不编', () => {
  assert.match(mediaFetch.describeTaskLine({ done: 3, total: 6 }), /3 \/ 6/);
  assert.match(mediaFetch.describeTaskLine({ done: 0, total: 0 }), /还没有开始/);
});

check('收尾三种结论：成功给落点、取消直说、失败给原因', () => {
  assert.match(mediaFetch.describeTaskEnd({ ok: true, path: 'C:/a.ts' }), /已保存/);
  assert.match(mediaFetch.describeTaskEnd({ cancelled: true }), /已取消/);
  assert.match(mediaFetch.describeTaskEnd({ ok: false, error: '磁盘满了' }), /磁盘满了/);
});

check('常量合理：超时与上限都是正数，并发不超 8', () => {
  assert.ok(mediaFetch.SEGMENT_TIMEOUT_MS > 0 && mediaFetch.SEGMENT_TIMEOUT_MS <= 120000);
  assert.ok(mediaFetch.MANIFEST_TIMEOUT_MS > 0 && mediaFetch.MANIFEST_TIMEOUT_MS <= 120000);
  assert.ok(mediaFetch.SEGMENT_MAX_BYTES >= 1024 * 1024);
  assert.ok(mediaFetch.MAX_PARALLEL_SEGMENTS >= 1 && mediaFetch.MAX_PARALLEL_SEGMENTS <= 8);
});

/* ---------------- 静态守卫 ---------------- */

check('这一层不碰 Electron、不发请求、不写盘', () => {
  assert.doesNotMatch(SOURCE, /require\(['"]electron['"]\)/);
  assert.doesNotMatch(SOURCE, /\bfetch\(/);
  assert.doesNotMatch(SOURCE, /writeFileSync|createWriteStream|fs\.promises/);
});

check('只依赖 net-safety 一层', () => {
  const requires = [...SOURCE.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);
  assert.deepEqual(requires, ['./net-safety']);
});

/* ---------------- 主进程接线 ---------------- */

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
const TOOLBOX_HTML = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
const TOOLBOX_UI = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'toolbox-ui.js'), 'utf8');

/** 按"下一个 ipcMain.handle("切出单个 handler 的实现片段 */
function handlerBlock(channel) {
  const at = MAIN.indexOf(`ipcMain.handle('${channel}'`);
  assert.ok(at >= 0, `没有注册 ${channel}`);
  const next = MAIN.indexOf('ipcMain.handle(', at + 10);
  return MAIN.slice(at, next > at ? next : MAIN.length);
}

check('五条 IPC 都注册了，且都指向真函数（不是空壳）', () => {
  for (const [channel, fn] of [
    ['nyx:media:plan', 'planMediaDownload'],
    ['nyx:media:start', 'startMediaDownload'],
    ['nyx:media:cancel', 'cancelMediaTask'],
    ['nyx:media:reveal', 'revealMediaTask'],
    ['nyx:media:list', 'listMediaTasks'],
  ]) {
    assert.match(handlerBlock(channel), new RegExp(fn));
    assert.match(MAIN, new RegExp(`function ${fn}\\(`));
  }
});

check('隐私模式一律拒绝，且原因说清"不落盘"', () => {
  const block = MAIN.slice(MAIN.indexOf('async function planMediaDownload'), MAIN.indexOf('async function startMediaDownload'));
  assert.match(block, /sessions\.getMode\(\) === 'private'/);
  assert.match(block, /不落盘/);
  // start 先走 plan，所以隐私拒绝只需要一处，但 start 自己不能绕过 plan 直接取数
  const start = MAIN.slice(MAIN.indexOf('async function startMediaDownload'), MAIN.indexOf('async function mediaTasksRun'));
  assert.match(start, /const plan = await planMediaDownload\(payload\)/);
});

check('取数带 Referer 与页面 Cookie，走标签自己的 session', () => {
  const block = MAIN.slice(MAIN.indexOf('async function fetchTextThroughTab'), MAIN.indexOf('async function planMediaDownload'));
  assert.match(block, /ctx\.session\.fetch\(/);
  assert.match(block, /mediaFetch\.buildRequestInit\(/);
  assert.match(block, /referer: opts\.referer \|\| ctx\.pageUrl/);
  assert.match(block, /AbortController/);
  assert.match(block, /mediaFetch\.MANIFEST_MAX_BYTES/);
});

check('落点由用户选，清理由下载器负责，任务有痕迹', () => {
  const start = MAIN.slice(MAIN.indexOf('async function startMediaDownload'), MAIN.indexOf('async function mediaTasksRun'));
  assert.match(start, /dialog\.showSaveDialogSync\(/);
  assert.match(start, /mediaDownload\.buildTarget\(/);
  assert.match(start, /\.ts/);
  const run = MAIN.slice(MAIN.indexOf('async function mediaTasksRun'), MAIN.indexOf('function cancelMediaTask'));
  assert.match(run, /mediaDownload\.downloadToFile\(/);
  assert.match(run, /MEDIA_DOWNLOAD_DONE/);
  assert.match(run, /MEDIA_DOWNLOAD_FAILED/);
  assert.match(run, /pushMediaTaskEvent\('end'/);
});

check('preload 把六个接口与进度订阅暴露出去', () => {
  for (const name of ['mediaPlan', 'mediaStart', 'mediaCancel', 'mediaReveal', 'mediaList', 'onMediaProgress']) {
    assert.match(PRELOAD, new RegExp(`${name}:`), `preload 缺 ${name}`);
  }
  assert.match(PRELOAD, /removeListener\('nyx:media:progress'/);
});

check('工具箱「媒体」页签接上了：列表、解析、开始、取消、定位', () => {
  assert.match(TOOLBOX_HTML, /data-pane="media"/);
  assert.match(TOOLBOX_HTML, /<section class="tb-pane[^"]*" id="pane-media"/);
  for (const id of ['tb-media-list', 'tb-media-refresh', 'tb-media-plan', 'tb-media-start', 'tb-media-cancel']) {
    assert.match(TOOLBOX_HTML, new RegExp(`id="${id}"`), `工具箱缺少 #${id}`);
  }
  for (const fn of ['refreshMediaDownload', 'planMediaRow', 'startMediaFromPlan', 'cancelMediaFromPlan', 'revealMediaFile', 'watchMediaProgress']) {
    assert.match(TOOLBOX_UI, new RegExp(`function ${fn}\\(`), `toolbox-ui 缺少 ${fn}`);
  }
  // 页签映射必须包含 media，否则按钮点了不切页
  assert.match(TOOLBOX_UI, /media: els\.paneMedia/);
  assert.match(TOOLBOX_UI, /if \(name === 'media'\) refreshMediaDownload\(\)/);
});

check('隐私模式在界面上先说明，不让用户点到最后一刻才失败', () => {
  // 主进程这一层是硬拒绝（在取数之前）；界面上要把「不落盘」说清楚
  const plan = MAIN.slice(MAIN.indexOf('async function planMediaDownload'), MAIN.indexOf('async function startMediaDownload'));
  const privateAt = plan.indexOf("=== 'private'");
  const fetchAt = plan.indexOf('fetchTextThroughTab(');
  assert.ok(privateAt > -1, 'planMediaDownload 没有隐私判断');
  assert.ok(fetchAt > privateAt, '隐私判断必须在取数之前');
  assert.match(plan, /隐私模式下不下载媒体/);
});

// 下面三条是「接线契约」守卫：纯逻辑断言用的是内存桩，桩对不代表真机跑得通。
// 2026-11-27 的真机 e2e 就是这样连抓三个：回调版 fs、uri/url 两套字段名、fetchSegment 返回值形状。
check('主清单必须先于媒体清单判（否则多码率清单会被当成直播）', () => {
  const plan = MAIN.slice(MAIN.indexOf('async function planMediaDownload'), MAIN.indexOf('async function startMediaDownload'));
  const masterAt = plan.indexOf('hls.parseMaster(');
  const mediaAt = plan.indexOf('hls.parseMedia(');
  assert.ok(masterAt > -1, 'planMediaDownload 没有调用 parseMaster');
  assert.ok(mediaAt > -1, 'planMediaDownload 没有调用 parseMedia');
  assert.ok(masterAt < mediaAt, '顺序反了：parseMedia 会把主清单里的码率地址当成分片');
});

check('下载器喂的是 Promise 版 fs，且分片字段对齐成 url', () => {
  assert.match(MAIN, /require\('node:fs\/promises'\)/, 'main.js 没有 require node:fs/promises');
  const run = MAIN.slice(MAIN.indexOf('async function mediaTasksRun'), MAIN.indexOf('function cancelMediaTask'));
  assert.match(run, /fsApi: fsp/, 'mediaTasksRun 必须传 Promise 版 fs（回调版会让第一步 mkdir 就报 cb argument）');
  assert.doesNotMatch(run, /fsApi: fs,/, '别再把回调版 fs 传进去了');
  const plan = MAIN.slice(MAIN.indexOf('async function planMediaDownload'), MAIN.indexOf('async function startMediaDownload'));
  assert.match(plan, /url: seg\.uri/, 'hls 里的字段叫 uri，交给下载层要改成 url');
});

check('fetchSegment 返回 { ok, bytes }，异常也转成中文原因', () => {
  const start = MAIN.slice(MAIN.indexOf('async function startMediaDownload'), MAIN.indexOf('async function mediaTasksRun'));
  const block = start.slice(start.indexOf('const fetchSegment'), start.indexOf('mediaTasksRun(task,'));
  // 1.21 P1 起 bytes 可能是解密后的（decrypted.bytes），但"必须是对象"这条不变：
  // 调度层读的是 res.ok / res.bytes，裸 Buffer 会让六段全被判成取不到。
  assert.match(block, /return \{ ok: true, bytes: (buffer|decrypted\.bytes)/, 'fetchSegment 必须返回 { ok, bytes } 而不是裸 Buffer');
  assert.doesNotMatch(block, /return buffer;/, '不许直接返回裸 Buffer');
  assert.doesNotMatch(block, /return buffer;/, '裸 Buffer 会被下载层读成 ok 为 undefined');
  assert.match(block, /describeFetchFailure\(/, '失败原因要转成中文说法');
  assert.match(block, /controller\.signal\.aborted/, '取消要单独判一次，别混进失败原因');
});

check('进度百分比是现算的（progress 对象里没有 percent 字段）', () => {
  const start = MAIN.slice(MAIN.indexOf('async function startMediaDownload'), MAIN.indexOf('async function mediaTasksRun'));
  assert.match(start, /percentOf\(progress\)/, '必须调 percentOf 现算');
  assert.doesNotMatch(start, /percent:\s*progress\.percent/, 'progress.percent 不存在，读到永远是 0');
});

/* ---------------- 1.21 P1：按区间取 + 密钥失败的说明 ---------------- */

check('按区间取：Range 头写成 bytes=起点-终点', () => {
  const init = mediaFetch.buildRequestInit({ range: { offset: 720, length: 480 } });
  assert.strictEqual(init.headers.range, 'bytes=720-1199');
  // 没有区间就不该出现这个头：带着空 Range 会让有些源站直接回 416
  const plain = mediaFetch.buildRequestInit({});
  assert.strictEqual(Object.prototype.hasOwnProperty.call(plain.headers, 'range'), false);
});

check('BYTERANGE 三种写法都认：720@0、{length,offset}、0-719', () => {
  assert.deepStrictEqual(mediaFetch.normalizeByteRange('720@0'), { length: 720, offset: 0 });
  assert.deepStrictEqual(mediaFetch.normalizeByteRange({ length: 720, offset: 100 }), { length: 720, offset: 100 });
  assert.deepStrictEqual(mediaFetch.normalizeByteRange('100-819'), { length: 720, offset: 100 });
  // 认不出来就回 null，别猜一个区间出来（猜错会把文件拼坏）
  assert.strictEqual(mediaFetch.normalizeByteRange('abc'), null);
  assert.strictEqual(mediaFetch.normalizeByteRange(''), null);
});

check('隐式起点接在上一段末尾，显式起点听清单的', () => {
  assert.deepStrictEqual(mediaFetch.resolveByteRange('800', 0), { length: 800, offset: 0 });
  assert.deepStrictEqual(mediaFetch.resolveByteRange('800', 800), { length: 800, offset: 800 });
  assert.deepStrictEqual(mediaFetch.resolveByteRange('400@2000', 0), { length: 400, offset: 2000 });
  assert.strictEqual(mediaFetch.resolveByteRange('', 800), null);
});

check('取密钥失败的说法：与取分片失败分开，且点出"密钥"两个字', () => {
  assert.match(mediaFetch.describeKeyFailure({ status: 403 }), /^取解密密钥失败：/);
  assert.match(mediaFetch.describeKeyFailure({ status: 403 }), /403/);
  assert.match(mediaFetch.describeKeyFailure({ timeout: true }), /超时/);
  // 兜底也不能是空串：界面上空着一行等于没提示
  assert.match(mediaFetch.describeKeyFailure({}), /^取解密密钥失败：/);
});

check('源站不理 Range 时要自己切：否则每段都写进整文件', () => {
  // fetchSegment 在 startMediaDownload 里是箭头函数，不是 `async function`
  const block = MAIN.slice(MAIN.indexOf('const fetchSegment = async'), MAIN.indexOf('async function mediaTasksRun'));
  // 200 + 整份 = "要过区间但对方没照办"：必须 subarray 切出那一段
  assert.match(block, /res\.status === 200/, '必须判"要过区间但回的是 200"');
  assert.match(block, /subarray\(range\.offset, range\.offset \+ range\.length\)/, '必须本地切出区间');
  // 解密/合并必须用切好的那一段，不能又拿回原始 buffer
  assert.doesNotMatch(block, /decryptSegment\(buffer/, '切完还要用切好的字节');
});

check('码率标签不能出现 [object Object]', () => {
  const block = MAIN.slice(MAIN.indexOf('variantList = ranked.map'), MAIN.indexOf('const wanted = Number.isInteger'));
  // parseResolution 给的是 {width,height}，直接模板拼进去就是 [object Object]
  assert.doesNotMatch(block, /\$\{variant\.resolution\}/, 'resolution 不是字符串，不能直接插值');
  assert.match(block, /variant\.resolution\.width/, '要显式读 width/height');
});

/* ---------------- 汇总 ---------------- */

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log(`  ✔ ${r.label}`);
  else console.log(`  ✘ ${r.label}\n      ${r.error}`);
}
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项。`);
process.exitCode = failed.length ? 1 : 0;
