'use strict';

/**
 * 拦截引擎真机回归（1.22 M1 T1.3）
 *
 * 为什么必须是真机而不是纯函数断言：
 *   纯函数只能证明「判定写在纸上是对的」，证明不了 onBeforeRequest 真的挂上了、
 *   改档位真的立刻生效、隐私分区真的用严格档。这一支脚本起一个真 Electron，
 *   用一个本机页面发一次到真实广告域的请求，从 CDP 的 Network.loadingFailed
 *   里读 errorText —— 只有被 webRequest 取消的请求才会出现 ERR_BLOCKED_BY_CLIENT。
 *
 * 断言的网络假设：
 *   「不拦」的那几次只要求 errorText ≠ ERR_BLOCKED_BY_CLIENT（离线时会是
 *   ERR_NAME_NOT_RESOLVED / ERR_INTERNET_DISCONNECTED，同样算通过）。
 *   所以没有外网也能跑，不会因为断网假红。
 */

const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

let PORT = 0;
let WEB_PORT = 0;
const workDir = path.join(os.tmpdir(), `nyx-blocker-e2e-${Date.now()}`);
const userData = path.join(workDir, 'userdata');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CDP_CALL_TIMEOUT_MS = 60000;
const TARGET_URL = 'https://ad.doubleclick.net/nyx-blocker-probe.js';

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
        /* 连接已断，收尾时会关 */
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
        return d ? String((d.exception && d.exception.description) || d.text) : '未知异常';
      });
  }

  close() {
    if (this.keepAlive) clearInterval(this.keepAlive);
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

/**
 * 在页面里发一次请求，同时用 CDP 的 Network 域记下这次加载的结局。
 * 返回 { errorText, blocked } —— blocked 为真当且仅当 errorText 是 ERR_BLOCKED_BY_CLIENT。
 */
async function probeFetch(cdp, url = TARGET_URL) {
  const before = cdp.events.length;
  // 页面里用 no-cors 的 fetch：被取消时只会 reject，错误类型拿不到原因，
  // 所以真正的判据在下面从 CDP 事件里读——页面这边的 reject 只是顺带等它结束。
  const pageResult = await cdp.eval(`fetch(${JSON.stringify(url)}, { mode: 'no-cors', cache: 'no-store' })
    .then(() => 'ok').catch((err) => 'rejected:' + String(err && err.message || err))`);
  if (process.env.NYX_E2E_DEBUG === '1') console.log(`    [debug] 页面侧结果：${pageResult}`);
  // 等 Network.loadingFailed 落进事件队列（失败事件通常在 fetch reject 前后就到）
  for (let i = 0; i < 40; i += 1) {
    const fresh = cdp.events.slice(before).filter(
      (e) => e.method === 'Network.loadingFailed',
    );
    if (fresh.length) {
      const evt = fresh[fresh.length - 1];
      const errorText = String((evt.params && evt.params.errorText) || '');
      return { errorText, blocked: /ERR_BLOCKED_BY_CLIENT/.test(errorText), pageResult };
    }
    await sleep(100);
  }
  if (process.env.NYX_E2E_DEBUG === '1') {
    const names = cdp.events.slice(before).map((e) => e.method).slice(-8);
    console.log(`    [debug] 没有 loadingFailed，最近事件：${names.join(', ') || '（空）'}`);
  }
  // 没有失败事件说明请求成功发出了（有外网时会是这样）
  return { errorText: '', blocked: false, pageResult };
}

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(userData, { recursive: true });

  // 本机页面：只用来发请求，页面本身不带任何逻辑
  const pageHtml = '<!doctype html><meta charset="utf-8"><title>blocker probe</title><p id="ready">ready</p>';
  const webServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(pageHtml);
  });
  await new Promise((resolve) => webServer.listen(0, '127.0.0.1', resolve));
  WEB_PORT = webServer.address().port;

  PORT = await pickFreePort();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  console.log(`[验证] 隔离用户数据：${userData}`);
  console.log(`[验证] 调试端口：${PORT}；本机页面端口：${WEB_PORT}`);

  // 注意：不能拿 NYX_HOME_URL 当探针。起始页走的是 createAppPage（应用页通道），
  // 那条通道的会话不是 persist:nyx-normal，请求根本不经过风控组合链——用它做验证
  // 会得到「开着标准档也拦不住」的假绿/假红。所以这里用 createTab 开一个真标签。
  const childEnv = {
    ...process.env,
    NYX_USER_DATA: userData,
    NYX_VERIFY: '1',
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  let tab = null;
  try {
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 40000);
    check('主窗口外壳页面出现', !!shellTarget, shellTarget && shellTarget.url);
    if (!shellTarget) throw new Error('主窗口未就绪，无法继续验证');

    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable', {});

    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      ready = await shell
        .eval("!!(window.nyx && typeof window.nyx.blockerState === 'function' && typeof window.nyx.blockerSet === 'function')")
        .catch(() => false);
      if (!ready) await sleep(250);
    }
    check('preload 暴露了 blockerState / blockerSet', ready === true);
    if (!ready) throw new Error('preload 未就绪');

    const initial = await shell.eval('window.nyx.blockerState()');
    check('默认档位是 off（装完不会突然少一堆东西）', initial && initial.mode === 'off', JSON.stringify({ mode: initial && initial.mode }));
    check('随包列表载入成功且规则数 > 0', !!(initial && initial.loaded && initial.loaded.ok && (initial.loaded.stats.rules > 0)), JSON.stringify(initial && initial.loaded && initial.loaded.stats));

    // 开一个真标签当探针（应用页通道不走风控组合链，见上面 childEnv 处的注释）
    const probeUrl = `http://127.0.0.1:${WEB_PORT}/page.html`;
    const created = await shell.eval(`window.nyx.createTab(${JSON.stringify(probeUrl)})`);
    check('开出一个真标签（不是应用页通道）', !!(created && created.ok), JSON.stringify(created && { ok: created.ok, id: created.id, error: created.error }));

    const tabTarget = await waitTarget((t) => t.url.startsWith(`http://127.0.0.1:${WEB_PORT}`), 30000);
    check('标签页加载了本机页面（用来发请求）', !!tabTarget, tabTarget && tabTarget.url);
    if (!tabTarget) throw new Error('标签页未就绪');
    tab = await new Cdp(tabTarget.webSocketDebuggerUrl).connect();
    await tab.send('Runtime.enable', {});
    await tab.send('Network.enable', {});

    // ---- off：不该被拦 ----
    const offProbe = await probeFetch(tab);
    check('档位 off 时同一请求不会被拦截列表取消', offProbe.blocked === false, JSON.stringify(offProbe));

    // ---- standard：必须被拦 ----
    const toStandard = await shell.eval("window.nyx.blockerSet({ mode: 'standard' })");
    check('切到标准档成功', !!(toStandard && toStandard.ok && toStandard.mode === 'standard'), JSON.stringify(toStandard && { ok: toStandard.ok, mode: toStandard.mode }));
    const blockedProbe = await probeFetch(tab);
    check('标准档下请求被取消，且原因是 ERR_BLOCKED_BY_CLIENT', blockedProbe.blocked === true, JSON.stringify(blockedProbe));

    // ---- 站点放行：拦完立刻放 ----
    const allowAdd = await shell.eval("window.nyx.blockerSet({ addAllow: 'ad.doubleclick.net' })");
    check('加入站点放行后名单里有它', !!(allowAdd && allowAdd.ok && allowAdd.allow.includes('ad.doubleclick.net')), JSON.stringify(allowAdd && allowAdd.allow));
    const allowedProbe = await probeFetch(tab);
    check('放行之后同一请求不再被取消（放行立即生效）', allowedProbe.blocked === false, JSON.stringify(allowedProbe));

    // ---- 移除放行 + 回 off ----
    const allowRemove = await shell.eval("window.nyx.blockerSet({ removeAllow: 'ad.doubleclick.net' })");
    check('移除站点放行后名单变空', !!(allowRemove && allowRemove.ok && allowRemove.allow.length === 0), JSON.stringify(allowRemove && allowRemove.allow));
    const reblocked = await probeFetch(tab);
    check('移除放行后又开始拦（不是只生效一次）', reblocked.blocked === true, JSON.stringify(reblocked));

    // ---- 明细（T1.4）：带查询串的请求也要被拦，且明细里不许留查询串 ----
    const withQuery = await probeFetch(tab, `${TARGET_URL}?token=secret-token&u=123`);
    check('带查询串的请求同样被拦（不是只认裸地址）', withQuery.blocked === true, JSON.stringify(withQuery));
    const stats = await shell.eval('window.nyx.blockerStats()');
    check('拦截明细记下了刚才那几条', !!(stats && stats.ok && stats.total >= 2), JSON.stringify({ total: stats && stats.total, hosts: stats && stats.hosts }));
    check('明细按主机聚合，主机名是 doubleclick', !!(stats && stats.hosts && stats.hosts[0]
      && stats.hosts[0].host === 'ad.doubleclick.net' && stats.hosts[0].count >= 2), JSON.stringify(stats && stats.hosts && stats.hosts[0]));
    check('明细里没有查询串、令牌与 Cookie（隐私边界）', (() => {
      const text = JSON.stringify(stats && stats.recent) || '';
      return text.length > 0 && !/token|secret|\?|cookie/i.test(text);
    })(), (stats && stats.recent && stats.recent[0] && stats.recent[0].line) || '');
    check('明细里带标签 id（能对上「哪个标签被拦了」）', !!(stats && stats.recent && stats.recent[0]
      && Number.isInteger(stats.recent[0].tabId) && stats.recent[0].tabId === created.id), JSON.stringify({ tabId: stats && stats.recent && stats.recent[0] && stats.recent[0].tabId, created: created && created.id }));
    const cleared = await shell.eval('window.nyx.blockerClearStats()');
    const afterClear = await shell.eval('window.nyx.blockerStats()');
    const modeAfterClear = await shell.eval('window.nyx.blockerState()');
    check('清空明细：回报条数、再读归零、档位不变', !!(cleared && cleared.ok && cleared.removed >= 2)
      && !!(afterClear && afterClear.ok && afterClear.total === 0)
      && !!(modeAfterClear && modeAfterClear.mode === 'standard'), JSON.stringify({ cleared, total: afterClear && afterClear.total, mode: modeAfterClear && modeAfterClear.mode }));

    // ---- 自定义列表（T1.5）：导入 / 启停 / 删除都要真落到合并索引上 ----
    const imported = await shell.eval("window.nyx.blockerLists({ action: 'import', name: '探针列表', text: '||probe.nyx-custom.invalid^\\n@@||probe.nyx-custom.invalid^' })");
    check('导入自定义列表成功，并回报一份列表', !!(imported && imported.ok && imported.imported === 1 && imported.lists.length === 1), JSON.stringify(imported && { ok: imported.ok, lists: imported.lists && imported.lists.length, custom: imported.custom }));
    check('自定义列表的规则进了合并索引（启用时）', !!(imported && imported.custom && imported.custom.enabled === 1 && imported.custom.rules >= 1), JSON.stringify(imported && imported.custom));
    const listId = imported && imported.lists && imported.lists[0] && imported.lists[0].id;
    const disabled = await shell.eval(`window.nyx.blockerLists({ action: 'toggle', id: ${JSON.stringify(listId)}, enabled: false })`);
    check('停用后不再参与合并（规则归零，列表还在）', !!(disabled && disabled.ok && disabled.lists.length === 1 && disabled.lists[0].enabled === false && disabled.custom.enabled === 0), JSON.stringify(disabled && { lists: disabled.lists && disabled.lists.length, custom: disabled.custom }));
    const removed = await shell.eval(`window.nyx.blockerLists({ action: 'remove', id: ${JSON.stringify(listId)} })`);
    check('删除后列表空、自定义规则空', !!(removed && removed.ok && removed.lists.length === 0 && removed.custom.enabled === 0), JSON.stringify(removed && { lists: removed.lists && removed.lists.length, custom: removed.custom }));

    const backOff = await shell.eval("window.nyx.blockerSet({ mode: 'off' })");
    check('切回 off 成功', !!(backOff && backOff.ok && backOff.mode === 'off'), JSON.stringify(backOff && { ok: backOff.ok, mode: backOff.mode }));

    // ---- 落盘 ----
    const prefsFile = path.join(userData, 'blocker.json');
    const prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
    check('档位与放行写进了 <userData>/blocker.json（重启后还在）', prefs.mode === 'off' && Array.isArray(prefs.allow) && prefs.allow.length === 0 && prefs.updatedAt > 0, JSON.stringify({ mode: prefs.mode, allow: prefs.allow.length, updatedAt: prefs.updatedAt > 0 }));

    check('页面里没有脚本异常', tab.exceptions().length === 0, tab.exceptions().join(' | ').slice(0, 200));
  } catch (err) {
    check('流程中没有抛错', false, (err && err.message) || String(err));
  } finally {
    if (tab) tab.close();
    if (shell) shell.close();
    try {
      child.kill();
      await sleep(500);
      if (process.platform === 'win32') {
        try {
          require('node:child_process').spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {
          /* 忽略 */
        }
      }
    } catch {
      /* 忽略 */
    }
    try {
      webServer.close();
      fs.closeSync(logFd);
    } catch {
      /* 忽略 */
    }

    const failed = checks.filter((item) => !item.pass);
    console.log(`\n结果：${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
    if (failed.length) {
      console.log(`  失败项：${failed.map((item) => item.name).join('；')}`);
      console.log(`  现场：${workDir}`);
      process.exitCode = 1;
    } else {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* 忽略 */
      }
    }
  }
}

main();
