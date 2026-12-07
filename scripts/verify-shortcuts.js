'use strict';

/**
 * 快捷键可绑回归（1.22 M3 T3.2）。
 *
 * 两层：
 *   1) 纯函数层：src/core/shortcut-prefs.js 把"能不能填"判掉——全局快捷键注册失败是静默的，
 *      填了保留组合界面会显示"设置成功"但按下去毫无反应，所以必须在纯函数里先拦住。
 *   2) 静态接线层：设置页 → preload → 主进程 → 重新注册 → 托盘菜单跟着变，一段都不能断。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

const prefs = require(path.join(ROOT, 'src/core/shortcut-prefs.js'));

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push({ name, message: err.message });
    console.log(`  ✘ ${name}`);
    console.log(`      ${err.message}`);
  }
}

console.log('快捷键可绑回归');

/* ---------------- 一、能不能填（纯函数） ---------------- */

check('空串＝用默认，不算错（用户没改过）', () => {
  const r = prefs.normalizeAccelerator('');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.isDefault, true);
  assert.strictEqual(r.accelerator, '');
});

check('非字符串（null / undefined / 数字）一律按默认处理，不抛错', () => {
  for (const v of [null, undefined, 42, {}, []]) {
    const r = prefs.normalizeAccelerator(v);
    assert.strictEqual(r.ok, true, `${String(v)} 应视为默认`);
    assert.strictEqual(r.isDefault, true);
  }
});

check('小写写法归一成 Electron Accelerator：ctrl+shift+q', () => {
  assert.strictEqual(prefs.normalizeAccelerator('ctrl+shift+q').accelerator, 'CommandOrControl+Shift+Q');
});

check('别名归一：control / cmd 都算 Ctrl', () => {
  assert.strictEqual(prefs.normalizeAccelerator('control+x').accelerator, 'CommandOrControl+X');
  assert.strictEqual(prefs.normalizeAccelerator('cmd+x').accelerator, 'CommandOrControl+X');
});

check('主键大小写不敏感：Ctrl+Shift+Q 与 ctrl+shift+q 等价', () => {
  assert.strictEqual(prefs.normalizeAccelerator('Ctrl+Shift+Q').accelerator, 'CommandOrControl+Shift+Q');
});

check('重复修饰键去重：ctrl+ctrl+x → CommandOrControl+X', () => {
  assert.strictEqual(prefs.normalizeAccelerator('ctrl+ctrl+x').accelerator, 'CommandOrControl+X');
});

check('F1–F24 可以单独成键（不抢普通字符键）', () => {
  assert.strictEqual(prefs.normalizeAccelerator('F11').accelerator, 'F11');
  assert.strictEqual(prefs.normalizeAccelerator('f24').accelerator, 'F24');
});

check('普通键不许裸填：会写「修饰键 + 主键」', () => {
  const r = prefs.normalizeAccelerator('Q');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'NOT_ENOUGH');
  assert.match(r.reason, /修饰键 \+ 主键/);
});

check('字母数字都必须带修饰键（单独一个键会把它从系统里抢走）', () => {
  assert.strictEqual(prefs.normalizeAccelerator('1').code, 'NOT_ENOUGH');
  assert.strictEqual(prefs.normalizeAccelerator('space').code, 'NOT_ENOUGH');
});

check('系统保留组合被点名拒绝：Ctrl+Alt+Delete', () => {
  const r = prefs.normalizeAccelerator('Ctrl+Alt+Delete');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'RESERVED');
  assert.match(r.reason, /Ctrl\+Alt\+Delete/);
});

check('Alt+F4 与 Ctrl+Shift+Esc 属系统，注册不上，直接拒', () => {
  assert.strictEqual(prefs.normalizeAccelerator('alt+f4').code, 'RESERVED');
  assert.strictEqual(prefs.normalizeAccelerator('ctrl+shift+esc').code, 'RESERVED');
});

check('带 Win 键的组合归系统，拒掉', () => {
  assert.strictEqual(prefs.normalizeAccelerator('super+x').code, 'RESERVED');
});

check('标签页快捷键留给标签页：Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+W / Ctrl+T', () => {
  for (const combo of ['ctrl+tab', 'ctrl+shift+tab', 'ctrl+w', 'ctrl+t']) {
    const r = prefs.normalizeAccelerator(combo);
    assert.strictEqual(r.ok, false, `${combo} 应被拒`);
    assert.strictEqual(r.code, 'RESERVED', `${combo} 应是 RESERVED`);
  }
});

check('认不出的主键 → BAD_KEY，原因里带着原文', () => {
  const r = prefs.normalizeAccelerator('ctrl+shift+foo');
  assert.strictEqual(r.code, 'BAD_KEY');
  assert.match(r.reason, /foo/);
});

check('认不出的修饰键 → BAD_MODIFIER（ctrl+shift+q+z 里那个 q）', () => {
  const r = prefs.normalizeAccelerator('ctrl+shift+q+z');
  assert.strictEqual(r.code, 'BAD_MODIFIER');
  assert.match(r.reason, /q/);
});

check('修饰键太多 → TOO_MANY（最多三个 + 主键）', () => {
  assert.strictEqual(prefs.normalizeAccelerator('ctrl+alt+shift+super+x').code, 'TOO_MANY');
});

check('describeAccelerator 给人看：CommandOrControl → Ctrl，加号带空格', () => {
  assert.strictEqual(prefs.describeAccelerator('CommandOrControl+Shift+X'), 'Ctrl + Shift + X');
  assert.strictEqual(prefs.describeAccelerator(''), '');
});

/* ---------------- 二、接线（静态） ---------------- */

const main = read('src/main.js');
const preload = read('src/preload.js');
const settingsHtml = read('src/renderer/settings.html');
const settingsJs = read('src/renderer/settings.js');
const uiStore = read('src/core/ui-store.js');
const verifyAll = read('scripts/verify-all.js');

check('主进程：校验模块被引入，且自定义键优先、默认键兜底', () => {
  assert.match(main, /require\('\.\/core\/shortcut-prefs'\)/);
  assert.match(main, /function customShortcutAccelerator\(/);
  assert.match(main, /custom\.accelerator \|\| PANIC_SHORTCUT/);
  assert.match(main, /custom\.accelerator \|\| AGENT_STOP_SHORTCUT/);
});

check('主进程：改键后先注销再重注册，最后重画托盘菜单', () => {
  const fn = main.slice(main.indexOf('function applyShortcutPrefs('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const unreg = body.indexOf('globalShortcut.unregisterAll()');
  const panic = body.indexOf('registerPanicShortcut()');
  const stop = body.indexOf('registerAgentStopShortcut()');
  const tray = body.indexOf('refreshTrayMenu()');
  assert.ok(unreg > 0 && panic > unreg && stop > panic && tray > stop, '顺序必须是 注销 → 清场 → 急停 → 托盘');
  assert.match(main, /function trayMenuTemplate\(/);
  assert.match(main, /runtime\.tray\.setContextMenu\(Menu\.buildFromTemplate\(trayMenuTemplate\(\)\)\)/);
});

check('主进程：set 先按纯函数校验，再落偏好，失败把原因原样回给界面', () => {
  assert.match(main, /ipcMain\.handle\('nyx:shortcuts:get'/);
  const fn = main.slice(main.indexOf("ipcMain.handle('nyx:shortcuts:set'"));
  const body = fn.slice(0, fn.indexOf('\n  });'));
  assert.match(body, /shortcutPrefs\.normalizeAccelerator\(body\[field\]\)/);
  assert.match(body, /return \{ ok: false, field, error: parsed\.reason \}/);
  assert.match(body, /runtime\.uiStore\.set\(key, value\)/);
  assert.match(body, /applyShortcutPrefs\(\)/);
});

check('偏好项存在且默认空串（空串＝没改过，用默认键）', () => {
  assert.match(uiStore, /panicShortcut: '',/);
  assert.match(uiStore, /agentStopShortcut: '',/);
});

check('preload 两个接口都在（设置页只能通过桥提交意图）', () => {
  assert.match(preload, /shortcutsGet: \(\) => ipcRenderer\.invoke\('nyx:shortcuts:get'\)/);
  assert.match(preload, /shortcutsSet: \(payload\) => ipcRenderer\.invoke\('nyx:shortcuts:set', payload \|\| \{\}\)/);
});

check('设置页有输入框、保存/恢复默认按钮与生效徽标', () => {
  for (const id of ['pref-panic-shortcut', 'pref-agent-stop-shortcut', 'btn-shortcuts-save', 'btn-shortcuts-reset', 'shortcuts-state']) {
    assert.ok(settingsHtml.includes(`id="${id}"`), `缺 ${id}`);
  }
});

check('设置页：读状态、渲染"想要的 vs 实际生效的"、保存后重画', () => {
  assert.match(settingsJs, /async function loadShortcuts\(/);
  assert.match(settingsJs, /async function saveShortcuts\(/);
  assert.match(settingsJs, /function renderShortcuts\(/);
  assert.match(settingsJs, /shortcutsPanicEffective/);
  assert.match(settingsJs, /shortcutsStopEffective/);
  assert.match(settingsJs, /settleInit\('快捷键', 8000, loadShortcuts\)/);
});

check('两个语言包的快捷键文案齐全（缺一个就是英文界面里蹦中文）', () => {
  const zh = JSON.parse(read('src/locales/zh-CN.json').replace(/^\uFEFF/, ''));
  const en = JSON.parse(read('src/locales/en-US.json').replace(/^\uFEFF/, ''));
  const keys = Object.keys(zh).filter((key) => /shortcut|Shortcut/.test(key));
  assert.ok(keys.length >= 12, `快捷键相关键应 ≥ 12，实际 ${keys.length}`);
  for (const key of keys) assert.ok(key in en, `英文包缺 ${key}`);
});

check('verify-all 收进了这一步', () => {
  assert.match(verifyAll, /script: 'verify-shortcuts\.js'/);
});

console.log(`\n共 ${passed + failures.length} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const f of failures) console.log(`  ✘ ${f.name}: ${f.message}`);
  process.exit(1);
}
