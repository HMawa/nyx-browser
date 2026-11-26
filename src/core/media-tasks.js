'use strict';

/**
 * 媒体下载的调度与进度（纯逻辑，不碰网络、不碰磁盘、不 require 任何东西）。
 *
 * 这一层只回答三件事：
 *   1. 一条分片失败了，要不要重试、隔多久重试；
 *   2. 一批分片同时跑几条、取消时怎么停；
 *   3. 进度怎么说人话（段数是准的，字节数是估的）。
 *
 * 真正的取数、解密、落盘在 `src/core/media-download.js` 里，
 * 它把 `runSegments()` 的 `run` 换成一个"取一段字节"的函数即可。
 * 这样调度规则可以脱离 Electron 直接单测。
 */

/** 同时跑几条分片。太低浪费带宽，太高容易被站点的防盗链掐。 */
const CONCURRENCY = 4;

/** 失败后的重试间隔（毫秒）。第 1 次重试等 400ms，第 2 次 1200ms，第 3 次 3000ms。 */
const RETRY_DELAYS = [400, 1200, 3000];

/** 单段最多尝试次数 = 首次 + 重试次数 */
const MAX_ATTEMPTS = RETRY_DELAYS.length + 1;

/**
 * 哪些失败值得重试。
 *
 * 网络抖动、超时、5xx 值得；403/404/410 这类是"站点就是不给你"，
 * 重试只会白等——规划里写死了「防盗链 403 不重试」。
 * 408（请求超时）与 429（限速）是例外，它们是"过一会儿再来"的意思。
 */
const RETRYABLE_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504]);

function isRetryableStatus(status) {
  const code = Number(status);
  if (!Number.isFinite(code)) return true; // 拿不到状态码（网络错误）按可重试处理
  if (code <= 0) return true;
  if (code >= 500) return RETRYABLE_STATUS.has(code) || code < 600;
  return RETRYABLE_STATUS.has(code);
}

/**
 * 第 `attempt` 次失败之后该等多久；不该再试了返回 null。
 * `attempt` 从 1 开始（第一次尝试失败 = 1）。
 */
function nextRetryDelay(attempt, retryable = true) {
  if (!retryable) return null;
  const index = Number(attempt) - 1;
  if (!Number.isInteger(index) || index < 0) return null;
  if (index >= RETRY_DELAYS.length) return null;
  return RETRY_DELAYS[index];
}

/** 新建一份进度。`estimateBytes` 是清单里算出来的总字节估计，可以没有。 */
function createProgress(total, estimateBytes) {
  const count = Math.max(0, Number(total) || 0);
  const estimate = Number(estimateBytes);
  return {
    total: count,
    done: 0,
    failed: 0,
    bytes: 0,
    estimateBytes: Number.isFinite(estimate) && estimate > 0 ? Math.round(estimate) : 0,
    status: count === 0 ? 'empty' : 'pending',
  };
}

/** 记一段成功。重复记同一段会抛错——多算一段就等于把进度说多。 */
function markDone(progress, index, bytes) {
  const next = { ...progress };
  const size = Math.max(0, Number(bytes) || 0);
  next.done = progress.done + 1;
  next.bytes = progress.bytes + size;
  next.lastIndex = index;
  if (next.done + next.failed >= next.total) {
    next.status = next.failed > 0 ? 'partial' : 'done';
  } else {
    next.status = 'running';
  }
  return next;
}

/** 记一段失败（重试用尽之后才该记）。 */
function markFailed(progress, index, reason) {
  const next = { ...progress };
  next.failed = progress.failed + 1;
  next.lastIndex = index;
  next.lastReason = String(reason || '');
  if (next.done + next.failed >= next.total) {
    next.status = next.done === 0 ? 'failed' : 'partial';
  } else {
    next.status = 'running';
  }
  return next;
}

/** 开始跑（把 pending 变成 running）。 */
function markRunning(progress) {
  if (progress.status !== 'pending') return { ...progress };
  return { ...progress, status: 'running' };
}

/** 已取消：状态置 cancelled，进度保留（用户要看到停在哪）。 */
function markCancelled(progress) {
  return { ...progress, status: 'cancelled' };
}

/** 百分比（段数为准，四舍五入到整数）。空清单给 0。 */
function percentOf(progress) {
  const finished = progress.done + progress.failed;
  if (!progress.total) return 0;
  return Math.min(100, Math.round((finished / progress.total) * 100));
}

/** 「~」前缀：字节数永远是估的（分段有头部开销，实际大小会差一点）。 */
function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '~0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 ? Math.round(size) : Math.round(size * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `~${text} ${units[unit]}`;
}

/** 一行进度文案，给界面直接用。 */
function describeProgress(progress) {
  const finished = progress.done + progress.failed;
  const chunks = [`${finished}/${progress.total} 段`];
  if (progress.estimateBytes > 0) {
    chunks.push(`${formatBytes(progress.bytes)} / ${formatBytes(progress.estimateBytes)}`);
  } else if (progress.bytes > 0) {
    chunks.push(formatBytes(progress.bytes));
  }
  if (progress.status === 'cancelled') chunks.push('已取消');
  else if (progress.status === 'failed') chunks.push('失败');
  else if (progress.status === 'partial') chunks.push('部分失败');
  return chunks.join(' · ');
}

/** 收尾结论：成功 / 部分失败 / 失败 / 取消，都带中文原因。 */
function summarize(progress) {
  const { done, failed, total } = progress;
  if (progress.status === 'cancelled') {
    return { ok: false, status: 'cancelled', reason: `已取消：下到 ${done}/${total} 段。` };
  }
  if (progress.status === 'empty') {
    return { ok: false, status: 'empty', reason: '清单里没有分片，没什么可下的。' };
  }
  if (failed === 0 && done === total) {
    return { ok: true, status: 'done', reason: `已完成：${done} 段，${formatBytes(progress.bytes)}。` };
  }
  if (done === 0) {
    return { ok: false, status: 'failed', reason: `全部失败：${total} 段都没拿到（${progress.lastReason || '原因不明'}）。` };
  }
  return {
    ok: false,
    status: 'partial',
    reason: `部分失败：${done}/${total} 段成功，${failed} 段失败（${progress.lastReason || '原因不明'}）。`,
  };
}

/**
 * 跑一批分片。
 *
 * `items` 是任意数组（下标即分片序号），`run(item, index, attempt)` 返回
 * `{ ok: true, bytes }` 或 `{ ok: false, reason, retryable }`。
 * 返回 Promise，resolve 一份最终进度 + 失败明细。
 *
 * 取消：`shouldCancel()` 返回 true 时不再派发新的分片，正在跑的那几条等它自己结束
 * （不强行掐断请求，避免半截文件），然后整批以 cancelled 收尾。
 */
async function runSegments({
  items,
  run,
  concurrency = CONCURRENCY,
  retryDelays = RETRY_DELAYS,
  estimateBytes = 0,
  shouldCancel = () => false,
  onProgress = () => {},
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const list = Array.isArray(items) ? items : [];
  let progress = createProgress(list.length, estimateBytes);
  const failures = [];
  if (!list.length) {
    onProgress(progress);
    return { progress, failures, ok: false, reason: summarize(progress).reason };
  }

  progress = markRunning(progress);
  onProgress(progress);

  let cursor = 0;
  let cancelled = false;

  const worker = async () => {
    for (;;) {
      if (cancelled || shouldCancel()) {
        cancelled = true;
        return;
      }
      const index = cursor;
      if (index >= list.length) return;
      cursor += 1;

      let attempt = 0;
      for (;;) {
        attempt += 1;
        let result;
        try {
          result = await run(list[index], index, attempt);
        } catch (err) {
          result = { ok: false, reason: (err && err.message) || '运行异常', retryable: true };
        }
        if (!result || result.ok) {
          progress = markDone(progress, index, result && result.bytes);
          onProgress(progress);
          break;
        }
        const retryable = result.retryable !== false && isRetryableStatus(result.status);
        const delay = attempt < MAX_ATTEMPTS ? nextRetryDelay(attempt, retryable) : null;
        if (delay === null) {
          progress = markFailed(progress, index, result.reason || '取不到这一段');
          onProgress(progress);
          failures.push({ index, reason: result.reason || '取不到这一段', status: result.status });
          break;
        }
        if (shouldCancel()) {
          cancelled = true;
          progress = markCancelled(progress);
          onProgress(progress);
          return;
        }
        // 用注入的等待函数，测试里可以立刻返回
        const wait = Array.isArray(retryDelays) && retryDelays !== RETRY_DELAYS
          ? (Number(retryDelays[attempt - 1]) || 0)
          : delay;
        await sleep(wait);
      }
    }
  };

  const lanes = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  await Promise.all(Array.from({ length: lanes }, () => worker()));

  if (cancelled) {
    progress = markCancelled(progress);
    onProgress(progress);
  }
  const summary = summarize(progress);
  return { progress, failures, ok: summary.ok, reason: summary.reason };
}

module.exports = {
  CONCURRENCY,
  RETRY_DELAYS,
  MAX_ATTEMPTS,
  RETRYABLE_STATUS,
  describeProgress,
  createProgress,
  formatBytes,
  isRetryableStatus,
  markCancelled,
  markDone,
  markFailed,
  markRunning,
  nextRetryDelay,
  percentOf,
  runSegments,
  summarize,
};
