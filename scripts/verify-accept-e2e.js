'use strict';

/**
 * 「按需打开」验收级真机回归（1.22.0 手工门禁的自动化替代）。
 *
 * 背景：`docs/实测-1.22.0-手工验收.md` 里的用例大多只有人点了才算数。其中托盘点击（A）
 * 与地址栏粘贴（B）已由 `verify-open-on-demand-e2e.js` 与人工覆盖；本脚本把**剩下那些
 * "看起来只能靠打包版 / 真隐私模式 / 人手"才能测的部分**改成可自动执行：
 *
 *   D. `nyx://open?url=…`：冷启动读 argv、二次实例把地址递给已在跑的进程；
 *   E. 隐私闲置自动关闭：用「真实 IP」链路进隐私模式（隔离环境没有代理节点），
 *      把阈值旋到 5 秒，验证「到点会关」与「有人操作就不关」（1.22.1 起含真实滚轮）；
 *   F. 关闭到托盘：closeToTray 开着时窗口销毁、进程还在；关掉后关窗真退出；
 *   P-01（1.22.1）：隐私模式下关窗是**真退出**，不是把隐私会话留在托盘；
 *   C. 全局快捷键：真的合成一次按键——恐慌清场的真实行为是**清完就退出进程**，
 *      所以它必须放在最后一轮，单独起一次应用再按。
 *
 * 不在本脚本里、也不打算自动化的（写清楚，免得下一个人以为漏了）：
 *   - 托盘菜单项的鼠标点击（Electron 的 Tray 菜单不走 CDP，只能靠静态断言 + 执行点共用）；
 *   - `nyx://` **协议注册**本身（开发态短路是刻意的；注册会改本机文件关联）。
 *     这里验的是"拿到 argv 之后怎么处理"，冷启动与二次实例两条入口都走真实进程。
 *
 * 跑法：node scripts/verify-accept-e2e.js
 * 前置：单实例锁空闲（先退出所有 Nyx）、本机允许合成按键、没有正在运行的录屏程序。
 */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CDP_CALL_TIMEOUT_MS = 60000;

/** 闲置关闭阈值：5 秒。判定每 20 秒采样一次，所以最多等到 30 秒左右就能看到结果。 */
const IDLE_THRESHOLD_MS = 5000;

const PROTOCOL_PROBE_1 = 'nyx://open?url=https://example.com/nyx-accept-cold';
const PROTOCOL_PROBE_2 = 'nyx://open?url=https://example.com/nyx-accept-hot';
const BASE_TAB_URL = 'https://example.com/nyx-accept-base';

let PORT = 0;
const workDir = path.join(os.tmpdir(), `nyx-accept-e2e-${Date.now()}`);
const userData = path.join(workDir, 'userdata');

class Cdp {
  constructor(wsUrl) {
    this.ws = null;
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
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
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error(detail.exception ? String(detail.exception.description || detail.text) : detail.text);
    }
    return result && result.result ? result.result.value : undefined;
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
function skip(name, detail) {
  checks.push({ name, pass: true, skipped: true, detail: detail == null ? '' : String(detail) });
  console.log(`  ○ ${name}（跳过）${detail ? `｜${detail}` : ''}`);
}

function setClipboard(text) {
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $env:NYX_E2E_CLIP'],
    { env: { ...process.env, NYX_E2E_CLIP: text }, encoding: 'utf8' },
  );
  return res.status === 0;
}

/**
 * 发一条 WM_CLOSE 给主窗口——这才是用户点右上角 × 走的那条路。
 * 渲染层里的 `window.close()` 会直接销毁 webContents，不一定触发 BrowserWindow 的 close 事件，
 * 用它测「关闭按钮行为」会测跑偏（第一版就栽在这里）。
 */
function closeMainWindow(pid) {
  const script = [
    "Add-Type -Namespace NyxE2E -Name Win -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr hWnd, uint Msg, System.IntPtr wParam, System.IntPtr lParam);'",
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    'if ($p -and $p.MainWindowHandle -ne 0) { [NyxE2E.Win]::PostMessage($p.MainWindowHandle, 0x0010, [System.IntPtr]::Zero, [System.IntPtr]::Zero) }',
  ].join('; ');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  return res.status === 0;
}

/** 合成一次按键（全局快捷键由系统捕获，不依赖焦点；但先把窗口提到前台更稳）。 */
function sendKeys(keys) {
  const script =
    'Add-Type -AssemblyName System.Windows.Forms; Start-Sleep -Milliseconds 150; ' +
    `[System.Windows.Forms.SendKeys]::SendWait('${keys}')`;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
    encoding: 'utf8',
  });
  return res.status === 0;
}

async function readState(cdp) {
  const state = await cdp.eval('window.nyx.getState()');
  const tabs = state && Array.isArray(state.tabs) ? state.tabs : [];
  return { count: tabs.length, urls: tabs.map((t) => String(t.url || '')), mode: state && state.mode };
}

/** 诊断里「因为闲置被关」出现过的次数：用来证明滚动期间没有触发过它。 */
async function idleCloseCount(cdp) {
  const diag = await cdp.eval('window.nyx.listDiagnostics(200)');
  const items = (diag && diag.items) || [];
  return items.filter((e) => String((e && e.code) || '') === 'PRIVACY_IDLE_CLOSED').length;
}

/**
 * 一条本机长页面，专门给"真实滚轮"用。
 *
 * 不用 example.com：那个域在网络不通/很慢时会一直处于加载中，CDP 的输入事件要等渲染器
 * 出帧才应答，实测会卡到超时。本机页面毫秒级就绪，且不依赖外网。
 */
function startScrollPage() {
  const html = '<!doctype html><meta charset="utf-8"><title>滚动测试页</title>'
    + '<style>body{margin:0;height:6000px;background:#111;color:#eee;font:16px/1.6 sans-serif}h1{padding:24px}</style>'
    + '<h1>给闲置关闭用的长页面：滚它就对了</h1>';
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/scroll` });
    });
  });
}

async function waitTabs(cdp, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readState(cdp);
    if (predicate(last)) return last;
    await sleep(400);
  }
  return last;
}

async function waitMode(cdp, mode, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readState(cdp);
    if (last.mode === mode) return last;
    await sleep(500);
  }
  return last;
}

function appEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NYX_USER_DATA = userData;
  env.NYX_VERIFY = '1';
  env.NYX_IDLE_CLOSE_MS = String(IDLE_THRESHOLD_MS);
  return env;
}

function bootApp(extraArgs) {
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  return spawn(ELECTRON, [ROOT, `--remote-debugging-port=${PORT}`, ...extraArgs], {
    cwd: ROOT,
    env: appEnv(),
    stdio: ['ignore', logFd, logFd],
  });
}

async function openShell(child) {
  const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 45000);
  check('主窗口外壳页面出现', !!shellTarget, shellTarget && shellTarget.url);
  if (!shellTarget) throw new Error('外壳没起来，后面的都跑不了');
  const shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
  await shell.send('Runtime.enable');
  let apiReady = false;
  for (let i = 0; i < 100; i += 1) {
    apiReady = await shell.eval("typeof window.nyx === 'object' && window.nyx !== null");
    if (apiReady) break;
    await sleep(200);
  }
  check('window.nyx 接口挂载完成', apiReady === true, String(apiReady));
  if (!apiReady) throw new Error('preload 接口没挂上，后面的都跑不了');
  return shell;
}

function killOurElectron() {
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-Process | Where-Object { $_.Path -eq '" + ELECTRON.replace(/'/g, "''") + "' } | Stop-Process -Force -ErrorAction SilentlyContinue",
  ]);
}

async function runOnDemandPhase() {
  // 冷启动直接带上协议地址：走的是 process.argv 那条入口（打包版注册后系统就是这么递进来的）。
  const child = bootApp([PROTOCOL_PROBE_1]);
  let shell = null;
  let second = null;
  try {
    shell = await openShell(child);

    // ---- D1. 冷启动 ----
    const cold = await waitTabs(shell, (s) => s.urls.some((u) => u.includes('/nyx-accept-cold')), 20000);
    check('冷启动参数里的 nyx://open 打开成了标签', cold.urls.some((u) => u.includes('/nyx-accept-cold')), JSON.stringify(cold.urls));

    // ---- D2. 二次实例 ----
    second = spawn(ELECTRON, [ROOT, PROTOCOL_PROBE_2], { cwd: ROOT, env: appEnv(), stdio: ['ignore', 'ignore', 'ignore'] });
    let secondExited = false;
    for (let i = 0; i < 60; i += 1) {
      if (second.exitCode !== null) {
        secondExited = true;
        break;
      }
      await sleep(500);
    }
    check('二次实例自己退出了（没有起第二份应用）', secondExited, secondExited ? '已退出' : `exitCode=${second.exitCode}`);
    const hot = await waitTabs(shell, (s) => s.urls.some((u) => u.includes('/nyx-accept-hot')), 20000);
    check('二次实例递进来的地址在现有窗口打开', hot.urls.some((u) => u.includes('/nyx-accept-hot')), JSON.stringify(hot.urls.filter((u) => u.includes('nyx-accept'))));

    // ---- E. 隐私闲置自动关闭（走「真实 IP」链路，隔离环境没有代理节点） ----
    const ack = await shell.eval('window.nyx.screenWatchAck()');
    check('录屏确认已勾选（进隐私模式的前置）', !!ack && ack.ok === true, JSON.stringify(ack));
    const linkSet = await shell.eval(`window.nyx.privacyLinkSet({ link: 'direct', ack: true })`);
    check('出站方式可以切成「真实 IP」（带风险确认）', !!linkSet && linkSet.ok !== false, JSON.stringify(linkSet && (linkSet.link || linkSet.error)));

    // 闲置关闭要求"有标签可关"：先开一条，否则判定会走 NOTHING_TO_CLOSE。
    setClipboard(BASE_TAB_URL);
    await sleep(300);
    await shell.eval('window.nyx.clipboardPasteOpen()');
    const beforePrivate = await readState(shell);
    check('进隐私模式前至少有一个标签', beforePrivate.count >= 1, `tabs=${beforePrivate.count}`);

    const entered = await shell.eval(`window.nyx.switchMode('private')`);
    const enterOk = !!(entered && entered.ok === true);
    const enterCode = String((entered && entered.code) || '');
    if (enterOk) {
      const nowMode = await readState(shell);
      check('真的进入了隐私模式', nowMode.mode === 'private', `mode=${nowMode.mode}`);
      const closed = await waitMode(shell, 'normal', 60000);
      check('闲置超过阈值后自动退回普通模式', closed.mode === 'normal', `mode=${closed.mode}｜阈值=${IDLE_THRESHOLD_MS}ms`);

      const diag = await shell.eval('window.nyx.listDiagnostics(120)');
      const items = (diag && diag.items) || [];
      const hasIdle = Array.isArray(items) && items.some((e) => String((e && e.code) || '') === 'PRIVACY_IDLE_CLOSED');
      check('诊断里留下了 PRIVACY_IDLE_CLOSED', hasIdle === true, Array.isArray(items) ? `${items.length} 条诊断` : String(diag));

      // 有人操作就不该关：再进一次，这次先滚页面、再试外壳心跳。
      //
      // 顺序很重要：阈值只有 5 秒，上一版把"起本地页面 / 找 target / navigate"放在了
      // 心跳之后，光准备就花了 8 秒以上，等滚轮发出时早就被关掉了——那不是产品的问题，
      // 是脚本自己制造了空档。现在页面在切模式之前就起好，进隐私后立刻开标签开滚。
      const scrollPage = await startScrollPage();
      await shell.eval('window.nyx.screenWatchAck()');
      const again = await shell.eval(`window.nyx.switchMode('private')`);
      if (again && again.ok === true) {
        // 1.22.1（P-02）：真实滚动也算活动。这里不走 activityPing，直接对网页标签发
        // CDP 的 mouseWheel——输入真的进页面，页面 preload 的 wheel 监听才会响。
        const opened = await shell.eval(`window.nyx.createTab(${JSON.stringify(scrollPage.url)})`);
        // 必须切到这条标签再发输入：后台标签的渲染器不出帧，CDP 的输入事件会一直等。
        if (opened && opened.id) await shell.eval(`window.nyx.activateTab(${JSON.stringify(opened.id)})`);
        await sleep(600);
        const tabTarget = await waitTarget(
          (t) => String(t.url || '') === scrollPage.url && t.webSocketDebuggerUrl,
          10000,
        );
        if (!tabTarget) {
          scrollPage.server.close();
          skip('真实滚轮持续操作时不会被闲置关闭', `没找到滚动页 target（createTab=${JSON.stringify(opened && opened.ok)}）`);
          skip('持续有操作时不会被闲置关闭', '前提不成立');
        } else {
          const idleBefore = await idleCloseCount(shell);
          const page = new Cdp(tabTarget.webSocketDebuggerUrl);
          let wheelDispatched = 0;
          try {
            await page.connect();
            // 标签刚激活时不一定立刻出帧，CDP 输入会一直等（实测超时 60s 起）。
            // 打开焦点模拟让隐藏/未聚焦的页面也按"活跃"处理，这是 Chromium 给自动化留的开关。
            try {
              await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
            } catch {
              /* 老版本不支持就算了，后面的重试兜底 */
            }
            // 页内也挂一个计数器：证明滚轮确实进了页面，而不是"没关"另有原因。
            await page.eval("window.__nyxWheelSeen = 0; window.addEventListener('wheel', () => { window.__nyxWheelSeen += 1; });");
            for (let i = 0; i < 10; i += 1) {
              try {
                await page.send('Input.dispatchMouseEvent', {
                  type: 'mouseWheel',
                  x: 200,
                  y: 200,
                  deltaX: 0,
                  deltaY: 120,
                });
                wheelDispatched += 1;
              } catch {
                // 偶发一次不出帧不算产品问题：等一拍重试一次，仍失败就如实记在证据里。
                await sleep(500);
                await page.send('Input.dispatchMouseEvent', {
                  type: 'mouseWheel',
                  x: 200,
                  y: 200,
                  deltaX: 0,
                  deltaY: 120,
                });
                wheelDispatched += 1;
              }
              await sleep(2000);
            }
            const seen = await page.eval('window.__nyxWheelSeen || 0');
            const afterWheel = await readState(shell);
            const idleAfter = await idleCloseCount(shell);
            check(
              '真实滚轮持续操作时不会被闲置关闭',
              afterWheel.mode === 'private' && idleAfter === idleBefore && Number(seen) > 0,
              `mode=${afterWheel.mode}｜滚轮 ${wheelDispatched} 次、页面收到 ${seen} 次｜闲置关闭记录 ${idleBefore}→${idleAfter}`,
            );
          } finally {
            page.close();
          }

          // 再证明外壳心跳同样算活动：阈值 5 秒、持续 12 秒仍应停在隐私模式。
          for (let i = 0; i < 6; i += 1) {
            await shell.eval('window.nyx.activityPing()');
            await sleep(2000);
          }
          const stillPrivate = await readState(shell);
          check('持续有操作时不会被闲置关闭', stillPrivate.mode === 'private', `mode=${stillPrivate.mode}｜持续 12 秒`);
        }
        scrollPage.server.close();
        await shell.eval(`window.nyx.switchMode('normal')`);
      } else {
        scrollPage.server.close();
        skip('真实滚轮持续操作时不会被闲置关闭', `第二次进隐私模式失败：${JSON.stringify(again && (again.code || again.error))}`);
        skip('持续有操作时不会被闲置关闭', '前提不成立');
      }
    } else {
      // 本机若正被录屏/远控，隐私模式会被拒绝——这是产品行为，不是脚本失败。
      skip('真的进入了隐私模式', `被前置校验挡下：${enterCode || JSON.stringify(entered && entered.error)}`);
      skip('闲置超过阈值后自动退回普通模式', '前提不成立');
      skip('诊断里留下了 PRIVACY_IDLE_CLOSED', '前提不成立');
      skip('持续有操作时不会被闲置关闭', '前提不成立');
    }

    // ---- F1. 关闭到托盘：真实语义是"窗口销毁、进程与托盘常驻"（不是隐藏） ----
    const prefs = await shell.eval('window.nyx.getUiPrefs()');
    const closeToTray = prefs && prefs.ui ? prefs.ui.closeToTray : undefined;
    check('读取界面偏好里 closeToTray（默认留在托盘）', !!prefs && prefs.ok === true && closeToTray !== false, JSON.stringify(closeToTray));

    closeMainWindow(child.pid);
    await sleep(2500);
    check('closeToTray 开着时关窗后进程还活着（托盘常驻）', child.exitCode === null, `exitCode=${child.exitCode}`);
    const shellsLeft = (await listTargets()).filter((t) => t.url.endsWith('/index.html'));
    check('关窗后外壳页面确实被销毁（不是假装关掉）', shellsLeft.length === 0, `剩余外壳 ${shellsLeft.length} 个`);
  } finally {
    if (shell) shell.close();
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      /* 已经退出 */
    }
    try {
      if (second && second.exitCode === null) second.kill();
    } catch {
      /* 已经退出 */
    }
    killOurElectron();
    await sleep(500);
  }
}

async function runCloseQuitPhase() {
  // closeToTray=false 要"关窗即退出"，而上一轮的窗口已经关掉了：先落偏好再起一份。
  const prefsFile = path.join(userData, 'ui-preferences.json');
  fs.writeFileSync(prefsFile, JSON.stringify({ closeToTray: false }, null, 2), 'utf8');
  const child = bootApp([]);
  let shell = null;
  try {
    shell = await openShell(child);
    const prefs = await shell.eval('window.nyx.getUiPrefs()');
    const closeToTray = prefs && prefs.ui ? prefs.ui.closeToTray : undefined;
    check('启动时读到的 closeToTray 是关（关窗即退出）', closeToTray === false, JSON.stringify(closeToTray));

    closeMainWindow(child.pid);
    let exited = false;
    for (let i = 0; i < 40; i += 1) {
      if (child.exitCode !== null) {
        exited = true;
        break;
      }
      await sleep(500);
    }
    check('closeToTray 关掉后关窗是真退出', exited === true && child.exitCode === 0, `exitCode=${child.exitCode}`);
  } finally {
    if (shell) shell.close();
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      /* 已经退出 */
    }
    killOurElectron();
    await sleep(500);
  }
}

/**
 * 1.22.1（P-01）：隐私模式关窗 = 直接退出，不把会话留在托盘。
 *
 * 光看"窗口销毁了"不算数：普通模式也是窗口销毁、进程常驻。这里必须看两件事——
 * 进程退出码，以及重启之后模式是不是回到了普通模式（隐私分区有没有跟着留下）。
 */
async function runPrivacyClosePhase() {
  // 前置：closeToTray 必须是开，否则关窗本来就会退出，测不到隐私分支。
  const prefsFile = path.join(userData, 'ui-preferences.json');
  fs.writeFileSync(prefsFile, JSON.stringify({ closeToTray: true }, null, 2), 'utf8');

  const child = bootApp([]);
  let shell = null;
  try {
    shell = await openShell(child);
    const prefs = await shell.eval('window.nyx.getUiPrefs()');
    const closeToTray = prefs && prefs.ui ? prefs.ui.closeToTray : undefined;
    check('隐私关窗前置：closeToTray 是开（否则测不到隐私分支）', !!prefs && prefs.ok === true && closeToTray !== false, JSON.stringify(closeToTray));

    await shell.eval('window.nyx.screenWatchAck()');
    await shell.eval(`window.nyx.privacyLinkSet({ link: 'direct', ack: true })`);
    const entered = await shell.eval(`window.nyx.switchMode('private')`);
    const enterOk = !!(entered && entered.ok === true);
    check('隐私模式已进入（关窗分支的前提）', enterOk, JSON.stringify(entered && (entered.code || entered.ok)));
    if (!enterOk) {
      skip('隐私模式关窗是直接退出，不是留在托盘', `进不去隐私模式：${JSON.stringify(entered && (entered.code || entered.error))}`);
    } else {
      closeMainWindow(child.pid);
      let exited = false;
      for (let i = 0; i < 20; i += 1) {
        if (child.exitCode !== null) {
          exited = true;
          break;
        }
        await sleep(500);
      }
      check('隐私模式关窗是直接退出，不是留在托盘', exited === true && child.exitCode === 0, `exitCode=${child.exitCode}`);
    }
  } finally {
    if (shell) shell.close();
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      /* 已经退出 */
    }
    killOurElectron();
    await sleep(500);
  }

  // 重启同一个隔离目录：必须回到普通模式，且没有隐私分区目录残留。
  const reboot = bootApp([]);
  let shell2 = null;
  try {
    shell2 = await openShell(reboot);
    const state = await readState(shell2);
    check('重启后回到普通模式（隐私会话没留下）', state.mode === 'normal', `mode=${state.mode}`);
    const privatePartition = path.join(userData, 'Partitions', 'nyx-private');
    const exists = fs.existsSync(privatePartition);
    check('隔离目录里没有 nyx-private 分区残留', !exists, exists ? privatePartition : '不存在');
  } finally {
    if (shell2) shell2.close();
    try {
      if (reboot.exitCode === null) reboot.kill();
    } catch {
      /* 已经退出 */
    }
    killOurElectron();
    await sleep(500);
  }
}

async function runPanicPhase() {
  // 恐慌清场的真实行为是"清完就退出进程"，所以它单独起一次应用，放在最后。
  const child = bootApp([]);
  let shell = null;
  try {
    shell = await openShell(child);
    const setKey = await shell.eval(`window.nyx.shortcutsSet({ panic: 'Ctrl+Alt+K' })`);
    check(
      '把恐慌清场改成 Ctrl+Alt+K 并保存',
      !!setKey && setKey.ok === true && /CommandOrControl\+Alt\+K/.test(String(setKey.state && setKey.state.panic && setKey.state.panic.pref)),
      setKey && JSON.stringify(setKey.state && setKey.state.panic),
    );
    const effective = String((setKey && setKey.state && setKey.state.panic && setKey.state.panic.effective) || '');
    // 首选键可能被别的程序占着：那就按"实际生效"的那个组合，否则这条测的是空气。
    const keysToSend = /Alt\+Shift\+K/i.test(effective) ? '^%+k' : '^%k';
    try {
      await shell.send('Page.bringToFront');
    } catch {
      /* 没开 Page 域也没关系，系统全局快捷键不依赖焦点 */
    }
    const pressed = sendKeys(keysToSend);
    check('合成按键已发出', pressed === true, keysToSend);

    let exited = false;
    for (let i = 0; i < 40; i += 1) {
      if (child.exitCode !== null) {
        exited = true;
        break;
      }
      await sleep(500);
    }
    check(
      '按下快捷键后恐慌清场真的执行了（进程退出，退出码 0）',
      exited === true && child.exitCode === 0,
      `exitCode=${child.exitCode}｜实际生效键=${effective}`,
    );
  } finally {
    if (shell) shell.close();
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      /* 已经退出 */
    }
    killOurElectron();
    await sleep(500);
  }
}

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(userData, { recursive: true });
  PORT = await pickFreePort();
  console.log(`[验证] 隔离用户数据：${userData}`);

  try {
    await runOnDemandPhase();
    await runCloseQuitPhase();
    await runPrivacyClosePhase();
    await runPanicPhase();
  } catch (err) {
    check('脚本跑完没有抛错', false, err && err.message);
  } finally {
    killOurElectron();
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* 删不掉就留着，不算失败 */
    }
  }

  const failed = checks.filter((item) => !item.pass);
  const skipped = checks.filter((item) => item.skipped);
  console.log('');
  if (failed.length) {
    console.log(`[验证] 共 ${checks.length} 项，通过 ${checks.length - failed.length - skipped.length} 项，跳过 ${skipped.length} 项，失败 ${failed.length} 项`);
    for (const item of failed) console.log(`  · 失败项：${item.name}（${item.detail}）`);
    process.exitCode = 1;
    return;
  }
  console.log(`[验证] 验收级真机回归全部通过：共 ${checks.length} 项（跳过 ${skipped.length} 项）`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
