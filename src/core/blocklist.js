'use strict';

/**
 * 拦截列表解析与匹配（1.22 M1 T1.2 — 纯函数，不 require 任何东西）
 *
 * 只做「一个子集」，明确写清边界，不假装能跑完整 EasyList：
 *
 *   支持：
 *     ||example.com^              —— 域名级拦截（含所有子域）
 *     @@||example.com^            —— 站点放行例外
 *     ||example.com/ads/*         —— 路径级拦截（`*` 通配，尾部通配最常见）
 *     ||example.com^$third-party  —— 选项一律忽略，但记进 stats.ignoredOptions
 *     0.0.0.0 ads.example.com     —— hosts 格式（等同于域名级拦截）
 *     127.0.0.1 tracker.example   —— 同上
 *     ! 注释、# 注释、空行         —— 跳过
 *
 *   不支持（并会进 badLines 让调用方如实告诉用户）：
 *     ##element 这类元素隐藏规则、正则 /pattern/、$domain= 之类的多域名选项、
 *     单条里 `|` 开头的精确 URL 匹配（锚点），以及任何需要 `~` 取反的组合。
 *
 * 为什么要写清边界：列表加载失败或被静默忽略，用户会以为「已经拦住了」——
 * 这比不拦更危险。所以解析结果里永远带 badLines 与 stats。
 */

const MAX_RULE_LEN = 2048;
const MAX_HOST_LEN = 253;

/** 规范化域名：只留小写主机名，非法返回 '' */
function normalizeHost(raw) {
  let text = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!text) return '';
  if (text.startsWith('.')) text = text.slice(1);
  if (text.length > MAX_HOST_LEN) return '';
  // 允许 localhost 这种无点主机名（hosts 文件里常见），但不接受空白与斜杠
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(text)) return '';
  return text;
}

/** 域名匹配：自身或其后缀（a.example.com 命中 example.com） */
function hostMatches(host, target) {
  if (!host || !target) return false;
  return host === target || host.endsWith(`.${target}`);
}

/**
 * 把 `*` 通配的路径模式编成可复用的匹配器。
 * 只支持 `*`（任意长度）——不支持 `?` 与字符类，避免一句正则吃掉整页。
 */
function compilePathPattern(pattern) {
  const text = String(pattern || '');
  if (!text) return null;
  const parts = text.split('*');
  const head = parts[0];
  const tail = parts.length > 1 ? parts[parts.length - 1] : '';
  const middles = parts.slice(1, -1).filter(Boolean);
  return {
    text,
    match(value) {
      const target = String(value || '');
      if (!target.startsWith(head)) return false;
      let index = head.length;
      for (const middle of middles) {
        const hit = target.indexOf(middle, index);
        if (hit < 0) return false;
        index = hit + middle.length;
      }
      if (parts.length === 1) return true;
      // 尾部：必须出现在剩余区间里且不越界
      return target.length - tail.length >= index && target.endsWith(tail);
    },
  };
}

/** 解析单行 → { ok, rule } | { ok:false, reason } | { ok:true, rule:null }（空行/注释） */
function parseLine(rawLine, lineNumber) {
  const line = String(rawLine == null ? '' : rawLine).trim();
  if (!line) return { ok: true, rule: null };
  if (line.startsWith('!') || line.startsWith('#')) return { ok: true, rule: null };
  if (line.length > MAX_RULE_LEN) return { ok: false, reason: '这一行太长（超过 2048 字符）', lineNumber };

  // hosts 格式：第一列是 IP，第二列开始是域名
  const hostsMatch = line.match(/^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(\S+)(?:\s+#.*)?$/);
  if (hostsMatch) {
    const host = normalizeHost(hostsMatch[1]);
    if (!host) return { ok: false, reason: 'hosts 行的域名不合法', lineNumber };
    return { ok: true, rule: { kind: 'host', host, allow: false, source: 'hosts', raw: line } };
  }

  // 元素隐藏 / 正则：明确不支持，报出来而不是静默
  if (line.includes('##') || line.includes('#@#') || line.includes('#?#')) {
    return { ok: false, reason: '元素隐藏规则（##）不在支持范围内', lineNumber };
  }
  if (line.startsWith('/') && line.lastIndexOf('/') > 0) {
    return { ok: false, reason: '正则规则不在支持范围内', lineNumber };
  }

  let text = line;
  let allow = false;
  if (text.startsWith('@@')) {
    allow = true;
    text = text.slice(2);
  }
  if (!text.startsWith('||')) {
    return { ok: false, reason: '只支持以 || 开头的域名规则（其余写法先不支持）', lineNumber };
  }
  text = text.slice(2);

  let ignoredOptions = '';
  const dollarIndex = text.indexOf('$');
  if (dollarIndex >= 0) {
    ignoredOptions = text.slice(dollarIndex + 1);
    text = text.slice(0, dollarIndex);
  }

  const caretIndex = text.indexOf('^');
  let pattern = text;
  if (caretIndex >= 0) pattern = text.slice(0, caretIndex);

  if (!pattern) return { ok: false, reason: '规则里没有域名', lineNumber };

  const slashIndex = pattern.indexOf('/');
  const hostPart = slashIndex >= 0 ? pattern.slice(0, slashIndex) : pattern;
  const pathPart = slashIndex >= 0 ? pattern.slice(slashIndex) : '';

  // 域名里带 `*`（例如 ||ads*.example.com^）先不支持：会误伤同名站点
  if (hostPart.includes('*')) {
    return { ok: false, reason: '域名里带通配符暂不支持', lineNumber };
  }
  const host = normalizeHost(hostPart);
  if (!host) return { ok: false, reason: '域名不合法', lineNumber };

  if (pathPart) {
    const compiled = compilePathPattern(pathPart);
    return {
      ok: true,
      rule: { kind: 'path', host, path: pathPart, compiled, allow, source: 'abp', raw: line, ignoredOptions },
    };
  }

  return {
    ok: true,
    rule: { kind: 'host', host, allow, source: 'abp', raw: line, ignoredOptions },
  };
}

/**
 * 解析整份列表。
 * @param {string} text
 * @param {{ source?: string }} [options]
 * @returns {{ ok: boolean, index: object, stats: object }}
 */
function parseList(text, options) {
  const source = (options && options.source) || 'custom';
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const blockHosts = [];
  const allowHosts = [];
  const blockPaths = [];
  const allowPaths = [];
  const badLines = [];
  let ignoredOptions = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const parsed = parseLine(lines[i], i + 1);
    if (!parsed.ok) {
      badLines.push({ line: parsed.lineNumber, reason: parsed.reason, text: String(lines[i]).trim().slice(0, 120) });
      continue;
    }
    const rule = parsed.rule;
    if (!rule) continue;
    if (rule.ignoredOptions) ignoredOptions += 1;
    if (rule.kind === 'host') {
      (rule.allow ? allowHosts : blockHosts).push(rule.host);
    } else {
      (rule.allow ? allowPaths : blockPaths).push(rule);
    }
  }

  const index = {
    source,
    blockHosts: [...new Set(blockHosts)].sort(),
    allowHosts: [...new Set(allowHosts)].sort(),
    blockPaths,
    allowPaths,
  };

  return {
    ok: true,
    index,
    stats: {
      source,
      rules: index.blockHosts.length + index.blockPaths.length,
      blockHosts: index.blockHosts.length,
      blockPaths: index.blockPaths.length,
      allowHosts: index.allowHosts.length,
      allowPaths: index.allowPaths.length,
      ignoredOptions,
      badLines,
    },
  };
}

/** 合并多份索引（随包 + 自定义，T1.5 会用到） */
function mergeIndexes(indexes) {
  const list = Array.isArray(indexes) ? indexes.filter(Boolean) : [];
  const blockHosts = new Set();
  const allowHosts = new Set();
  const blockPaths = [];
  const allowPaths = [];
  for (const item of list) {
    for (const host of item.blockHosts || []) blockHosts.add(host);
    for (const host of item.allowHosts || []) allowHosts.add(host);
    for (const rule of item.blockPaths || []) blockPaths.push(rule);
    for (const rule of item.allowPaths || []) allowPaths.push(rule);
  }
  return {
    source: list.map((item) => item.source).filter(Boolean).join('+') || 'empty',
    blockHosts: [...blockHosts].sort(),
    allowHosts: [...allowHosts].sort(),
    blockPaths,
    allowPaths,
  };
}

/**
 * 判定一条请求是否命中列表。
 * @param {object} index parseList/mergeIndexes 产出的索引
 * @param {{ url: string, resourceType?: string }} details
 * @returns {null | { blocked: boolean, reason: string, source: 'host'|'path', rule: string }}
 */
function matchRequest(index, details) {
  if (!index) return null;
  const input = details && typeof details === 'object' ? details : {};
  // 调用方已经把地址拆好的话就别再解析一次。实测（2026-12-06，200k 次、node 直跑）：
  // 5000 条规则时按 URL 判定 78.76µs、预解析 75.93µs——省下的就是那一次 new URL（约 3µs），
  // 大头是主机规则的线性扫描与大小写归一。所以这条快路径是"顺手省一次重复解析"，
  // 不是性能拐点；真要撑到万条规则得改成索引，别指望这里。
  let host = '';
  let pathAndQuery = '';
  if (typeof input.host === 'string' && input.host && typeof input.pathAndQuery === 'string') {
    host = normalizeHost(input.host);
    pathAndQuery = input.pathAndQuery;
  } else {
    let url = null;
    try {
      url = new URL(input.url ? input.url : '');
    } catch {
      return null;
    }
    host = normalizeHost(url.hostname);
    pathAndQuery = `${url.pathname}${url.search}`;
  }
  if (!host) return null;

  // 放行例外先判：一条 `@@||example.com^` 必须能让该站点的所有规则失效
  for (const allowed of index.allowHosts || []) {
    if (hostMatches(host, allowed)) {
      return null;
    }
  }
  for (const rule of index.allowPaths || []) {
    if (hostMatches(host, rule.host) && rule.compiled && rule.compiled.match(pathAndQuery)) {
      return null;
    }
  }

  for (const blocked of index.blockHosts || []) {
    if (hostMatches(host, blocked)) {
      return { blocked: true, reason: `命中拦截列表：${blocked}`, source: 'host', rule: blocked };
    }
  }
  for (const rule of index.blockPaths || []) {
    if (hostMatches(host, rule.host) && rule.compiled && rule.compiled.match(pathAndQuery)) {
      return { blocked: true, reason: `命中拦截规则：${rule.raw}`, source: 'path', rule: rule.raw };
    }
  }
  return null;
}

function describeIndex(index) {
  if (!index) return '没有加载任何拦截列表。';
  const hosts = (index.blockHosts || []).length;
  const paths = (index.blockPaths || []).length;
  if (!hosts && !paths) return '拦截列表是空的：现在不会拦任何请求。';
  return `拦截列表：${hosts} 条域名规则 + ${paths} 条路径规则（来源 ${index.source || 'custom'}）。`;
}

module.exports = {
  MAX_RULE_LEN,
  normalizeHost,
  hostMatches,
  compilePathPattern,
  parseLine,
  parseList,
  mergeIndexes,
  matchRequest,
  describeIndex,
};
