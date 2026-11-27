'use strict';

/**
 * 媒体下载真机端到端验证（1.21.0 P0 收尾）。
 *
 * 前面四个脚本都只回答"逻辑对不对"：
 *   verify-media-hls       清单怎么解析
 *   verify-media-tasks     并发与重试怎么调度
 *   verify-media-download  分片怎么落盘与合并
 *   verify-media-fetch     取数带什么头、地址怎么安检
 * 这里回答"真的能下出一份能用的文件吗"——用本机 HTTP 源起六段未加密的 TS，
 * 让应用完整走一遍 plan → start → 进度 → 落盘的链路，然后把合并结果与源分片
 * **逐字节**比对。没做过这一步的话，"下载完成"只是主进程自己说的。
 *
 * 两个验证旋钮（与 NYX_TAB_SLEEP_MS / NYX_FULLSHOT_PATH 同一性质，正常启动不会有）：
 *   NYX_MEDIA_ALLOW_LOOPBACK=1  只放行 127.0.0.1 的回环，内网与云元数据照旧拒绝
 *   NYX_MEDIA_SAVE_DIR=<目录>   跳过模态保存框（自动化点不到它）
 *
 * 隐私拒绝不在这里测：切进隐私模式要真代理内核 + 录屏确认，隔离环境里起不来；
 * 那条由 verify-media-fetch 的静态守卫（拒绝发生在取数之前）与纯逻辑断言覆盖。
 *
 * 用法：node scripts/verify-media-e2e.js
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
// `--exe=<路径>`：把同一套用例跑在**已发布产物**上（出厂包到底能不能下载，
// 只有用它跑一遍才算证明；开发树里跑通只说明源码没坏）。
const EXE_OVERRIDE = (() => {
  const hit = process.argv.find((arg) => arg.startsWith('--exe='));
  return hit ? path.resolve(hit.slice('--exe='.length)) : '';
})();
// 已发布的老版本（1.20.1）没有 AES 解密 / BYTERANGE / 码率选择这三样本轮才加的能力。
// 用它跑这套用例时只跑到 P0 那一半（12 项），后面的用例跳过并打印原因——
// 既不用放宽断言，也不会把"老版本本来就没有"记成"新版本坏了"。
const P0_ONLY = process.env.NYX_MEDIA_E2E_P0_ONLY === '1';
const ELECTRON = EXE_OVERRIDE || path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const workDir = path.join(os.tmpdir(), `nyx-media-e2e-${Date.now()}`);
const userData = path.join(workDir, 'userdata');
const saveDir = path.join(workDir, 'out');

const SEGMENTS = 6;
const SLOW_SEGMENTS = 24;
const SLOW_DELAY_MS = 300;

let PORT = 0;
let WEB_PORT = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 分片内容：每一段的字节数都不一样，且首字节带序号。
 * 这样"按序号合并"与"按完成顺序合并"出来的文件一定不同，
 * 用 sha256 一比就能抓出顺序错乱（顺序错了字节长度都可能对得上，所以必须比内容）。
 */
function segmentPayload(index) {
  const size = 900 + index * 137;
  const body = Buffer.alloc(size);
  body.write(`SEG${String(index).padStart(2, '0')}|`, 0, 'ascii');
  for (let i = 12; i < size; i += 1) body[i] = (index * 53 + i) % 256;
  return body;
}

function slowPayload(index) {
  const body = Buffer.alloc(2048);
  body.write(`SLOW${String(index).padStart(3, '0')}`, 0, 'ascii');
  for (let i = 8; i < body.length; i += 1) body[i] = (index * 17 + i) % 251;
  return body;
}

const SEG_BYTES = Array.from({ length: SEGMENTS }, (_, i) => segmentPayload(i));
const EXPECTED = Buffer.concat(SEG_BYTES);

/* ---------- DASH：fMP4 与 TS 的差别就在"初始化段" ---------- */

const DASH_SEGMENTS = 3;

function dashInitPayload() {
  // 初始化段（moov）：单独一段，合并后必须排在最前面
  const body = Buffer.alloc(256);
  body.write('MOOV|init|', 0, 'ascii');
  for (let i = 10; i < body.length; i += 1) body[i] = (i * 31) % 256;
  return body;
}

function dashMediaPayload(index) {
  const size = 400 + index * 77;
  const body = Buffer.alloc(size);
  body.write(`DSH${String(index).padStart(2, '0')}|`, 0, 'ascii');
  for (let i = 12; i < size; i += 1) body[i] = (index * 43 + i) % 256;
  return body;
}

const DASH_INIT = dashInitPayload();
const DASH_MEDIA = Array.from({ length: DASH_SEGMENTS }, (_, i) => dashMediaPayload(i));
const DASH_EXPECTED = Buffer.concat([DASH_INIT, ...DASH_MEDIA]);

/* ---------------- 1.21 P1：AES-128 加密源 ---------------- */

const AES_SEGMENTS = 4;
const AES_KEY = Buffer.from('0123456789abcdef', 'utf8');
const AES_IV = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');

function aesPlainPayload(index) {
  const bytes = Buffer.alloc(500 + index * 33, 0x30 + index);
  const head = Buffer.from(`AES${index}|`, 'utf8');
  head.copy(bytes, 0);
  return bytes;
}

function aesEncrypt(plain) {
  const cipher = crypto.createCipheriv('aes-128-cbc', AES_KEY, AES_IV);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

const AES_PLAIN = Array.from({ length: AES_SEGMENTS }, (_, i) => aesPlainPayload(i));
const AES_CIPHER = AES_PLAIN.map((plain) => aesEncrypt(plain));
// 下回来的必须是解密后的明文；如果是密文，长度会多出 PKCS#7 那一块
const AES_EXPECTED = Buffer.concat(AES_PLAIN);

/* ---------------- 1.21 P1：同一文件按区间取（EXT-X-BYTERANGE） ---------------- */

const RANGE_BLOCKS = 3;
const RANGE_BLOCK_BYTES = 400;

function rangeBlock(i) {
  const bytes = Buffer.alloc(RANGE_BLOCK_BYTES, 0x41 + i);
  Buffer.from(`RNG${i}|`, 'utf8').copy(bytes, 0);
  return bytes;
}

const RANGE_BLOCKS_DATA = Array.from({ length: RANGE_BLOCKS }, (_, i) => rangeBlock(i));
const RANGE_FILE = Buffer.concat(RANGE_BLOCKS_DATA);

function dashManifest() {
  // 两档码率，界面上应挑最高那档；SegmentTemplate + Number 占位符
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT12S">',
    '  <Period>',
    '    <AdaptationSet mimeType="video/mp4" segmentAlignment="true">',
    '      <SegmentTemplate timescale="1" duration="4" startNumber="1"',
    '        initialization="init-$RepresentationID$.m4s" media="$RepresentationID$/seg-$Number$.m4s"/>',
    '      <Representation id="low" bandwidth="400000" width="640" height="360" codecs="avc1.4d401e"/>',
    '      <Representation id="hi" bandwidth="2400000" width="1280" height="720" codecs="avc1.640028"/>',
    '    </AdaptationSet>',
    '  </Period>',
    '</MPD>',
    '',
  ].join('\n');
}

const requestLog = [];
let webServer = null;

function playlist(urls) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0'];
  for (const url of urls) {
    lines.push('#EXTINF:4.000,', url);
  }
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

function startWebServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = String(req.url || '/');
      const clean = url.split('?')[0];
      requestLog.push({ url: clean, referer: String(req.headers.referer || ''), range: String(req.headers.range || '') });

      const send = (type, body) => {
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
        res.end(body);
      };

      if (clean === '/page.html') {
        send('text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>媒体源</title><p>本地媒体源</p>');
        return;
      }
      if (clean === '/master.m3u8') {
        send(
          'application/vnd.apple.mpegurl',
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-STREAM-INF:BANDWIDTH=760000,RESOLUTION=640x360',
            'low/index.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
            'high/index.m3u8',
            '',
          ].join('\n'),
        );
        return;
      }
      if (clean === '/high/index.m3u8') {
        send('application/vnd.apple.mpegurl', playlist(SEG_BYTES.map((_, i) => `seg-${i}.ts`)));
        return;
      }
      if (clean === '/low/index.m3u8') {
        send('application/vnd.apple.mpegurl', playlist(SEG_BYTES.map((_, i) => `seg-${i}.ts`)));
        return;
      }
      if (clean === '/slow/index.m3u8') {
        send('application/vnd.apple.mpegurl', playlist(Array.from({ length: SLOW_SEGMENTS }, (_, i) => `s-${i}.ts`)));
        return;
      }
      // 清单里的分片是相对路径（seg-0.ts），解析后请求会带上清单所在目录，
      // 所以这里要允许 /high/seg-0.ts 这种带目录的形式，否则真机跑起来全是 404。
      const seg = clean.match(/^\/(?:high\/|low\/)?seg-(\d+)\.ts$/);
      if (seg) {
        const index = Number(seg[1]);
        if (index >= 0 && index < SEG_BYTES.length) {
          send('video/mp2t', SEG_BYTES[index]);
          return;
        }
      }
      const slow = clean.match(/^\/slow\/s-(\d+)\.ts$/);
      if (slow) {
        const index = Number(slow[1]);
        if (index >= 0 && index < SLOW_SEGMENTS) {
          // 每段都慢一点，才来得及在中途点取消；不慢的话 24 段一秒就跑完了
          setTimeout(() => send('video/mp2t', slowPayload(index)), SLOW_DELAY_MS);
          return;
        }
      }
      // DASH：清单、初始化段、媒体段。startNumber=1，所以 seg-1 是本机数组的第 0 个。
      if (clean === '/dash/manifest.mpd') {
        send('application/dash+xml', dashManifest());
        return;
      }
      if (clean === '/dash/init-hi.m4s') {
        send('video/mp4', DASH_INIT);
        return;
      }
      const dashSeg = clean.match(/^\/dash\/hi\/seg-(\d+)\.m4s$/);
      if (dashSeg) {
        const index = Number(dashSeg[1]) - 1;
        if (index >= 0 && index < DASH_MEDIA.length) {
          send('video/mp4', DASH_MEDIA[index]);
          return;
        }
      }
      // AES-128：清单带 #EXT-X-KEY，分片是密文，密钥单独一个地址
      if (clean === '/aes/index.m3u8') {
        const lines = [
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:4',
          '#EXT-X-MEDIA-SEQUENCE:0',
          `#EXT-X-KEY:METHOD=AES-128,URI="/aes/key.bin",IV=0x${AES_IV.toString('hex')}`,
        ];
        for (let i = 0; i < AES_SEGMENTS; i += 1) {
          lines.push('#EXTINF:4.000,', `enc-${i}.ts`);
        }
        lines.push('#EXT-X-ENDLIST', '');
        send('application/vnd.apple.mpegurl', lines.join('\n'));
        return;
      }
      if (clean === '/aes/key.bin') {
        send('application/octet-stream', AES_KEY);
        return;
      }
      const aesSeg = clean.match(/^\/aes\/enc-(\d+)\.ts$/);
      if (aesSeg) {
        const index = Number(aesSeg[1]);
        if (index >= 0 && index < AES_CIPHER.length) {
          send('video/mp2t', AES_CIPHER[index]);
          return;
        }
      }
      // BYTERANGE：三个分片指向同一个文件的三段，第二段、第三段只写长度（隐式起点）
      if (clean === '/range/index.m3u8') {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:4', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0'];
        RANGE_BLOCKS_DATA.forEach((_, i) => {
          const range = `${RANGE_BLOCK_BYTES}@${i * RANGE_BLOCK_BYTES}`;
          lines.push(`#EXT-X-BYTERANGE:${range}`, '#EXTINF:4.000,', 'all.ts');
        });
        lines.push('#EXT-X-ENDLIST', '');
        send('application/vnd.apple.mpegurl', lines.join('\n'));
        return;
      }
      if (clean === '/range/all.ts') {
        // 故意忽略 Range：有没有真按区间取，看 requestLog 里的 range 头就够了，
        // 这里回整文件还能顺带证明"就算源站不理 Range，拼出来的东西也必须是对的"。
        send('video/mp2t', RANGE_FILE);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => {
      WEB_PORT = server.address().port;
      resolve(server);
    });
  });
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(new Error(`CDP 连接失败：${err.message || err.type}`)));
      ws.addEventListener('message', (event) => {
        let msg = null;
        try {
          msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        } catch {
          return;
        }
        if (!msg || !msg.id) return;
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
      });
    });
    return this;
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, 60000);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error(detail.exception ? String(detail.exception.description || detail.text) : detail.text);
    }
    return result && result.result ? result.result.value : undefined;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function listTargets() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const list = await res.json();
    return Array.isArray(list) ? list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl) : [];
  } catch {
    return [];
  }
}

async function waitTarget(match, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = (await listTargets()).filter(match);
    if (found.length) return found[0];
    await sleep(250);
  }
  return null;
}

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail: detail == null ? '' : String(detail) });
  console.log(`  ${pass ? '✔' : '✘'} ${name}${detail ? `｜${detail}` : ''}`);
}

// 阶段标记 + 看门狗：全量回归里这一跑曾经整段挂死到超时，日志里只看到前四项。
// 有这两样东西，再挂就能直接说出卡在哪个阶段，而不是靠猜。
let phase = '启动';
function setPhase(name) {
  phase = name;
  console.log(`[阶段] ${name}`);
}
const watchdog = setTimeout(() => {
  console.error(`[验证超时] 卡在阶段：${phase}`);
  process.exit(1);
}, 200000);

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** 轮询任务表直到指定 id 结束（done / failed / cancelled） */
async function waitTaskEnd(shell, id, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await shell
      .eval(`(async () => {
        const res = await window.nyx.mediaList();
        const row = (res.items || []).find((item) => item.id === ${JSON.stringify(id)}) || null;
        return row;
      })()`)
      .catch(() => null);
    if (last && last.state && last.state !== 'running') return last;
    await sleep(200);
  }
  return last;
}

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(saveDir, { recursive: true });
  // 站点授权（清单 E）会把未登记站点拦成模态框；本地源先登记白名单
  fs.writeFileSync(
    path.join(userData, 'agent-sites.json'),
    JSON.stringify({ globalEnabled: true, allow: ['127.0.0.1', 'localhost'], block: [] }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(userData, 'ui-preferences.json'), JSON.stringify({ downloadAsk: false }, null, 2), 'utf8');

  PORT = await pickFreePort();
  webServer = await startWebServer();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  console.log(`[验证] 隔离用户数据：${userData}`);
  console.log(`[验证] 调试端口：${PORT}｜本机媒体源：http://127.0.0.1:${WEB_PORT}/`);
  console.log(`[验证] 落点目录：${saveDir}（NYX_MEDIA_SAVE_DIR）`);

  const childEnv = {
    ...process.env,
    NYX_USER_DATA: userData,
    NYX_MEDIA_ALLOW_LOOPBACK: '1',
    NYX_MEDIA_SAVE_DIR: saveDir,
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  // 装了正式包才用 --exe 跑：那时 exe 自己带着 app.asar，不能再把工作区当参数
  const spawnArgs = EXE_OVERRIDE
    ? [`--remote-debugging-port=${PORT}`]
    : ['.', `--remote-debugging-port=${PORT}`];
  const child = spawn(ELECTRON, spawnArgs, {
    cwd: EXE_OVERRIDE ? path.dirname(ELECTRON) : ROOT,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  try {
    setPhase('等主窗口');
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 40000);
    if (!shellTarget) throw new Error('主窗口未就绪（日志见 app.log）');
    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable', {});

    setPhase('等 preload');
    let ready = false;
    for (let i = 0; i < 40 && !ready; i += 1) {
      ready = await shell.eval('!!(window.nyx && typeof window.nyx.mediaPlan === "function")').catch(() => false);
      if (!ready) await sleep(250);
    }
    if (!ready) throw new Error('preload 未就绪');

    // 参考页：取分片时主进程会把当前标签地址作为 Referer
    setPhase('开参考页');
    await shell.eval(`window.nyx.createTab('http://127.0.0.1:${WEB_PORT}/page.html')`);
    await sleep(2500);

    setPhase('订阅进度');
    await shell.eval(`(() => {
      window.__nyxMedia = [];
      window.nyx.onMediaProgress((payload) => { window.__nyxMedia.push(payload); });
      return true;
    })()`);

    const masterUrl = `http://127.0.0.1:${WEB_PORT}/master.m3u8`;

    setPhase('解析主清单');
    const plan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(masterUrl)} })`);
    check(
      '1. 主清单解析成功：自动挑最高码率，六段都在',
      !!plan && plan.ok === true && plan.segments === SEGMENTS && plan.variants === 2,
      JSON.stringify({ segments: plan && plan.segments, variants: plan && plan.variants, summary: plan && plan.summary }),
    );

    setPhase('开始下载六段');
    const started = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(masterUrl)}, name: 'e2e-six' })`);
    check('2. 开始下载返回任务 id 与段数', !!started && started.ok === true && started.total === SEGMENTS, JSON.stringify(started));

    setPhase('等六段跑完');
    const done = started && started.ok ? await waitTaskEnd(shell, started.id, 60000) : null;
    check('3. 任务在超时内结束且状态是「已完成」', !!done && done.state === 'done', JSON.stringify(done && { state: done.state, error: done.error }));

    const target = path.join(saveDir, 'e2e-six.ts');
    const exists = fs.existsSync(target);
    const actual = exists ? fs.readFileSync(target) : Buffer.alloc(0);
    check(
      '4. 落盘文件存在且字节数等于六段之和',
      exists && actual.length === EXPECTED.length,
      JSON.stringify({ exists, bytes: actual.length, expect: EXPECTED.length }),
    );
    check(
      '5. 合并结果与源分片逐字节一致（顺序错一位都会变）',
      exists && sha256(actual) === sha256(EXPECTED),
      JSON.stringify({ actual: sha256(actual).slice(0, 16), expect: sha256(EXPECTED).slice(0, 16) }),
    );

    const events = await shell.eval('window.__nyxMedia.slice()');
    const percents = (Array.isArray(events) ? events : [])
      .filter((item) => item && item.kind === 'progress' && typeof item.percent === 'number')
      .map((item) => item.percent);
    const monotonic = percents.every((value, index) => index === 0 || value >= percents[index - 1]);
    check(
      '6. 进度只增不减，最后落在 100%',
      monotonic && percents.length > 0 && percents[percents.length - 1] === 100,
      JSON.stringify({ count: percents.length, first: percents[0], last: percents[percents.length - 1], monotonic }),
    );

    const segReqs = requestLog.filter((item) => /^\/(?:high\/|low\/)?seg-\d+\.ts$/.test(item.url));
    check(
      '7. 取分片带着页面 Referer（防盗链站点靠这一条）',
      segReqs.length === SEGMENTS && segReqs.every((item) => item.referer.includes('/page.html')),
      JSON.stringify({ requests: segReqs.length, referer: segReqs[0] && segReqs[0].referer }),
    );

    // 取消：24 段慢源，等进度出来再取消
    setPhase('慢源与取消');
    const slowUrl = `http://127.0.0.1:${WEB_PORT}/slow/index.m3u8`;
    const cancelStart = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(slowUrl)}, name: 'e2e-cancel' })`);
    let cancelId = cancelStart && cancelStart.ok ? cancelStart.id : '';
    let seedSeen = false;
    for (let i = 0; i < 60 && cancelId && !seedSeen; i += 1) {
      const row = await shell
        .eval(`(async () => {
          const res = await window.nyx.mediaList();
          return (res.items || []).find((item) => item.id === ${JSON.stringify(cancelId)}) || null;
        })()`)
        .catch(() => null);
      seedSeen = !!row && row.state === 'running' && Number(row.bytes) > 0;
      if (!seedSeen) await sleep(150);
    }
    const cancelAck = cancelId ? await shell.eval(`window.nyx.mediaCancel({ id: ${JSON.stringify(cancelId)} })`) : null;
    const cancelled = cancelId ? await waitTaskEnd(shell, cancelId, 30000) : null;
    check(
      '8. 中途取消真的停下来（状态是「已取消」而不是跑完）',
      !!cancelAck && cancelAck.ok === true && !!cancelled && cancelled.state === 'cancelled',
      JSON.stringify({ ack: cancelAck, state: cancelled && cancelled.state }),
    );

    const cancelTarget = path.join(saveDir, 'e2e-cancel.ts');
    const leftoverFiles = fs.existsSync(saveDir) ? fs.readdirSync(saveDir).filter((name) => name.startsWith('e2e-cancel')) : [];
    check(
      '9. 取消后不留半截文件（目标、.part、.parts 都没有）',
      !fs.existsSync(cancelTarget) && leftoverFiles.length === 0,
      JSON.stringify({ target: fs.existsSync(cancelTarget), leftover: leftoverFiles }),
    );

    const errors = await shell
      .eval(`(async () => {
        const snap = await window.nyx.getState();
        return (snap.tabs || []).filter((tab) => tab.loadError).map((tab) => tab.loadError.code);
      })()`)
      .catch(() => []);
    check('10. 整个过程没有产生页面错误', Array.isArray(errors) && errors.length === 0, JSON.stringify(errors));

    // DASH：与 HLS 走同一条通道，唯一区别是"初始化段必须排在第一位"
    setPhase('DASH 清单');
    const dashUrl = `http://127.0.0.1:${WEB_PORT}/dash/manifest.mpd`;
    const dashPlan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(dashUrl)} })`);
    check(
      '11. DASH 清单解析成功：挑最高那档（2400k），三段外加初始化段',
      !!dashPlan && dashPlan.ok === true && dashPlan.kind === 'dash' && dashPlan.segments === DASH_SEGMENTS
        && dashPlan.variants === 2 && dashPlan.initIncluded === true,
      JSON.stringify({
        kind: dashPlan && dashPlan.kind,
        segments: dashPlan && dashPlan.segments,
        variants: dashPlan && dashPlan.variants,
        initIncluded: dashPlan && dashPlan.initIncluded,
        summary: dashPlan && dashPlan.summary,
      }),
    );

    setPhase('DASH 下载');
    const dashStart = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(dashUrl)}, name: 'e2e-dash' })`);
    const dashDone = dashStart && dashStart.ok ? await waitTaskEnd(shell, dashStart.id, 60000) : null;
    const dashTarget = path.join(saveDir, 'e2e-dash.mp4');
    const dashActual = fs.existsSync(dashTarget) ? fs.readFileSync(dashTarget) : Buffer.alloc(0);
    check(
      '12. DASH 拼出来的文件 = 初始化段 + 三段，逐字节一致（moov 丢了播放器就打不开）',
      !!dashDone && dashDone.state === 'done' && dashActual.length === DASH_EXPECTED.length
        && sha256(dashActual) === sha256(DASH_EXPECTED),
      JSON.stringify({
        state: dashDone && dashDone.state,
        bytes: dashActual.length,
        expect: DASH_EXPECTED.length,
        actual: sha256(dashActual).slice(0, 16),
      }),
    );
    // AES-128：密文进、明文出。这一条是 1.21 P1 的核心，
    // 只断言"下载成功"是不够的——必须比字节，否则"把密文原样存下来"也会被判成功。
    if (P0_ONLY) {
      // 老版本没有这三样能力：显式跳过并说明原因（红线：不许静默通过，也不许删断言）
      console.log('[跳过] 13–17 项（AES-128 解密 / BYTERANGE / 码率选择）在该版本里还没有，出厂包只跑 P0 的 12 项');
    } else {
    setPhase('AES-128 清单');
    const aesUrl = `http://127.0.0.1:${WEB_PORT}/aes/index.m3u8`;
    const aesPlan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(aesUrl)} })`);
    check(
      '13. AES-128 清单：认出加密、可解密、四段、一把钥匙',
      !!aesPlan && aesPlan.ok === true && aesPlan.encrypted === true && aesPlan.decryptable === true
        && aesPlan.segments === AES_SEGMENTS && aesPlan.keyCount === 1,
      JSON.stringify({
        encrypted: aesPlan && aesPlan.encrypted,
        decryptable: aesPlan && aesPlan.decryptable,
        segments: aesPlan && aesPlan.segments,
        keyCount: aesPlan && aesPlan.keyCount,
        keyNotes: aesPlan && aesPlan.keyNotes,
      }),
    );

    setPhase('AES-128 下载');
    const aesStart = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(aesUrl)}, name: 'e2e-aes' })`);
    const aesDone = aesStart && aesStart.ok ? await waitTaskEnd(shell, aesStart.id, 60000) : null;
    const aesTarget = path.join(saveDir, 'e2e-aes.ts');
    const aesActual = fs.existsSync(aesTarget) ? fs.readFileSync(aesTarget) : Buffer.alloc(0);
    check(
      '14. AES-128 拼出来的是明文（密文会多出 PKCS#7 那一块，长度就露馅）',
      !!aesDone && aesDone.state === 'done' && aesActual.equals(AES_EXPECTED),
      JSON.stringify({
        state: aesDone && aesDone.state,
        bytes: aesActual.length,
        expect: AES_EXPECTED.length,
        actual: sha256(aesActual).slice(0, 16),
        expectHash: sha256(AES_EXPECTED).slice(0, 16),
      }),
    );

    // BYTERANGE：三段指向同一个文件。隐式起点如果算错，文件会错位但长度仍对，
    // 所以这条也必须比字节，而且要比"源站有没有收到 Range 头"。
    setPhase('BYTERANGE 清单');
    const rangeUrl = `http://127.0.0.1:${WEB_PORT}/range/index.m3u8`;
    const rangePlan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(rangeUrl)} })`);
    const offsets = rangePlan && Array.isArray(rangePlan.segmentsData)
      ? rangePlan.segmentsData.map((seg) => (seg.range ? seg.range.offset : -1))
      : [];
    check(
      '15. BYTERANGE：三段指向同一文件，起点 0/400/800 在计划阶段就算死',
      !!rangePlan && rangePlan.ok === true && rangePlan.segments === RANGE_BLOCKS
        && offsets.join(',') === '0,400,800',
      JSON.stringify({ segments: rangePlan && rangePlan.segments, offsets }),
    );

    setPhase('BYTERANGE 下载');
    const rangeStart = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(rangeUrl)}, name: 'e2e-range' })`);
    const rangeDone = rangeStart && rangeStart.ok ? await waitTaskEnd(shell, rangeStart.id, 60000) : null;
    const rangeTarget = path.join(saveDir, 'e2e-range.ts');
    const rangeActual = fs.existsSync(rangeTarget) ? fs.readFileSync(rangeTarget) : Buffer.alloc(0);
    const rangeRequests = requestLog.filter((item) => item.url === '/range/all.ts').map((item) => item.range);
    check(
      '16. BYTERANGE 拼出来与整文件一致，且每次请求都真的带了 Range 头',
      !!rangeDone && rangeDone.state === 'done' && rangeActual.equals(RANGE_FILE)
        && rangeRequests.length === RANGE_BLOCKS && rangeRequests.every((value) => /^bytes=\d+-\d+$/.test(value)),
      JSON.stringify({
        state: rangeDone && rangeDone.state,
        bytes: rangeActual.length,
        expect: RANGE_FILE.length,
        ranges: rangeRequests,
      }),
    );

    // 码率选择：同一份主清单，指定第二档（最低）后必须真的走那一档
    setPhase('码率选择');
    const lowPlan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(masterUrl)}, variantIndex: 1 })`);
    check(
      '17. 码率可选：指定第 2 档就解析第 2 档（界面上选的与真正下的必须同一档）',
      !!lowPlan && lowPlan.ok === true && lowPlan.variantIndex === 1
        && Array.isArray(lowPlan.variantList) && lowPlan.variantList.length === 2
        && String(lowPlan.sourceUrl || '').endsWith('/low/index.m3u8'),
      JSON.stringify({
        variantIndex: lowPlan && lowPlan.variantIndex,
        sourceUrl: lowPlan && lowPlan.sourceUrl,
        variants: lowPlan && lowPlan.variantList && lowPlan.variantList.map((item) => item.label),
      }),
    );

    }

    setPhase('收尾');
  } finally {
    clearTimeout(watchdog);
    if (shell) shell.close();
    try {
      child.kill();
    } catch {
      /* 忽略 */
    }
    await sleep(1200);
    if (webServer) {
      // 真机 e2e 里 Electron 的 fetch 会留下 keep-alive 连接，
      // 只 close() 不掐连接的话 server 一直等，进程退不出去（全量回归里就是这么"超时"的）。
      if (typeof webServer.closeAllConnections === 'function') webServer.closeAllConnections();
      webServer.close();
    }
    try {
      fs.closeSync(logFd);
    } catch {
      /* 忽略 */
    }
    // 失败时留现场：日志与目标文件是判断"到底哪一步坏了"的唯一证据
    const failed = checks.filter((item) => !item.pass);
    if (failed.length === 0) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* 临时目录删不掉不影响结论 */
      }
    } else {
      console.log(`[验证] 本次有失败，现场保留在：${workDir}`);
    }
  }

  const failed = checks.filter((item) => !item.pass);
  console.log(`\n结果：${checks.length - failed.length} 项通过，${failed.length} 项失败`);
  if (failed.length > 0) {
    for (const item of failed) console.log(`  - ${item.name}：${item.detail}`);
    process.exitCode = 1;
  }
  // 明确退出：子进程句柄与连接池的残留会让事件循环不空，进程挂在那里等超时。
  process.exit(process.exitCode || 0);
}

main().catch((err) => {
  console.error('[验证失败]', err && err.message ? err.message : err);
  process.exitCode = 1;
});
