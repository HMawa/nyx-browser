'use strict';

/**
 * 代理中心的中英文对照表。
 *
 * 为什么是「按中文原串查表」而不是「每个调用点一个语义键」：
 * 代理中心有 199 条文案、200+ 个写入点，逐个改成语义键要动 200 多处，
 * 风险远大于收益。这里把翻译集中在一张表里，调用点只包一层 PC(...)，
 * 中文原串就是键——中文界面因此逐字不变（查不到就原样返回）。
 *
 * 三条必须知道的口径：
 * 1. 查表的键是**未替换占位符**的模板，例如 `"节点 {v1} 个"`；
 *    调用点写成 PC('节点 {v1} 个', { v1: total })。
 * 2. 漏传变量时保留 {v1} 原文，不静默变空串（宁可看见占位符，也不要看见空）。
 * 3. 表里没有的串原样返回。所以 IP、数字、格式化后的时间可以直接给 PC()。
 */

/** 中文原串（含 {vN} 占位符）→ 英文 */
const EXACT = Object.freeze({
  /* ---- 内核 / 状态 ---- */
  '当前使用': 'In use',
  '已选用': 'Selected',
  '可用': 'Available',
  '偏慢': 'Slow',
  '超时': 'Timeout',
  '不可用': 'Unavailable',
  '未测': 'Untested',
  '未测（内核未运行）': 'Untested (kernel not running)',
  '待测': 'Pending',
  '正在拉取配置…': 'Pulling config…',
  '正在拉取配置': 'Pulling config',
  '内核运行中': 'Kernel running',
  '内核未启动': 'Kernel not started',
  '未配置': 'Not configured',
  '未检测': 'Not checked',
  '内核状态': 'Kernel status',
  '运行中': 'Running',
  '未启动': 'Not started',
  '可用节点': 'Available nodes',
  '运行时长': 'Uptime',
  '上次测速': 'Last speed test',
  '未测速': 'No speed test yet',
  '控制端口': 'Control port',
  '出口链路': 'Egress path',
  '未知': 'Unknown',
  '内核异常': 'Kernel error',
  '（暂无日志）': '(no log yet)',
  '就绪': 'Ready',

  /* ---- 时长 / 延迟 ---- */
  '{v1} 小时 {v2} 分': '{v1} h {v2} min',
  '{v1} 分 {v2} 秒': '{v1} min {v2} s',
  '{v1} 秒': '{v1} s',
  '{v1} 毫秒': '{v1} ms',
  '{v1} / {v2} 个': '{v1} / {v2} available',
  '{v1} 个待测': '{v1} pending',

  /* ---- 智能分流 ---- */
  '暂无判定记录。开启智能分流并启动代理后，每 15 秒会自动巡检当前站点。':
    'No decisions yet. Turn smart routing on and start the proxy — the current site is checked every 15 seconds.',
  '判定为国内可直连': 'Direct (domestic)',
  '判定为需走代理': 'Via proxy',
  '直连': 'Direct',
  '代理': 'Proxy',
  '已关闭': 'Off',
  '巡检中': 'Watching',
  '待启动': 'Waiting for start',
  '智能分流已关闭：遨游模式下全部流量直走代理，不做国内 / 被墙分流。':
    'Smart routing is off: in roaming mode all traffic goes through the proxy, with no domestic / blocked split.',
  '已判定站点 {v1} 个': '{v1} sites judged',
  '直连 {v1}': 'Direct {v1}',
  '代理 {v1}': 'Proxy {v1}',
  '待定': 'Undecided',
  '巡检器未运行：启动内置代理后自动进入智能分流。':
    'Watcher is not running: smart routing starts automatically once the built-in proxy is up.',

  /* ---- 出口自查 ---- */
  '代理生效（出口与直连不同）': 'Proxy effective (egress differs from direct)',
  '疑似泄漏（出口与直连相同）': 'Possible leak (egress equals direct)',
  '无法判定（缺少直连对照）': 'Cannot tell (no direct baseline)',
  '自检失败（拿不到出口 IP）': 'Check failed (no exit IP)',
  '内置内核混合端口': 'Built-in kernel mixed port',
  '外置系统代理': 'External system proxy',
  '无可用代理端口': 'No usable proxy port',
  '未检测。点上方「出口自查」会经当前代理端口取公网 IP、归属地、ISP/ASN 与时区，并与直连线路比对。':
    'Not checked. Click "Check egress" above to fetch the public IP, region, ISP/ASN and time zone through the current proxy port, then compare it with a direct connection.',
  '未检测。启动内置代理后可执行出口自查。':
    'Not checked. Start the built-in proxy to run an egress check.',
  '出口 IP': 'Exit IP',
  '未取到': 'Not available',
  '直连对照': 'Direct baseline',
  '未知原因': 'Unknown reason',
  '归属地': 'Region',
  '时区': 'Time zone',
  '，一致': ', match',
  '，不一致': ', mismatch',
  '判定': 'Verdict',
  '出口属性': 'Egress profile',
  '机房 / 数据中心出口': 'Datacenter egress',
  '服务标注为代理出口': 'Service flagged as a proxy exit',
  '自查时间': 'Checked at',
  '归属查询': 'Region lookup',

  /* ---- 广告 / 失效过滤 ---- */
  '已过滤 — 个': 'Filtered —',
  '本次内核未返回过滤报告，可点「重新拉取配置」重试。':
    'The kernel returned no filter report this round — click "Fetch config again" to retry.',
  '启动内置代理后，这里会显示订阅中被剔除的广告 / 推广 / 失效节点。':
    'Once the built-in proxy starts, ads / promos / dead nodes dropped from the subscription show up here.',
  '已过滤 {v1} 个': '{v1} filtered out',
  '扫描条目': 'Scanned',
  '{v1} 个': '{v1}',
  '保留可用': 'Kept',
  '白名单放行': 'Whitelisted',
  'DNS 加固': 'DNS hardening',
  '已启用（防 DNS 泄漏）': 'On (blocks DNS leaks)',
  '未启用': 'Off',
  '空策略组': 'Empty groups',
  '{v1} 个已补 DIRECT 占位': '{v1} padded with DIRECT',
  '展开被过滤的 {v1} 个条目明细': 'Show all {v1} filtered entries',
  '（无名称条目）': '(unnamed entry)',
  '命中广告 / 失效特征': 'Matched ad / dead-node rules',
  '本次订阅未发现广告 / 推广 / 失效条目。':
    'No ads / promos / dead entries found in this subscription.',
  '提示：{v1}': 'Note: {v1}',

  /* ---- 测速 ---- */
  '节点 {v1} 个：可用 {v2} · 超时 {v3} · 不可用 {v4} · 未测 {v5}':
    'Nodes {v1}: available {v2} · timeout {v3} · unavailable {v4} · untested {v5}',
  '暂无节点。': 'No nodes yet.',
  '{v1}；尚无测速记录，点「测速全部节点」会并发探测全部节点（并发上限 32），结果仅留在内存。':
    '{v1}; no speed test yet — "Test all nodes" probes every node (max 32 at a time) and keeps results in memory only.',
  '自动测速': 'Auto test',
  '单节点重测': 'Re-test one node',
  '手动测速': 'Manual test',
  '{v1} 毫秒': '{v1} ms',
  '{v1}；{v2}（{v3}，用时 {v4}）：': '{v1}; {v2} ({v3}, took {v4}):',
  '可用 {v1} / 超时 {v2} / 不可用 {v3}，':
    'available {v1} / timeout {v2} / unavailable {v3},',
  '最快 {v1}，平均 {v2}。': 'fastest {v1}, average {v2}.',

  /* ---- 订阅 ---- */
  '{v1} 条': '{v1}',
  '暂无': 'None',
  '暂无订阅，请在下方添加。': 'No subscriptions yet — add one below.',
  '已启用': 'On',
  '上次拉取失败：{v1}': 'Last fetch failed: {v1}',
  '节点 {v1} 个 · 上次更新 {v2}': '{v1} nodes · updated {v2}',
  '启用': 'Enable',
  '重新拉取': 'Fetch again',
  '删除': 'Delete',

  /* ---- 策略组 / 节点 ---- */
  '内核未返回策略组。': 'The kernel returned no proxy groups.',
  '启动内置代理后显示策略组。': 'Proxy groups appear once the built-in proxy starts.',
  '全部节点': 'All nodes',
  '{v1} 个': '{v1}',
  '不分策略组，展示全部节点': 'Ignore groups and show every node',
  '{v1} · {v2} 个': '{v1} · {v2} nodes',
  '{v1}：当前使用「{v2}」': '{v1}: using "{v2}"',
  '{v1}：尚未选择节点': '{v1}: no node selected yet',
  '手动选择': 'Manual',
  '故障转移': 'Failover',
  '负载均衡': 'Load balance',
  '链路转发': 'Relay',
  '拦截': 'Reject',
  '兼容模式': 'Compatibility',
  '自定义策略组': 'Custom group',
  '节点': 'Node',
  '按名称': 'By name',
  '延迟': 'Latency',
  '升序 ↑': 'Ascending ↑',
  '降序 ↓': 'Descending ↓',
  '「使用」作用于策略组：{v1}': '"Use" applies to the group: {v1}',
  '当前筛选条件下没有节点：清空搜索、取消「只看可用」或切换策略组试试。':
    'No node matches the current filter — clear the search, uncheck "available only", or switch group.',
  '暂无节点，请先启动内置代理。': 'No nodes yet — start the built-in proxy first.',
  '使用中': 'In use',
  '使用': 'Use',
  '内核未返回策略组，暂时无法切换节点':
    'The kernel returned no groups, so nodes cannot be switched right now',
  '「{v1}」正在使用该节点': '"{v1}" is already using this node',
  '把「{v1}」切换到该节点': 'Switch "{v1}" to this node',
  '重测': 'Re-test',
  '只重新测这一个节点': 'Re-test only this node',

  /* ---- 上网网卡 ---- */
  '未检测到可用网卡': 'No usable network interface found',
  '正在读取网卡…': 'Reading network interfaces…',
  '系统默认出口': 'System default egress',
  '虚拟': 'Virtual',
  '自动选择 · 待应用': 'Automatic · pending',
  '自动选择 · 已生效': 'Automatic · active',
  '自动选择': 'Automatic',
  '将取消手动绑定，改由系统默认路由决定出口。点「应用」保存。':
    'This removes the manual binding and lets the system default route decide the egress. Click Apply to save.',
  '自动模式跟随系统默认路由，由系统决定出口网卡。':
    'Automatic mode follows the system default route, which decides the egress interface.',
  '未选择': 'Not selected',
  ' · 待应用': ' · pending',
  '请在下拉框中选择一张网卡，再点「应用」。':
    'Pick a network interface in the list, then click Apply.',
  '所选网卡「{v1}」当前不在本机可用列表中，请重新选择后点「应用」。':
    'The selected interface "{v1}" is no longer available on this machine — pick another one and click Apply.',
  '点「应用」后内核会重建，出站连接与 DNS 解析将从「{v1}」发出。':
    'After Apply the kernel is rebuilt and outbound connections and DNS go out through "{v1}".',
  '点「应用」保存，启动内置代理后出站连接与 DNS 解析将从「{v1}」发出。':
    'Apply to save; once the built-in proxy starts, outbound traffic and DNS go out through "{v1}".',
  '内核出站连接与 DNS 解析均从「{v1}」发出。':
    'Outbound connections and DNS both go out through "{v1}".',
  '已设置为「{v1}」，当前内核尚未生效，点「应用」重建内核。':
    'Set to "{v1}"; the running kernel has not picked it up yet — click Apply to rebuild it.',
  '已设置为「{v1}」，启动内置代理后生效。':
    'Set to "{v1}"; it takes effect when the built-in proxy starts.',
  '请先选择一张网卡': 'Pick a network interface first',

  /* ---- 操作状态（setStatusText） ---- */
  '正在切换上网网卡': 'Switching outbound interface',
  '上网网卡设置未变化': 'Outbound interface unchanged',
  '已切换到网卡「{v1}」，内核已重建': 'Switched to "{v1}"; kernel rebuilt',
  '已切换到网卡「{v1}」，启动内置代理后生效':
    'Switched to "{v1}"; takes effect when the proxy starts',
  '已恢复自动选择网卡，内核已重建': 'Back to automatic; kernel rebuilt',
  '已恢复自动选择网卡': 'Back to automatic interface selection',
  '正在拉取订阅并启动内核': 'Fetching subscriptions and starting the kernel',
  '正在停止内核': 'Stopping the kernel',
  '内核已停止，配置文件与进程均已清理': 'Kernel stopped; config and processes cleaned up',
  '正在重新拉取订阅并重启内核': 'Re-fetching subscriptions and restarting the kernel',
  '配置已重新加载': 'Config reloaded',
  '正在切换订阅并重启内核': 'Switching subscription and restarting the kernel',
  '订阅已切换': 'Subscription switched',
  '正在删除订阅': 'Deleting subscription',
  '已删除订阅「{v1}」': 'Deleted subscription "{v1}"',
  '正在并发测速全部节点': 'Testing all nodes',
  '测速完成：可用 {v1}，超时 {v2}，不可用 {v3}':
    'Speed test done: available {v1}, timeout {v2}, unavailable {v3}',
  '正在重测「{v1}」': 'Re-testing "{v1}"',
  '「{v1}」重测结果：{v2}': '"{v1}" result: {v2}',
  '正在切换到 {v1}': 'Switching to {v1}',
  '已切换到「{v1}」': 'Switched to "{v1}"',
  '正在经内核出口自查': 'Checking egress through the kernel',
  '出口 IP：{v1} · {v2}': 'Exit IP: {v1} · {v2}',

  /* ---- 状态栏里的失败原因（guard() 拼出来的） ---- */
  '读取网卡失败：{v1}': 'Cannot read network interfaces: {v1}',
  '切换上网网卡失败：{v1}': 'Cannot switch the outbound interface: {v1}',
  '内核已启动，混合端口 {v1}': 'Kernel started, mixed port {v1}',
  '启动失败：{v1}': 'Start failed: {v1}',
  '重载失败：{v1}': 'Reload failed: {v1}',
  '切换失败：{v1}': 'Switch failed: {v1}',
  '删除失败：{v1}': 'Delete failed: {v1}',
  '测速失败：{v1}': 'Speed test failed: {v1}',
  '重测失败：{v1}': 'Re-test failed: {v1}',
  '出口自查失败：{v1}': 'Egress check failed: {v1}',
  '设置失败：{v1}': 'Update failed: {v1}',
  '清空失败：{v1}': 'Clear failed: {v1}',
  '添加失败：{v1}': 'Add failed: {v1}',
  '切换界面语言后重绘失败：{v1}': 'Redraw after the language switch failed: {v1}',
  '原因：{v1}': 'Reason: {v1}',
  '最近：{v1} → {v2}': 'Recent: {v1} → {v2}',
  '未取到（{v1}）': 'Not available ({v1})',
  '{v1}（本地 {v2}{v3}）': '{v1} (local {v2}{v3})',
  '手动 · {v1}{v2}': 'Manual · {v1}{v2}',

  /* ---- 面板 / 开关文案 ---- */
  '线路自检': 'Line check',
  '过滤明细': 'Filter details',
  '软件更新': 'Software update',
  '内核日志': 'Kernel log',
  '已切换到「{v1}」页': 'Switched to the "{v1}" tab',
  '已开启：内核启动后自动刷新出口信息': 'On: refresh egress info after the kernel starts',
  '已关闭：出口信息仅手动刷新': 'Off: egress info refreshes only on demand',
  '已开启：遨游模式将按域名智能分流（国内直连 / 被墙走代理），每 15 秒巡检':
    'On: roaming mode splits by domain (domestic direct / blocked via proxy) and checks every 15 seconds',
  '已关闭：遨游模式全部流量直走代理': 'Off: roaming mode sends all traffic through the proxy',
  '智能分流规则表已清空': 'Smart routing rules cleared',
  '请先填写订阅地址': 'Fill in the subscription URL first',
  '正在添加订阅': 'Adding subscription',
  '订阅已添加，点「启用」即可切换到该订阅':
    'Subscription added — click "Enable" to switch to it'
});

const PLACEHOLDER = /\{([a-zA-Z][\w.-]*)\}/g;

let locale = 'zh-CN';

/** 只认 en-US，其余（含脏值）一律回落 zh-CN —— 不抛错，界面不会因为一个坏偏好变空 */
function setLocale(next) {
  locale = next === 'en-US' ? 'en-US' : 'zh-CN';
  return locale;
}

function getLocale() {
  return locale;
}

function fill(template, vars) {
  if (!vars) return template;
  return template.replace(PLACEHOLDER, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return whole;
    const value = vars[name];
    return value === null || value === undefined ? whole : String(value);
  });
}

/**
 * 取一条界面文案。
 * @param {string} key 中文原串，可含 {v1} 这类占位符
 * @param {object} [vars] 占位符取值；漏传的保留 {v1} 原文
 */
function pc(key, vars) {
  if (typeof key !== 'string') return key;
  const template = locale === 'en-US' && Object.prototype.hasOwnProperty.call(EXACT, key) ? EXACT[key] : key;
  return fill(template, vars);
}

function hasKey(key) {
  return Object.prototype.hasOwnProperty.call(EXACT, key);
}

function keys() {
  return Object.keys(EXACT);
}

const api = { pc, setLocale, getLocale, hasKey, keys, EXACT, PLACEHOLDER };

// 渲染层：挂全局给 proxy-center.js 用；Node 里（回归脚本）走 module.exports
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.PC = api;
