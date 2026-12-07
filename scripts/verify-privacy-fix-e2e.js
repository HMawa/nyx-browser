'use strict';

/**
 * 隐私自检「一键修 + 修复历史 + 分组重跑」真机回归（1.22 M2 T2.3）。
 *
 * 为什么必须是真机：
 *   纯函数断言能证明"规划器算得对"，证明不了「点下去真的切了模式」「历史真的落盘」
 *   「分组重跑之后表里只剩一组」。所以这里起一个真 Electron，在设置页里**真的点按钮**，
 *   连 `window.confirm` 的对话框也用 CDP 的 `Page.handleJavaScriptDialog` 真的答一次。
 *
 * 断言的网络假设：不联网。切模式与语言都在本机完成。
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
const workDir = path.join(os.tmpdir(), `nyx-privacy-fix-e2e-${Date.now()}`);
const userData = path.join(workDir, 'userdata');
const exportPath = path.join(workDir, 'fix-log.md');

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

  dialogs() {
    return this.events.filter((e) => e.method === 'Page.javascriptDialogOpening');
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

/** 等自检表渲染出内容（点了按钮之后要等主进程判完）。 */
async function readCheckTable(cdp) {
  return cdp.eval(`(() => {
    const t = document.getElementById('privacy-check-table');
    if (!t) return null;
    return {
      hidden: t.hidden === true,
      groups: t.querySelectorAll('.privacy-check-group').length,
      rows: t.querySelectorAll('tr').length,
      fixButtons: [...t.querySelectorAll('button')].filter((b) => /一键修|Fix/.test(b.textContent || '')).length,
      firstTitle: (t.querySelector('.privacy-check-group h4') || {}).textContent || '',
    };
  })()`);
}

async function waitCheckTable(cdp, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readCheckTable(cdp);
    if (state && state.hidden === false && state.rows > 0) return state;
    await sleep(300);
  }
  return null;
}

async function clickFixFor(cdp, id) {
  return cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('#privacy-check-table tr')];
    const row = rows.find((tr) => (tr.textContent || '').trim().startsWith(${JSON.stringify(id)}));
    if (!row) return 'no-row';
    const btn = [...row.querySelectorAll('button')].find((b) => /一键修|Fix/.test(b.textContent || ''));
    if (!btn) return 'no-button';
    btn.click();
    return 'clicked';
  })()`);
}

async function answerDialog(cdp, accept, dialogsBefore) {
  const before = Number.isInteger(dialogsBefore) ? dialogsBefore : 0;
  for (let i = 0; i < 60; i += 1) {
    if (cdp.dialogs().length > before) break;
    await sleep(100);
  }
  if (cdp.dialogs().length <= before) return 'no-dialog';
  await cdp.send('Page.handleJavaScriptDialog', { accept: !!accept });
  return 'answered';
}

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(userData, { recursive: true });
  // 播种语言：界面语言故意设成 en-US，而本机时区在 Asia/Shanghai → A4 一定"语言与地区不一致"，
  // 这样 A4 一定可修、且修它是纯设置改动（不需要代理内核）。这是本脚本唯一依赖"成功修复"的那一项。
  fs.writeFileSync(path.join(userData, 'ui-preferences.json'), `${JSON.stringify({ language: 'en-US' }, null, 2)}\n`, 'utf8');
  PORT = await pickFreePort();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  console.log(`[验证] 隔离用户数据：${userData}`);
  console.log(`[验证] 修复历史导出落点：${exportPath}`);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NYX_USER_DATA = userData;
  env.NYX_VERIFY = '1';
  env.NYX_PRIVACY_CHECK_WAIT = '2500';
  env.NYX_PRIVACY_FIX_LOG_PATH = exportPath;

  const child = spawn(ELECTRON, [ROOT, `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  let settings = null;
  try {
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 40000);
    check('主窗口外壳页面出现', !!shellTarget, shellTarget && shellTarget.url);
    if (!shellTarget) throw new Error('外壳没起来，后面的都跑不了');
    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable');

    const opened = await shell.eval('window.nyx && window.nyx.openSettings ? window.nyx.openSettings({ section: "privacy" }) : "no-api"');
    check('能从外壳打开设置页', opened !== 'no-api', String(opened));

    const settingsTarget = await waitTarget((t) => t.url.endsWith('/settings.html'), 30000);
    check('设置页出现', !!settingsTarget, settingsTarget && settingsTarget.url);
    if (!settingsTarget) throw new Error('设置页没出现');
    settings = await new Cdp(settingsTarget.webSocketDebuggerUrl).connect();
    await settings.send('Runtime.enable');
    await settings.send('Page.enable');

    // 切到隐私分区（分组重跑与修复按钮都在这里）
    await settings.eval(`(() => {
      const btn = document.querySelector('.sec-nav [data-sec="privacy"]');
      if (btn) btn.click();
      return !!btn;
    })()`);
    await sleep(600);

    // ---- 1. 跑一次完整自检，表格必须真的有行（防"分组字段对不上、整张表是空的"）----
    const clicked = await settings.eval(`(() => {
      const b = document.getElementById('btn-privacy-check');
      if (!b) return 'no-button';
      b.click();
      return 'clicked';
    })()`);
    check('点得到「运行自检」按钮', clicked === 'clicked', clicked);
    const table = await waitCheckTable(settings, 30000);
    check('自检表渲染出内容（组与行都不为空）', !!table && table.groups >= 1 && table.rows >= 10, table && JSON.stringify(table));
    check('分组标题不是空的（分组字段名对得上）', !!table && typeof table.firstTitle === 'string' && table.firstTitle.trim().length > 0, table && table.firstTitle);
    check('可修项上有「一键修」按钮', !!table && table.fixButtons >= 1, table && String(table.fixButtons));

    // ---- 2. 点 C1 的一键修：必须真的问一次；答"确定"之后如果本机没代理内核，
    // 切模式会失败——这里要验的是"失败必须说出来"，不是"一定能切成功"。
    const modeBefore = await shell.eval('window.nyx.getState().then((s) => s && s.mode)');
    const dialogMark1 = settings.dialogs().length;
    const fixClick = await clickFixFor(settings, 'C1');
    check('点得到 C1 的「一键修」', fixClick === 'clicked', fixClick);
    const answered1 = await answerDialog(settings, true, dialogMark1);
    check('切模式前弹过确认框', answered1 === 'answered', `${answered1} / ${settings.dialogs().length}`);
    await sleep(2800);
    const modeAfter = await shell.eval('window.nyx.getState().then((s) => s && s.mode)');
    check('没有代理内核时不假装成功：模式没变', modeAfter === modeBefore && modeAfter === 'normal', `${modeBefore} → ${modeAfter}`);
    const failSummary = await settings.eval(`(document.getElementById('privacy-check-summary') || {}).textContent || ''`);
    // 此时界面语言还是播种的 en-US，两种语言的同一句都要认，不写死中文
    check('失败写进了摘要并带原因', /没能修好|Could not fix/.test(failSummary), failSummary.slice(0, 120));

    // ---- 3. 修复历史：有一条记录，且没有真值字段 ----
    const log1 = await settings.eval('window.nyx.privacyFixLog()');
    const entry1 = log1 && log1.entries && log1.entries[0];
    check('修复历史记下了这次失败（ok:false）', !!log1 && log1.ok === true && log1.total >= 1 && entry1 && entry1.id === 'C1' && entry1.kind === 'mode' && entry1.ok === false, log1 && JSON.stringify({ total: log1.total, first: entry1 }));
    const fields = entry1 ? Object.keys(entry1).sort().join(',') : '';
    check('历史条目只有「项/动作/目标/时间/结果」', fields === 'id,kind,ok,target,ts', fields);

    // ---- 4. 取消路径：同一项再点一次，在确认框上点"取消"，什么都不改 ----
    const beforeCancelTotal = (await settings.eval('window.nyx.privacyFixLog()')).total;
    const dialogMark2 = settings.dialogs().length;
    const cancelClick = await clickFixFor(settings, 'C1');
    const answered2 = await answerDialog(settings, false, dialogMark2);
    check('取消路径也弹了确认框', cancelClick === 'clicked' && answered2 === 'answered', `${cancelClick} / ${answered2}`);
    await sleep(1500);
    const modeAfterCancel = await shell.eval('window.nyx.getState().then((s) => s && s.mode)');
    const afterCancelTotal = (await settings.eval('window.nyx.privacyFixLog()')).total;
    check('取消之后模式没变、也没多一条历史', modeAfterCancel === 'normal' && afterCancelTotal === beforeCancelTotal, `${modeAfterCancel} / ${beforeCancelTotal}→${afterCancelTotal}`);
    const cancelSummary = await settings.eval(`(document.getElementById('privacy-check-summary') || {}).textContent || ''`);
    check('取消有专门的说法（不是"失败"）', /取消了|cancelled/.test(cancelSummary) && !/没能修好|Could not fix/.test(cancelSummary), cancelSummary.slice(0, 80));

    // ---- 4b. 成功路径：A4（语言与地区不一致）只改设置、不需要代理内核。
    // 播种的界面语言是 en-US，本机时区 Asia/Shanghai → 一定可修，修完语言应变 zh-CN。
    const a4Click = await clickFixFor(settings, 'A4');
    check('点得到 A4 的「一键修」', a4Click === 'clicked', a4Click);
    await sleep(2500);
    // 语言状态的字段是 resolved.locale（preference 是用户选择，resolved 才是这次生效的）
    const langAfter = await settings.eval('window.nyx.languageState().then((s) => s && s.resolved && s.resolved.locale)');
    check('A4 一键修把语言改到与地区一致', langAfter === 'zh-CN', String(langAfter));
    const log2 = await settings.eval('window.nyx.privacyFixLog()');
    const entry2 = log2 && log2.entries && log2.entries[0];
    check('成功也记一条历史（ok:true）', !!log2 && log2.total === afterCancelTotal + 1 && entry2 && entry2.id === 'A4' && entry2.kind === 'language' && entry2.ok === true, log2 && JSON.stringify({ total: log2.total, first: entry2 }));

    // ---- 5. 分组重跑：点第一组的「重跑这组」，只有这一组有结果行，摘要写明只跑了一组 ----
    // 注意：表格里四个分组的外壳永远都在（没结果的组显示"这一组这次没有可判的项"），
    // 所以判据是"有结果的行变少了"，不是"组数变 1"——第一版断言写错，白红过一次。
    const fullRows = table ? table.rows : 20;
    const rerun = await settings.eval(`(() => {
      const b = document.querySelector('#privacy-check-table .privacy-group-head button');
      if (!b) return 'no-button';
      b.click();
      return 'clicked';
    })()`);
    let afterRerun = null;
    for (let i = 0; i < 120; i += 1) {
      afterRerun = await readCheckTable(settings);
      if (afterRerun && afterRerun.hidden === false && afterRerun.rows > 0 && afterRerun.rows < fullRows) break;
      await sleep(250);
    }
    const summaryText = await settings.eval(`(document.getElementById('privacy-check-summary') || {}).textContent || ''`);
    check('「重跑这组」只判了这一组（结果行变少，别的组没有结果）', rerun === 'clicked' && !!afterRerun && afterRerun.rows < fullRows && afterRerun.fixButtons >= 1, afterRerun && JSON.stringify({ rows: afterRerun.rows, of: fullRows, fixButtons: afterRerun.fixButtons }));
    check('摘要写明"这次只跑了这一组"', /只跑了这一组|only this group ran/i.test(summaryText), summaryText.slice(0, 100));

    // ---- 6. 导出：走验收落点（免弹保存框），文件里必须没有真值 ----
    const exported = await settings.eval('window.nyx.privacyFixLogExport()');
    check('导出修复历史成功', !!exported && exported.ok === true, exported && JSON.stringify({ ok: exported.ok, count: exported.count }));
    let md = '';
    try {
      md = fs.readFileSync(exportPath, 'utf8');
    } catch (err) {
      md = '';
    }
    check('导出文件有表头与"不含真值"说明', md.includes('# Nyx 隐私自检修复历史') && md.includes('没有真实值'), String(md.length));
    check('导出文件里没有 UA / IP 真值', !/Mozilla\//.test(md) && !/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(md), md.slice(0, 60));

    // ---- 7. 页面无异常 ----
    const errs = settings.exceptions();
    check('设置页没有脚本异常', errs.length === 0, errs.slice(0, 2).join(' ｜ '));
  } catch (err) {
    check('执行过程没有抛错', false, err && err.message);
    console.error(err && err.stack ? err.stack : err);
  } finally {
    try {
      if (settings) settings.close();
    } catch {
      /* 忽略 */
    }
    try {
      if (shell) shell.close();
    } catch {
      /* 忽略 */
    }
    try {
      child.kill();
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* 忽略 */
    }
    try {
      fs.closeSync(logFd);
    } catch {
      /* 忽略 */
    }
  }

  const failed = checks.filter((c) => !c.pass);
  console.log('');
  if (failed.length === 0) {
    console.log(`[一键修真机] 共 ${checks.length} 项，全部通过。`);
    try {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* 忽略 */
    }
  } else {
    console.log(`[一键修真机] 共 ${checks.length} 项，通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项：`);
    for (const item of failed) console.log(`  - ${item.name}${item.detail ? `：${item.detail}` : ''}`);
    console.log(`[验证] 现场保留在：${workDir}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
