'use strict';

/**
 * 安装器 e2e 进日常门禁（审计 P2-3，2026-11-28）。
 *
 * 测试什么：
 *  1) 安装器 e2e 真的被接进了发版门禁（`make-release.js --with-installer-test`），
 *     而不是"文档里写了、代码里没有"；
 *  2) 夜间 e2e 的记录文件与状态 JSON 链路完整，表头字段够把结论读出来；
 *  3) **最近一次安装器 e2e 的结论是通过，且不超过 14 天**；
 *  4) 需要时能真的跑一遍（`NYX_INSTALLER_E2E=1`），跑不通就红；
 *  5) 不该跑的时候（没安装包 / 没基线 / 没提权）**显式打印跳过原因**，
 *     不许静默通过，也不许假装跑过。
 *
 * 为什么"不每次都真跑"：
 *  全新安装 → 降级 → 升级 → 修复 → 卸载整条链路要 10 分钟上下并要管理员权限，
 *  塞进每次日常回归会让"改一行文案也要等二十分钟"变得不可接受；日常门禁抓的是
 *  "上一次的结论过期了、失败了，或者门禁被悄悄摘掉了"，真跑交给发版与夜间任务。
 *
 * 为什么"过期也算红"：
 *  安装器链路是唯一会影响用户机器上已有数据的路径，一个月没跑过就等于没门禁。
 *
 * 用法：node scripts/verify-installer-gate.js [--run]
 * 零第三方依赖。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/** 记录多久算过期：14 天。太短会让日常回归反复红，太长等于没门禁。 */
const MAX_AGE_DAYS = 14;

/**
 * 记录与日志都落在应用的 userData 里（2026-12-05 起）：`temp/` 会被清空，清掉之后门禁
 * 只能退化成「按策略跳过」——看起来是绿的，其实什么都没把关。temp 里那份现在只是副本。
 */
const USER_DATA =
  process.env.NYX_USER_DATA || path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || ROOT, 'AppData', 'Roaming'), 'Nyx');
const RECORD = path.join(USER_DATA, 'nightly-e2e-record.md');
const RECORD_MIRROR = path.join(ROOT, 'temp', '安装器e2e夜间记录.md');
const STATUS = path.join(USER_DATA, 'nightly-e2e.json');
const E2E = path.join(ROOT, 'scripts', 'test-installer-e2e.js');
const RELEASE = path.join(ROOT, 'scripts', 'make-release.js');
const NIGHTLY = path.join(ROOT, 'scripts', 'nightly-e2e.js');
const NIGHTLY_TASK = path.join(ROOT, 'src', 'core', 'nightly-task.js');
const DIST = path.join(ROOT, 'dist');
const LEGACY = path.join(DIST, 'legacy');

const results = [];
function check(name, fn) {
  let ok = false;
  let skip = false;
  let detail = '';
  try {
    const out = fn();
    // 「跳过」必须由断言自己说明原因（例如记录文件本机还没生成），
    // 汇总里单独计数、不计入通过数，也不许静默当绿。
    skip = out.skip === true;
    ok = skip ? true : !!out.ok;
    detail = out.detail === undefined ? '' : out.detail;
  } catch (err) {
    ok = false;
    detail = `抛错：${(err && err.message) || err}`;
  }
  results.push({ name, ok, skip, detail });
  const shown = typeof detail === 'string' ? detail : JSON.stringify(detail);
  const mark = skip ? '—' : ok ? '✔' : '✘';
  console.log(`[Nyx] ${mark} ${name}　｜${shown}`);
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** 权威记录优先 userData，temp 副本作兜底（老机器、以及 2026-12-05 之前的运行）。 */
function recordFile() {
  if (fs.existsSync(RECORD)) return RECORD;
  if (fs.existsSync(RECORD_MIRROR)) return RECORD_MIRROR;
  return '';
}

/**
 * 记录文件本机没跑过就不存在。这种情况不是「通过」也不是「失败」，而是**按策略跳过并写明原因**；
 * 想让它变成真断言：node scripts/nightly-e2e.js --run。
 */
function skipNoRecord() {
  return {
    skip: true,
    detail: {
      reason: `本机还没有运行记录（找过 ${RECORD} 与 temp 副本；记录与日志都不入库）`,
      refresh: 'node scripts/nightly-e2e.js --run',
    },
  };
}

function readStatus() {
  const body = read(STATUS);
  if (!body.trim()) return null;
  try {
    const data = JSON.parse(body);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * 把「最近一次运行」解析成 { at, baseline, total, passed, failed, skipped, result, note, source }。
 * 优先 Markdown 表；表没有就用状态 JSON——JSON 是每次运行必写的，比表更不容易缺。
 */
function parseLastRecord() {
  const source = recordFile();
  const body = source ? read(source) : '';
  const rows = body
    .split(/\r?\n/)
    .filter((line) => /^\|\s*\d{4}-\d{2}-\d{2}/.test(line));
  if (rows.length) {
    const cells = rows[rows.length - 1]
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    const [at, baseline, total, passed, failed, skipped, result, note] = cells;
    return { at, baseline, total, passed, failed, skipped, result, note, rows: rows.length, source: path.relative(ROOT, source) || source };
  }
  const status = readStatus();
  if (!status || !status.at) return null;
  const when = new Date(status.at);
  const pad = (n) => String(n).padStart(2, '0');
  const at = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  const num = (value) => (value === null || value === undefined || value === '' ? '没读到' : String(value));
  return {
    at,
    baseline: status.baseline || '没读到',
    total: num(status.total),
    passed: num(status.passed),
    failed: num(status.failed),
    skipped: num(status.skipped),
    result: status.ok === true ? '通过' : `失败（${status.error || '见日志'}）`,
    note: status.note || '',
    rows: 0,
    source: path.relative(ROOT, STATUS) || STATUS,
  };
}

/** note 里的日志路径（`日志：C:\...\x.log`；老记录是 `日志：temp\x.log`）。 */
function logPathOf(note) {
  const match = /日志[：:]\s*(.+)$/.exec(String(note || ''));
  if (!match) return '';
  const raw = match[1].trim();
  // 老记录写的是 temp\xxx.log（相对仓库根）。
  if (/^temp[\\/]/.test(raw)) return path.join(ROOT, raw);
  return raw;
}

function ageDays(at) {
  const when = new Date(`${String(at).replace(' ', 'T')}:00`);
  if (Number.isNaN(when.getTime())) return null;
  return Math.floor((Date.now() - when.getTime()) / 86400000);
}

function isElevated() {
  const out = spawnSync('net', ['session'], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
  return out.status === 0;
}

function distArtifacts() {
  if (!fs.existsSync(DIST)) return [];
  return fs
    .readdirSync(DIST)
    .filter((name) => /^Nyx-Setup-\d+\.\d+\.\d+\.exe$/i.test(name))
    .sort();
}

function legacyArtifacts() {
  if (!fs.existsSync(LEGACY)) return [];
  return fs
    .readdirSync(LEGACY)
    .filter((name) => /^Nyx-Setup-\d+\.\d+\.\d+\.exe$/i.test(name))
    .sort();
}

check('1. 安装器 e2e 脚本在，且支持 --cross 与 --from（跨两版才有意义）', () => {
  const body = read(E2E);
  return {
    ok: !!body && body.includes('--cross') && body.includes('--from'),
    detail: { bytes: body.length, cross: body.includes('--cross'), from: body.includes('--from') },
  };
});

check('2. 安装器 e2e 的四条链路断言还在（全新 / 降级 / 升级 / 卸载）', () => {
  const body = read(E2E);
  const labels = ['全新', '降级', '升级', '修复', '卸载'];
  const missing = labels.filter((word) => !body.includes(word));
  return { ok: missing.length === 0, detail: { missing } };
});

check('3. 发版门禁真的会跑它：make-release 带 --with-installer-test 且会打印"没跑"的原因', () => {
  const body = read(RELEASE);
  const flag = body.includes('with-installer-test');
  const gate = /installerE2eGate|withInstallerTest/i.test(body);
  // 没跑时也要有一行说明（不允许静默）
  const explains = /没跑|未跑|跳过/.test(body);
  return { ok: flag && gate && explains, detail: { flag, gate, explains } };
});

check('4. 夜间任务链路在：脚本写记录、写状态 JSON，注册逻辑独立成模块', () => {
  const nightly = read(NIGHTLY);
  const task = read(NIGHTLY_TASK);
  const record = nightly.includes('安装器e2e夜间记录.md');
  const json = nightly.includes('nightly-e2e.json');
  const register = /buildRegisterArgs/.test(task);
  return { ok: record && json && register, detail: { record, json, register, taskBytes: task.length } };
});

check('5. 计划任务默认不用最高权限（用户目录安装，普通权限就够）', () => {
  // 只 grep 字符串会被注释里的 `/RL HIGHEST` 骗到：这里直接调函数看默认参数拼出什么。
  const nightlyTask = require(path.join(ROOT, 'src', 'core', 'nightly-task.js'));
  const plain = nightlyTask.buildRegisterArgs({
    node: 'C:\\Program Files\\nodejs\\node.exe',
    script: path.join(ROOT, 'scripts', 'nightly-e2e.js'),
    taskName: 'Nyx-nightly-e2e',
  });
  const forced = nightlyTask.buildRegisterArgs({
    node: 'C:\\Program Files\\nodejs\\node.exe',
    script: path.join(ROOT, 'scripts', 'nightly-e2e.js'),
    taskName: 'Nyx-nightly-e2e',
    elevated: true,
  });
  const plainArgs = (plain && plain.args) || [];
  const forcedArgs = (forced && forced.args) || [];
  const ok =
    plain.ok === true &&
    !plainArgs.includes('/RL') &&
    plain.elevated === false &&
    forcedArgs.includes('/RL') &&
    forcedArgs.includes('HIGHEST');
  return {
    ok,
    detail: {
      默认带提权: plainArgs.includes('/RL'),
      显式要求时带提权: forcedArgs.includes('/RL'),
    },
  };
});

check('6. 记录字段够把结论读出来（时间 / 断言 / 通过 / 失败 / 结果）', () => {
  const file = recordFile();
  if (!file) {
    if (!readStatus()) return skipNoRecord();
    const status = readStatus();
    const need = ['at', 'total', 'passed', 'failed', 'skipped', 'ok'];
    const missing = need.filter((key) => !(key in status));
    return { ok: missing.length === 0, detail: { source: 'nightly-e2e.json', missing } };
  }
  const body = read(file);
  const need = ['时间', '断言', '通过', '失败', '结果'];
  const missing = need.filter((word) => !body.includes(word));
  return { ok: body.length > 0 && missing.length === 0, detail: { source: path.relative(ROOT, file) || file, bytes: body.length, missing } };
});

check('7. 最近一次记录可解析，且它指向的步骤日志真的在（日志没了等于抓不到证据）', () => {
  const last = parseLastRecord();
  if (!last) return skipNoRecord();
  const logPath = logPathOf(last.note);
  if (!logPath) {
    return { ok: false, detail: { at: last.at, source: last.source, reason: '最近一条没有「日志：」备注，出问题时无从复核' } };
  }
  const logBytes = fs.existsSync(logPath) ? fs.statSync(logPath).size : -1;
  return {
    ok: logBytes > 0,
    detail: {
      at: last.at,
      source: last.source,
      rows: last.rows,
      log: logPath,
      logBytes,
      hint: logBytes > 0 ? '' : '日志文件不在：重跑 node scripts/nightly-e2e.js --run（日志现在写 userData\\nightly-logs）',
    },
  };
});

check('8. 最近一次安装器 e2e 的结论是通过', () => {
  const last = parseLastRecord();
  if (!last) return skipNoRecord();
  const pass = /通过/.test(last.result || '');
  return { ok: pass, detail: last ? { result: last.result, failed: last.failed, skipped: last.skipped } : '没记录' };
});

check(`9. 最近一次记录不超过 ${MAX_AGE_DAYS} 天（过期等于没门禁）`, () => {
  const last = parseLastRecord();
  if (!last) return skipNoRecord();
  const age = last ? ageDays(last.at) : null;
  const ok = age !== null && age <= MAX_AGE_DAYS;
  return {
    ok,
    detail: {
      at: last && last.at,
      ageDays: age,
      limit: MAX_AGE_DAYS,
      hint: ok ? '' : '刷新方法：node scripts/nightly-e2e.js --run（或发版时 make-release --with-installer-test）',
    },
  };
});

check('10. 当前版本的安装包在 dist 里（不在也要说清缺什么）', () => {
  const want = `Nyx-Setup-${PKG.version}.exe`;
  const have = distArtifacts();
  return { ok: have.includes(want), detail: { want, have } };
});

check('11. 有一份旧版基线可升级（dist\\legacy，至少一个）', () => {
  const have = legacyArtifacts();
  return { ok: have.length > 0, detail: { legacy: have } };
});

check('12. 能判定当前进程是否提权（判不出来就不许假装能跑）', () => {
  const elevated = isElevated();
  return { ok: typeof elevated === 'boolean', detail: { elevated } };
});

const wantRun = process.argv.includes('--run') || process.env.NYX_INSTALLER_E2E === '1';
const artifacts = distArtifacts();
const legacy = legacyArtifacts();
const currentInstaller = path.join(DIST, `Nyx-Setup-${PKG.version}.exe`);
const elevated = isElevated();
const canRun = fs.existsSync(currentInstaller) && legacy.length > 0 && elevated;

// 默认策略下第 13 项是「本次没真跑」，那是**按策略跳过**、不是通过：
// 汇总行必须把它单独说出来，否则「16 项」与「15/16」两个数字会互相打脸（2026-12-01 复核点名；1.22.1 加了两项协议注册检查）。
let policySkips = 0;
if (!wantRun) {
  policySkips += 1;
  console.log(
    `[Nyx] — 13. 本次没有真跑安装器 e2e（默认策略：日常门禁用"最近一次结论 + 不超过 ${MAX_AGE_DAYS} 天"把关）`,
  );
  console.log('[Nyx]   要真跑：node scripts/verify-installer-gate.js --run 或 NYX_INSTALLER_E2E=1 npm run verify');
} else if (!canRun) {
  const why = [];
  if (!fs.existsSync(currentInstaller)) why.push(`缺安装包 dist\\Nyx-Setup-${PKG.version}.exe`);
  if (!legacy.length) why.push('缺旧版基线 dist\\legacy');
  if (!elevated) why.push('当前进程没有提权');
  console.log(`[Nyx] ✘ 13. 要求真跑，但跑不了：${why.join('；')}`);
  results.push({ name: '13. 要求真跑时的前置条件', ok: false, detail: why.join('；') });
} else {
  const from = path.join(LEGACY, legacy[0]);
  console.log(`[Nyx] … 13. 正在真跑安装器 e2e（基线 ${legacy[0]}），这要几分钟`);
  const out = spawnSync(
    process.execPath,
    [path.join('scripts', 'test-installer-e2e.js'), '--cross', `--from=${from}`],
    { cwd: ROOT, windowsHide: true, encoding: 'utf8', timeout: 45 * 60 * 1000 },
  );
  const tail = `${out.stdout || ''}${out.stderr || ''}`.trim().split(/\r?\n/).slice(-6).join(' / ');
  const passedLine = /通过/.test(out.stdout || '');
  const ok = out.status === 0 && passedLine;
  console.log(`[Nyx] ${ok ? '✔' : '✘'} 13. 真跑安装器 e2e：exit=${out.status}`);
  results.push({ name: '13. 真跑安装器 e2e', ok, detail: `exit=${out.status}｜${tail}` });
}

check('14. 门禁本身被文档承认（CHANGELOG 写明这一条是日常门禁，不是可选项）', () => {
  const body = read(path.join(ROOT, 'docs', 'CHANGELOG.md'));
  const mentioned = body.includes('安装器 e2e') || body.includes('安装器e2e');
  // CHANGELOG 里写的是 `verify-installer-gate`（不带 .js），别因为后缀差异误红。
  const wired = /verify-installer-gate(\.js)?/.test(body) || body.includes('日常门禁');
  return { ok: mentioned && wired, detail: { mentioned, wired } };
});

// 1.22.1（P-03）：协议注册的两头都要有人管——装完能用，卸完不留垃圾。
check('15. 卸载脚本会清掉 nyx:// 的 per-user 注册（HKCU\\Software\\Classes\\nyx）', () => {
  const nsh = read(path.join(ROOT, 'build', 'installer.nsh'));
  const un = nsh.slice(nsh.indexOf('!macro customUnInstall'));
  const body = un.slice(0, un.indexOf('!macroend'));
  const del = /DeleteRegKey\s+HKCU\s+"Software\\Classes\\nyx"/i.test(body);
  return { ok: del, detail: { hasCustomUnInstall: un.startsWith('!macro customUnInstall'), deleteRegKey: del } };
});

check('16. 解包版不覆盖 nyx:// 注册（win-unpacked 短路，且注释写明原因）', () => {
  const mainSrc = read(path.join(ROOT, 'src', 'main.js'));
  const fn = mainSrc.slice(mainSrc.indexOf('function registerProtocolClient()'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  const guard = /if\s*\(\s*\/\[\\\\\/\]win-unpacked\[\\\\\/\]\/i\.test\(process\.execPath\)\s*\)\s*\{/.test(body);
  const explained = body.includes('解包') && body.includes('win-unpacked');
  return { ok: guard && explained, detail: { guard, explained } };
});

const passed = results.filter((row) => row.ok).length;
const skipped = results.filter((row) => row.skip).length;
const failed = results.length - passed;
const totalPolicySkips = policySkips + skipped;
console.log('');
if (failed > 0) {
  console.log(`[Nyx] 安装器 e2e 门禁回归失败：${passed - skipped}/${results.length} 项通过`);
  for (const row of results) if (!row.ok) console.log(`  ✘ ${row.name}　｜${row.detail}`);
  process.exitCode = 1;
} else {
  console.log(
    `[Nyx] 安装器 e2e 门禁回归通过：${passed - skipped}/${results.length} 项全绿${totalPolicySkips ? `（另有 ${totalPolicySkips} 项按策略跳过，未计入）` : ''}`,
  );
  process.exitCode = 0;
}
