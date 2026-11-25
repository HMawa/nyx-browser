'use strict';

/**
 * 脚本执行策略的回归（清单 §7：三档 + 按站点例外）。
 *
 * 纯 Node，不启动 Electron：判定逻辑全在 `src/core/script-policy.js`，
 * 这里既跑它，也静态检查「接线真的存在」（建标签时把判定翻译成
 * webPreferences.javascript、策略读写走 ui-store、界面卡片三档齐全）。
 * 断言宁可细也不能假绿：判定层名、原因文案、脏数据兜底都逐个点名。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const policy = require(path.join(ROOT, 'src', 'core', 'script-policy.js'));

const MAIN = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const TABS = fs.readFileSync(path.join(ROOT, 'src', 'core', 'tabs.js'), 'utf8');
const STORE = fs.readFileSync(path.join(ROOT, 'src', 'core', 'ui-store.js'), 'utf8');
const SETTINGS_HTML = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.html'), 'utf8');
const SETTINGS_JS = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');

const results = [];
function check(label, fn) {
  try {
    fn();
    results.push({ ok: true, label });
  } catch (err) {
    results.push({ ok: false, label, error: err && err.message ? err.message : String(err) });
  }
}

/* ------------------------------ 档位判定 ------------------------------ */

check('三档齐全且默认是 allow', () => {
  assert.deepStrictEqual(policy.LEVELS, ['allow', 'safer', 'block']);
  assert.strictEqual(policy.DEFAULT_POLICY.level, 'allow');
  for (const level of policy.LEVELS) {
    assert.ok(policy.LEVEL_LABELS[level] && policy.LEVEL_LABELS[level].length > 3, `${level} 缺中文标签`);
    assert.ok(policy.LEVEL_NOTES[level] && policy.LEVEL_NOTES[level].length > 10, `${level} 缺中文说明`);
  }
});

check('allow 档：https 与 http 都放行', () => {
  const https = policy.resolveScriptPolicy({ url: 'https://example.com/a', policy: { level: 'allow' } });
  const http = policy.resolveScriptPolicy({ url: 'http://example.com/a', policy: { level: 'allow' } });
  assert.strictEqual(https.allowed, true);
  assert.strictEqual(https.layer, 'level-allow');
  assert.strictEqual(http.allowed, true);
  assert.ok(https.reason.includes('允许脚本'));
});

check('safer 档：https 放行、http 拦下（Tor Safer 那条口径）', () => {
  const https = policy.resolveScriptPolicy({ url: 'https://example.com/', policy: { level: 'safer' } });
  const http = policy.resolveScriptPolicy({ url: 'http://example.com/', policy: { level: 'safer' } });
  assert.strictEqual(https.allowed, true);
  assert.strictEqual(https.layer, 'level-safer-https');
  assert.strictEqual(http.allowed, false);
  assert.strictEqual(http.layer, 'level-safer-http');
  assert.ok(http.reason.includes('不是 HTTPS'));
});

check('block 档：连 https 也不执行', () => {
  const result = policy.resolveScriptPolicy({ url: 'https://example.com/', policy: { level: 'block' } });
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.layer, 'level-block');
  assert.ok(result.reason.includes('禁用脚本'));
});

/* --------------------------- 站点例外优先于档位 --------------------------- */

check('站点允许优先于 block 档（否则网银没法用）', () => {
  const result = policy.resolveScriptPolicy({
    url: 'https://pay.example.com/x',
    policy: { level: 'block', sites: [{ host: 'example.com', mode: 'allow' }] },
  });
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.layer, 'site-allow');
  assert.ok(result.reason.includes('pay.example.com'));
});

check('站点禁止优先于 allow 档', () => {
  const result = policy.resolveScriptPolicy({
    url: 'https://ads.example.com/',
    policy: { level: 'allow', sites: [{ host: 'ads.example.com', mode: 'block' }] },
  });
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.layer, 'site-block');
});

check('子域继承 + 最长匹配优先', () => {
  const sites = [
    { host: 'example.com', mode: 'block' },
    { host: 'pay.example.com', mode: 'allow' },
  ];
  assert.strictEqual(policy.resolveScriptPolicy({ url: 'https://www.example.com/', policy: { level: 'allow', sites } }).allowed, false);
  assert.strictEqual(policy.resolveScriptPolicy({ url: 'https://pay.example.com/', policy: { level: 'allow', sites } }).allowed, true);
  assert.strictEqual(policy.findSiteRule(sites, 'pay.example.com').host, 'pay.example.com');
});

check('本机页面不受策略影响（设置页/起始页要能跑脚本）', () => {
  for (const url of ['file:///C:/x/start.html', 'chrome-extension://abc/popup.html', 'about:blank']) {
    const result = policy.resolveScriptPolicy({ url, policy: { level: 'block' } });
    assert.strictEqual(result.allowed, true, url);
    assert.strictEqual(result.layer, 'internal', url);
  }
});

/* ------------------------------ 脏数据兜底 ------------------------------ */

check('脏策略：档位回落 allow，坏条目不静默放行整站', () => {
  const normalized = policy.normalizePolicy({
    level: 'nonsense',
    sites: [{ host: 'example.com', mode: 'block' }, { host: '' }, null, { host: 'not a host' }, { host: 'example.com', mode: 'allow' }],
  });
  assert.strictEqual(normalized.level, 'allow');
  assert.strictEqual(normalized.sites.length, 1);
  assert.strictEqual(normalized.sites[0].host, 'example.com');
  assert.strictEqual(normalized.sites[0].mode, 'block');
});

check('域名归一：端口、大小写、末尾点、协议前缀都收敛', () => {
  assert.strictEqual(policy.normalizeHost('Example.COM.'), 'example.com');
  assert.strictEqual(policy.normalizeHost('https://Example.com:8443/path'), 'example.com');
  assert.strictEqual(policy.normalizeHost('  '), '');
  assert.strictEqual(policy.normalizeHost('localhost:8080'), 'localhost');
});

/* ------------------------------ 名单编辑 ------------------------------ */

check('加例外：同域名覆盖、非法域名给中文原因', () => {
  const first = policy.addSiteRule([], { host: 'example.com', mode: 'allow' });
  assert.strictEqual(first.ok, true);
  const replaced = policy.addSiteRule(first.sites, { host: 'example.com', mode: 'block' });
  assert.strictEqual(replaced.sites.length, 1);
  assert.strictEqual(replaced.sites[0].mode, 'block');
  const bad = policy.addSiteRule(first.sites, { host: 'no dot' });
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.error.includes('不是一个域名'));
});

check('删例外：不在名单里要明说，不装作成功', () => {
  const list = policy.addSiteRule([], { host: 'example.com', mode: 'allow' }).sites;
  assert.strictEqual(policy.removeSiteRule(list, 'example.com').ok, true);
  const missing = policy.removeSiteRule(list, 'other.com');
  assert.strictEqual(missing.ok, false);
  assert.ok(missing.error.includes('不在这张名单里'));
});

check('多行文本：每行一个域名、行首 - 表示禁止、坏行整份拒收并给行号', () => {
  const parsed = policy.parseSitesText('example.com\n-pay.example.com\n# 注释\n\n');
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.sites.length, 2);
  assert.strictEqual(parsed.sites.find((item) => item.host === 'pay.example.com').mode, 'block');
  assert.strictEqual(policy.formatSitesText(parsed.sites), 'example.com\n-pay.example.com');
  const bad = policy.parseSitesText('example.com\nnot a host\n');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.errors[0].line, 2);
  assert.ok(bad.error.includes('第 2 行'));
});

check('describePolicy 说清档位与例外条数', () => {
  const line = policy.describePolicy({ level: 'safer', sites: [{ host: 'a.com', mode: 'allow' }, { host: 'b.com', mode: 'block' }] });
  assert.ok(line.includes('只在 HTTPS'));
  assert.ok(line.includes('1 个允许'));
  assert.ok(line.includes('1 个禁止'));
});

/* ------------------------------ 接线检查 ------------------------------ */

check('建标签时把判定翻译成 webPreferences.javascript', () => {
  assert.ok(TABS.includes('this.getScriptPolicy'), 'TabManager 没有接收 getScriptPolicy');
  assert.ok(/resolveScriptPolicy\(\{[\s\S]{0,120}policy/.test(TABS), 'tabs.js 没调用 resolveScriptPolicy');
  assert.ok(/javascript:\s*false/.test(TABS), 'tabs.js 没有把 javascript 写进 webPreferences');
  assert.ok(/scriptPolicy:\s*scriptDecision/.test(TABS), 'tab 上没有记录判定结果（界面没法解释「为什么页面坏了」）');
});

check('策略读写走 ui-store，键名固定', () => {
  assert.ok(/scriptPolicy:\s*'allow'/.test(STORE), 'ui-store 缺 scriptPolicy 默认值');
  assert.ok(/scriptPolicySites:\s*'\[\]'/.test(STORE), 'ui-store 缺 scriptPolicySites 默认值');
  assert.ok(MAIN.includes("nyx:script-policy:get") && MAIN.includes("nyx:script-policy:set"), 'main.js 缺读写通道');
  assert.ok(MAIN.includes('nyx:script-policy:sites-set'), 'main.js 缺名单保存通道');
});

check('设置页有卡片：三档可选 + 例外名单 + 免责原文', () => {
  assert.ok(SETTINGS_HTML.includes('id="script-level-select"'), '设置页缺档位选择器');
  for (const level of policy.LEVELS) {
    assert.ok(SETTINGS_HTML.includes(`value="${level}"`), `设置页缺 ${level} 档`);
  }
  assert.ok(SETTINGS_HTML.includes('id="script-sites"'), '设置页缺例外名单输入框');
  assert.ok(SETTINGS_JS.includes('scriptPolicySet') && SETTINGS_JS.includes('scriptPolicySitesSet'), '设置页没有保存接线');
  assert.ok(policy.DISCLAIMER.includes('反指纹'), '免责文案丢了最关键的那句（关脚本 ≠ 反指纹）');
});

check('preload 暴露策略接口（页面只读、写入走同一套校验）', () => {
  assert.ok(PRELOAD.includes('scriptPolicyGet'), 'preload 缺 scriptPolicyGet');
  assert.ok(PRELOAD.includes('scriptPolicySet'), 'preload 缺 scriptPolicySet');
  assert.ok(PRELOAD.includes('scriptPolicySitesSet'), 'preload 缺 scriptPolicySitesSet');
});

/* ------------------------------ 输出 ------------------------------ */

let failed = 0;
for (const item of results) {
  if (item.ok) {
    console.log(`  ✔ ${item.label}`);
  } else {
    failed += 1;
    console.log(`  ✘ ${item.label}\n      ${item.error}`);
  }
}
console.log(`\n[脚本策略] 共 ${results.length} 项，失败 ${failed} 项`);
process.exitCode = failed ? 1 : 0;
