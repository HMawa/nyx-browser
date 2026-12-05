'use strict';

/**
 * 组合链回归（M1 T1.1）
 *
 * 这一个脚本盯的是 src/core/risk-guard.js 的两件事：
 *   1. 协议风控的行为一个字节都不许变（1.17 起的安全底线）；
 *   2. 新的「风控 + 拦截列表」组合链优先级正确，且审计记录带 blockedBy。
 *
 * 为什么不用 Electron：这三个函数都是纯函数，纯 Node 就能覆盖；
 * 「只有一个 onBeforeRequest 监听器」这条用静态断言钉住（多挂一个就把风控顶掉了）。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const guard = require(path.join(ROOT, 'src', 'core', 'risk-guard.js'));

let passed = 0;
let failed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  ✔ ${name}${detail ? `｜${detail}` : ''}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  ✘ ${name}${detail ? `｜${detail}` : ''}`);
  }
}

const allowOf = (url) => guard.evaluate({ url, resourceType: 'mainFrame', method: 'GET' });

console.log('\n协议风控：该放的放、该拦的拦');

const allowedUrls = [
  'https://example.com/a',
  'http://example.com/a',
  'wss://example.com/socket',
  'ws://example.com/socket',
  'data:text/plain,hi',
  'blob:https://example.com/1234',
  'about:blank',
  'file:///C:/tmp/a.html',
  'devtools://devtools/bundled/inspector.html',
  'chrome://settings',
  'chrome-extension://abcdefghijklmnop/page.html',
];

let allowedOk = true;
const allowedBad = [];
for (const url of allowedUrls) {
  const verdict = allowOf(url);
  if (!verdict.allow || verdict.blockedBy !== null) {
    allowedOk = false;
    allowedBad.push({ url, verdict });
  }
}
check('11 个白名单协议全部放行，且 blockedBy 为 null', allowedOk, allowedOk ? `共 ${allowedUrls.length} 个` : JSON.stringify(allowedBad));

const blockedUrls = [
  ['javascript:alert(1)', 'javascript:'],
  ['ftp://example.com/file', 'ftp:'],
  ['mailto:someone@example.com', 'mailto:'],
  ['not a url at all', '未知'],
  ['', '未知'],
];

let blockedOk = true;
const blockedBad = [];
for (const [url, want] of blockedUrls) {
  const verdict = allowOf(url);
  const reason = String(verdict.reason || '');
  if (verdict.allow !== false || verdict.blockedBy !== 'risk' || !reason.includes('协议不在白名单') || !reason.includes(want)) {
    blockedOk = false;
    blockedBad.push({ url, verdict });
  }
}
check('5 种非白名单协议一律拦下，blockedBy=risk 且原因含协议名', blockedOk, blockedOk ? `共 ${blockedUrls.length} 个` : JSON.stringify(blockedBad));

console.log('\n组合链优先级：协议 > 放行名单 > 拦截列表');

const allowlistBeatsList = guard.composeVerdict({
  risk: { allow: true },
  allowed: true,
  listed: { allow: false, reason: '命中拦截列表' },
});
check(
  '站点放行压在拦截列表之前（放行必须最容易生效）',
  allowlistBeatsList.allow === true && allowlistBeatsList.blockedBy === 'allowlist',
  JSON.stringify(allowlistBeatsList),
);

const riskBeatsAllowlist = guard.composeVerdict({
  risk: { allow: false, reason: '协议不在白名单：ftp:' },
  allowed: true,
  listed: { allow: true },
});
check(
  '协议风控压在站点放行之前（安全底线不许被站点例外绕过）',
  riskBeatsAllowlist.allow === false && riskBeatsAllowlist.blockedBy === 'risk',
  JSON.stringify(riskBeatsAllowlist),
);

const listBlocks = guard.composeVerdict({ risk: { allow: true }, allowed: false, listed: { allow: false, reason: '命中拦截列表' } });
check('列表命中时拦下，blockedBy=list 且 reason 透传', listBlocks.allow === false && listBlocks.blockedBy === 'list' && listBlocks.reason === '命中拦截列表', JSON.stringify(listBlocks));

const plainAllow = guard.composeVerdict({ risk: { allow: true } });
check('没有任何规则命中时放行，blockedBy=null', plainAllow.allow === true && plainAllow.blockedBy === null, JSON.stringify(plainAllow));

const listNotPassed = guard.evaluate({ url: 'https://example.com/' });
check('evaluate 不传 options 时等价于「只有风控」', listNotPassed.allow === true && listNotPassed.blockedBy === null, JSON.stringify(listNotPassed));

const withListDeny = guard.evaluate({ url: 'https://ads.example.com/x.js' }, { list: { allow: false, reason: '命中拦截列表：ads.example.com' } });
check('evaluate 把列表结论接进链里（blockedBy=list）', withListDeny.allow === false && withListDeny.blockedBy === 'list', JSON.stringify(withListDeny));

const withAllow = guard.evaluate({ url: 'https://bank.example.com/login' }, { allowed: true, list: { allow: false, reason: '误伤' } });
check('evaluate 在放行名单命中的站点上不许被列表拦下', withAllow.allow === true && withAllow.blockedBy === 'allowlist', JSON.stringify(withAllow));

console.log('\n静态守卫：监听器数量与审计字段');

const SRC_FILES = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full);
    else if (name.endsWith('.js')) SRC_FILES.push(full);
  }
})(path.join(ROOT, 'src'));

const hookHits = [];
for (const file of SRC_FILES) {
  const text = fs.readFileSync(file, 'utf8');
  const count = (text.match(/webRequest\.onBeforeRequest\s*\(/g) || []).length;
  if (count > 0) hookHits.push({ file: path.relative(ROOT, file).replace(/\\/g, '/'), count });
}
check(
  '整个 src 里只有一个 onBeforeRequest 监听器，且就在 risk-guard.js',
  hookHits.length === 1 && hookHits[0].file === 'src/core/risk-guard.js' && hookHits[0].count === 1,
  JSON.stringify(hookHits),
);

const guardText = fs.readFileSync(path.join(ROOT, 'src', 'core', 'risk-guard.js'), 'utf8');
check('拦截记录带 blockedBy 字段（能区分是风控还是列表断的）', /action:\s*'block',[\s\S]{0,200}blockedBy:/.test(guardText), 'risk-guard.js 的 block 记录');
check('放行记录也带 blockedBy（allowlist 命中要能看见）', /action:\s*'allow',[\s\S]{0,200}blockedBy:/.test(guardText), 'risk-guard.js 的 allow 记录');
check('风控段与组合段是分开的两个函数（T1.1 的可测结构）', typeof guard.evaluateRisk === 'function' && typeof guard.composeVerdict === 'function', `evaluateRisk=${typeof guard.evaluateRisk} composeVerdict=${typeof guard.composeVerdict}`);

console.log(`\n结果：${passed} 项通过，${failed} 项失败`);
if (failures.length) {
  console.log(`  失败项：${failures.join('；')}`);
  process.exitCode = 1;
}
