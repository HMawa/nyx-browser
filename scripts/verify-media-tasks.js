'use strict';

/**
 * 媒体下载调度（`src/core/media-tasks.js`）的回归：重试节奏、并发上限、
 * 取消语义、进度文案、四种收尾结论，以及"这一层不许碰网络与磁盘"的静态守卫。
 *
 * 全部是纯 Node，不起 Electron。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../src/core/media-tasks');

let passed = 0;
let failed = 0;

function check(label, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✘ ${label}`);
    console.log(`      ${(err && err.message) || err}`);
  }
}

async function checkAsync(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✘ ${label}`);
    console.log(`      ${(err && err.message) || err}`);
  }
}

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'media-tasks.js'), 'utf8');

(async () => {
  console.log('媒体下载调度');

  check('并发与重试节奏是规划里写死的数', () => {
    assert.strictEqual(core.CONCURRENCY, 4);
    assert.deepStrictEqual(core.RETRY_DELAYS, [400, 1200, 3000]);
    assert.strictEqual(core.MAX_ATTEMPTS, 4);
  });

  check('第 n 次失败等多久：400 / 1200 / 3000，第四次不再试', () => {
    assert.strictEqual(core.nextRetryDelay(1), 400);
    assert.strictEqual(core.nextRetryDelay(2), 1200);
    assert.strictEqual(core.nextRetryDelay(3), 3000);
    assert.strictEqual(core.nextRetryDelay(4), null);
    assert.strictEqual(core.nextRetryDelay(0), null);
    assert.strictEqual(core.nextRetryDelay('x'), null);
  });

  check('不可重试的失败一次都不重试', () => {
    assert.strictEqual(core.nextRetryDelay(1, false), null);
  });

  check('403 / 404 / 410 不重试，408 / 429 / 5xx / 网络错误重试', () => {
    assert.strictEqual(core.isRetryableStatus(403), false);
    assert.strictEqual(core.isRetryableStatus(404), false);
    assert.strictEqual(core.isRetryableStatus(410), false);
    assert.strictEqual(core.isRetryableStatus(408), true);
    assert.strictEqual(core.isRetryableStatus(429), true);
    assert.strictEqual(core.isRetryableStatus(500), true);
    assert.strictEqual(core.isRetryableStatus(503), true);
    assert.strictEqual(core.isRetryableStatus(0), true);
    assert.strictEqual(core.isRetryableStatus(undefined), true);
    assert.strictEqual(core.isRetryableStatus(200), false);
  });

  check('空清单的进度是 empty，不会被算成 100%', () => {
    const p = core.createProgress(0);
    assert.strictEqual(p.status, 'empty');
    assert.strictEqual(core.percentOf(p), 0);
    assert.ok(core.describeProgress(p).includes('0/0 段'));
  });

  check('进度只增不减，失败也算"处理完一段"', () => {
    let p = core.createProgress(3, 3000);
    p = core.markRunning(p);
    assert.strictEqual(p.status, 'running');
    p = core.markDone(p, 0, 1000);
    assert.strictEqual(p.done, 1);
    assert.strictEqual(p.bytes, 1000);
    assert.strictEqual(core.percentOf(p), 33);
    p = core.markFailed(p, 1, '取不到');
    assert.strictEqual(p.failed, 1);
    assert.strictEqual(p.lastReason, '取不到');
    p = core.markDone(p, 2, 900);
    assert.strictEqual(p.status, 'partial');
    assert.strictEqual(core.percentOf(p), 100);
  });

  check('字节数永远带「~」，单位换算好看', () => {
    assert.strictEqual(core.formatBytes(0), '~0 B');
    assert.strictEqual(core.formatBytes(512), '~512 B');
    assert.strictEqual(core.formatBytes(1024), '~1 KB');
    assert.strictEqual(core.formatBytes(1536), '~1.5 KB');
    assert.strictEqual(core.formatBytes(3 * 1024 * 1024), '~3 MB');
  });

  check('进度文案同时给段数与估算字节', () => {
    let p = core.createProgress(10, 10 * 1024 * 1024);
    p = core.markRunning(p);
    p = core.markDone(p, 0, 1024 * 1024);
    const text = core.describeProgress(p);
    assert.ok(text.includes('1/10 段'), text);
    assert.ok(text.includes('~1 MB'), text);
    assert.ok(text.includes('~10 MB'), text);
  });

  check('四种收尾结论都是中文，且能区分取消 / 全失败 / 部分失败', () => {
    const empty = core.summarize(core.createProgress(0));
    assert.strictEqual(empty.ok, false);
    assert.ok(empty.reason.includes('没有分片'));

    let all = core.createProgress(2);
    all = core.markRunning(all);
    all = core.markFailed(all, 0, 'HTTP 403');
    all = core.markFailed(all, 1, 'HTTP 403');
    assert.strictEqual(all.status, 'failed');
    const allSummary = core.summarize(all);
    assert.strictEqual(allSummary.ok, false);
    assert.ok(allSummary.reason.includes('全部失败'), allSummary.reason);

    let some = core.createProgress(2);
    some = core.markRunning(some);
    some = core.markDone(some, 0, 100);
    some = core.markFailed(some, 1, '超时');
    const someSummary = core.summarize(some);
    assert.strictEqual(someSummary.status, 'partial');
    assert.ok(someSummary.reason.includes('1/2 段成功'), someSummary.reason);

    const cancelled = core.markCancelled(core.createProgress(3));
    assert.ok(core.summarize(cancelled).reason.includes('已取消'));
  });

  await checkAsync('全部成功：段数、字节、结论都对', async () => {
    const seen = [];
    const res = await core.runSegments({
      items: [1, 2, 3],
      concurrency: 2,
      estimateBytes: 600,
      run: async (item, index) => {
        seen.push(index);
        return { ok: true, bytes: 100 * item };
      },
      sleep: async () => {},
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.progress.done, 3);
    assert.strictEqual(res.progress.failed, 0);
    assert.strictEqual(res.progress.bytes, 600);
    assert.deepStrictEqual(seen.sort(), [0, 1, 2]);
    assert.ok(res.reason.includes('已完成'));
  });

  await checkAsync('失败两次后成功：按 400 / 1200 等，第三次拿下', async () => {
    const waits = [];
    let attempts = 0;
    const res = await core.runSegments({
      items: ['a'],
      retryDelays: [400, 1200, 3000],
      run: async () => {
        attempts += 1;
        if (attempts < 3) return { ok: false, reason: '超时', status: 504 };
        return { ok: true, bytes: 10 };
      },
      sleep: async (ms) => waits.push(ms),
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(attempts, 3);
    assert.deepStrictEqual(waits, [400, 1200]);
  });

  await checkAsync('403 只试一次，不做无谓重试', async () => {
    let attempts = 0;
    const res = await core.runSegments({
      items: ['a', 'b'],
      concurrency: 1,
      run: async () => {
        attempts += 1;
        return { ok: false, reason: 'HTTP 403', status: 403 };
      },
      sleep: async () => {
        throw new Error('不该等待');
      },
    });
    assert.strictEqual(attempts, 2);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.failures.length, 2);
    assert.strictEqual(res.progress.status, 'failed');
    assert.strictEqual(res.progress.lastReason, 'HTTP 403');
  });

  await checkAsync('并发上限不超过 4，且确实并行跑过', async () => {
    let inFlight = 0;
    let peak = 0;
    const res = await core.runSegments({
      items: Array.from({ length: 12 }, (_, i) => i),
      run: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return { ok: true, bytes: 1 };
      },
      sleep: async () => {},
    });
    assert.strictEqual(res.ok, true);
    assert.ok(peak <= core.CONCURRENCY, `峰值 ${peak}`);
    assert.ok(peak >= 2, `峰值 ${peak}，说明没并行`);
  });

  await checkAsync('取消之后不再派发新分片，结论是"已取消"', async () => {
    let finished = 0;
    let stop = false;
    const res = await core.runSegments({
      items: Array.from({ length: 20 }, (_, i) => i),
      concurrency: 1,
      shouldCancel: () => stop,
      run: async () => {
        finished += 1;
        stop = true;
        return { ok: true, bytes: 1 };
      },
      sleep: async () => {},
    });
    assert.strictEqual(res.progress.status, 'cancelled');
    assert.strictEqual(res.ok, false);
    assert.ok(finished <= 2, `只该跑 1~2 段，实际 ${finished}`);
    assert.ok(res.reason.includes('已取消'), res.reason);
  });

  await checkAsync('空清单不启动任何请求', async () => {
    let calls = 0;
    const res = await core.runSegments({ items: [], run: async () => { calls += 1; return { ok: true }; } });
    assert.strictEqual(calls, 0);
    assert.strictEqual(res.ok, false);
    assert.ok(res.reason.includes('没有分片'), res.reason);
  });

  await checkAsync('run 抛异常也只算一次失败并按可重试处理', async () => {
    let attempts = 0;
    const res = await core.runSegments({
      items: ['x'],
      run: async () => {
        attempts += 1;
        throw new Error('连接被重置');
      },
      sleep: async () => {},
    });
    assert.strictEqual(attempts, core.MAX_ATTEMPTS);
    assert.strictEqual(res.progress.status, 'failed');
    assert.ok(res.progress.lastReason.includes('连接被重置'), res.progress.lastReason);
  });

  check('这一层不许碰网络、磁盘与 Electron', () => {
    assert.ok(!/require\(['"]electron['"]\)/.test(source), '不许 require electron');
    assert.ok(!/\bfetch\s*\(/.test(source), '不许 fetch');
    assert.ok(!/require\(['"]node:fs['"]\)|require\(['"]fs['"]\)/.test(source), '不许读写文件');
    assert.ok(!/XMLHttpRequest|net\.request|https?:\/\//.test(source), '不许直接发请求');
  });

  console.log(`\n共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exitCode = failed ? 1 : 0;
})();
