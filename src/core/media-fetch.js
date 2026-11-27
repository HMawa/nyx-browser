'use strict';

/**
 * 媒体取数层：把"怎么发请求、失败怎么说人话"这些规则抽出来。
 *
 * 为什么单独一层：
 *   下载分片这件事真正的坑不在字节处理（那在 media-download.js），而在
 *   「请求带不带 Cookie / Referer」「403 是防盗链还是真没权限」「超时该怎么讲」
 *   —— 这些规则必须能脱离 Electron 反复验证，否则每次只能靠真站点试。
 *
 * 边界：
 *   - 本模块不发请求、不读环境、不 require electron；
 *   - 域名拦截复用 net-safety（本机/内网/元数据地址一律拒绝，和图片取数同一套口径）。
 */

const netSafety = require('./net-safety');

/** 单段下载的超时：切片一般几 MB，20 秒够；卡住的连接不该无限等 */
const SEGMENT_TIMEOUT_MS = 20000;

/** 清单请求的超时：清单是文本，15 秒足够，超时说明链路有问题 */
const MANIFEST_TIMEOUT_MS = 15000;

/** 单段上限 64 MB：正常切片远小于它，超过多半是把整片当切片了 */
const SEGMENT_MAX_BYTES = 64 * 1024 * 1024;

/** 清单上限 4 MB：再大的清单也不该按"多码率索引"处理 */
const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;

/** 一次任务里同时存在的分片临时文件数上限（= 并发数 × 重试余量） */
const MAX_PARALLEL_SEGMENTS = 4;

/**
 * 请求参数：必须带页面同款 Cookie 与 Referer。
 *
 * 只带 Accept 不带 Referer 时，很多站点的切片地址会 403——它们按 Referer 判盗链。
 * `credentials: 'include'` 让 session 自己的 Cookie 生效；不自己拼 Cookie 头，
 * 免得和内核的 cookie 存储打架。
 */
function buildRequestInit(options) {
  const opts = options || {};
  const headers = { accept: opts.accept || '*/*' };
  if (opts.referer) headers.referer = opts.referer;
  if (opts.origin) headers.origin = opts.origin;
  const init = {
    method: 'GET',
    credentials: 'include',
    redirect: 'follow',
    headers,
  };
  if (opts.signal) init.signal = opts.signal;
  return init;
}

/** 取数前的地址判定：和图片取数的口径一致，内网/本机/元数据一律不碰 */
function checkTarget(rawUrl, options) {
  const verdict = netSafety.classifyFetchTarget(rawUrl);
  if (verdict && verdict.ok) return { ok: true };
  // 验证旋钮：隔离 e2e 只能用本机 HTTP 源（127.0.0.1），而"只取公网"这条规则
  // 恰恰要拦回环。调用方显式传 allowLoopback 时**只**放行 loopback——
  // 内网、链路本地、云元数据照旧拒绝，免得这个旋钮变成 SSRF 的后门。
  // 生产路径永远不传它：主进程只在 NYX_MEDIA_ALLOW_LOOPBACK=1 时才置真。
  if (options && options.allowLoopback === true && verdict && verdict.kind === 'loopback') {
    return { ok: true, loopback: true };
  }
  const host = (verdict && verdict.host) || '这个地址';
  const reason = (verdict && verdict.reason) || '地址不安全';
  // 不复用 describeBlockedFetch：那句尾巴写的是「本页只允许取公网图片」，用在切片上不对
  return { ok: false, error: `${host} 不能取：${reason}。只允许取公网地址。` };
}

/**
 * 失败原因说人话。顺序：超时 → 网络中断 → HTTP 状态 → 兜底。
 *
 * 403/404/410 的文案刻意分开：403 多半是防盗链（换 Cookie/Referer 才有救），
 * 404 是地址过期（重新扫清单），410 是源站已经删了（重试没有意义）。
 */
function describeFetchFailure(input) {
  const info = input || {};
  const status = Number(info.status) || 0;
  const message = String(info.message || '');

  if (info.timeout === true || /abort/i.test(message)) {
    return '等待超时：这一段 20 秒没有响应，先跳过它';
  }
  if (status === 403) return '被源站拒绝（403）：大概率是防盗链，重新打开页面再试';
  if (status === 404) return '分片不存在（404）：清单可能已经过期，重新扫描一次';
  if (status === 410) return '分片已删除（410）：源站不再提供这段';
  if (status === 416) return '分段范围不被接受（416）：清单里的字节范围可能不对';
  if (status >= 500) return `源站出错（${status}）：过一会儿再试`;
  if (status >= 400) return `请求被拒绝（${status}）`;
  if (status === 0) {
    // 没有状态码：有消息说明是网络层报错，连消息都没有就只能承认拿不到原因
    if (!message) return '取这一段失败：没有拿到原因';
    return '网络中断：连不上源站，检查网络或代理后再试';
  }
  if (/ECONN|ENOTFOUND|EAI_AGAIN|network/i.test(message)) {
    return '网络中断：连不上源站，检查网络或代理后再试';
  }
  if (message) return `取这一段失败：${message}`;
  return '取这一段失败：没有拿到原因';
}

/** 清单请求失败的人话版本（比切片多一句"地址是否过期"） */
function describeManifestFailure(input) {
  const info = input || {};
  const status = Number(info.status) || 0;
  if (info.timeout === true) return '清单请求超时：15 秒没有回应，检查网络或代理';
  if (status === 403) return '清单被拒绝（403）：可能需要先在页面里正常播放一次';
  if (status === 404 || status === 410) return '清单地址已失效：重新从页面里扫一次';
  if (status >= 500) return `源站出错（${status}）：过一会儿再试`;
  const base = describeFetchFailure(info);
  return base.startsWith('取这一段失败') ? base.replace('取这一段失败', '取清单失败') : base;
}

/** 进度条上的一行字：段数与字节都写清，字节永远带「~」表示估算 */
function describeTaskLine(progress) {
  const p = progress || {};
  const done = Number(p.done) || 0;
  const total = Number(p.total) || 0;
  if (!total) return '还没有开始';
  const percent = Math.min(100, Math.round((done / total) * 100));
  return `已取 ${done} / ${total} 段（${percent}%）`;
}

/** 任务收尾一句话：成功给落点，失败给原因，取消直说取消 */
function describeTaskEnd(result) {
  const r = result || {};
  if (r.cancelled === true) return '已取消：临时文件已清理';
  if (r.ok === true) return `已保存：${r.path || '（未知路径）'}`;
  const reason = r.error ? String(r.error) : '没有拿到原因';
  return `没能保存：${reason}`;
}

module.exports = {
  SEGMENT_TIMEOUT_MS,
  MANIFEST_TIMEOUT_MS,
  SEGMENT_MAX_BYTES,
  MANIFEST_MAX_BYTES,
  MAX_PARALLEL_SEGMENTS,
  buildRequestInit,
  checkTarget,
  describeFetchFailure,
  describeManifestFailure,
  describeTaskLine,
  describeTaskEnd,
};
