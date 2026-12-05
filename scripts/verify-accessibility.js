'use strict';

/**
 * 无障碍（可访问性）实测 · 端到端验证
 *
 * 「读屏软件能不能用」在本仓库里没有真的 NVDA 可跑，但读屏软件唯一的数据来源是
 * 浏览器算出来的可访问性树（Accessible Name / Role / 焦点顺序），所以这四件事可以
 * 在真机上直接量，作为代理指标：
 *
 *   A. 可交互控件（button / link / checkbox / combobox / textbox / radio / switch / tab）
 *      必须有可朗读的名字——空名字 = 读屏软件只会念「按钮」，用户不知道那是什么；
 *   B. 不许有「角色是 none 却可聚焦」的节点——焦点落上去读屏静默，等于焦点丢了；
 *   C. 页面必须有标题结构（role=heading），且 level 落在 1–6；
 *   D. 键盘 Tab 焦点顺序真的存在：连按 5 次，每次落点都是新的、不是 <body>，
 *      而且每个落点都有可朗读的角色与名字。
 *
 * 外壳页与设置页各做一遍。设置页的十个分区按需切换后逐个读树再合并——隐藏分区
 * 不进可访问性树（读屏软件也看不到），只看默认那一页会漏掉大半控件。
 *
 * 做法照 scripts/verify-ui-polish.js 的结构：隔离用户数据目录启动真实 Electron，
 * 用仓库自带的极简 CDP 客户端连外壳与设置页两个 page target，在真机上读
 * Accessibility 域的数据。
 *
 * 用法：node scripts/verify-accessibility.js
 * 退出码：0 = 全部通过；1 = 有失败项。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pickFreePort } = require('./lib/free-port');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
// 端口由系统分配（main() 里再取）：本机 Windows 把 9486–9585 留给了 Hyper-V/WinNAT，
// 写死端口一旦撞进保留段，Chromium 的 devtools 直接就起不来（0x271D）
let PORT = 0;
const workDir = path.join(os.tmpdir(), `nyx-a11y-verify-${Date.now()}`);
const userData = path.join(workDir, 'userdata');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 单次 CDP 调用的等待上限（毫秒）。与界面回归同一口径：机器忙时渲染进程排队会慢，
 * 这里只放大等待时间，断言与阈值一律不动。
 */
const CDP_CALL_TIMEOUT_MS = 60000;

/** 读屏软件真正会念到的角色（即「可交互控件」），空名字在这几类上最致命 */
const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'combobox', 'textbox', 'radio', 'switch', 'tab']);

/* ---------------- 极简 CDP 客户端 ---------------- */

class Cdp {
  constructor(wsUrl) {
    this.ws = null;
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    /** 主进程方向的事件（console / exception），用于收尾时统一核对 */
    this.events = [];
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

  /** 需要拿对象句柄（要交给 Accessibility / DOM 域定位某个节点）时用这个 */
  async evalHandle(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true });
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      throw new Error(detail.exception ? String(detail.exception.description || detail.text) : detail.text);
    }
    return result && result.result;
  }

  /** 页面里的脚本异常（真正的 JS 错误，不含被拦截的无关告警） */
  exceptions() {
    return this.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => {
        const d = e.params && e.params.exceptionDetails;
        return d ? String((d.exception && d.exception.description) || d.text) : '未知异常';
      });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

/* ---------------- 目标发现 ---------------- */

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

/* ---------------- 断言记录 ---------------- */

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, detail: detail == null ? '' : String(detail) });
  console.log(`  ${pass ? '✔' : '✘'} ${name}${detail ? `｜${detail}` : ''}`);
}

/* ---------------- 可访问性树读取与统计 ---------------- */

function roleOf(node) {
  return node && node.role && typeof node.role.value === 'string' ? node.role.value : '';
}

function nameOf(node) {
  return node && node.name && typeof node.name.value === 'string' ? node.name.value : '';
}

function propValue(node, propName) {
  const list = (node && node.properties) || [];
  const hit = list.find((p) => p && p.name === propName);
  return hit && hit.value ? hit.value.value : undefined;
}

/** 同一批节点在不同分区里重复出现时用来去重（导航按钮、分区标题每页都在） */
function nodeKey(node) {
  if (node.backendDOMNodeId != null) return `b${node.backendDOMNodeId}`;
  return `n${node.nodeId}`;
}

/**
 * 取一张页面的完整可访问性树，并把「被忽略（ignored）」的节点剔除。
 *
 * ignored=true 的节点不会暴露给读屏软件（display:none、aria-hidden、纯布局盒子），
 * 它们既不参与「有没有名字」的统计，也不算标题——保留下来只会制造假红。
 */
async function readVisibleAxTree(cdp) {
  await cdp.send('Accessibility.enable', {});
  const res = await cdp.send('Accessibility.getFullAXTree', {});
  const nodes = Array.isArray(res && res.nodes) ? res.nodes : [];
  return { rawCount: nodes.length, nodes: nodes.filter((n) => !n.ignored) };
}

/** 从一批可访问性节点里算出四项检查要用的东西 */
function auditAx(nodes) {
  const out = { interactive: [], unnamed: [], focusableNone: [], headings: [], badHeadings: [] };
  for (const node of nodes) {
    const role = roleOf(node);
    const name = nameOf(node);
    const rec = {
      key: nodeKey(node),
      role,
      name,
      backendDOMNodeId: node.backendDOMNodeId == null ? null : node.backendDOMNodeId,
    };
    if (INTERACTIVE_ROLES.has(role)) {
      out.interactive.push(rec);
      if (!name.trim()) out.unnamed.push(rec);
    }
    // 焦点能落上去、但可访问性角色是 none：读屏软件此时没有任何东西可念
    if (role === 'none' && propValue(node, 'focusable') === true) {
      out.focusableNone.push(rec);
    }
    if (role === 'heading') {
      const level = Number(propValue(node, 'level'));
      const heading = { ...rec, level };
      out.headings.push(heading);
      if (!(Number.isInteger(level) && level >= 1 && level <= 6)) out.badHeadings.push(heading);
    }
  }
  return out;
}

/** 跨分区 / 跨页合并统计：同一个节点只算一次，并记上第一次看到它的分区 */
function createAuditAccumulator() {
  return {
    visibleKeys: new Map(),
    interactive: new Map(),
    unnamed: new Map(),
    focusableNone: new Map(),
    headings: new Map(),
    badHeadings: new Map(),
    sections: [],
  };
}

function addAudit(acc, nodes, audit, sectionName) {
  for (const node of nodes) {
    acc.visibleKeys.set(nodeKey(node), true);
  }
  const put = (map, rec) => {
    if (!map.has(rec.key)) map.set(rec.key, sectionName ? { ...rec, section: sectionName } : rec);
  };
  for (const rec of audit.interactive) put(acc.interactive, rec);
  for (const rec of audit.unnamed) put(acc.unnamed, rec);
  for (const rec of audit.focusableNone) put(acc.focusableNone, rec);
  for (const rec of audit.headings) put(acc.headings, rec);
  for (const rec of audit.badHeadings) put(acc.badHeadings, rec);
}

/** 命中项按「role / name / backendDOMNodeId」逐条打出来（红线：失败必须可见） */
function printHits(prefix, hits) {
  for (const hit of hits) {
    const section = hit.section ? `，分区=${hit.section}` : '';
    console.log(
      `      · ${prefix}：role=${hit.role || '(无)'}，name=「${hit.name || ''}」，backendDOMNodeId=${
        hit.backendDOMNodeId == null ? '(无)' : hit.backendDOMNodeId
      }${section}`,
    );
  }
}

function describeLevels(headings) {
  return headings.map((h) => `${h.name || '(无名标题)'}=${Number.isInteger(h.level) ? h.level : '?'}`).join(' / ');
}

/* ---------------- 键盘焦点检查 ---------------- */

/** 交给 Accessibility.getPartialAXTree 一个节点句柄，拿到它自己的可访问性信息 */
async function axNodeForObject(cdp, objectId) {
  try {
    const res = await cdp.send('Accessibility.getPartialAXTree', { objectId, fetchRelatives: false });
    const node = (res && res.nodes && res.nodes[0]) || null;
    if (node) return node;
  } catch {
    /* 某些协议版本不认 objectId，退回 nodeId 再试一次 */
  }
  try {
    const { node } = await cdp.send('DOM.requestNode', { objectId });
    if (node && node.nodeId) {
      const res = await cdp.send('Accessibility.getPartialAXTree', { nodeId: node.nodeId, fetchRelatives: false });
      return (res && res.nodes && res.nodes[0]) || null;
    }
  } catch {
    /* 忽略：下面按「拿不到」处理 */
  }
  return null;
}

/** 读当前焦点元素的可访问性信息（角色 + 名字 + 是否被忽略） */
async function readFocusedAx(cdp) {
  let handle = null;
  try {
    handle = await cdp.evalHandle('document.activeElement');
  } catch {
    return null;
  }
  if (!handle || !handle.objectId) return null;
  try {
    const node = await axNodeForObject(cdp, handle.objectId);
    if (!node) return null;
    return { ignored: !!node.ignored, role: roleOf(node), name: nameOf(node) };
  } finally {
    cdp.send('Runtime.releaseObject', { objectId: handle.objectId }).catch(() => {});
  }
}

/** 按一次 Tab（rawKeyDown + keyUp，Tab 不产生文本，和真实键盘事件同形） */
async function pressTab(cdp) {
  const base = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(150);
}

/**
 * 连续按 5 次 Tab，记录每次落点。
 *
 * 先 Emulation.setFocusEmulationEnabled：窗口不在前台时 document.hasFocus() 是 false，
 * 不打开这个开关，Tab 不会触发默认的焦点移动（activeElement 一直停在原地）。
 */
async function keyboardWalk(cdp, steps) {
  await cdp.send('DOM.enable', {});
  await cdp.send('Accessibility.enable', {});
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  // 清掉初始焦点，从 <body> 开始走；WeakSet 用来判定「这一步是不是落到了新元素」
  const start = await cdp.eval(`(() => {
    window.__nyxA11yTabSeen = new WeakSet();
    const el = document.activeElement;
    if (el && el !== document.body && typeof el.blur === 'function') el.blur();
    const now = document.activeElement || document.body;
    return { isBody: now === document.body || now === document.documentElement, tag: String(now.tagName || '').toLowerCase(), id: now.id || '' };
  })()`);
  console.log(`    [焦点] 起点：${start && start.isBody ? '<body>' : `${start.tag}#${start.id}`}`);
  if (start && !start.isBody && start.id) {
    // 有元素把着焦点又 blur 不掉时，再试一次 body.focus()
    await cdp.eval(`(() => { try { document.body.tabIndex = -1; document.body.focus(); } catch { /* 忽略 */ } return true; })()`);
  }
  const records = [];
  for (let i = 0; i < steps; i += 1) {
    await pressTab(cdp);
    const dom = await cdp.eval(`(() => {
      const el = document.activeElement;
      if (!el) return { isBody: true, seen: true, tag: '', id: '', label: '' };
      const isBody = el === document.body || el === document.documentElement;
      const seen = window.__nyxA11yTabSeen.has(el);
      window.__nyxA11yTabSeen.add(el);
      const raw =
        (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder'))) ||
        el.innerText ||
        '';
      return {
        isBody,
        seen,
        tag: String(el.tagName || '').toLowerCase(),
        id: el.id || '',
        label: String(raw).replace(/\\s+/g, ' ').trim().slice(0, 40),
      };
    })()`);
    const ax = await readFocusedAx(cdp);
    const record = {
      step: i + 1,
      dom,
      ax,
      label: (ax && ax.name) || (dom && dom.label) || (dom && dom.id) || '(无名)',
    };
    records.push(record);
    console.log(
      `    [焦点] 第 ${record.step} 次 Tab → ${dom ? `${dom.tag}#${dom.id || '(无 id)'}` : '(读不到 activeElement)'}` +
        `｜角色=${ax ? ax.role || '(无)' : '(拿不到可访问性节点)'}｜名字=${ax && ax.name ? `「${ax.name}」` : '(空)'}` +
        `｜body=${dom && dom.isBody ? '是' : '否'}｜新元素=${dom && dom.seen ? '否' : '是'}`,
    );
  }
  return records;
}

/**
 * 键盘焦点是否有可见指示（WCAG 2.4.7）。
 *
 * 只认两件事：outline 有宽度且不是 none，或者有非 none 的 box-shadow。
 * Chromium 的默认 focus ring 走 :focus-visible，所以必须先让 focus emulation 生效
 * （keyboardWalk 已经打开），否则量到的永远是 none。
 */
async function readFocusRing(cdp) {
  return cdp.eval(`(() => {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return { missing: true };
    const cs = getComputedStyle(el);
    const width = parseFloat(cs.outlineWidth) || 0;
    const ring = {
      tag: String(el.tagName || '').toLowerCase(),
      id: el.id || '',
      outlineStyle: cs.outlineStyle,
      outlineWidth: cs.outlineWidth,
      outlineColor: cs.outlineColor,
      boxShadow: String(cs.boxShadow || '').slice(0, 60),
    };
    ring.visible = (cs.outlineStyle !== 'none' && width >= 1) || (cs.boxShadow && cs.boxShadow !== 'none');
    return ring;
  })()`);
}

/**
 * 文字与背景的对比度抽样（WCAG 1.4.3：正文 4.5:1、大字 3:1）。
 *
 * 只做"能算准"的样本：
 *  - 元素自己有直接文字（子元素里的字算子元素的）；
 *  - 祖先链上没有 background-image / 渐变（算不出来就不冒充算过，单独计数）；
 *  - 背景色逐层按 alpha 合成，body 之前用主题的底色兜底。
 * 这是近似值，不是浏览器渲染的真实像素；所以断言只看"有没有低于阈值"，
 * 并在 detail 里把所有低于阈值的样本列出来，方便人工复核。
 */
async function contrastReport(cdp, limit) {
  return cdp.eval(`(() => {
    const parse = (value) => {
      const m = String(value || '').match(/rgba?\\(([^)]+)\\)/);
      if (!m) return null;
      const parts = m[1].split(',').map((n) => parseFloat(n));
      if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1 };
    };
    // 把 fg（可能半透明）合成到不透明底色 bg 上
    const blend = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });
    const lum = (c) => {
      const f = (v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const ratio = (a, b) => {
      const l1 = lum(a);
      const l2 = lum(b);
      const hi = Math.max(l1, l2);
      const lo = Math.min(l1, l2);
      return (hi + 0.05) / (lo + 0.05);
    };

    // 从元素往上收集背景，遇到不透明就停；顺带发现渐变/图片就放弃这个样本
    const backgroundOf = (el) => {
      const layers = [];
      let node = el;
      while (node && node.nodeType === 1) {
        const cs = getComputedStyle(node);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return { unknown: 'background-image' };
        const c = parse(cs.backgroundColor);
        if (c && c.a > 0) {
          layers.push(c);
          if (c.a >= 1) break;
        }
        node = node.parentElement;
      }
      const bodyColor = parse(getComputedStyle(document.body).backgroundColor);
      let base = bodyColor && bodyColor.a >= 1 ? bodyColor : { r: 0, g: 0, b: 0, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) base = blend(layers[i], base);
      return { color: base };
    };

    const hasDirectText = (el) => {
      for (const child of el.childNodes) {
        if (child.nodeType === 3 && String(child.nodeValue || '').trim().length >= 2) return String(child.nodeValue).trim();
      }
      return '';
    };

    const samples = [];
    let skipped = 0;
    const all = document.querySelectorAll('body *');
    for (const el of all) {
      if (el.closest('.sr-only') || el.getAttribute('aria-hidden') === 'true') continue;
      const text = hasDirectText(el);
      if (!text) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const fg = parse(cs.color);
      if (!fg) { skipped += 1; continue; }
      const bg = backgroundOf(el);
      if (bg.unknown) { skipped += 1; continue; }
      const size = parseFloat(cs.fontSize) || 0;
      const weight = Number(cs.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = large ? 3 : 4.5;
      const fgOnBg = blend(fg, bg.color);
      const r = ratio(fgOnBg, bg.color);
      samples.push({
        tag: String(el.tagName || '').toLowerCase(),
        id: el.id || '',
        cls: String(el.className || '').slice(0, 24),
        text: text.slice(0, 28),
        size: Math.round(size * 10) / 10,
        weight,
        ratio: Math.round(r * 100) / 100,
        need,
      });
    }
    const bad = samples.filter((s) => s.ratio < s.need).sort((a, b) => a.ratio - b.ratio);
    return {
      checked: samples.length,
      skipped,
      badCount: bad.length,
      worst: bad.slice(0, ${Number(limit) || 8}),
      min: samples.reduce((acc, s) => Math.min(acc, s.ratio), 99),
    };
  })()`);
}

/* ---------------- 主流程 ---------------- */

async function main() {
  if (!fs.existsSync(ELECTRON)) {
    console.error(`找不到 Electron 可执行文件：${ELECTRON}`);
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(userData, { recursive: true });

  // 先向系统要一个真正空闲的端口，再交给 Electron 的 --remote-debugging-port
  PORT = await pickFreePort();
  const logFd = fs.openSync(path.join(workDir, 'app.log'), 'a');
  console.log(`[验证] 隔离用户数据：${userData}`);
  console.log(`[验证] 调试端口：${PORT}`);

  // 与其它 Electron 类回归脚本一致：必须清掉 ELECTRON_RUN_AS_NODE，
  // 否则 Electron 退化成纯 Node 运行，main.js 启动即崩。
  // NYX_VERIFY=1：本仓库的调试旋钮在打包版里默认不认，验证时要显式放行。
  const childEnv = { ...process.env, NYX_USER_DATA: userData, NYX_VERIFY: '1' };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', logFd, logFd],
  });

  let shell = null;
  let settings = null;

  try {
    /* ---------- 外壳页面 ---------- */
    const shellTarget = await waitTarget((t) => t.url.endsWith('/index.html'), 40000);
    check('主窗口外壳页面出现', !!shellTarget, shellTarget && shellTarget.url);
    if (!shellTarget) throw new Error('主窗口未就绪，无法继续验证');

    shell = await new Cdp(shellTarget.webSocketDebuggerUrl).connect();
    await shell.send('Runtime.enable', {});

    let ready = false;
    for (let i = 0; i < 40 && !ready; i += 1) {
      ready = await shell
        .eval("!!(window.nyx && typeof window.nyx.openToolboxPane === 'function')")
        .catch(() => false);
      if (!ready) await sleep(250);
    }
    if (!ready) throw new Error('preload 未就绪，无法继续验证');

    // 等外壳把顶栏、标签、工具栏都渲染出来（标签是渲染进程里生成的）
    let shellTree = { rawCount: 0, nodes: [] };
    let shellAudit = auditAx([]);
    for (let i = 0; i < 40; i += 1) {
      shellTree = await readVisibleAxTree(shell);
      shellAudit = auditAx(shellTree.nodes);
      if (shellAudit.interactive.length >= 10) break;
      await sleep(250);
    }

    const shellAcc = createAuditAccumulator();
    addAudit(shellAcc, shellTree.nodes, shellAudit, '');

    check(
      '外壳：可访问性树可取',
      shellTree.nodes.length > 0,
      `完整节点 ${shellTree.rawCount} 个，暴露给读屏软件的 ${shellTree.nodes.length} 个`,
    );

    printHits('外壳无名控件', [...shellAcc.unnamed.values()]);
    check(
      '外壳：可交互控件都念得出名字',
      shellAcc.interactive.size > 0 && shellAcc.unnamed.size === 0,
      `可交互节点 ${shellAcc.interactive.size} 个，无名 ${shellAcc.unnamed.size} 个`,
    );

    /*
     * 「有名字」不等于「念得懂」：图标按钮的文字内容是符号（← → ⟳ ☆ ⇔ ✕），
     * Chromium 的名字计算里内容优先于 title，读屏会念「⟳」而不是「刷新」。
     * 这一项要求这类按钮显式给 aria-label，且名字得是词（至少两个汉字或字母）。
     */
    const glyphButtons = await shell.eval(`(() => {
      const list = [...document.querySelectorAll('button')].filter((b) => {
        const text = (b.textContent || '').trim();
        return text.length > 0 && text.length <= 2 && !/[A-Za-z0-9\\u4e00-\\u9fff]/.test(text);
      });
      return list.map((b) => ({
        id: b.id || '',
        text: (b.textContent || '').trim(),
        aria: (b.getAttribute('aria-label') || '').trim(),
        title: (b.getAttribute('title') || '').trim(),
      }));
    })()`);
    const glyphList = Array.isArray(glyphButtons) ? glyphButtons : [];
    const badGlyph = glyphList.filter((item) => !/[\u4e00-\u9fffA-Za-z]{2,}/.test(item.aria));
    printHits('外壳图标按钮没给念得懂的名字', badGlyph);
    check(
      '外壳：图标按钮念出的是词而不是符号（aria-label 必须给）',
      glyphList.length >= 5 && badGlyph.length === 0,
      `符号按钮 ${glyphList.length} 个，名字不合格 ${badGlyph.length} 个｜${glyphList.map((item) => `${item.text}→${item.aria || '(空)'}`).join('，')}`,
    );

    printHits('外壳「无角色却可聚焦」', [...shellAcc.focusableNone.values()]);    check(
      '外壳：没有「无角色却可聚焦」的节点',
      shellAcc.focusableNone.size === 0,
      `命中 ${shellAcc.focusableNone.size} 个`,
    );

    printHits('外壳非法标题', [...shellAcc.badHeadings.values()]);
    check(
      '外壳：有标题层级且 level 在 1–6',
      shellAcc.headings.size > 0 && shellAcc.badHeadings.size === 0,
      `标题 ${shellAcc.headings.size} 个（${describeLevels([...shellAcc.headings.values()])}），level 越界 ${shellAcc.badHeadings.size} 个`,
    );

    /* ---------- 键盘 Tab 焦点顺序（趁外壳还是前台视图时做） ---------- */
    const focusSteps = await keyboardWalk(shell, 5);
    const tabMoved = focusSteps.filter((s) => s.dom && !s.dom.isBody && !s.dom.seen);
    check(
      '外壳：连续 5 次 Tab 焦点顺序真实存在',
      focusSteps.length === 5 && tabMoved.length === 5,
      `5 次里 ${tabMoved.length} 次落到新的非 body 元素｜序列：${focusSteps.map((s) => s.label).join(' → ')}`,
    );

    const spoken = focusSteps.filter((s) => s.ax && !s.ax.ignored && s.ax.role && s.ax.role !== 'none' && s.ax.name.trim());
    printHits(
      '外壳焦点落点不可朗读',
      focusSteps
        .filter((s) => !(s.ax && !s.ax.ignored && s.ax.role && s.ax.role !== 'none' && s.ax.name.trim()))
        .map((s) => ({ role: s.ax ? s.ax.role : '(无)', name: s.ax ? s.ax.name : '(无)', backendDOMNodeId: null, section: `第 ${s.step} 次` })),
    );
    check(
      '外壳：每个 Tab 落点都有角色与名字',
      focusSteps.length === 5 && spoken.length === 5,
      `${spoken.length}/5 个落点可朗读｜${focusSteps.map((s) => `${s.ax ? s.ax.role : '?'}:${s.ax && s.ax.name ? s.ax.name : '(空)'}`).join(' → ')}`,
    );

    /* ---------- 键盘焦点必须有可见指示（WCAG 2.4.7） ---------- */
    const ring = await readFocusRing(shell);
    check(
      '外壳：键盘焦点的元素有可见焦点环（outline 或 box-shadow）',
      !!ring && ring.visible === true,
      ring && ring.missing ? '没有焦点元素' : JSON.stringify(ring),
    );

    /* ---------- 文字对比度：外壳只有顶栏，样本太少，这里只打印不作断言 ---------- */
    const shellContrast = await contrastReport(shell, 5);
    if (shellContrast) {
      console.log(
        `    [对比度] 外壳样本 ${shellContrast.checked} 个（跳过 ${shellContrast.skipped} 个算不准的），` +
          `最低 ${shellContrast.min}:1，低于阈值 ${shellContrast.badCount} 个——真正的正文在标签页里，下面在设置页上判。`,
      );
    }

    /* ---------- 打开设置页 ---------- */
    const gearOpen = await shell.eval(`(async () => {
      const btn = document.getElementById('btn-proxy');
      if (!btn) return { missing: true };
      btn.click();
      await new Promise((r) => setTimeout(r, 900));
      const snap = await window.nyx.getState();
      const mine = (snap.tabs || []).filter((t) => String(t.url || '').includes('/settings.html'));
      return { clicked: true, count: mine.length, active: !!(mine[0] && mine[0].active) };
    })()`);
    const settingsTarget = await waitTarget((t) => t.url.endsWith('/settings.html'), 20000);
    check(
      '设置页标签出现',
      !!settingsTarget && !!gearOpen && gearOpen.count === 1 && gearOpen.active === true,
      JSON.stringify({ target: settingsTarget && settingsTarget.url, tabs: gearOpen && gearOpen.count, active: gearOpen && gearOpen.active }),
    );
    if (!settingsTarget) throw new Error('设置页未就绪，无法继续验证');

    settings = await new Cdp(settingsTarget.webSocketDebuggerUrl).connect();
    await settings.send('Runtime.enable', {});

    // 等设置页初始化：分区导航、分区面板与卡片折叠增强都落地
    let settingsReady = false;
    for (let i = 0; i < 60 && !settingsReady; i += 1) {
      settingsReady = await settings
        .eval(`(() => {
          const nav = document.querySelectorAll('.nav-item[data-sec]').length;
          const panel = !!document.querySelector('.sec-panel[data-sec="appearance"] .sec-scroll');
          const cards = document.querySelectorAll('.info-card[data-fold-id]').length;
          return nav >= 10 && panel && cards >= 5;
        })()`)
        .catch(() => false);
      if (!settingsReady) await sleep(250);
    }
    if (!settingsReady) throw new Error('设置页未初始化完成，无法继续验证');

    /* ---------- 设置页：十个分区逐页读树再合并 ---------- */
    const sections = await settings.eval(
      `Array.from(document.querySelectorAll('.nav-item[data-sec]')).map((b) => ({ sec: b.getAttribute('data-sec'), label: (b.textContent || '').trim() }))`,
    );
    const settingsAcc = createAuditAccumulator();
    for (const item of Array.isArray(sections) ? sections : []) {
      const clicked = await settings
        .eval(`(() => { const btn = document.querySelector('.nav-item[data-sec="${item.sec}"]'); if (!btn) return false; btn.click(); return true; })()`)
        .catch(() => false);
      if (!clicked) continue;
      await sleep(420);
      const tree = await readVisibleAxTree(settings);
      const audit = auditAx(tree.nodes);
      addAudit(settingsAcc, tree.nodes, audit, item.label || item.sec);
      settingsAcc.sections.push({
        sec: item.label || item.sec,
        visible: tree.nodes.length,
        interactive: audit.interactive.length,
        unnamed: audit.unnamed.length,
      });
    }

    const sectionSummary = settingsAcc.sections.map((s) => `${s.sec}:${s.interactive}/${s.unnamed}`).join('、');
    console.log(`    [设置页] 分区逐个读树（可交互/无名）：${sectionSummary}`);

    check(
      '设置页：可访问性树可取',
      settingsAcc.visibleKeys.size > 0 && settingsAcc.sections.length >= 10,
      `${settingsAcc.sections.length} 个分区，合并去重后暴露给读屏软件的节点 ${settingsAcc.visibleKeys.size} 个`,
    );

    printHits('设置页无名控件', [...settingsAcc.unnamed.values()]);
    check(
      '设置页：可交互控件都念得出名字',
      settingsAcc.interactive.size > 0 && settingsAcc.unnamed.size === 0,
      `${settingsAcc.sections.length} 个分区合并后：可交互节点 ${settingsAcc.interactive.size} 个，无名 ${settingsAcc.unnamed.size} 个`,
    );

    printHits('设置页「无角色却可聚焦」', [...settingsAcc.focusableNone.values()]);
    check(
      '设置页：没有「无角色却可聚焦」的节点',
      settingsAcc.focusableNone.size === 0,
      `命中 ${settingsAcc.focusableNone.size} 个`,
    );

    printHits('设置页非法标题', [...settingsAcc.badHeadings.values()]);
    check(
      '设置页：有标题层级且 level 在 1–6',
      settingsAcc.headings.size > 0 && settingsAcc.badHeadings.size === 0,
      `标题 ${settingsAcc.headings.size} 个（${describeLevels([...settingsAcc.headings.values()])}），level 越界 ${settingsAcc.badHeadings.size} 个`,
    );

    /* ---------- 设置页文字对比度（这里才是正文密度最高的界面） ---------- */
    const contrast = await contrastReport(settings, 10);
    if (contrast && Array.isArray(contrast.worst)) {
      for (const item of contrast.worst) {
        console.log(
          `    [对比度] ${item.ratio}:1（要求 ${item.need}）｜${item.tag}${item.id ? `#${item.id}` : ''}` +
            `.${item.cls}｜${item.size}px/${item.weight}｜「${item.text}」`,
        );
      }
    }
    check(
      '设置页：可见文字对比度不低于 AA 阈值（正文 4.5、大字 3）',
      !!contrast && contrast.checked >= 30 && contrast.badCount === 0,
      JSON.stringify({
        checked: contrast && contrast.checked,
        skipped: contrast && contrast.skipped,
        badCount: contrast && contrast.badCount,
        min: contrast && contrast.min,
        worst: contrast && contrast.worst && contrast.worst.slice(0, 6),
      }),
    );

    /*
     * aria-expanded 是「折叠卡片」唯一的可访问状态。它有两类错误：
     * ① 挂在了不是按钮的东西上（读屏不会告诉你可以展开），或值写成 "yes"/"open" 这种非 true/false；
     * ② 值不跟着真实状态走——用户按了回车，视觉铺开了，读屏还念「已折叠」。
     * 所以这里不只查属性形状，还真按一次 Enter、一次空格，看 aria-expanded 与 .is-folded 有没有一起翻。
     */
    const expandShape = await settings.eval(`(() => {
      const list = [...document.querySelectorAll('[aria-expanded]')];
      const bad = [];
      for (const el of list) {
        const value = String(el.getAttribute('aria-expanded') || '');
        const role = String(el.getAttribute('role') || '').toLowerCase();
        const tag = el.tagName.toLowerCase();
        const isButton = tag === 'button' || role === 'button';
        if (!isButton || (value !== 'true' && value !== 'false')) {
          bad.push({
            tag,
            role,
            id: el.id || '',
            cls: String(el.className || '').split(' ')[0],
            value,
          });
        }
      }
      return { total: list.length, bad };
    })()`);
    const expandInfo = expandShape && typeof expandShape === 'object' ? expandShape : { total: 0, bad: [] };
    printHits('设置页 aria-expanded 形状不对', expandInfo.bad || []);
    check(
      '设置页：aria-expanded 只挂在按钮上，值只能是 true/false',
      expandInfo.total >= 5 && (expandInfo.bad || []).length === 0,
      `带 aria-expanded 的元素 ${expandInfo.total} 个，不合格 ${(expandInfo.bad || []).length} 个`,
    );

    /*
     * 按键之前先开焦点仿真：窗口不在前台时 document.hasFocus() 是 false，
     * head.focus() 不生效（activeElement 停在原地），后续按 Enter 也就不会命中监听。
     * 另外只能挑「当前可见分区」里的卡片头——收起的卡片在 display:none 的 section 里，压根不可聚焦。
      */
    await settings.send('Emulation.setFocusEmulationEnabled', { enabled: true });

    const foldState = async () =>
      settings.eval(`(() => {
        const heads = [...document.querySelectorAll('.info-card[data-fold-id] > .info-head.fold-head')]
          .filter((h) => h.offsetParent !== null);
        const head = heads[0];
        const card = head ? head.parentElement : null;
        if (!card) return null;
        return {
          id: card.dataset.foldId || '',
          folded: card.classList.contains('is-folded'),
          expanded: head.getAttribute('aria-expanded'),
          focused: document.activeElement === head,
        };
      })()`);

    const keyOnFold = async (key, code, vk, text) => {
      const focused = await settings.eval(`(() => {
        const heads = [...document.querySelectorAll('.info-card[data-fold-id] > .info-head.fold-head')]
          .filter((h) => h.offsetParent !== null);
        const head = heads[0];
        if (!head) return { ok: false, reason: '没有可见的卡片头' };
        head.focus();
        return { ok: document.activeElement === head, id: (head.parentElement || {}).dataset ? head.parentElement.dataset.foldId : '' };
      })()`);
      if (!focused || focused.ok !== true) return { ok: false, focus: focused };
      await settings.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        text,
      });
      await settings.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      });
      await sleep(400);
      const state = await foldState();
      return { ok: true, focus: focused, state };
    };

    const before = await foldState();
    const enter = await keyOnFold('Enter', 'Enter', 13, '\r');
    const space = await keyOnFold(' ', 'Space', 32, ' ');
    const flipOnce =
      !!before &&
      enter.ok === true &&
      before.folded !== enter.state.folded &&
      enter.state.expanded === (enter.state.folded ? 'false' : 'true');
    const flipTwice =
      enter.ok === true &&
      space.ok === true &&
      enter.state.folded !== space.state.folded &&
      space.state.expanded === (space.state.folded ? 'false' : 'true');
    check(
      '设置页：Enter 与空格都能展开/收起，aria-expanded 跟着真实状态走',
      flipOnce && flipTwice,
      JSON.stringify({ before, enter, space, flipOnce, flipTwice }),
    );

    /* ---------- 页面脚本异常 ---------- */
    const shellErrors = shell.exceptions();
    check('外壳无未捕获脚本异常', shellErrors.length === 0, shellErrors.slice(0, 3).join(' | '));

    const settingsErrors = settings.exceptions();
    check('设置页无未捕获脚本异常', settingsErrors.length === 0, settingsErrors.slice(0, 3).join(' | '));
  } catch (err) {
    check('验证流程未中断', false, err && err.message);
  } finally {
    try {
      if (shell) shell.close();
      if (settings) settings.close();
    } catch {
      /* 忽略 */
    }
    // 等 taskkill 真正返回再删目录：Windows 上子进程还没退干净时 userdata 里的缓存文件删不掉
    const killed = await new Promise((resolve) => {
      let killer = null;
      try {
        // 只按本进程的 PID 杀（红线：不按进程名杀 electron.exe）
        killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        resolve(false);
        return;
      }
      const done = () => resolve(true);
      killer.on('exit', done);
      killer.on('error', () => resolve(false));
      setTimeout(done, 5000);
    });
    if (!killed) {
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
    }
    await sleep(1200);
    // 再给文件句柄一点时间：force + 重试，删不掉就等一会儿再来一次，不让临时目录攒在 %TEMP%
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
      } catch {
        /* 下一轮再试 */
      }
      if (!fs.existsSync(workDir)) break;
      await sleep(700);
    }
    if (fs.existsSync(workDir)) console.log(`[验证] 临时目录没能删干净（可手工清理）：${workDir}`);

    const failed = checks.filter((c) => !c.pass);
    console.log('');
    console.log(`[验证] 共 ${checks.length} 项，通过 ${checks.length - failed.length} 项，失败 ${failed.length} 项`);
    if (failed.length) {
      for (const f of failed) console.log(`  · 失败项：${f.name}｜${f.detail}`);
      process.exitCode = 1;
    } else {
      console.log('[验证] 全部通过：外壳与设置页的可访问性树、焦点顺序符合预期');
    }
  }
}

main();
