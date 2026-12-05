'use strict';

/**
 * 实时风控（Risk Guard）
 *
 * 对每个 Session 的出站连接做统一体检与留痕：
 *   1. 协议白名单校验——不在白名单的协议直接阻断；
 *   2. 连接审计——记录每一条连接的 URL、资源类型、完成状态；
 *   3. 规则挂载点——evaluate() 是唯一决策入口，后续可在此接入域名黑名单、
 *      用户自定义规则，或与卡巴斯基等外部安全软件联动。
 *
 * 注意：本模块只做"本地判据"，不代替杀软的网络层拦截；
 * 与卡巴斯基 HTTPS 扫描共存的注意事项见 README。
 */

const MAX_LOG = 800;

/** 环形审计日志 */
const RISK_LOG = [];

/** 允许出站的协议白名单（其余一律阻断） */
const ALLOWED_SCHEMES = new Set([
  'http:',
  'https:',
  'ws:',
  'wss:',
  'data:',
  'blob:',
  'about:',
  'file:',
  'devtools:',
  'chrome:',
  'chrome-extension:',
]);

function record(entry) {
  RISK_LOG.push(entry);
  if (RISK_LOG.length > MAX_LOG) {
    RISK_LOG.splice(0, RISK_LOG.length - MAX_LOG);
  }
}

function normalizeUrl(raw) {
  if (typeof raw !== 'string') return '';
  return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
}

/**
 * 第一段：协议风控（这是本文件从 1.17 起就有的判定，行为一行不许变）。
 * @param {{ url: string }} details
 * @returns {{ allow: boolean, reason?: string }}
 */
function evaluateRisk(details) {
  let protocol = '';
  try {
    protocol = new URL(details.url).protocol;
  } catch {
    protocol = '';
  }

  if (!protocol || !ALLOWED_SCHEMES.has(protocol)) {
    return { allow: false, reason: `协议不在白名单：${protocol || '未知'}` };
  }
  return { allow: true };
}

/**
 * 组合链：把「风控」与「拦截列表」两段判定合成一个结论（M1 T1.1）。
 *
 * 为什么必须合成：Electron 每个 session 的 onBeforeRequest **只能有一个监听器**，
 * 再挂一个就会顶掉本文件已有的协议白名单与审计。所以拦截列表不许自己挂监听器，
 * 只能在这里接一段——这也是本文件被叫作「组合链」的原因。
 *
 * 优先级（与计划 §3 一致）：协议风控 → 站点放行 → 拦截列表 → 放行。
 * 放行名单压在列表之前，是因为「误伤登录/支付」是全仓最容易出的事故，
 * 放行必须是这个链里最容易生效的那一步；风控压在放行之前，是因为协议白名单
 * 属于安全底线，不该被任何站点级例外绕过。
 *
 * @param {{ risk?: {allow: boolean, reason?: string}, allowed?: boolean, listed?: {allow: boolean, reason?: string} }} parts
 * @returns {{ allow: boolean, reason?: string, blockedBy: 'risk'|'list'|'allowlist'|null }}
 */
function composeVerdict(parts) {
  const risk = parts && parts.risk ? parts.risk : { allow: true };
  if (risk.allow === false) {
    return { allow: false, reason: risk.reason, blockedBy: 'risk' };
  }
  if (parts && parts.allowed === true) {
    return { allow: true, blockedBy: 'allowlist' };
  }
  const listed = parts && parts.listed ? parts.listed : { allow: true };
  if (listed.allow === false) {
    return { allow: false, reason: listed.reason, blockedBy: 'list' };
  }
  return { allow: true, blockedBy: null };
}

/**
 * 唯一决策入口：先跑风控，再跑拦截列表（M1 T1.2 会把列表判定填进 options.list）。
 *
 * @param {{ url: string, resourceType?: string, method?: string }} details
 * @param {{ list?: { allow: boolean, reason?: string }|null, allowed?: boolean }} [options]
 * @returns {{ allow: boolean, reason?: string, blockedBy: 'risk'|'list'|'allowlist'|null }}
 */
function evaluate(details, options) {
  const risk = evaluateRisk(details);
  const opts = options || {};
  // 风控不过就直接出结论，连列表都不用问（省一次索引查找，也让 reason 更准）
  if (risk.allow === false) return composeVerdict({ risk });
  return composeVerdict({ risk, allowed: opts.allowed === true, listed: opts.list || null });
}

/**
 * 为一个 Session 装配风控钩子。
 * @param {Electron.Session} ses
 * @param {{ mode?: 'normal'|'private', decide?: ((details: { url: string, resourceType?: string, method?: string }) => { allow: boolean, reason?: string, blockedBy?: string|null })|null }} options
 *   decide：外部决策函数（1.22 M1 起由主进程传入，内部把「风控 + 站点放行 + 拦截列表」合起来算）。
 *   不传就退化成只有协议风控，与 1.21 行为一致——这条默认值是为了让纯函数断言不必构造磁盘状态。
 */
function installRiskGuard(ses, { mode = 'normal', decide = null } = {}) {
  // 请求发出前：判定放行 / 阻断
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    const fromDecider = decide ? decide(details) : null;
    const verdict = fromDecider || evaluate(details);

    if (!verdict.allow) {
      record({
        ts: Date.now(),
        mode,
        action: 'block',
        // blockedBy 让「为什么断」可区分：协议风控 / 拦截列表 / （将来）其他来源
        blockedBy: verdict.blockedBy || 'risk',
        reason: verdict.reason,
        url: normalizeUrl(details.url),
        resourceType: details.resourceType,
        method: details.method,
      });
      return callback({ cancel: true });
    }

    record({
      ts: Date.now(),
      mode,
      action: 'allow',
      // 放行也要记来源：allowlist 表示「站点例外命中」，null 表示没人拦、正常放行
      blockedBy: verdict.blockedBy || null,
      // 两个分区都已 setProxy 固定到 127.0.0.1:7897，此处标记即代表走代理
      proxied: true,
      url: normalizeUrl(details.url),
      resourceType: details.resourceType,
      method: details.method,
    });
    return callback({});
  });

  // 请求完成：记录状态码
  ses.webRequest.onCompleted({ urls: ['*://*/*'] }, (details) => {
    record({
      ts: Date.now(),
      mode,
      action: 'complete',
      statusCode: details.statusCode,
      url: normalizeUrl(details.url),
      resourceType: details.resourceType,
    });
  });

  // 请求异常（超时 / 连接被拒 / 代理不可用等）
  ses.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, (details) => {
    record({
      ts: Date.now(),
      mode,
      action: 'error',
      reason: details.error,
      url: normalizeUrl(details.url),
      resourceType: details.resourceType,
    });
  });
}

/**
 * 读取风控日志（供本地 API 暴露）。
 * @param {{ limit?: number, onlyBlocked?: boolean }} options
 */
function getRiskLog({ limit = 100, onlyBlocked = false } = {}) {
  const list = onlyBlocked
    ? RISK_LOG.filter((item) => item.action === 'block' || item.action === 'error')
    : RISK_LOG;
  return list.slice(-Math.max(1, Math.min(limit, MAX_LOG)));
}

module.exports = {
  installRiskGuard,
  getRiskLog,
  // 纯函数导出给断言用：组合链的优先级是这个模块唯一需要单独盯的逻辑
  evaluate,
  evaluateRisk,
  composeVerdict,
  ALLOWED_SCHEMES,
};
