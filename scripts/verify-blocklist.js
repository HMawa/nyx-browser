'use strict';

/**
 * 拦截列表解析与匹配（M1 T1.2）
 *
 * 纯 Node：src/core/blocklist.js 与 src/core/blocker.js 都不 require 任何东西，
 * 文件与哈希都从外面传进来，所以这里不需要起 Electron。
 * 覆盖四件事：解析（支持/不支持的写法都要有明确态度）、匹配（域名/子域/路径通配/例外）、
 * 随包列表载入（哈希对不上必须拒）、档位与站点放行。
 */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const bl = require(path.join(ROOT, 'src', 'core', 'blocklist.js'));
const blocker = require(path.join(ROOT, 'src', 'core', 'blocker.js'));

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

console.log('\n解析：支持的写法');

const SAMPLE = [
  '! 这是注释',
  '# 这也是注释',
  '',
  '||ads.example.com^',
  '||tracker.example.net^$third-party',
  '||example.org/ads/*',
  '@@||bank.example.com^',
  '@@||example.org/pay/*',
  '0.0.0.0 telemetry.example.com',
  '127.0.0.1 beacon.example.io',
  '||cdn.example.com/ads/banner*.gif',
].join('\n');

const parsed = bl.parseList(SAMPLE, { source: 'bundled' });
const index = parsed.index;
const stats = parsed.stats;

check('一份混合列表能解析（域名 + 路径 + 例外 + hosts）', parsed.ok === true, JSON.stringify({ rules: stats.rules, blockHosts: stats.blockHosts, blockPaths: stats.blockPaths }));
check('注释与空行被跳过且不产生坏行', stats.badLines.length === 0, JSON.stringify(stats.badLines));
check('域名规则去重排序', JSON.stringify(index.blockHosts) === JSON.stringify(['ads.example.com', 'beacon.example.io', 'telemetry.example.com', 'tracker.example.net']), JSON.stringify(index.blockHosts));
check('路径规则保留原文与编译后的匹配器', index.blockPaths.length === 2 && typeof index.blockPaths[0].compiled.match === 'function', index.blockPaths.map((r) => r.raw).join(' | '));
check('例外规则单独一组（@@ 进 allowHosts/allowPaths）', JSON.stringify(index.allowHosts) === JSON.stringify(['bank.example.com']) && index.allowPaths.length === 1, JSON.stringify({ allowHosts: index.allowHosts, allowPaths: index.allowPaths.map((r) => r.raw) }));
check('$third-party 这类选项被忽略但计数', stats.ignoredOptions === 1, `ignoredOptions=${stats.ignoredOptions}`);
check('hosts 格式按域名规则处理（两种 IP 都认）', index.blockHosts.includes('telemetry.example.com') && index.blockHosts.includes('beacon.example.io'), '0.0.0.0 与 127.0.0.1 各一条');

console.log('\n解析：不支持的写法必须报出来（不许静默丢）');

const BAD = [
  'example.com##.ad-banner',
  '/banner\\d+\\.gif/',
  'example.com/ads',
  '||ads*.example.com^',
  '||||',
  `${'a'.repeat(2100)}`,
].join('\n');
const badParsed = bl.parseList(BAD);
const reasons = badParsed.stats.badLines.map((item) => item.reason);
check('6 种坏写法全部进 badLines（含行号与原因）', badParsed.stats.badLines.length === 6 && badParsed.stats.badLines.every((item) => item.line > 0 && item.reason), JSON.stringify(badParsed.stats.badLines.map((i) => i.line)));
check('元素隐藏规则给的是「不在支持范围内」而不是「解析失败」', reasons.some((r) => r.includes('元素隐藏')), reasons.join(' | '));
check('正则规则明确说不支持', reasons.some((r) => r.includes('正则')), reasons.join(' | '));
check('域名带通配符明确说不支持', reasons.some((r) => r.includes('通配符')), reasons.join(' | '));
check('超长行被拒（2048 字符上限）', reasons.some((r) => r.includes('太长')), reasons.join(' | '));

console.log('\n匹配：自身/子域/路径/例外');

check('域名自身命中', !!bl.matchRequest(index, { url: 'https://ads.example.com/a.js' }), 'ads.example.com');
check('子域也命中（a.b.tracker.example.net）', !!bl.matchRequest(index, { url: 'https://a.b.tracker.example.net/x' }), 'a.b.tracker.example.net');
check('同后缀但不同域名不命中（notads.example.com 不算 ads.example.com）', bl.matchRequest(index, { url: 'https://notads.example.com/x' }) === null, 'notads.example.com');
check('路径规则命中（/ads/ 下的资源）', !!bl.matchRequest(index, { url: 'https://example.org/ads/top.png' }), '/ads/top.png');
check('路径规则不误伤别的路径', bl.matchRequest(index, { url: 'https://example.org/news/top.png' }) === null, '/news/top.png');
check('路径通配命中（banner*.gif）', !!bl.matchRequest(index, { url: 'https://cdn.example.com/ads/banner-300x250.gif' }), 'banner-300x250.gif');
check('放行例外让整站失效（bank.example.com 的子路径任何规则都不拦）', bl.matchRequest(index, { url: 'https://bank.example.com/ads/x.js' }) === null, 'bank.example.com/ads/x.js');
check('路径放行例外只放行该前缀', bl.matchRequest(index, { url: 'https://example.org/pay/step1' }) === null && !!bl.matchRequest(index, { url: 'https://example.org/ads/x' }), 'pay/step1 vs ads/x');
check('匹配结果带 reason 与来源（host/path）', (() => { const host = bl.matchRequest(index, { url: 'https://ads.example.com/a.js' }); const pathHit = bl.matchRequest(index, { url: 'https://example.org/ads/a.png' }); return host && host.source === 'host' && host.reason.includes('ads.example.com') && pathHit && pathHit.source === 'path' && pathHit.reason.includes('example.org/ads'); })(), 'host/path 两种');
check('非法 URL 不抛异常也不命中', bl.matchRequest(index, { url: 'not a url' }) === null && bl.matchRequest(index, {}) === null, '安静返回 null');
check('没有索引时什么都不拦（matchRequest(null)）', bl.matchRequest(null, { url: 'https://ads.example.com/a.js' }) === null, 'null index');

console.log('\n合并与描述');

const second = bl.parseList('||second.example.com^', { source: 'custom' });
const merged = bl.mergeIndexes([index, second.index]);
check('合并保留两份规则并去重', merged.blockHosts.includes('ads.example.com') && merged.blockHosts.includes('second.example.com') && merged.blockHosts.length === stats.blockHosts + 1, `共 ${merged.blockHosts.length} 条`);
check('合并后来源写成两段', merged.source === 'bundled+custom', merged.source);
check('describeIndex 报数量与来源', bl.describeIndex(index).includes('4 条域名规则') && bl.describeIndex(index).includes('bundled'), bl.describeIndex(index));
check('空列表也有话可说（不是空字符串）', bl.describeIndex(bl.parseList('').index).includes('不会拦任何请求'), bl.describeIndex(bl.parseList('').index));

console.log('\n随包列表：真文件能载入、哈希对不上必须拒');

const FILTER_DIR = path.join(ROOT, 'src', 'assets', 'filters');
const realList = path.join(FILTER_DIR, 'nyx-basic.txt');
const realManifest = path.join(FILTER_DIR, 'manifest.json');
const loadedReal = blocker.loadBundled(fs, crypto, { listFile: realList, manifestFile: realManifest });
check('随包列表载入成功（清单哈希与文件一致）', loadedReal.ok === true && loadedReal.sha256.length === 64, loadedReal.ok ? loadedReal.sha256.slice(0, 12) : loadedReal.error);
const manifestReal = JSON.parse(fs.readFileSync(realManifest, 'utf8'));
const parsedReal = bl.parseList(fs.readFileSync(realList, 'utf8'), { source: 'bundled' });
check('随包列表里没有认不出的规则（badLines 必须为空）', parsedReal.stats.badLines.length === 0, JSON.stringify(parsedReal.stats.badLines));
check('清单里的规则数与实际解析数一致', manifestReal.rules === parsedReal.stats.rules, `清单 ${manifestReal.rules} / 实际 ${parsedReal.stats.rules}`);
check('随包列表真的能拦住双采（doubleclick.net）', !!bl.matchRequest(parsedReal.index, { url: 'https://ad.doubleclick.net/x' }), 'ad.doubleclick.net');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-blocklist-'));
const tmpList = path.join(tmpDir, 'nyx-basic.txt');
const tmpManifest = path.join(tmpDir, 'manifest.json');
try {
  fs.writeFileSync(tmpList, '||ads.example.com^\n', 'utf8');
  const goodHash = crypto.createHash('sha256').update('||ads.example.com^\n', 'utf8').digest('hex');
  fs.writeFileSync(tmpManifest, JSON.stringify({ rules: 1, sha256: goodHash }), 'utf8');
  const okLoad = blocker.loadBundled(fs, crypto, { listFile: tmpList, manifestFile: tmpManifest });
  check('临时目录里的小列表也能载入（同一条路径对正常文件成立）', okLoad.ok === true, okLoad.ok ? okLoad.sha256.slice(0, 8) : okLoad.error);

  fs.writeFileSync(tmpManifest, JSON.stringify({ rules: 1, sha256: '0'.repeat(64) }), 'utf8');
  const badLoad = blocker.loadBundled(fs, crypto, { listFile: tmpList, manifestFile: tmpManifest });
  check('哈希对不上就不启用，并给中文原因（含「校验失败」）', badLoad.ok === false && badLoad.index === null && /校验失败/.test(badLoad.error || ''), badLoad.error);

  fs.writeFileSync(tmpManifest, JSON.stringify({ rules: 1, sha256: goodHash }), 'utf8');
  fs.unlinkSync(tmpList);
  const missLoad = blocker.loadBundled(fs, crypto, { listFile: tmpList, manifestFile: tmpManifest });
  check('列表文件缺失也不启用（不假装拦住了）', missLoad.ok === false && /读不到/.test(missLoad.error || ''), missLoad.error);

  fs.writeFileSync(tmpManifest, '{ 这不是 json', 'utf8');
  const brokenManifest = blocker.loadBundled(fs, crypto, { listFile: tmpList, manifestFile: tmpManifest });
  check('清单坏掉也走同一句「拦截暂不可用」', brokenManifest.ok === false && /拦截暂不可用/.test(brokenManifest.error || ''), brokenManifest.error);
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}

console.log('\n档位与站点放行');

const prefsFile = path.join(os.tmpdir(), `nyx-blocker-prefs-${process.pid}.json`);
check('默认档位是 off（装完不会突然少一堆东西）', blocker.sanitizePrefs(null).mode === 'off' && blocker.DEFAULT_PREFS.mode === 'off', 'off');
check('脏档位退回 off，不因为文件坏了就开拦截', blocker.sanitizePrefs({ mode: 'aggressive' }).mode === 'off', 'aggressive → off');
check('放行名单能整条 URL 粘进来、去重、排序', JSON.stringify(blocker.sanitizeAllow(['https://A.example.com/x?y=1', 'a.example.com', 'b.example.com', 'b.example.com'])) === JSON.stringify(['a.example.com', 'b.example.com']), JSON.stringify(blocker.sanitizeAllow(['https://A.example.com/x?y=1', 'a.example.com', 'b.example.com', 'b.example.com'])));
check('放行名单上限 200 条（超出的丢掉，不无限长）', blocker.sanitizeAllow(Array.from({ length: 260 }, (_, i) => `h${i}.example.com`)).length === blocker.PREFS_MAX_ALLOW, `上限 ${blocker.PREFS_MAX_ALLOW}`);
check('读不到偏好文件算第一次运行（不报错、档位是 off）', (() => { const res = blocker.readPrefs(fs, path.join(os.tmpdir(), 'nyx-no-such-prefs.json')); return res.ok === true && res.existed === false && res.prefs.mode === 'off'; })(), 'ENOENT');
check('坏偏好文件报错但不改档位（仍 off）', (() => { fs.writeFileSync(prefsFile, '{ broken', 'utf8'); const res = blocker.readPrefs(fs, prefsFile); fs.rmSync(prefsFile, { force: true }); return res.ok === false && /读取失败/.test(res.error || '') && res.prefs.mode === 'off'; })(), '坏 JSON');
check('写偏好带上 updatedAt 并能在读回时保留', (() => { const w = blocker.writePrefs(fs, prefsFile, { mode: 'standard', allow: ['bank.example.com'] }, 1790000000000); const r = blocker.readPrefs(fs, prefsFile); fs.rmSync(prefsFile, { force: true }); return w.ok === true && r.ok === true && r.prefs.mode === 'standard' && r.prefs.allow[0] === 'bank.example.com' && r.prefs.updatedAt === 1790000000000; })(), 'standard');
check('档位 off 时不查列表（拦不拦都不该发生）', (() => { let called = 0; const res = blocker.decide({ mode: 'off', allow: [] }, index, { host: 'ads.example.com', url: 'https://ads.example.com/a.js' }, () => { called += 1; return { reason: 'x', source: 'host' }; }); return res.allow === true && called === 0; })(), '不调用 match');
check('站点点放行优先于列表（allowlist 命中直接放）', blocker.decide({ mode: 'standard', allow: ['example.com'] }, index, { host: 'ads.example.com', url: 'https://ads.example.com/a.js' }, bl.matchRequest).blockedBy === 'allowlist', 'example.com 放行 ads.example.com');
check('标准档命中列表就拦，并标 blockedBy=list', (() => { const res = blocker.decide({ mode: 'standard', allow: [] }, index, { host: 'ads.example.com', url: 'https://ads.example.com/a.js' }, bl.matchRequest); return res.allow === false && res.blockedBy === 'list' && /ads\.example\.com/.test(res.reason || ''); })(), 'blockedBy=list');
check('列表没命中就放行且 blockedBy=null', (() => { const res = blocker.decide({ mode: 'standard', allow: [] }, index, { host: 'news.example.com', url: 'https://news.example.com/a.js' }, bl.matchRequest); return res.allow === true && res.blockedBy === null; })(), '正常放行');
check('列表没载入时档位开着也放行（不假装拦住了）', blocker.decide({ mode: 'standard', allow: [] }, null, { host: 'ads.example.com', url: 'https://ads.example.com/a.js' }, bl.matchRequest).allow === true, 'null index');
check('describeState 三种说法都不空（关 / 列表坏 / 开着）', (() => { const off = blocker.describeState({ mode: 'off', allow: [] }, null); const bad = blocker.describeState({ mode: 'standard', allow: [] }, { ok: false, error: '列表校验失败：x' }); const on = blocker.describeState({ mode: 'standard', allow: ['a.example.com'] }, { ok: true, stats: { blockHosts: 4, blockPaths: 1, rules: 5 } }); return off.includes('不会拦任何请求') && bad.includes('未生效') && on.includes('5 条规则') && on.includes('1 个'); })(), 'off/bad/on');

console.log('\n静态守卫');

const text = fs.readFileSync(path.join(ROOT, 'src', 'core', 'blocklist.js'), 'utf8');
check('纯函数：零 require', !/require\s*\(/.test(text), '没有 require');
check('不发网络请求、不写盘、不打日志', !/\bfetch\s*\(|writeFile|appendFile|cover|console\./.test(text), '静态扫描');
check('明确写明不支持的写法（元素隐藏/正则）', text.includes('元素隐藏') && text.includes('正则'), '注释里有边界说明');

const blockerText = fs.readFileSync(path.join(ROOT, 'src', 'core', 'blocker.js'), 'utf8');
check('blocker.js 也零 require（文件与哈希从外面传）', !/require\s*\(/.test(blockerText), '没有 require');
check('blocker.js 不直读 process.env / 不发请求', !/process\.env|fetch\s*\(/.test(blockerText), '干净');

console.log('\n接线守卫（主进程 / 会话 / preload）');

const mainText = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const sessionsText = fs.readFileSync(path.join(ROOT, 'src', 'core', 'sessions.js'), 'utf8');
const preloadText = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
check('主进程引了 blocklist 与 blocker 两个模块', mainText.includes("require('./core/blocklist')") && mainText.includes("require('./core/blocker')"), '两个 require');
check('主进程有 initBlocker 且在 bootstrap 里先于建窗口调用', (() => {
  const call = mainText.indexOf('  initBlocker();');
  const def = mainText.indexOf('function initBlocker()');
  return def > 0 && call > def;
})(), '定义与调用都在');
check('启动时校验哈希并把失败写进诊断（BLOCKER_LIST_LOAD_FAILED）', mainText.includes('BLOCKER_LIST_LOAD_FAILED') && mainText.includes('blockerCore.loadBundled(fs, crypto'), '有诊断码');
check('决策器注入会话：list 命中才拦、放行返回 null 走老判定', mainText.includes('sessions.configureRequestDecider(') && mainText.includes("blockedBy: 'list'"), '已注入');
check('隐私分区恒 strict（不吃普通模式的档位）', mainText.includes("mode === 'private' ? { mode: 'strict', allow: prefs.allow } : prefs"), 'strict');
check('sessions.js 的监听器里读可替换决策器，返回 null 就回退', sessionsText.includes('requestDecider ? requestDecider(details, mode) : null') && sessionsText.includes('configureRequestDecider'), '可替换');
check('preload 暴露 blockerState', preloadText.includes("blockerState: () => ipcRenderer.invoke('nyx:blocker:state')"), 'blockerState');
check('随包列表与清单都在（含 SOURCES.md 说明来源）', fs.existsSync(realList) && fs.existsSync(realManifest) && fs.existsSync(path.join(FILTER_DIR, 'SOURCES.md')), '三件齐');

console.log('\n界面与 IPC（T1.3）');

const settingsHtml = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.html'), 'utf8');
const settingsJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.js'), 'utf8');
const zhPack = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'zh-CN.json'), 'utf8'));
const enPack = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'en-US.json'), 'utf8'));

check('设置页有「拦截引擎」卡片，三个档位单选都在', settingsHtml.includes('id="blocker-card"') && ['off', 'standard', 'strict'].every((mode) => settingsHtml.includes(`id="blocker-mode-${mode}"`)), 'card + 3 radios');
check('放行输入框 / 加入按钮 / 名单 / 空态齐', ['blocker-allow-input', 'btn-blocker-allow-add', 'blocker-allow-list', 'blocker-allow-empty', 'blocker-summary', 'blocker-status'].every((id) => settingsHtml.includes(`id="${id}"`)), '六件');
check('卡片文案全部带 data-i18n 标记（不是写死中文）', (() => {
  const keys = Array.from(settingsHtml.matchAll(/data-i18n(?:-title|-placeholder|-aria-label)?="(settings\.(?:card|body)\.blocker[^"]*)"/g), (m) => m[1]);
  return keys.length >= 14 && keys.every((key) => Object.prototype.hasOwnProperty.call(zhPack, key) && Object.prototype.hasOwnProperty.call(enPack, key));
})(), '键齐两包');
check('settings.js 在隐私分区里装配并载入拦截卡片', settingsJs.includes('wireBlocker();') && settingsJs.includes('loadBlocker();'), '两个调用');
check('改档位 / 加放行 / 移出放行都走 blockerSet', settingsJs.includes('window.nyx.blockerSet(patch)') && settingsJs.includes('saveBlocker({ mode })') && settingsJs.includes('saveBlocker({ addAllow: value })') && settingsJs.includes('saveBlocker({ removeAllow: btn.dataset.allow })'), '三种改法');
check('preload 暴露 blockerSet', preloadText.includes("blockerSet: (payload) => ipcRenderer.invoke('nyx:blocker:set'"), 'blockerSet');
check('主进程 set 校验档位、落盘失败不假装成功', /ipcMain\.handle\('nyx:blocker:set'/.test(mainText) && mainText.includes('没有这个拦截档位') && mainText.includes("if (!saved.ok)"), '校验 + 失败分支');
check('主进程 set 落盘后更新内存并记诊断', mainText.includes('runtime.blockerPrefs = saved.prefs') && mainText.includes('BLOCKER_PREFS_UPDATED') && mainText.includes('BLOCKER_PREFS_SAVE_FAILED'), '内存 + 诊断');
check('界面文案里的动态句子全走 tr()（不写死中文赋值）', (() => {
  const section = settingsJs.slice(settingsJs.indexOf('/* 拦截引擎（1.22 M1 T1.3）'));
  // 拦截卡片自己的函数体里，任何 textContent = '…中文…' 都不允许
  const banned = /textContent\s*=\s*'[^']*[\u4e00-\u9fff][^']*'/g;
  const hits = section.match(banned) || [];
  return section.length > 500 && hits.length === 0;
})(), 'tr() 全覆盖');



console.log('\n拦截明细（T1.4）');

const blockerLog = require(path.join(ROOT, 'src', 'core', 'blocker-log.js'));

check('scrubUrl 丢掉查询串与哈希（只留主机与截断路径）', (() => {
  const one = blockerLog.scrubUrl('https://ads.example.com/report.js?token=secret&u=1#frag');
  return one.host === 'ads.example.com' && one.path === '/report.js' && !/token|secret|#/.test(one.path);
})(), '查询串已削');
check('scrubUrl 对非标准地址只留主机、不抛错', (() => {
  const one = blockerLog.scrubUrl('not a url');
  return one.host === '' && one.path === '';
})(), '空值兜底');
check('长路径会被截断（不打满界面）', blockerLog.scrubUrl(`https://a.example.com/${'x'.repeat(400)}`).path.length <= blockerLog.MAX_PATH_LEN, `<= ${blockerLog.MAX_PATH_LEN}`);
check('normalizeEntry 没有主机就丢（不记空条目）', blockerLog.normalizeEntry({ path: '/x.js' }, 1) === null, 'null');
check('appendEntry 超上限时丢最旧的一条', (() => {
  let list = [];
  for (let i = 0; i < blockerLog.MAX_ENTRIES + 3; i += 1) {
    list = blockerLog.appendEntry(list, { url: `https://h${i}.example.com/a.js`, reason: '测试' }, 1000 + i).list;
  }
  return list.length === blockerLog.MAX_ENTRIES && list[list.length - 1].host === `h${blockerLog.MAX_ENTRIES + 2}.example.com`;
})(), `上限 ${blockerLog.MAX_ENTRIES}`);
check('summarizeLog 按主机聚合、最近记录是新到旧', (() => {
  const list = [
    blockerLog.normalizeEntry({ url: 'https://a.example.com/1.js', reason: 'r' }, 1000),
    blockerLog.normalizeEntry({ url: 'https://a.example.com/2.js', reason: 'r' }, 2000),
    blockerLog.normalizeEntry({ url: 'https://b.example.com/3.js', reason: 'r' }, 3000),
  ];
  const summary = blockerLog.summarizeLog(list, { recentLimit: 2 });
  return summary.total === 3 && summary.hosts[0].host === 'a.example.com' && summary.hosts[0].count === 2
    && summary.recent.length === 2 && summary.recent[0].host === 'b.example.com';
})(), '聚合 + 顺序');
check('describeSummary 空态与非空态都是中文整句', (() => {
  const empty = blockerLog.describeSummary(blockerLog.summarizeLog([], {}));
  const one = blockerLog.describeSummary(blockerLog.summarizeLog([blockerLog.normalizeEntry({ url: 'https://a.example.com/x.js', reason: 'r' }, 1)], {}));
  return empty.includes('没有拦到') && one.includes('共拦下') && one.includes('a.example.com');
})(), '两句话');

check('主进程记账两条 IPC，并用 webContentsId 反查标签', mainText.includes("ipcMain.handle('nyx:blocker:stats'") && mainText.includes("ipcMain.handle('nyx:blocker:clear-stats'") && mainText.includes('idByWebContentsId(details.webContentsId)') && mainText.includes('blockerLogCore.appendEntry(runtime.blockerLog'), 'IPC + 记账');
check('tabs.js 有 idByWebContentsId，查不到回 null', (() => {
  const tabsText = fs.readFileSync(path.join(ROOT, 'src', 'core', 'tabs.js'), 'utf8');
  return tabsText.includes('idByWebContentsId(webContentsId)') && tabsText.includes('return null;');
})(), '反查');
check('设置页有明细区四件与隐私说明', ['blocker-stats-line', 'btn-blocker-stats-refresh', 'btn-blocker-clear-stats', 'blocker-recent', 'blocker-recent-empty'].every((id) => settingsHtml.includes(`id="${id}"`)) && settingsHtml.includes('不存查询串、Cookie 与页面内容'), '五件 + 说明');
check('界面载入与清空都走真接口', settingsJs.includes('window.nyx.blockerStats()') && settingsJs.includes('window.nyx.blockerClearStats()'));
check('preload 暴露 blockerStats / blockerClearStats', preloadText.includes("blockerStats: () => ipcRenderer.invoke('nyx:blocker:stats'") && preloadText.includes("blockerClearStats: () => ipcRenderer.invoke('nyx:blocker:clear-stats'"));

console.log('\n自定义列表（T1.5）');

const listsCore = require(path.join(ROOT, 'src', 'core', 'blocker-lists.js'));

check('导入一份列表：名字兜底、字节数与时间都有', (() => {
  const res = listsCore.addList([], { text: '||a.example.com^\n||b.example.com^' }, 1700000000000);
  const one = res.list;
  return res.ok === true && res.lists.length === 1 && one.name === listsCore.SUGGESTED_NAME
    && one.enabled === true && one.bytes > 20 && one.addedAt === 1700000000000;
})(), '导入');
check('空内容与超 512 KB 都明确拒绝', (() => {
  const empty = listsCore.addList([], { text: '   ' }, 1);
  const huge = listsCore.addList([], { text: `||a.example.com^\n${'x'.repeat(listsCore.MAX_TEXT_BYTES)}` }, 1);
  return empty.ok === false && empty.error.includes('空的') && huge.ok === false && huge.error.includes('512 KB');
})(), '两条拒绝');
check('最多 10 份，第 11 份给中文原因', (() => {
  let lists = [];
  for (let i = 0; i < listsCore.MAX_LISTS; i += 1) {
    lists = listsCore.addList(lists, { text: `||h${i}.example.com^` }, 1 + i).lists;
  }
  const extra = listsCore.addList(lists, { text: '||x.example.com^' }, 99);
  return lists.length === 10 && extra.ok === false && extra.error.includes('最多存 10 份');
})(), '上限');
check('启停是可逆的，停用不删规则', (() => {
  const lists = listsCore.addList([], { text: '||a.example.com^' }, 1).lists;
  const id = lists[0].id;
  const off = listsCore.toggleList(lists, id, false);
  const on = listsCore.toggleList(off.lists, id, true);
  return off.ok && off.lists[0].enabled === false && off.lists[0].text.includes('a.example.com')
    && on.ok && on.lists[0].enabled === true;
})(), '可逆');
check('启停/删除不存在的那份都回具体原因', (() => {
  const a = listsCore.toggleList([], 'nope', false);
  const b = listsCore.removeList([], 'nope');
  return a.ok === false && a.error.includes('nope') && b.ok === false && b.error.includes('nope');
})(), '两条未知');
check('只有启用的那份参与合并', (() => {
  const lists = listsCore.addList([], { text: '||a.example.com^' }, 1).lists;
  const id = lists[0].id;
  const off = listsCore.toggleList(lists, id, false).lists;
  return listsCore.enabledLists(lists).length === 1 && listsCore.enabledLists(off).length === 0;
})(), '过滤');
check('导出文本带头注释与正文（来源不丢）', (() => {
  const lists = listsCore.addList([], { name: '我的列表', text: '||a.example.com^' }, 1).lists;
  const text = listsCore.exportText(lists[0]);
  return text.includes('! Nyx 自定义拦截列表：我的列表') && text.trimEnd().endsWith('||a.example.com^');
})(), '导出');
check('坏行数进摘要行（界面看得见）', (() => {
  const lists = listsCore.addList([], { text: '||a.example.com^' }, 1).lists;
  const payload = listsCore.storePayload({ lists }, { [lists[0].id]: { rules: 3, badLines: [{ lineNumber: 2, reason: '元素隐藏规则不支持' }] } });
  return payload[0].line.includes('规则 3 条') && payload[0].line.includes('有 1 行没看懂') && payload[0].badLines.length === 1;
})(), '摘要');
check('sanitizeStore 丢坏条目、去重 id、截到 10 份', (() => {
  const store = listsCore.sanitizeStore({
    lists: [
      { id: 'a', text: '||a.example.com^' },
      { id: 'a', text: '||b.example.com^' },
      { id: 'c', text: '  ' },
    ],
  });
  return store.lists.length === 1 && store.version === listsCore.STORE_VERSION;
})(), '清洗');
check('读不到文件按空启动；写盘失败回 ok:false', (() => {
  const fakeFs = {
    readFileSync: () => { const err = new Error('no'); err.code = 'ENOENT'; throw err; },
    writeFileSync: () => { throw new Error('disk full'); },
  };
  const read = listsCore.readStore(fakeFs, 'x.json');
  const write = listsCore.writeStore(fakeFs, 'x.json', { lists: [] });
  return read.ok === true && read.store.lists.length === 0 && write.ok === false && write.error.includes('disk full');
})(), '两条失败路径');

check('主进程有列表 IPC 与重建函数，落盘失败有诊断', mainText.includes("ipcMain.handle('nyx:blocker:lists'") && mainText.includes('rebuildBlockerCustomIndex()') && mainText.includes('BLOCKER_LISTS_SAVE_FAILED') && mainText.includes('blockerListsCore.writeStore(fs, file, next)'), 'IPC + 重建');
check('设置页有导入区五件，界面走真接口', ['blocker-list-name', 'btn-blocker-list-import', 'blocker-list-text', 'blocker-lists', 'blocker-lists-empty'].every((id) => settingsHtml.includes(`id="${id}"`)) && settingsJs.includes('window.nyx.blockerLists(') && preloadText.includes("blockerLists: (payload) => ipcRenderer.invoke('nyx:blocker:lists'"), '五件 + 三个调用');

console.log('\n判定快路径（M1 出口，2026-12-06）');
check('matchRequest 支持 host + pathAndQuery 快路径，也保留按 URL 的入口', (() => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'core', 'blocklist.js'), 'utf8');
  return src.includes("typeof input.host === 'string' && input.host && typeof input.pathAndQuery === 'string'")
    && src.includes('new URL(input.url ? input.url : \'\')');
})(), '快路径 + 回退');
check('主进程决策器只解析一次并把 host 与 path+query 一起交下去', (() => {
  const slice = mainText.slice(mainText.indexOf('const verdict = blockerCore.decide(') - 900, mainText.indexOf('const verdict = blockerCore.decide(') + 400);
  return slice.includes('const parsedTarget = new URL(details.url);')
    && slice.includes('host: targetHost')
    && slice.includes('pathAndQuery: targetPath')
    && !slice.includes('host: hostOfUrl(');
})(), '一次解析');

console.log(`\n结果：${passed} 项通过，${failed} 项失败`);
if (failures.length) {
  console.log(`  失败项：${failures.join('；')}`);
  process.exitCode = 1;
}
