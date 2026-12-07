'use strict';

/**
 * IPC 能力分级（安全审计 P1-2）
 *
 * 为什么要有这一层：`src/core/ipc-guard.js` 只回答"你是不是 renderer/ 下的本地页面"，
 * 也就是"是不是自己人"。但自己人之间不该平权——标签页里的 web preload 与设置页的
 * shell preload 是两回事，浮层（下载中心、更多菜单…）更只需要自己那一小块能力。
 * 263 个 IPC 通道此前只有一道"自己人"闸门，任何一个 preload 被改宽、或者哪天有人
 * 把主 preload 挂到了网页标签上，整本能力表都会对网页敞开。
 *
 * 这一层按"谁在调用"做白名单：
 *   - shell / app（外壳与设置页，`src/preload.js`）：出页面上下文那几个通道外全放行；
 *   - tab（网页标签，`src/preload-tab.js`）：只放页面上下文那 5 个；
 *   - 五个浮层：只放各自 preload 里真实出现过的通道（见下表，逐条对着 preload 核过）；
 *   - onboard / transition / probe：这三个页面的 HTML 里既没有 window.nyx 也没有
 *     ipcRenderer，本来就没有 IPC 面，所以一律拒；
 *   - 认不出来的页面：一律拒。
 *
 * 注意：本模块是纯逻辑，不 require electron、不读任何环境变量、不发请求。
 * 它与 ipc-guard 是叠加关系而不是替代：先过能力分级，再过发送方校验（纵深防御）。
 */

/** 全部角色。名字与 `registerSecurityWindow('<role>')` 里登记的一致，另有 shell/app/tab/unknown。 */
const ROLES = Object.freeze([
  'shell',
  'app',
  'tab',
  'addr-suggest',
  'bm-folder',
  'bm-menu',
  'bm-manage',
  'downloads',
  'more-menu',
  'onboard',
  'transition',
  'probe',
  'unknown',
]);

/** 页面上下文通道：调用方是网页标签里的 preload（标签配置 / 密码库 / 表单记忆 / 页面活动）。 */
const PAGE_CHANNELS = Object.freeze([
  'nyx:tab:config',
  // 页面活动心跳（滚轮 / 触控 / 按下）：主进程靠它判断"有人在用"，别在这条路上放宽权限。
  'nyx:tab:activity',
  'nyx:vault:has',
  'nyx:vault:fill',
  // 保存密码提示：网页里发现密码框之后由 preload 上报（`src/preload-tab.js`）。
  // 漏了它会让"存这个网站的密码"整条路静默失效——分级做出来之后才被断言抓到。
  'nyx:vault:offer-save',
  'nyx:forms:save',
  'nyx:forms:load',
]);

const PAGE_SET = new Set(PAGE_CHANNELS);

/** 文件名 → 角色。只认 `renderer/` 下这几个真页面，别的一律 unknown。 */
const ROLE_BY_FILE = Object.freeze({
  'index.html': 'shell',
  'start.html': 'app',
  'settings.html': 'app',
  'addr-suggest.html': 'addr-suggest',
  'bm-folder.html': 'bm-folder',
  'bm-menu.html': 'bm-menu',
  'bm-manage.html': 'bm-manage',
  'downloads.html': 'downloads',
  'more-menu.html': 'more-menu',
  'onboard.html': 'onboard',
  'transition.html': 'transition',
  'security-probe.html': 'probe',
  // blank.html 是启动方式选"空白页"时的落地页：它没有 preload，也没有脚本。
  'blank.html': 'transition',
});

/**
 * 每个角色的允许清单。
 * `prefixes` 是前缀（含尾部冒号），`exact` 是精确通道，`all` 表示"除页面上下文通道外全放"。
 * 每一条都对着对应 preload 文件核过；`scripts/verify-ipc-capability.js` 会再机器核一遍。
 */
const ROLE_ALLOW = Object.freeze({
  shell: Object.freeze({ all: true }),
  app: Object.freeze({ all: true }),
  tab: Object.freeze({ exact: PAGE_CHANNELS, all: false }),
  'addr-suggest': Object.freeze({
    prefixes: Object.freeze(['nyx:as:']),
    exact: Object.freeze([
      'nyx:get-state',
      'nyx:i18n:state',
      'nyx:tabs:activate-by-url',
      'nyx:tabs:cycle-by-url',
    ]),
  }),
  'bm-folder': Object.freeze({
    prefixes: Object.freeze(['nyx:bookmarks:folder-']),
    exact: Object.freeze(['nyx:get-state', 'nyx:i18n:state']),
  }),
  'bm-menu': Object.freeze({
    prefixes: Object.freeze(['nyx:bm:menu-']),
    exact: Object.freeze(['nyx:get-state', 'nyx:i18n:state']),
  }),
  'bm-manage': Object.freeze({
    prefixes: Object.freeze(['nyx:bm:manage-']),
    exact: Object.freeze([
      'nyx:bookmarks:list',
      'nyx:bookmarks:move',
      'nyx:bookmarks:remove-many',
      'nyx:get-state',
      'nyx:i18n:state',
    ]),
  }),
  downloads: Object.freeze({
    prefixes: Object.freeze(['nyx:downloads:']),
    exact: Object.freeze(['nyx:i18n:state']),
  }),
  'more-menu': Object.freeze({
    prefixes: Object.freeze(['nyx:more:']),
    exact: Object.freeze(['nyx:get-state']),
  }),
  // 首装引导用的是主 preload（`src/main.js` 里 onboard 窗口的 preload 指向 `preload.js`），
  // 但页面脚本只调 `onboardFinish` / `onboardState` 与读取状态这几条——preload 里另外 230 多条
  // 通道它不该有。这张表就是把它按住的那一层。
  onboard: Object.freeze({
    prefixes: Object.freeze(['nyx:onboard:']),
    exact: Object.freeze(['nyx:get-state', 'nyx:i18n:state']),
  }),
  transition: Object.freeze({ exact: Object.freeze([]) }),
  probe: Object.freeze({ exact: Object.freeze([]) }),
  unknown: Object.freeze({ exact: Object.freeze([]) }),
});

const ROLE_LABEL = Object.freeze({
  shell: '主窗口外壳',
  app: '应用页（起始页 / 设置页）',
  tab: '网页标签',
  'addr-suggest': '地址栏建议浮层',
  'bm-folder': '收藏夹选择浮层',
  'bm-menu': '收藏夹菜单浮层',
  'bm-manage': '收藏夹管理浮层',
  downloads: '下载中心',
  'more-menu': '更多菜单',
  onboard: '首装引导',
  transition: '模式切换动画',
  probe: '外壳自检页',
  unknown: '认不出出处的页面',
});

function roleLabel(role) {
  return ROLE_LABEL[role] || '认不出出处的页面';
}

/**
 * 从 senderFrame.url 推角色。
 * - 本地 file:// 页面：按文件名查表，查不到 → unknown；
 * - 网页（http/https/chrome-extension 等）：交给 tab 规则（它只能调页面上下文通道）；
 * - 空/非法：unknown。
 */
function roleFromUrl(url) {
  if (typeof url !== 'string' || !url) return 'unknown';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'unknown';
  }
  if (parsed.protocol !== 'file:') return 'tab';
  let pathname = '';
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    pathname = parsed.pathname;
  }
  const tail = pathname.split(/[\\/]/).pop() || '';
  if (!tail) return 'unknown';
  return ROLE_BY_FILE[tail.toLowerCase()] || 'unknown';
}

function matchRule(rule, channel) {
  if (!rule) return false;
  if (Array.isArray(rule.prefixes)) {
    for (const prefix of rule.prefixes) {
      if (typeof prefix === 'string' && prefix && channel.startsWith(prefix)) return true;
    }
  }
  if (Array.isArray(rule.exact)) {
    for (const name of rule.exact) {
      if (name === channel) return true;
    }
  }
  return false;
}

/**
 * 判定一个通道能不能给这个角色用。
 * 返回 `{ok:true, role}` 或 `{ok:false, role, code, error}`，`code` 供诊断与断言使用。
 */
function decideIpcCapability(input) {
  const channel = input && typeof input.channel === 'string' ? input.channel : '';
  const role = input && typeof input.role === 'string' && input.role ? input.role : 'unknown';
  if (!ROLES.includes(role)) {
    return {
      ok: false,
      role: 'unknown',
      code: 'CAP_UNKNOWN_ROLE',
      error: '这个请求的出处不在 Nyx 的页面清单里，已拒绝。',
    };
  }
  if (!channel.startsWith('nyx:')) {
    return {
      ok: false,
      role,
      code: 'CAP_BAD_CHANNEL',
      error: '这个通道名不像 Nyx 自己的通道，已拒绝。',
    };
  }
  const rule = ROLE_ALLOW[role];
  if (!rule) {
    return {
      ok: false,
      role,
      code: 'CAP_NO_RULE',
      error: '这个出处没有可用的能力清单，已拒绝。',
    };
  }
  if (rule.all === true) {
    // 外壳与设置页：页面上下文通道仍然只给网页标签用（那两个通道进的是网页里的密码库/表单）。
    if (PAGE_SET.has(channel)) {
      return {
        ok: false,
        role,
        code: 'CAP_PAGE_ONLY',
        error: '这个通道只给网页标签用，界面页不该调用，已拒绝。',
      };
    }
    return { ok: true, role };
  }
  if (matchRule(rule, channel)) return { ok: true, role };
  return {
    ok: false,
    role,
    code: 'CAP_NOT_ALLOWED',
    error: `${roleLabel(role)}没有调用这个通道的权限（${channel}），已拒绝。`,
  };
}

/** 给诊断页用的摘要：每个角色允许几条（前缀记一条）、页面上下文通道清单。 */
function describeCapability() {
  const roles = ROLES.map((role) => {
    const rule = ROLE_ALLOW[role] || {};
    return {
      role,
      label: roleLabel(role),
      all: rule.all === true,
      count: (Array.isArray(rule.prefixes) ? rule.prefixes.length : 0) + (Array.isArray(rule.exact) ? rule.exact.length : 0),
    };
  });
  return { roles, pageChannels: PAGE_CHANNELS.slice() };
}

module.exports = {
  ROLES,
  PAGE_CHANNELS,
  ROLE_BY_FILE,
  ROLE_ALLOW,
  decideIpcCapability,
  describeCapability,
  roleFromUrl,
  roleLabel,
};
