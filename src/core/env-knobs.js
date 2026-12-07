'use strict';

/**
 * 调试旋钮的统一闸门（审计 P1-3）。
 *
 * 问题：`NYX_*` 环境变量原本被各处直接读进程环境，打包成安装版之后照样生效——
 * 能改用户环境变量的人（同机同用户的恶意程序、被篡改的快捷方式、父进程注入）就能把
 * 媒体取数放行到回环、把下载落点指到任意目录、跳过首装引导、改数据目录。
 *
 * 判决：**打包后一律不认，除非这次运行显式声明是验收运行（NYX_VERIFY=1）**。
 * 验收脚本本来就设 NYX_VERIFY=1，所以回归不受影响；普通用户装上就是"旋钮全关"。
 *
 * 纯逻辑、零 require：判定与读取都在这里，主进程只负责把 `app.isPackaged` 与进程环境传进来。这样"打包后会不会认"这件事可以直接测，不用起 Electron。
 *
 * 两类作用域：
 *   - `app`：会改浏览器自身行为（数据目录、落点、快捷键、超时…），打包后必须关。
 *   - `mcp`：只影响 `src/mcp/server.js` 这个**独立进程**连到哪里（它不是安装包托管的一部分，
 *     也不在浏览器进程里），改它最多把自己的客户端指到另一个本地接口。这类旋钮不进门，
 *     但要在诊断页如实标出来。
 */

/** 全部旋钮。`scope` = 谁来读；`alsoMcp` = 浏览器与 MCP 进程都会读。 */
const KNOBS = Object.freeze([
  { name: 'NYX_USER_DATA', scope: 'app', alsoMcp: true, what: '把用户数据目录指到别处（验收隔离用）' },
  { name: 'NYX_MAX_TABS', scope: 'app', what: '标签数上限（默认 12）' },
  { name: 'NYX_PANIC_SHORTCUT', scope: 'app', what: '恐慌清场快捷键' },
  { name: 'NYX_AGENT_STOP_SHORTCUT', scope: 'app', what: 'agent 急停快捷键' },
  { name: 'NYX_HOME_URL', scope: 'app', what: '首页地址' },
  { name: 'NYX_PROXY_PROBE_TIMEOUT', scope: 'app', what: '代理探测超时（毫秒）' },
  { name: 'NYX_LINK_RECHECK_MS', scope: 'app', what: '出站链路复查间隔（毫秒）' },
  { name: 'NYX_EGRESS_CACHE_TTL', scope: 'app', what: '出口探测结果缓存时长（毫秒）' },
  { name: 'NYX_EGRESS_WAIT', scope: 'app', what: '出口探测最长等待（毫秒）' },
  { name: 'NYX_PRIVACY_CHECK_WAIT', scope: 'app', what: '隐私自检单步等待（毫秒）' },
  { name: 'NYX_INTEGRITY_ROOT', scope: 'app', what: '完整性校验根目录（验收用）' },
  { name: 'NYX_MEDIA_ALLOW_LOOPBACK', scope: 'app', what: '媒体取数放行回环地址' },
  { name: 'NYX_MEDIA_SAVE_DIR', scope: 'app', what: '媒体与字幕的落点目录（免弹保存框）' },
  { name: 'NYX_TAB_SLEEP_MS', scope: 'app', what: '标签休眠阈值（毫秒，0 = 关闭）' },
  { name: 'NYX_ONBOARD', scope: 'app', what: '强制重跑首装引导' },
  { name: 'NYX_VERIFY', scope: 'app', what: '声明这次运行是验收运行（本身是闸门开关）' },
  { name: 'NYX_FULLSHOT_PATH', scope: 'app', what: '整页长截图的落点（免弹保存框）' },
  { name: 'NYX_PRIVACY_FIX_LOG_PATH', scope: 'app', what: '修复历史的导出落点（免弹保存框）' },
  { name: 'NYX_IDLE_CLOSE_MS', scope: 'app', what: '隐私闲置自动关闭阈值（毫秒，0 = 关闭）' },
  { name: 'NYX_API_PORT', scope: 'app', alsoMcp: true, what: '本地接口首选端口' },
  { name: 'NYX_TOKEN', scope: 'mcp', what: 'MCP 客户端连本地接口时用的 token' },
  { name: 'NYX_API_HOST', scope: 'mcp', what: 'MCP 客户端连的 host（服务端始终只绑回环）' },
]);

/** 值不能出现在界面或日志里的旋钮 */
const SENSITIVE = Object.freeze(['NYX_TOKEN']);

/** 列表副本，防止调用方改到冻结表 */
function listKnobs() {
  return KNOBS.map((knob) => ({ ...knob }));
}

function isKnown(name) {
  return KNOBS.some((knob) => knob.name === name);
}

function isSensitive(name) {
  return SENSITIVE.includes(name);
}

/**
 * 这道门开不开。
 *
 * - 未打包（`npm start`、回归脚本）：开。开发与验收都要能改行为。
 * - 打包后 + `NYX_VERIFY=1`：开，但诊断页会显示"有 N 个旋钮生效"。
 * - 打包后其它情况：关，一个字都不读。
 */
function resolveKnobPolicy({ isPackaged, env } = {}) {
  const source = env && typeof env === 'object' ? env : {};
  if (!isPackaged) return { allowed: true, reason: 'not-packaged' };
  if (String(source.NYX_VERIFY || '') === '1') return { allowed: true, reason: 'verify-run' };
  return { allowed: false, reason: 'packaged-blocked' };
}

function maskValue(name, value) {
  if (isSensitive(name)) return '—（已隐藏）';
  const text = String(value === undefined || value === null ? '' : value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/**
 * 建一个闸门。主进程只建一个，然后把 `knobs.read('NYX_XXX')` 当作原先的进程环境读取来用。
 */
function createKnobs(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : {};
  const policy = resolveKnobPolicy({ isPackaged: options.isPackaged === true, env });

  function read(name) {
    if (!policy.allowed || !isKnown(name)) return '';
    const value = env[name];
    return value === undefined || value === null ? '' : String(value);
  }

  /** 有没有被显式设置（区别于 read 返回空串） */
  function has(name) {
    if (!policy.allowed || !isKnown(name)) return false;
    return env[name] !== undefined && env[name] !== null && String(env[name]) !== '';
  }

  /** 生效中的 app 作用域旋钮（值已脱敏、已截断） */
  function active() {
    if (!policy.allowed) return [];
    return KNOBS.filter((knob) => knob.scope === 'app' && has(knob.name)).map((knob) => ({
      name: knob.name,
      what: knob.what,
      value: maskValue(knob.name, env[knob.name]),
    }));
  }

  function describe() {
    const entries = active();
    return {
      allowed: policy.allowed,
      reason: policy.reason,
      activeCount: entries.length,
      entries,
      // 只影响 MCP 客户端进程、不影响浏览器的旋钮，如实列出来但不算进"生效"
      mcpOnly: KNOBS.filter((knob) => knob.scope === 'mcp').map((knob) => ({ name: knob.name, what: knob.what })),
      total: KNOBS.length,
    };
  }

  return { allowed: policy.allowed, reason: policy.reason, read, has, active, describe };
}

module.exports = {
  KNOBS,
  SENSITIVE,
  createKnobs,
  isKnown,
  isSensitive,
  listKnobs,
  maskValue,
  resolveKnobPolicy,
};
