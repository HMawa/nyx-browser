'use strict';

/**
 * 真实站点媒体下载验证（1.21.0 P2，**联网手工跑，不进全量回归**）。
 *
 * 为什么单列一个脚本：全量回归必须每次都能绿，而"公网某个 CDN 今天抽风"
 * 不该让整套回归变红。所以真实站点这一条只做手工验证，结果写进文档。
 *
 * 它做的事与 verify-media-e2e 一样，只是把"本机源"换成公网地址：
 *   起 Electron（隔离 userData / 落点目录）→ mediaPlan 取清单 →
 *   mediaStart 真下分片 → 等任务结束 → 检查落盘文件的字节数与段数。
 *
 * 用法：
 *   node scripts/verify-media-real.js <清单地址>
 * 例：
 *   node scripts/verify-media-real.js https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_4x3/bipbop_4x3_variant.m3u8
 *
 * 退出码：0 = 解析与下载都成立；1 = 任一环节失败（会打印中文原因）。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const TARGET_URL = process.argv[2] || '';

const workDir = path.join(os.tmpdir(), `nyx-media-real-${Date.now()}`);
const userData = path.join(workDir, 'userdata');
const saveDir = path.join(workDir, 'out');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let PORT = 0;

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
      }, 120000);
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

async function waitTaskEnd(shell, id, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await shell
      .eval(`(async () => {
        const res = await window.nyx.mediaList();
        return (res.items || []).find((item) => item.id === ${JSON.stringify(id)}) || null;
      })()`)
      .catch(() => null);
    if (last && last.state && last.state !== 'running') return last;
    await sleep(300);
  }
  return last;
}

async function main() {
  if (!TARGET_URL) {
    console.error('用法：node scripts/verify-media-real.js <清单地址>');
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(saveDir, { recursive: true });
  // 站点授权会把未登记站点拦成模态框；这次是真站点，直接关掉全局闸门里的"逐站确认"
  fs.writeFileSync(
    path.join(userData, 'agent-sites.json'),
    JSON.stringify({ globalEnabled: true, allow: [new URL(TARGET_URL).host], block: [] }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(userData, 'ui-preferences.json'), JSON.stringify({ downloadAsk: false }, null, 2), 'utf8');

  PORT = await pickFreePort();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  const childEnv = { ...process.env, NYX_USER_DATA: userData, NYX_MEDIA_SAVE_DIR: saveDir };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  try {
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 40000);
    if (!shellTarget) throw new Error('主窗口未就绪（日志见 app.log）');
    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable', {});

    let ready = false;
    for (let i = 0; i < 40 && !ready; i += 1) {
      ready = await shell.eval('!!(window.nyx && typeof window.nyx.mediaPlan === "function")').catch(() => false);
      if (!ready) await sleep(250);
    }
    if (!ready) throw new Error('preload 未就绪');

    // 真站点的分片常常校验 Referer / Cookie，所以要有当前页面做上下文
    await shell.eval(`window.nyx.createTab(${JSON.stringify(TARGET_URL)})`);
    await sleep(3500);

    console.log(`[真实站点] ${TARGET_URL}`);
    const plan = await shell.eval(`window.nyx.mediaPlan({ url: ${JSON.stringify(TARGET_URL)} })`);
    console.log(`[计划] ${JSON.stringify(plan && { ok: plan.ok, kind: plan.kind, segments: plan.segments, summary: plan.summary, encrypted: plan.encrypted, drm: plan.drm, error: plan.error })}`);
    if (!plan || plan.ok !== true) {
      throw new Error(`清单没解析成功：${(plan && plan.error) || '没有给出原因'}`);
    }

    const start = await shell.eval(`window.nyx.mediaStart({ url: ${JSON.stringify(TARGET_URL)}, name: 'real-test' })`);
    if (!start || start.ok !== true) throw new Error(`没能开始下载：${(start && start.error) || '没有给出原因'}`);

    const done = await waitTaskEnd(shell, start.id, 600000);
    const files = fs.existsSync(saveDir) ? fs.readdirSync(saveDir).filter((name) => name.startsWith('real-test')) : [];
    const target = files.map((name) => path.join(saveDir, name)).find((file) => fs.statSync(file).size > 0);
    const bytes = target ? fs.statSync(target).size : 0;
    console.log(`[结果] ${JSON.stringify({ state: done && done.state, segments: done && done.total, bytes, file: target ? path.basename(target) : '(没有落盘)' , line: done && done.line })}`);

    const pass = !!done && done.state === 'done' && bytes > 0 && files.length === 1;
    console.log(pass ? '[通过] 真实站点：清单解析、取分片、落盘都成立' : '[失败] 真实站点这条没走通');
    process.exitCode = pass ? 0 : 1;
  } catch (err) {
    console.error(`[失败] ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  } finally {
    try {
      if (shell) shell.close();
    } catch {
      /* 忽略 */
    }
    try {
      child.kill();
    } catch {
      /* 忽略 */
    }
    try {
      fs.closeSync(logFd);
    } catch {
      /* 忽略 */
    }
    console.log(`[现场] ${workDir}`);
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  }
}

main();
