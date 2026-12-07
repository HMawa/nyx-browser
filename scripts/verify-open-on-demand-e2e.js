'use strict';

/**
 * 「按需打开」真机回归（1.22 M3）。
 *
 * 验的是三件只有真机才能证的事：
 *   1. 恐慌清场 / agent 急停的全局快捷键真的注册上了，改键真的生效，非法键真的被拒；
 *   2. 剪贴板里是链接时，`nyx:clipboard:paste-open` 真的开新标签；不是链接时不吞、不开；
 *   3. 浏览器不把托盘/协议之类的原生能力暴露给页面（接口白名单没有被这次改动撑大）。
 *
 * 边界（脚本里也写了一遍，免得下一个人以为漏测）：
 *   - 托盘菜单项点不了（Electron 的 Tray 菜单不走 CDP），只能靠静态断言证明菜单项存在；
 *   - `nyx://` 注册在开发态被短路，冷启动 second-instance 需要打包版，纯函数已由
 *     `verify-protocol-open.js` 覆盖；
 *   - 隐私闲置关闭需要真进隐私模式（本机无代理内核），由 `verify-idle-close.js` 的纯函数覆盖。
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CDP_CALL_TIMEOUT_MS = 60000;

let PORT = 0;
const workDir = path.join(os.tmpdir(), `nyx-open-e2e-${Date.now()}`);
const userData = path.join(workDir, 'userdata');
const TEST_URL = 'https://example.com/nyx-open-e2e-probe';

class Cdp {
  constructor(wsUrl) {
    this.ws = null;
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.keepAlive = null;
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
        if (msg && msg.method) {
          this.events.push(msg);
          return;
        }
        if (!msg || !msg.id) return;
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(`${msg.error.message}（${msg.error.code}）`));
        else waiter.resolve(msg.result);
      });
    });
    this.keepAlive = setInterval(() => {
      try {
        this.ws.send(JSON.stringify({ id: 0, method: 'Runtime.evaluate', params: {} }));
      } catch {
        /* 连接断了收尾会关 */
      }
    }, 30000);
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
      }, CDP_CALL_TIMEOUT_MS);
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error(detail.exception ? String(detail.exception.description || detail.text) : detail.text);
    }
    return result && result.result ? result.result.value : undefined;
  }

  exceptions() {
    return this.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => {
        const d = e.params && e.params.exceptionDetails;
        return d ? String((d.exception && (d.exception.description || d.exception.value)) || d.text || '') : '';
      })
      .filter(Boolean);
  }

  close() {
    clearInterval(this.keepAlive);
    try {
      this.ws.close();
    } catch {
      /* 已经断了 */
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

/** 写系统剪贴板（本机 Windows；用 Set-Clipboard 而不是第三方库，仓库不允许新依赖）。 */
function setClipboard(text) {
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $env:NYX_E2E_CLIP'],
    { env: { ...process.env, NYX_E2E_CLIP: text }, encoding: 'utf8' },
  );
  return res.status === 0;
}

async function readTabs(cdp) {
  const state = await cdp.eval('window.nyx.getState()');
  if (!state || !Array.isArray(state.tabs)) return { count: 0, urls: [], mode: state && state.mode };
  return { count: state.tabs.length, urls: state.tabs.map((t) => String(t.url || '')), mode: state.mode };
}

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(userData, { recursive: true });
  PORT = await pickFreePort();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  console.log(`[验证] 隔离用户数据：${userData}`);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NYX_USER_DATA = userData;
  env.NYX_VERIFY = '1';

  const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  try {
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 45000);
    check('主窗口外壳页面出现', !!shellTarget, shellTarget && shellTarget.url);
    if (!shellTarget) throw new Error('外壳没起来，后面的都跑不了');
    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable');

    // preload 的 contextBridge 比外壳 DOM 晚一点点：等 window.nyx 真的挂上再开始断言，
    // 否则第一条就是 "Cannot read properties of undefined (reading 'shortcutsGet')"。
    let apiReady = false;
    for (let i = 0; i < 100; i += 1) {
      apiReady = await shell.eval("typeof window.nyx === 'object' && window.nyx !== null");
      if (apiReady) break;
      await sleep(200);
    }
    check('window.nyx 接口挂载完成', apiReady === true, String(apiReady));
    if (!apiReady) throw new Error('preload 接口没挂上，后面的都跑不了');

    // ---- 1. 快捷键：默认状态、非法输入、改键、恢复默认 ----
    const initial = await shell.eval('window.nyx.shortcutsGet()');
    check('读得到快捷键状态', !!initial && initial.ok === true && !!initial.state, initial && JSON.stringify(initial.state));
    const panic0 = initial && initial.state && initial.state.panic;
    check(
      '默认的恐慌清场键真的注册上了（不是"配置里有、实际没抢到"）',
      // 不写死默认键字面值：它可由 NYX_PANIC_SHORTCUT 覆盖，这里要求"没有自定义 + 声称是默认 + 真注册上了"
      !!panic0 && panic0.pref === '' && typeof panic0.effective === 'string' && panic0.effective.length > 0,
      panic0 && JSON.stringify(panic0),
    );
    const stop0 = initial && initial.state && initial.state.agentStop;
    check(
      'agent 急停键也真的注册上了',
      !!stop0 && typeof stop0.effective === 'string' && stop0.effective.length > 0,
      stop0 && JSON.stringify(stop0),
    );

    const tooSimple = await shell.eval(`window.nyx.shortcutsSet({ panic: 'a' })`);
    check(
      '只给一个字母会被拒绝并说明原因',
      !!tooSimple && tooSimple.ok === false && tooSimple.field === 'panic' && /修饰键|modifier/i.test(String(tooSimple.error || '')),
      tooSimple && JSON.stringify(tooSimple),
    );

    const reserved = await shell.eval(`window.nyx.shortcutsSet({ panic: 'Ctrl+Alt+Delete' })`);
    check(
      '系统保留组合会被拒绝并说明原因',
      !!reserved && reserved.ok === false && /系统|不让抢|reserved/i.test(String(reserved.error || '')),
      reserved && JSON.stringify(reserved),
    );

    const changed = await shell.eval(`window.nyx.shortcutsSet({ panic: 'Ctrl+Alt+K' })`);
    check(
      '换成 Ctrl+Alt+K 会被保存',
      !!changed && changed.ok === true && changed.state && changed.state.panic && /CommandOrControl\+Alt\+K/.test(String(changed.state.panic.pref)),
      changed && JSON.stringify(changed.state && changed.state.panic),
    );
    check(
      '换键之后"实际生效"要么是新键、要么是明确的备用键（不许空着不报）',
      !!changed && changed.ok === true && changed.state && typeof changed.state.panic.effective === 'string' && changed.state.panic.effective.length > 0,
      changed && String(changed.state.panic.effective),
    );

    const restored = await shell.eval(`window.nyx.shortcutsSet({ panic: '' })`);
    check(
      '恢复默认后 pref 清空、默认键重新注册上',
      !!restored && restored.ok === true && restored.state.panic.pref === '' && restored.state.panic.effective.length > 0,
      restored && JSON.stringify(restored.state.panic),
    );

    // ---- 2. 粘贴即开：链接开新标签，普通文本不吞也不开 ----
    const before = await readTabs(shell);
    check('拿得到标签快照', before.count >= 1, JSON.stringify(before));

    const copied = setClipboard(TEST_URL);
    check('把链接写进系统剪贴板', copied === true, copied ? 'ok' : 'Set-Clipboard 失败');
    await sleep(300);
    const opened = await shell.eval('window.nyx.clipboardPasteOpen()');
    check('剪贴板是链接时直接开新标签', !!opened && opened.opened === true, opened && JSON.stringify(opened));
    await sleep(1200);
    const after = await readTabs(shell);
    check('标签确实多了一个，且地址就是剪贴板里那条', after.count === before.count + 1 && after.urls.some((u) => u.includes('/nyx-open-e2e-probe')), JSON.stringify({ before: before.count, after: after.count, urls: after.urls.filter((u) => u.includes('nyx-open-e2e-probe')) }));

    const plain = '这不是链接，只是一句普通的话';
    const copiedPlain = setClipboard(plain);
    check('把普通文本写进剪贴板', copiedPlain === true, copiedPlain ? 'ok' : 'Set-Clipboard 失败');
    await sleep(300);
    const rejected = await shell.eval('window.nyx.clipboardPasteOpen()');
    check(
      '普通文本不会被当链接打开，且原文回传给界面（不吞粘贴）',
      !!rejected && rejected.opened === false && rejected.code === 'NOT_A_LINK' && rejected.text === plain,
      rejected && JSON.stringify(rejected),
    );
    const afterPlain = await readTabs(shell);
    check('普通文本没有多开标签', afterPlain.count === after.count, `${after.count}→${afterPlain.count}`);

    // ---- 3. 原生能力不外露 ----
    const surface = await shell.eval('Object.keys(window.nyx).sort()');
    check(
      '页面拿不到托盘 / 协议 / 剪贴板原文之类的原生入口',
      Array.isArray(surface) &&
        !surface.some((k) => /tray|protocol|register/i.test(k)) &&
        !surface.includes('readClipboard'),
      Array.isArray(surface) ? surface.length + ' 个接口' : String(surface),
    );

    const exceptions = shell.exceptions();
    check('整轮没有未捕获异常', exceptions.length === 0, exceptions.slice(0, 2).join(' | '));
  } catch (err) {
    check('脚本跑完没有抛错', false, err && err.message);
  } finally {
    if (shell) shell.close();
    try {
      child.kill();
    } catch {
      /* 已经退出 */
    }
    await sleep(600);
    // 只按完整路径清自己的子进程留下的东西，绝不按名字杀
    spawnSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      "Get-Process | Where-Object { $_.Path -eq '" + ELECTRON.replace(/'/g, "''") + "' } | Stop-Process -Force -ErrorAction SilentlyContinue",
    ]);
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着，不算失败 */
    }
  }

  const failed = checks.filter((item) => !item.pass);
  console.log('');
  if (failed.length) {
    console.log(`[验证] 共 ${checks.length} 项，通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项`);
    for (const item of failed) console.log(`  · 失败项：${item.name}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[验证] 按需打开全部通过：共 ${checks.length} 项`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
