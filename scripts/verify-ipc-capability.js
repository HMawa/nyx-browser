'use strict';

/**
 * `src/core/ipc-capability.js`（IPC 能力分级，安全审计 P1-2）回归。
 *
 * 纯 Node，不启动 Electron：分级判定是纯函数，可以直接断言。
 * 最关键的一条是**交叉校验**：把每个 preload 文件里真实出现过的通道，按它所在窗口的角色
 * 过一遍判定，必须全部放行——否则"加了分级"就等于"打断功能"。
 * 反过来再钉死几条必须拒的：网页标签调 agent、浮层调更新安装、认不出出处的页面调任何东西。
 */

const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const cap = require(path.join(ROOT, 'src', 'core', 'ipc-capability.js'));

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

const PAGE = cap.PAGE_CHANNELS;

function allowed(channel, role) {
  return cap.decideIpcCapability({ channel, role }).ok === true;
}

function denial(channel, role) {
  const verdict = cap.decideIpcCapability({ channel, role });
  assert.strictEqual(verdict.ok, false, `${role} 不该能调 ${channel}`);
  return verdict;
}

function readSource(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

/** 从 preload 里抠出它真正会发的通道（只认静态字符串，动态拼接的通道对 shell 是全放行）。 */
function channelsOf(relative) {
  const source = readSource(relative);
  const found = new Set();
  const re = /ipcRenderer\s*\.\s*(?:invoke|send|sendSync)\s*\(\s*'([^']+)'/g;
  let match = re.exec(source);
  while (match) {
    found.add(match[1]);
    match = re.exec(source);
  }
  return found;
}

/* --------------------------- 出处识别 --------------------------- */

check('renderer 下的页面按文件名认角色（外壳 / 应用页 / 浮层）', () => {
  const prefix = 'file:///C:/Nyx-src/src/renderer/';
  assert.strictEqual(cap.roleFromUrl(`${prefix}index.html`), 'shell');
  assert.strictEqual(cap.roleFromUrl(`${prefix}start.html`), 'app');
  assert.strictEqual(cap.roleFromUrl(`${prefix}settings.html`), 'app');
  assert.strictEqual(cap.roleFromUrl(`${prefix}downloads.html`), 'downloads');
  assert.strictEqual(cap.roleFromUrl(`${prefix}more-menu.html`), 'more-menu');
  assert.strictEqual(cap.roleFromUrl(`${prefix}bm-folder.html`), 'bm-folder');
  assert.strictEqual(cap.roleFromUrl(`${prefix}bm-menu.html`), 'bm-menu');
  assert.strictEqual(cap.roleFromUrl(`${prefix}bm-manage.html`), 'bm-manage');
  assert.strictEqual(cap.roleFromUrl(`${prefix}addr-suggest.html`), 'addr-suggest');
  assert.strictEqual(cap.roleFromUrl(`${prefix}onboard.html`), 'onboard');
  assert.strictEqual(cap.roleFromUrl(`${prefix}transition.html`), 'transition');
  assert.strictEqual(cap.roleFromUrl(`${prefix}security-probe.html`), 'probe');
  assert.strictEqual(cap.roleFromUrl(`${prefix}blank.html`), 'transition');
});

check('带查询串 / 哈希 / 大小写不同的文件名照样认得出来', () => {
  assert.strictEqual(cap.roleFromUrl('file:///C:/x/renderer/downloads.html?tab=1#top'), 'downloads');
  assert.strictEqual(cap.roleFromUrl('file:///C:/x/renderer/Settings.html'), 'app');
  assert.strictEqual(cap.roleFromUrl('file:///C:/x/renderer/%E4%B8%AD%E6%96%87.html'), 'unknown');
});

check('网页（含 chrome-extension）算标签页，空串与认不出的本地页面不算', () => {
  assert.strictEqual(cap.roleFromUrl('https://example.com/a'), 'tab');
  assert.strictEqual(cap.roleFromUrl('http://127.0.0.1:8080/'), 'tab');
  assert.strictEqual(cap.roleFromUrl('chrome-extension://abc/popup.html'), 'tab');
  assert.strictEqual(cap.roleFromUrl(''), 'unknown');
  assert.strictEqual(cap.roleFromUrl(null), 'unknown');
  assert.strictEqual(cap.roleFromUrl('不是地址'), 'unknown');
  assert.strictEqual(cap.roleFromUrl('file:///C:/x/renderer/whatever.html'), 'unknown');
  assert.strictEqual(cap.roleFromUrl('file:///C:/x/renderer/'), 'unknown');
});

/* --------------------------- 网页标签 --------------------------- */

check('网页标签只能调页面上下文那 6 个通道', () => {
  for (const channel of PAGE) assert.ok(allowed(channel, 'tab'), `标签页应该能调 ${channel}`);
  assert.strictEqual(PAGE.length, 6);
});

check('网页标签调 agent / 更新 / 工具箱 / 代理一律拒，且给出中文原因', () => {
  for (const channel of [
    'nyx:agent:status',
    'nyx:agent:stop',
    'nyx:update:install',
    'nyx:tb:console-eval',
    'nyx:proxy:start',
    'nyx:media:start',
    'nyx:diagnostics:export',
    'nyx:vault:list',
  ]) {
    const verdict = denial(channel, 'tab');
    assert.strictEqual(verdict.code, 'CAP_NOT_ALLOWED');
    assert.ok(/[\u4e00-\u9fff]/.test(verdict.error), `${channel} 的拒绝原因要写中文`);
  }
});

/* --------------------------- 外壳与应用页 --------------------------- */

check('外壳与设置页能调界面用的通道', () => {
  for (const channel of [
    'nyx:agent:status',
    'nyx:update:install',
    'nyx:tb:console-eval',
    'nyx:proxy:start',
    'nyx:media:start',
    'nyx:diagnostics:knobs',
    'nyx:get-state',
    'nyx:i18n:state',
  ]) {
    assert.ok(allowed(channel, 'shell'), `外壳应该能调 ${channel}`);
    assert.ok(allowed(channel, 'app'), `设置页应该能调 ${channel}`);
  }
});

check('外壳与设置页不能调"只给网页标签"的密码库与表单通道', () => {
  for (const channel of PAGE) {
    const verdict = denial(channel, 'shell');
    assert.strictEqual(verdict.code, 'CAP_PAGE_ONLY');
    assert.ok(/[\u4e00-\u9fff]/.test(verdict.error));
  }
});

/* --------------------------- 浮层 --------------------------- */

check('下载中心只能调下载那几条，调更新安装被拒', () => {
  assert.ok(allowed('nyx:downloads:list', 'downloads'));
  assert.ok(allowed('nyx:downloads:reveal', 'downloads'));
  assert.ok(allowed('nyx:i18n:state', 'downloads'));
  const verdict = denial('nyx:update:install', 'downloads');
  assert.strictEqual(verdict.code, 'CAP_NOT_ALLOWED');
  assert.ok(/下载中心/.test(verdict.error), '拒绝原因里要写清是哪个界面');
});

check('地址栏建议浮层只能调 nyx:as:* 与它自己用的几条', () => {
  assert.ok(allowed('nyx:as:pick', 'addr-suggest'));
  assert.ok(allowed('nyx:as:pinned', 'addr-suggest'));
  assert.ok(allowed('nyx:tabs:activate-by-url', 'addr-suggest'));
  denial('nyx:tb:list', 'addr-suggest');
  denial('nyx:agent:stop', 'addr-suggest');
});

check('收藏夹三个浮层各自只放自己那一小块', () => {
  assert.ok(allowed('nyx:bookmarks:folder-pick', 'bm-folder'));
  denial('nyx:bookmarks:list', 'bm-folder');
  assert.ok(allowed('nyx:bm:menu-navigate', 'bm-menu'));
  denial('nyx:bm:manage-close', 'bm-menu');
  assert.ok(allowed('nyx:bm:manage-close', 'bm-manage'));
  assert.ok(allowed('nyx:bookmarks:remove-many', 'bm-manage'));
  denial('nyx:bookmarks:remove', 'bm-manage');
  assert.ok(allowed('nyx:more:pick', 'more-menu'));
  denial('nyx:update:check', 'more-menu');
});

check('切换动画 / 自检页本来没有 IPC 面，一律拒', () => {
  for (const role of ['transition', 'probe']) {
    for (const channel of ['nyx:onboard:finish', 'nyx:security:probe', 'nyx:get-state']) {
      const verdict = denial(channel, role);
      assert.strictEqual(verdict.code, 'CAP_NOT_ALLOWED');
    }
  }
});

check('首装引导只放它自己那几条（P1-1 之后它有自己的窄 preload）', () => {
  // 审计 P1-1 之前 onboard 窗口挂的是主 preload（241 条），页面脚本却只调这几条；
  // 漏掉 onboardFinish/onboardState 会让"点全部默认"永远关不掉窗口（真机 e2e 抓到过一次）。
  // P1-1 之后它换成 src/renderer/onboard-preload.js（4 条），允许面保持不变。
  assert.ok(allowed('nyx:onboard:finish', 'onboard'));
  assert.ok(allowed('nyx:onboard:state', 'onboard'));
  assert.ok(allowed('nyx:get-state', 'onboard'));
  assert.ok(allowed('nyx:i18n:state', 'onboard'));
  const blocked = denial('nyx:update:install', 'onboard');
  assert.strictEqual(blocked.code, 'CAP_NOT_ALLOWED');
  denial('nyx:agent:status', 'onboard');
  denial('nyx:tb:console-eval', 'onboard');
  // 引导窗口必须真的用那个窄 preload——否则沙箱开了也会因为 require 失败而白屏。
  const main = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  const block = main.slice(main.indexOf('function openOnboardingWindow()'));
  const head = block.slice(0, block.indexOf('registerSecurityWindow'));
  assert.ok(/'onboard-preload\.js'/.test(head), '引导窗口的 preload 应指向 onboard-preload.js');
  assert.ok(/sandbox:\s*true/.test(head), '引导窗口应声明 sandbox: true');
});

/* --------------------------- 兜底 --------------------------- */

check('认不出的角色与不是 nyx: 的通道名一律拒', () => {
  assert.strictEqual(cap.decideIpcCapability({ channel: 'nyx:agent:status', role: 'unknown' }).code, 'CAP_NOT_ALLOWED');
  assert.strictEqual(cap.decideIpcCapability({ channel: 'nyx:agent:status', role: 'not-a-role' }).code, 'CAP_UNKNOWN_ROLE');
  assert.strictEqual(cap.decideIpcCapability({ channel: 'remote:something', role: 'shell' }).code, 'CAP_BAD_CHANNEL');
  // 空对象 / null 连通道名都没有，先撞上"不像 Nyx 通道"这一条（角色缺失时按 unknown 处理）。
  assert.strictEqual(cap.decideIpcCapability({}).code, 'CAP_BAD_CHANNEL');
  assert.strictEqual(cap.decideIpcCapability(null).code, 'CAP_BAD_CHANNEL');
  assert.strictEqual(cap.decideIpcCapability({ channel: 'nyx:agent:status' }).role, 'unknown');
});

check('摘要里有 13 个出处类别、页面通道 6 条、只有外壳与设置页是全放行', () => {
  const summary = cap.describeCapability();
  assert.strictEqual(summary.roles.length, 13);
  assert.strictEqual(summary.pageChannels.length, 6);
  const wide = summary.roles.filter((item) => item.all).map((item) => item.role).sort();
  assert.deepStrictEqual(wide, ['app', 'shell']);
  assert.ok(summary.roles.every((item) => item.label && /[\u4e00-\u9fff]/.test(item.label)));
});

/* --------------------------- 交叉校验：不许打断现有功能 --------------------------- */

const PRELOAD_MAP = [
  { file: 'src/preload.js', roles: ['shell', 'app'], min: 200 },
  { file: 'src/preload-tab.js', roles: ['tab'], exact: 6 },
  { file: 'src/preload-downloads.js', roles: ['downloads'] },
  { file: 'src/renderer/addr-suggest-preload.js', roles: ['addr-suggest'] },
  { file: 'src/renderer/bm-folder-preload.js', roles: ['bm-folder'] },
  { file: 'src/renderer/bm-menu-preload.js', roles: ['bm-menu'] },
  { file: 'src/renderer/bm-manage-preload.js', roles: ['bm-manage'] },
  { file: 'src/renderer/more-menu-preload.js', roles: ['more-menu'] },
  { file: 'src/renderer/onboard-preload.js', roles: ['onboard'], exact: 3 },
];

check('每个 preload 里真实用到的通道，按它的角色判定必须全部放行', () => {
  for (const item of PRELOAD_MAP) {
    const channels = channelsOf(item.file);
    assert.ok(channels.size > 0, `${item.file} 没抠出通道，说明正则或文件变了`);
    if (item.min) assert.ok(channels.size >= item.min, `${item.file} 只抠出 ${channels.size} 条，比预期少`);
    if (item.exact) assert.strictEqual(channels.size, item.exact, `${item.file} 通道数应为 ${item.exact}`);
    for (const role of item.roles) {
      for (const channel of channels) {
        const verdict = cap.decideIpcCapability({ channel, role });
        assert.ok(verdict.ok, `${item.file} 用了 ${channel}，但 ${role} 被拒（${verdict.code}）`);
      }
    }
  }
});

check('标签页 preload 与页面上下文清单完全一致（两处清单不许走散）', () => {
  const tabChannels = [...channelsOf('src/preload-tab.js')].sort();
  assert.deepStrictEqual(tabChannels, [...PAGE].sort());
});

check('浮层 preload 里没有出现任何 agent / 更新安装 / 工具箱通道', () => {
  for (const item of PRELOAD_MAP) {
    if (item.roles.includes('shell') || item.roles.includes('app')) continue;
    for (const channel of channelsOf(item.file)) {
      assert.strictEqual(
        /^nyx:(agent|update|tb|proxy|media|diagnostics):/.test(channel),
        false,
        `${item.file} 出现了越界通道 ${channel}`,
      );
    }
  }
});

/* --------------------------- 接线守卫 --------------------------- */

check('主进程引了能力模块，且能力判定排在发送方校验之前', () => {
  const main = readSource('src/main.js');
  assert.ok(/require\('\.\/core\/ipc-capability'\)/.test(main), 'main.js 没引入 ipc-capability');
  const capIndex = main.indexOf('decideIpcCapability({ channel, role })');
  const guardIndex = main.indexOf('decideIpcSender({ url, isMainFrame, allowedPrefix: RENDERER_FILE_PREFIX })');
  assert.ok(capIndex > 0, 'checkIpcSender 里没有能力判定');
  assert.ok(guardIndex > 0, 'checkIpcSender 里没有发送方校验');
  assert.ok(capIndex < guardIndex, '能力判定必须在发送方校验之前（先后顺序反了就不算纵深防御）');
});

check('网页标签那条分支仍然对一次清单，且不再要求 file:// 前缀', () => {
  const main = readSource('src/main.js');
  assert.ok(/role === 'tab'/.test(main), '缺少 tab 分支');
  assert.ok(/PAGE_CONTEXT_CHANNELS\.has\(channel\)/.test(main), 'tab 分支没有对照页面上下文清单');
  // 只截到"第二层"注释之前，那是 tab 分支的边界；再往后就是发送方校验，不属于这条分支。
  const start = main.indexOf("role === 'tab'");
  const secondLayer = main.indexOf('// 第二层', start);
  assert.ok(secondLayer > start, '找不到第二层校验的注释，说明 checkIpcSender 结构变了');
  const tabBranch = main.slice(start, secondLayer);
  assert.strictEqual(
    /decideIpcSender\(/.test(tabBranch),
    false,
    'tab 分支不该再走 file:// 前缀校验（网页本来就不是本地文件）',
  );
});

check('拦截时按 CAP_ 前缀区分诊断码，能力拦截不与发送方拦截混在一起', () => {
  const main = readSource('src/main.js');
  assert.ok(/startsWith\('CAP_'\)/.test(main), '没有按 CAP_ 前缀区分诊断码');
  assert.ok(/IPC_CAPABILITY_BLOCKED/.test(main), '缺少 IPC_CAPABILITY_BLOCKED 诊断');
  const source = readSource('src/core/ipc-capability.js');
  assert.strictEqual(/require\(/.test(source), false, 'ipc-capability 必须是纯逻辑，不许 require 任何东西');
  assert.strictEqual(/process\.env/.test(source), false, 'ipc-capability 不许读环境变量');
});

check('沙箱化的应用页：preload 只 require electron，七项纯函数改走同步桥（P1-1 第二步）', () => {
  const preload = readSource('src/preload.js');
  assert.strictEqual(
    /require\('\.\//.test(preload),
    false,
    'src/preload.js 又 require 了项目内模块 —— 沙箱里会直接失败，应用页就白屏了',
  );
  assert.ok(
    preload.includes("sendSync('nyx:core:call'"),
    'preload 里没有 nyx:core:call 同步桥',
  );
  // 应用页窗口偏好必须开沙箱（这是第二步的成果，被改回去要立刻报出来）
  const tabs = readSource('src/core/tabs.js');
  const appBlock = tabs.slice(tabs.indexOf('const appPreferences = {'));
  assert.ok(/sandbox:\s*true/.test(appBlock.slice(0, appBlock.indexOf('});'))), '应用页没有开沙箱');
  // 主进程那一端：白名单 + 未知函数名拒绝
  const main = readSource('src/main.js');
  assert.ok(/ipcMain\.on\('nyx:core:call'/.test(main), '主进程没有接 nyx:core:call');
  assert.ok(/const CORE_CALLS = \{/.test(main), '主进程没有函数白名单');
  assert.ok(/没有这个核心计算/.test(main), '未知函数名必须回中文原因，不能静默');
  // 能力分级：同步桥只给外壳与应用页，网页标签调不到
  assert.ok(cap.decideIpcCapability({ channel: 'nyx:core:call', role: 'shell' }).ok, '外壳应当能用同步桥');
  assert.ok(cap.decideIpcCapability({ channel: 'nyx:core:call', role: 'app' }).ok, '应用页应当能用同步桥');
  assert.strictEqual(
    cap.decideIpcCapability({ channel: 'nyx:core:call', role: 'tab' }).ok,
    false,
    '网页标签不该能调同步桥',
  );
});

const total = passed + failures.length;
console.log('');
console.log(`IPC 能力分级回归：共 ${total} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const item of failures) console.log(`  - ${item.name}：${item.message}`);
  process.exitCode = 1;
}
