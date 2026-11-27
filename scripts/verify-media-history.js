/**
 * 媒体下载历史的断言（1.21.0 P0 第七步）。
 *
 * 这一层是纯逻辑：只整理数据，不碰磁盘也不碰 Electron。
 * 所以断言可以直接喂脏输入，不需要起实例。
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const history = require(path.join(ROOT, 'src', 'core', 'media-history.js'));

const results = [];
function check(label, fn) {
  try {
    fn();
    results.push({ label, ok: true, error: '' });
  } catch (err) {
    results.push({ label, ok: false, error: (err && err.message) || String(err) });
  }
}

console.log('媒体下载历史');

check('一条正常记录被整理成固定字段，时间缺省取当前', () => {
  const now = 1700000000000;
  const entry = history.sanitizeEntry(
    { name: 'a.ts', path: 'C:\\out\\a.ts', bytes: 2048, segments: 6, sourceUrl: 'https://x/y.m3u8', at: now },
    now,
  );
  assert.deepStrictEqual(
    { name: entry.name, bytes: entry.bytes, segments: entry.segments, at: entry.at },
    { name: 'a.ts', bytes: 2048, segments: 6, at: now },
  );
  const fallback = history.sanitizeEntry({ path: 'C:\\out\\b.ts' }, now);
  assert.strictEqual(fallback.at, now, '没有 at 时应该用传入的 now');
});

check('没有落点的记录直接丢弃（不许凭空造一条）', () => {
  assert.strictEqual(history.sanitizeEntry({ name: 'a.ts' }), null);
  assert.strictEqual(history.sanitizeEntry({ path: '   ' }), null);
  assert.strictEqual(history.sanitizeEntry(null), null);
});

check('名字从路径兜底，超长截断，字段上限都在', () => {
  const longName = 'x'.repeat(400);
  const entry = history.sanitizeEntry({ path: `C:\\out\\${longName}.ts` });
  assert.ok(entry.name.length <= history.MAX_NAME_LEN, `名字应截断到 ${history.MAX_NAME_LEN}`);
  assert.ok(entry.path.length <= history.MAX_PATH_LEN, `路径应截断到 ${history.MAX_PATH_LEN}`);
  const short = history.sanitizeEntry({ path: 'C:\\out\\only.ts' });
  assert.strictEqual(short.name, 'only.ts');
});

check('脏数值不污染记录：负数/NaN/字符串一律归零', () => {
  const entry = history.sanitizeEntry({ path: 'C:\\a.ts', bytes: -5, segments: Number.NaN, at: 'abc' });
  assert.strictEqual(entry.bytes, 0);
  assert.strictEqual(entry.segments, 0);
  assert.ok(entry.at > 0, 'at 非法时要落成当前时间而不是 0');
});

check('追加一条在最前面，同路径只留最新那次', () => {
  const first = history.appendHistory([], { path: 'C:\\out\\a.ts', bytes: 10, at: 1000 });
  assert.strictEqual(first.added, true);
  const second = history.appendHistory(first.list, { path: 'C:\\out\\a.ts', bytes: 20, at: 2000 });
  assert.strictEqual(second.list.length, 1, '同路径重下不该出现两条');
  assert.strictEqual(second.list[0].bytes, 20, '应保留最新那次的字节数');
});

check('大小写不同的同一路径也算同一条（Windows 不区分）', () => {
  const first = history.appendHistory([], { path: 'C:\\Out\\A.ts', at: 1000 });
  const second = history.appendHistory(first.list, { path: 'c:\\out\\a.ts', at: 2000 });
  assert.strictEqual(second.list.length, 1);
});

check('上限 50 条：第 51 条挤掉最旧的那条', () => {
  let list = [];
  for (let i = 0; i < history.MAX_ENTRIES + 5; i += 1) {
    list = history.appendHistory(list, { path: `C:\\out\\f${i}.ts`, at: 1000 + i }).list;
  }
  assert.strictEqual(list.length, history.MAX_ENTRIES);
  assert.ok(!list.some((row) => row.path === 'C:\\out\\f0.ts'), '最旧的那条应被挤掉');
  const times = list.map((row) => row.at);
  assert.deepStrictEqual(times, [...times].sort((a, b) => b - a), '列表必须从新到旧');
});

check('追加没有落点的记录：不写、并说明原因', () => {
  const result = history.appendHistory([], { name: 'a.ts' });
  assert.strictEqual(result.added, false);
  assert.strictEqual(result.list.length, 0);
  assert.match(result.reason, /没有文件落点/);
});

check('清空会回报清掉几条（界面要能说清）', () => {
  const list = history.trimHistory([{ path: 'C:\\a.ts', at: 1 }, { path: 'C:\\b.ts', at: 2 }]);
  const cleared = history.clearHistory(list);
  assert.strictEqual(cleared.removed, 2);
  assert.strictEqual(cleared.list.length, 0);
  assert.strictEqual(history.clearHistory([]).removed, 0);
});

check('一条描述里同时有名字、大小、段数与时间', () => {
  const line = history.describeEntry({
    path: 'C:\\out\\video.ts',
    bytes: 7455,
    segments: 6,
    at: new Date(2026, 10, 27, 18, 30).getTime(),
  });
  assert.match(line, /video\.ts/);
  assert.match(line, /KB/);
  assert.match(line, /6 段/);
  assert.match(line, /11-27 18:30/);
});

check('字节数说法：0 说「大小未知」，大数带单位', () => {
  assert.strictEqual(history.formatBytes(0), '大小未知');
  assert.strictEqual(history.formatBytes(800), '800 B');
  assert.match(history.formatBytes(1024 * 1024 * 3), /3\.0 MB/);
});

check('汇总说人话：没记录时明说没有，有记录时报条数与总量', () => {
  assert.match(history.summarizeHistory([]).text, /还没有下载记录/);
  const summary = history.summarizeHistory([{ path: 'C:\\a.ts', bytes: 100, at: 1 }, { path: 'C:\\b.ts', bytes: 200, at: 2 }]);
  assert.strictEqual(summary.count, 2);
  assert.strictEqual(summary.bytes, 300);
  assert.match(summary.text, /2 个文件/);
});

check('给界面的载荷带 line 与上限，界面不用自己拼字段', () => {
  const payload = history.historyPayload([{ path: 'C:\\a.ts', bytes: 10, at: 5 }]);
  assert.strictEqual(payload.ok, true);
  assert.strictEqual(payload.limits.maxEntries, history.MAX_ENTRIES);
  assert.match(payload.entries[0].line, /a\.ts/);
  assert.strictEqual(payload.entries.length, 1);
});

/* ---------------- 接线守卫：纯逻辑对不代表主进程接对了 ---------------- */

const MAIN = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const PRELOAD = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
const TOOLBOX_HTML = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
const TOOLBOX_UI = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'toolbox-ui.js'), 'utf8');

check('主进程落了媒体历史文件，且有读与写两个函数', () => {
  assert.match(MAIN, /media-history\.json/);
  assert.match(MAIN, /function readMediaHistory\(/);
  assert.match(MAIN, /function writeMediaHistory\(/);
});

check('只有下载成功才记一条（部分失败、已取消都不进历史）', () => {
  const run = MAIN.slice(MAIN.indexOf('async function mediaTasksRun'), MAIN.indexOf('function cancelMediaTask'));
  assert.match(run, /recordMediaHistory\(/, '收尾时没有记录调用');
  const recordAt = run.indexOf('recordMediaHistory(');
  const doneAt = run.indexOf("task.state = 'done'");
  assert.ok(doneAt > -1 && recordAt > doneAt, '记录必须发生在判定成功之后');
});

check('隐私模式一次都不写历史（不落盘也包括历史）', () => {
  // 只截这个函数体：`readMediaHistory` 定义在它前面，用"切到下一个函数"会把整段切空
  const start = MAIN.indexOf('function recordMediaHistory');
  const record = MAIN.slice(start, start + 1600);
  assert.match(record, /mediaHistory\.appendHistory\(/, '没有把记录并进历史');
  assert.match(record, /writeMediaHistory\(/, '没有写盘');
  assert.match(record, /private/, '记录函数里必须显式排除隐私模式');
});

check('两条 IPC 与两个 preload 接口都在', () => {
  assert.match(MAIN, /ipcMain\.handle\('nyx:media:history'/);
  assert.match(MAIN, /ipcMain\.handle\('nyx:media:history-clear'/);
  assert.match(PRELOAD, /mediaHistory:/);
  assert.match(PRELOAD, /mediaHistoryClear:/);
});

check('工具箱「媒体」页签有「最近下载」区与清空按钮', () => {
  for (const id of ['tb-media-history', 'tb-media-history-clear', 'tb-media-history-meta']) {
    assert.match(TOOLBOX_HTML, new RegExp(`id="${id}"`), `工具箱缺少 #${id}`);
  }
  assert.match(TOOLBOX_UI, /function refreshMediaHistory\(/);
  assert.match(TOOLBOX_UI, /mediaHistoryClear\(/);
});

/* ---------------- 汇总 ---------------- */

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log(`  ✔ ${r.label}`);
  else console.log(`  ✘ ${r.label}\n      ${r.error}`);
}
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项。`);
process.exitCode = failed.length ? 1 : 0;
