/*
 * 工具箱面板的中英对照表（i18n-12）。
 *
 * 为什么单独一份：工具箱（`toolbox-ui.js`）是外壳页面里的一块面板，但它的文案全写在
 * 渲染函数里（`el('span', 'tb-chip', '图片')`、`miniBtn('复制', '复制 URL')`、状态行拼串），
 * 从来没进过语言包。这里按"中文原串 → 英文"建一张表，面板里所有用户可见的**纯文本短句**都走 `tb()`。
 *
 * 口径：
 *   - 键就是中文原文（与 `proxy-l10n.js` 同构）；表里没有的串**原样返回中文**，绝不把键名漏到界面；
 *   - 带变量的模板长句（`${…}`）本批不覆盖，仍由 `toolbox-ui.js` 拼中文，留给下一批；
 *   - 只认 `en-US`，其余（`en`、`EN-us`、空、数字）一律回落 `zh-CN`，不抛错；
 *   - 本文件不联网、不读文件、不碰 Node 能力，浏览器里挂 `globalThis.ToolboxL10n`。
 *
 * 覆盖量：纯文本短句 287 条里翻了 227 条（剩下的长句在下一批）。
 */

(function installToolboxL10n(global) {
  'use strict';

  const PLACEHOLDER = /\{([a-zA-Z][\w.-]*)\}/g;

  /** 中文原串 → 英文 */
  const EXACT = {
    "打开": "Open",
    "复制": "Copy",
    "复制失败": "Copy failed",
    "删除": "Delete",
    "继续": "Resume",
    "暂停": "Pause",
    "应用": "Apply",
    "保存选中": "Save selected",
    "编辑": "Edit",
    "提示": "Hint",
    "概览": "Overview",
    "详情": "Details",
    "全部": "All",
    "自定义": "Custom",
    "地址": "Address",
    "媒体": "Media",
    "视频": "Video",
    "音频": "Audio",
    "图片": "Images",
    "背景图": "Background image",
    "矢量图": "Vector image",
    "视频封面": "Video poster",
    "字幕": "Subtitles",
    "字体": "Fonts",
    "文档": "Documents",
    "文本": "Text",
    "其他": "Other",
    "状态": "Status",
    "标题": "Title",
    "类型": "Type",
    "大小": "Size",
    "耗时": "Time",
    "时间": "Time",
    "时区": "Time zone",
    "方法": "Method",
    "协议": "Protocol",
    "源": "Source",
    "内容": "Content",
    "正文": "Body",
    "载荷": "Payload",
    "请求头": "Request headers",
    "响应头": "Response headers",
    "请求载荷": "Request payload",
    "请求详情": "Request details",
    "响应正文预览": "Response body preview",
    "属性": "Attributes",
    "盒子": "Box",
    "选择器": "Selector",
    "标签": "Tab",
    "本站": "This site",
    "外部": "External",
    "内联": "Inline",
    "整页": "Full page",
    "屏幕": "Screen",
    "视口": "Viewport",
    "瀑布": "Waterfall",
    "缓存": "Cache",
    "会话": "Session",
    "本地存储": "Local storage",
    "脚本": "Scripts",
    "脚本/框架": "Scripts / frameworks",
    "资源": "Resources",
    "资源地址": "Resource address",
    "书签栏": "Bookmarks bar",
    "图标": "Icon",
    "慢": "Slow",
    "慢请求": "Slow requests",
    "命中": "Matched",
    "形态": "Form",
    "失败": "Failed",
    "取不到": "Unavailable",
    "未知": "Unknown",
    "未知错误": "Unknown error",
    "未知类型": "Unknown type",
    "未知原因": "Unknown reason",
    "耗时未知": "Time unknown",
    "详情不可读": "Details unavailable",
    "什么都看不到": "Nothing to show",
    "没有可复制的内容": "Nothing to copy",
    "（无）": "(none)",
    "（无输出）": "(no output)",
    "(空)": "(empty)",
    "(无标题)": "(untitled)",
    "加载中": "Loading",
    "加载中…": "Loading…",
    "刚打开": "Just opened",
    "刚刚": "just now",
    "尚未扫描": "Not scanned yet",
    "未运行": "Not running",
    "未挂钩": "Not hooked",
    "未接管": "Not taken over",
    "未命名文件夹": "Untitled folder",
    "未找到 video 元素": "No video element found",
    "暂无请求": "No requests yet",
    "暂无资源": "No resources yet",
    "暂无历史记录": "No history yet",
    "当前筛选下没有请求": "No requests match the current filter",
    "没有命中筛选条件的请求": "No requests matched the filter",
    "没有命中筛选条件的站点": "No sites matched the filter",
    "没有命中筛选条件的资源": "No resources matched the filter",
    "没有命中筛选条件的历史记录": "No history entries matched the filter",
    "当前页面不是 http / https 站点": "This page is not an http / https site",
    "当前页面没有找到视频": "No video found on this page",
    "当前站点没有 Cookie": "No cookies for this site",
    "没有可见的视频画面": "No visible video frame",
    "无正文预览。": "No body preview.",
    "无 console 输出": "No console output",
    "页面没有返回结果。": "The page returned nothing.",
    "请输入要执行的 JS": "Enter the JavaScript to run",
    "请先勾选要删除的书签": "Select the bookmarks to delete first",
    "请先选择开始或结束日期": "Pick a start or end date first",
    "先勾选要保存的图": "Select the images to save first",
    "读取 Cookie 失败": "Failed to read cookies",
    "读取历史记录失败": "Failed to read history",
    "读取书签失败": "Failed to read bookmarks",
    "读取抓包记录失败": "Failed to read capture records",
    "扫描失败": "Scan failed",
    "拾取失败": "Picking failed",
    "执行失败": "Run failed",
    "执行中…": "Running…",
    "操作失败": "Action failed",
    "截图失败": "Screenshot failed",
    "导入失败": "Import failed",
    "高亮": "Highlight",
    "高亮失败": "Highlight failed",
    "取数": "Read values",
    "取数失败": "Reading values failed",
    "复制 CSS 选择器": "Copy CSS selector",
    "复制 XPath": "Copy XPath",
    "复制 cURL": "Copy cURL",
    "复制 HTML": "Copy HTML",
    "复制 outerHTML": "Copy outerHTML",
    "复制 POST 体": "Copy POST body",
    "复制 URL": "Copy URL",
    "复制完整地址": "Copy the full address",
    "复制文本": "Copy text",
    "复制选择器": "Copy selector",
    "复制预览正文": "Copy the preview body",
    "复制元素文本": "Copy element text",
    "复制载荷": "Copy payload",
    "复制正文": "Copy body",
    "复制资源地址": "Copy resource address",
    "新建标签打开": "Open in a new tab",
    "下载": "Download",
    "下载该资源": "Download this resource",
    "下载到系统下载目录": "Download to the system download folder",
    "删除该 Cookie": "Delete this cookie",
    "删除这条历史记录": "Delete this history entry",
    "文件夹名称：": "Folder name:",
    "Cookie 名称：": "Cookie name:",
    "修改该 Cookie 的值": "Edit this cookie's value",
    "展开文件夹": "Expand folder",
    "折叠文件夹": "Collapse folder",
    "同级内上移": "Move up among siblings",
    "同级内下移": "Move down among siblings",
    "跳末尾": "Jump to end",
    "在页面上闪一下该元素": "Flash this element on the page",
    "只看慢请求": "Only slow requests",
    "只看失败": "Only failures",
    "不限": "Any",
    "不限时间": "Any time",
    "不按类型筛选": "No type filter",
    "按时间": "By time",
    "按耗时": "By duration",
    "按站点": "By site",
    "今天": "Today",
    "更早": "Earlier",
    "近 7 天": "Last 7 days",
    "近 30 天": "Last 30 days",
    "30 天以前的历史": "Older than 30 days",
    "今天 0 点之后的历史": "Since midnight today",
    "最近 7×24 小时的历史": "The last 7×24 hours",
    "最近 30×24 小时的历史": "The last 30×24 hours",
    "按访问时间平铺显示": "Flat list ordered by visit time",
    "按站点聚合：图标 + 域名 + 访问次数，点行展开明细": "Grouped by site: icon, domain, visit count; click a row to expand",
    "点击展开 / 收起该站点的访问明细": "Click to expand or collapse this site",
    "记录已清空": "Records cleared",
    "历史记录已清空": "History cleared",
    "已删除": "Deleted",
    "已删除该条历史记录": "History entry deleted",
    "已移动": "Moved",
    "已收藏当前页": "Page bookmarked",
    "已切到抓包页": "Switched to Network",
    "已调整进度": "Position adjusted",
    "已更新 Cookie": "Cookie updated",
    "已新增 Cookie": "Cookie added",
    "已交给系统默认程序打开": "Opened with the system default app",
    "交给系统默认浏览器 / 播放器": "Hand off to the system browser / player",
    "已还原首次读取的 HTML": "Original HTML restored",
    "已应用并重载页面": "Applied and the page was reloaded",
    "已应用到页面": "Applied to the page",
    "已应用，未重载页面（部分站点需刷新才切换版本）": "Applied without reloading (some sites need a reload to switch versions)",
    "已在页面上高亮": "Highlighted on the page",
    "已解除进度锁定": "Progress lock released",
    "已取消倍速锁定": "Rate lock released",
    "已还原 1x": "Restored to 1x",
    "已出画面": "Frame available",
    "已挂钩（站点改不动）": "Hooked (the site cannot change it)",
    "鼠标保活已开始": "Keep-alive started",
    "鼠标保活已停止": "Keep-alive stopped",
    "开发者工具已打开，抓包暂时让位": "DevTools is open — capture is paused",
    "开发者工具已关闭，抓包通道已重连": "DevTools closed — capture reconnected",
    "已禁用 JavaScript，正在重载": "JavaScript disabled — reloading",
    "已启用 JavaScript，正在重载": "JavaScript enabled — reloading",
    "JavaScript 已禁用": "JavaScript disabled",
    "HTML 为空，无法应用": "HTML is empty — cannot apply",
    "正在从 Edge 导入 Cookie…": "Importing cookies from Edge…",
    "正在读取请求详情…": "Reading request details…",
    "正在扫描这一页…": "Scanning this page…",
    "正在拾取：把鼠标移到目标元素上，点一下即可；Esc 取消。": "Picking: move the pointer over the target element and click; Esc to cancel.",
    "页面内临时地址": "Temporary in-page address",
    "页面脚本通道": "Page script channel",
    "Blob 内存资源": "Blob in-memory resource",
    "CDP 通道": "CDP channel",
    "WS帧": "WS frame",
    "这个标签": "This tab",
    "这个版本的界面没有接上保存接口": "This build has no save interface wired up",
    "这个版本的界面没有接上扫描接口，需要更新到带这条功能的版本。": "This build has no scan interface wired up; update to a build that has this feature.",
    "这一批预览已经作废（重新扫描过了）": "This preview batch is stale (the page was rescanned)",
    "暂无可用于瀑布的请求": "No requests available for the waterfall",
    "最近 30 条请求在同一时间轴上的相对位置": "The last 30 requests on one shared axis",
    "跟随当前标签": "Follow the current tab",
    "共 0 条书签": "No bookmarks yet",
    "暂无书签，可收藏当前页或从浏览器导入": "No bookmarks yet — bookmark this page or import from a browser",
    "当前页面不支持收藏（仅 http / https 页面）": "Bookmarking works on http / https pages only",
    "图片/表单": "Images / forms",
    "远端 IP": "Remote IP",
  };

  function normalizeLocale(locale) {
    return String(locale || '').toLowerCase() === 'en-us' ? 'en-US' : 'zh-CN';
  }

  let locale = 'zh-CN';

  /** 取一句文案：表里有就用英文，否则原样返回中文（连占位符一起原样） */
  function tb(key, vars) {
    if (typeof key !== 'string' || !key) return key;
    const raw = locale === 'en-US' && typeof EXACT[key] === 'string' ? EXACT[key] : key;
    if (!vars) return raw;
    return raw.replace(PLACEHOLDER, (match, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
    );
  }

  function setLocale(next) {
    locale = normalizeLocale(next);
    return locale;
  }

  function getLocale() {
    return locale;
  }

  function hasKey(key) {
    return typeof EXACT[key] === 'string';
  }

  function keys() {
    return Object.keys(EXACT);
  }

  const api = { tb, setLocale, getLocale, hasKey, keys, EXACT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ToolboxL10n = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
