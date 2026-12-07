'use strict';

/**
 * `src/core/env-knobs.js`（调试旋钮的打包门控，审计 P1-3）回归。
 *
 * 纯 Node，不启动 Electron：判定逻辑是纯函数，所以「打包后还认不认」可以直接断言。
 * 另一半是接线守卫：`src/main.js` 与 `src/mcp/server.js` 里不许再出现 `process.env.NYX_`，
 * 否则以后有人加个新旋钮，绕开门控也照样能改打包版的行为，而文档还在说"打包后不认"。
 */

const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const knobsLib = require(path.join(ROOT, 'src', 'core', 'env-knobs.js'));

const ALL_NAMES = knobsLib.listKnobs().map((knob) => knob.name);

/** 所有旋钮都给个值，用来验证"打包后一个都不认" */
function fullEnv() {
  const env = {};
  for (const name of ALL_NAMES) env[name] = '1';
  env.NYX_MEDIA_SAVE_DIR = 'C:\\should-not-be-used';
  env.NYX_TOKEN = 'secret-token-value';
  delete env.NYX_VERIFY; // 单独测，避免顺手把门打开
  return env;
}

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, message: err && err.message ? err.message : String(err) });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message ? err.message : err}`);
  }
}

/* --------------------------- 判定与读取 --------------------------- */

check('未打包时放行：read 返回真实值，has 为真', () => {
  const env = { NYX_MAX_TABS: '20', NYX_MEDIA_SAVE_DIR: 'D:\\tmp' };
  const knobs = knobsLib.createKnobs({ isPackaged: false, env });
  assert.strictEqual(knobs.allowed, true);
  assert.strictEqual(knobs.reason, 'not-packaged');
  assert.strictEqual(knobs.read('NYX_MAX_TABS'), '20');
  assert.strictEqual(knobs.has('NYX_MEDIA_SAVE_DIR'), true);
});

check('打包后一个都不认：21 个名字 read 全为空串、has 全为 false', () => {
  const env = fullEnv();
  const knobs = knobsLib.createKnobs({ isPackaged: true, env });
  assert.strictEqual(knobs.allowed, false);
  assert.strictEqual(knobs.reason, 'packaged-blocked');
  assert.strictEqual(ALL_NAMES.length, 21, `旋钮表应恰好 21 项，实际 ${ALL_NAMES.length}`);
  for (const name of ALL_NAMES) {
    assert.strictEqual(knobs.read(name), '', `${name} 在打包版里必须读到空串`);
    assert.strictEqual(knobs.has(name), false, `${name} 在打包版里必须视为未设置`);
  }
});

check('打包 + NYX_VERIFY=1 放行（验收运行）', () => {
  const env = fullEnv();
  env.NYX_VERIFY = '1';
  env.NYX_TAB_SLEEP_MS = '1000';
  const knobs = knobsLib.createKnobs({ isPackaged: true, env });
  assert.strictEqual(knobs.allowed, true);
  assert.strictEqual(knobs.reason, 'verify-run');
  assert.strictEqual(knobs.read('NYX_TAB_SLEEP_MS'), '1000');
});

check('NYX_VERIFY 只认 "1"：写成 0 / true / yes 都不放行', () => {
  for (const value of ['0', 'true', 'yes', '']) {
    const knobs = knobsLib.createKnobs({ isPackaged: true, env: { NYX_VERIFY: value, NYX_MAX_TABS: '9' } });
    assert.strictEqual(knobs.allowed, false, `NYX_VERIFY=${value} 不应放行`);
    assert.strictEqual(knobs.read('NYX_MAX_TABS'), '');
  }
});

check('空串等于没设置：has 为 false、read 为空', () => {
  const knobs = knobsLib.createKnobs({ isPackaged: false, env: { NYX_TAB_SLEEP_MS: '' } });
  assert.strictEqual(knobs.has('NYX_TAB_SLEEP_MS'), false);
  assert.strictEqual(knobs.read('NYX_TAB_SLEEP_MS'), '');
});

check('未知名字不会被伪造出来：read 为空、不在 active 里', () => {
  const knobs = knobsLib.createKnobs({ isPackaged: false, env: { NYX_NOT_A_KNOB: 'x' } });
  assert.strictEqual(knobs.read('NYX_NOT_A_KNOB'), '');
  assert.ok(!knobs.active().some((item) => item.name === 'NYX_NOT_A_KNOB'));
});

check('active() 只列 app 作用域、顺序与 KNOBS 一致', () => {
  const knobs = knobsLib.createKnobs({ isPackaged: false, env: fullEnv() });
  const names = knobs.active().map((item) => item.name);
  const expected = knobsLib
    .listKnobs()
    .filter((knob) => knob.scope === 'app' && knob.name !== 'NYX_VERIFY')
    .map((knob) => knob.name);
  assert.deepStrictEqual(names, expected);
  assert.strictEqual(names.includes('NYX_TOKEN'), false, 'NYX_TOKEN 只影响 MCP 进程，不应计入浏览器生效项');
  assert.strictEqual(names.includes('NYX_API_HOST'), false);
});

check('打包后 active() 为空（界面上的数字必须是 0）', () => {
  const knobs = knobsLib.createKnobs({ isPackaged: true, env: fullEnv() });
  assert.deepStrictEqual(knobs.active(), []);
  assert.strictEqual(knobs.describe().activeCount, 0);
});

check('敏感项脱敏：NYX_TOKEN 的值不出现在 active / describe 里', () => {
  const env = fullEnv();
  env.NYX_VERIFY = '1';
  const knobs = knobsLib.createKnobs({ isPackaged: true, env });
  const text = JSON.stringify(knobs.describe());
  assert.ok(!text.includes('secret-token-value'), 'token 明文泄漏进了诊断载荷');
  assert.ok(knobsLib.maskValue('NYX_TOKEN', 'secret-token-value').includes('已隐藏'));
});

check('describe() 计数与 mcpOnly 名单对得上', () => {
  const knobs = knobsLib.createKnobs({ isPackaged: false, env: { NYX_MAX_TABS: '5', NYX_HOME_URL: 'https://example.com' } });
  const payload = knobs.describe();
  assert.strictEqual(payload.total, 21);
  assert.strictEqual(payload.activeCount, 2);
  assert.strictEqual(payload.entries.length, 2);
  assert.deepStrictEqual(payload.mcpOnly.map((item) => item.name), ['NYX_TOKEN', 'NYX_API_HOST']);
});

check('maskValue 截断长值、保留短值', () => {
  assert.strictEqual(knobsLib.maskValue('NYX_HOME_URL', 'https://a.example'), 'https://a.example');
  const long = 'x'.repeat(400);
  const masked = knobsLib.maskValue('NYX_HOME_URL', long);
  assert.ok(masked.length <= 120, `截断后不该超过 120 字，实际 ${masked.length}`);
  assert.ok(masked.endsWith('…'));
});

check('listKnobs 是副本：改它不影响下一次读取', () => {
  const first = knobsLib.listKnobs();
  first[0].what = '被改坏了';
  first.push({ name: 'NYX_FAKE', scope: 'app', what: '假的' });
  const second = knobsLib.listKnobs();
  assert.strictEqual(second.length, 21);
  assert.notStrictEqual(second[0].what, '被改坏了');
});

check('旋钮表自身自洽：名字唯一、都以 NYX_ 开头、scope 合法', () => {
  const list = knobsLib.listKnobs();
  const seen = new Set();
  for (const knob of list) {
    assert.ok(knob.name.startsWith('NYX_'), `${knob.name} 不是 NYX_ 前缀`);
    assert.ok(!seen.has(knob.name), `${knob.name} 重复`);
    seen.add(knob.name);
    assert.ok(knob.scope === 'app' || knob.scope === 'mcp', `${knob.name} 的 scope 不合法`);
    assert.ok(typeof knob.what === 'string' && knob.what.length > 0, `${knob.name} 缺少说明`);
  }
});

check('静态守卫：env-knobs.js 不读盘、不联网、不碰环境变量', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'core', 'env-knobs.js'), 'utf8');
  assert.strictEqual(/require\(/.test(source), false, 'env-knobs.js 必须零 require');
  assert.strictEqual(/process\.env/.test(source), false, 'env-knobs.js 不应直接读 process.env');
  assert.strictEqual(/\bfetch\s*\(/.test(source), false);
});

/* ------------------------------ 接线守卫 ------------------------------ */

check('主进程不再直读 process.env.NYX_，且闸门建得比第一个旋钮早', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  const direct = source.match(/process\.env\.NYX_[A-Z_]+/g) || [];
  assert.deepStrictEqual(direct, [], `src/main.js 里还有直读：${direct.join(', ')}`);
  assert.ok(/createKnobs\(\{\s*isPackaged:\s*app\.isPackaged/.test(source), 'main.js 必须用 app.isPackaged 建闸门');
  const gateAt = source.indexOf('createKnobs({ isPackaged: app.isPackaged');
  const firstUse = source.indexOf("knobs.read('NYX_USER_DATA')");
  assert.ok(gateAt > 0 && firstUse > gateAt, '闸门必须建在第一次使用旋钮之前（否则隔离 userData 会漏）');
});

check('主进程有诊断 IPC 与诊断页四件套', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  assert.ok(main.includes("ipcMain.handle('nyx:diagnostics:knobs'"), '缺少 nyx:diagnostics:knobs');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
  assert.ok(preload.includes("invoke('nyx:diagnostics:knobs')"), 'preload 没暴露 diagnosticsKnobs');
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.html'), 'utf8');
  for (const id of ['knobs-badge', 'knobs-list', 'knobs-status', 'btn-knobs-refresh']) {
    assert.ok(html.includes(`id="${id}"`), `settings.html 缺少 #${id}`);
  }
  const settings = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.js'), 'utf8');
  assert.ok(/function loadKnobs\(/.test(settings), 'settings.js 缺少 loadKnobs');
  assert.ok(/section === 'diagnostics'[\s\S]{0,220}loadKnobs\(\)/.test(settings), '进入诊断分区时必须调用 loadKnobs');
});

check('MCP 进程也过同一道门，且注释写明它为何按未打包处理', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'mcp', 'server.js'), 'utf8');
  const direct = source.match(/process\.env\.NYX_[A-Z_]+/g) || [];
  assert.deepStrictEqual(direct, [], `src/mcp/server.js 里还有直读：${direct.join(', ')}`);
  assert.ok(source.includes('createKnobs({ isPackaged: false'), 'MCP 进程应按未打包语义建闸门');
  assert.ok(source.includes('不是安装包托管的一部分'), '必须写明为何这里不做打包判断');
});

check('两个语言包都有这批键，且键集合一致', () => {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'zh-CN.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'en-US.json'), 'utf8'));
  const keys = [
    'settings.card.debugKnobs',
    'settings.body.debugKnobsHint',
    'settings.dynamic.knobsReadFailed',
    'settings.dynamic.knobsBlocked',
    'settings.dynamic.knobsActiveCount',
    'settings.dynamic.knobsIdle',
    'settings.dynamic.knobsBlockedLine',
    'settings.dynamic.knobsIdleLine',
    'settings.dynamic.knobsReasonBlocked',
    'settings.dynamic.knobsReasonVerify',
    'settings.dynamic.knobsReasonDev',
    'settings.dynamic.knobsMcpOnly',
  ];
  for (const key of keys) {
    assert.ok(typeof zh[key] === 'string' && zh[key], `zh-CN 缺少 ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key], `en-US 缺少 ${key}`);
    assert.strictEqual(/[\u4e00-\u9fff]/.test(en[key]), false, `${key} 的英文里混了中文`);
  }
  assert.deepStrictEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '两个语言包的键集合不一致');
});

const total = passed + failures.length;
console.log('');
console.log(`调试旋钮门控回归：共 ${total} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const item of failures) console.log(`  - ${item.name}：${item.message}`);
  process.exitCode = 1;
}
