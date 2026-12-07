'use strict';

/**
 * 设置中心渲染逻辑。
 *
 * 分工：本文件负责左栏分区导航，以及「外观 / 启动与主页 / 隐私与安全 / 下载 / 关于与更新」
 * 五个分区的渲染与交互；「网络与代理」分区整体沿用 proxy-center.js（订阅、内核、节点、
 * 自检、过滤、日志），本文件不重复实现。
 *
 * 用 IIFE 包裹，避免与 proxy-center.js 的顶层标识符相互覆盖。
 */
(function () {
  /**
   * 当前语言包。`applySettingsLanguage()` 每次贴字时更新它。
   *
   * 静态句子靠 HTML 上的 data-i18n 标记贴，动态句子（带数字、带状态的）没法用标记，
   * 只能由脚本拼。中英语序不同（「已关闭」/「Off」、「30 分钟」/「30 minutes」），
   * 所以这类句子一律走 tr()：语言包里有模板就用模板 + 变量，没有就回落到调用处给的
   * 中文兜底。**不许在脚本里直接拼死中文**，否则切到英文界面时这些句子会单独留在中文。
   */
  let settingsDict = null;
  const TR_PLACEHOLDER = /\{([a-zA-Z][\w.-]*)\}/g;

  const tr = (key, fallback, vars) => {
    const dict = settingsDict || {};
    const template = typeof dict[key] === 'string' && dict[key] ? dict[key] : '';
    const text = template || fallback || '';
    if (!vars || typeof vars !== 'object') return text;
    return text.replace(TR_PLACEHOLDER, (whole, name) => (
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
    ));
  };
  const SEC_LABELS = {
    appearance: '外观',
    // 「主题与显示」这一页一直打不开就是这个原因：面板和导航项都在，但这里漏了它，
    // activate() 第一行 `if (!SEC_LABELS[section]) return;` 直接把它退回去了。
    display: '主题与显示',
    startup: '启动与主页',
    privacy: '隐私与安全',
    network: '网络与代理',
    downloads: '下载',
    extensions: '扩展插件',
    diagnostics: '诊断',
    agent: 'Agent 访问',
    about: '关于与更新',
  };

  /** 权限标识 → 中文说明（界面展示用；未登记的标识直接显示原文） */
  const PERMISSION_CN = {
    media: '摄像头 / 麦克风',
    'audioCapture': '麦克风',
    'videoCapture': '摄像头',
    camera: '摄像头',
    microphone: '麦克风',
    screen: '屏幕共享',
    geolocation: '定位',
    notifications: '通知',
    clipboardRead: '读取剪贴板',
    'clipboard-read': '读取剪贴板',
    'clipboard-sanitized-write': '写入剪贴板',
    midi: 'MIDI 设备',
    midiSysex: 'MIDI 设备',
    displayCapture: '屏幕捕获',
    usb: 'USB 设备',
    hid: 'HID 设备',
    serial: '串口设备',
    fullscreen: '全屏',
    pointerLock: '指针锁定',
    openExternal: '打开外部应用',
    idleDetection: '空闲检测',
    mediaKeySystem: '受保护媒体',
    'window-management': '窗口管理',
    'storage-access': '存储访问',
    'top-level-storage-access': '顶层存储访问',
    'unknown': '未登记权限',
  };

  const byId = (id) => document.getElementById(id);

  const navEl = byId('nav-list');
  const statusbarEl = byId('statusbar');
  const panels = Array.from(document.querySelectorAll('.sec-panel'));

  /* ------------------------------------------------------------------ */
  /* 分区滚动位置记忆                                                     */
  /* ------------------------------------------------------------------ */

  /** 持久化键：设置窗口是独立页面（file:// 同源），键名加前缀避免与代理中心撞车 */
  const SCROLL_KEY = 'nyx:settings:scroll';
  /** 分区名 → 上次滚动位置（像素）；缺省即首次进入，视为 0 */
  const scrollMemo = readScrollMemo();
  /** 当前分区名：切换时以它作为「切走前要记录的那个分区」 */
  const firstActivePanel = panels.find((panel) => panel.classList.contains('active'));
  let activeSection = firstActivePanel && firstActivePanel.dataset.sec ? firstActivePanel.dataset.sec : 'appearance';
  /** 首屏分区名：init 只给它恢复一次，避免用户在异步初始化期间已经切走又被拉回 */
  const initialSection = activeSection;
  /** 落盘节流句柄：滚动过程中不反复写 localStorage，避免同步写拖慢滚动 */
  let scrollWriteTimer = null;

  /** 读取已保存的滚动位置；数据损坏或 localStorage 被禁用时静默降级为空表 */
  function readScrollMemo() {
    try {
      const raw = window.localStorage.getItem(SCROLL_KEY);
      if (!raw) return {};
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
      const out = {};
      for (const key of Object.keys(data)) {
        const pos = Number(data[key]);
        // 只接受已登记分区名与有限非负数，其余脏数据直接丢弃
        if (SEC_LABELS[key] && Number.isFinite(pos) && pos > 0) out[key] = Math.round(pos);
      }
      return out;
    } catch {
      return {};
    }
  }

  /** 立即落盘（写失败同样静默降级：配额满 / 隐私模式禁用都不该影响设置页） */
  function writeScrollMemo() {
    if (scrollWriteTimer) {
      clearTimeout(scrollWriteTimer);
      scrollWriteTimer = null;
    }
    try {
      window.localStorage.setItem(SCROLL_KEY, JSON.stringify(scrollMemo));
    } catch {
      /* 忽略：记忆功能降级为「仅本次窗口内有效」 */
    }
  }

  function scheduleScrollWrite() {
    if (scrollWriteTimer) clearTimeout(scrollWriteTimer);
    scrollWriteTimer = setTimeout(() => {
      scrollWriteTimer = null;
      writeScrollMemo();
    }, 200);
  }

  /**
   * 取分区的滚动容器。
   * 「网络与代理」分区没有 .sec-scroll（它内部是 proxy-center.css 的 .layout /
   * .panel-side / .panel-main 多层容器，由 proxy-center.js 自己管理），
   * 这里返回 null 即不参与记忆，避免与它内部的滚动容器互相覆盖。
   */
  function scrollBoxOf(section) {
    const panel = panels.find((node) => node.dataset.sec === section);
    if (!panel) return null;
    return panel.querySelector('.sec-scroll');
  }

  /** 记下某分区当前位置；回到顶部时清除记录，保持「首次进入为 0」的语义 */
  function rememberScroll(section) {
    const box = scrollBoxOf(section);
    if (!box) return;
    const pos = Math.max(0, Math.round(box.scrollTop));
    if (pos > 0) scrollMemo[section] = pos;
    else delete scrollMemo[section];
    scheduleScrollWrite();
  }

  /** 切回分区时恢复一次；之后用户怎么滚都不再干预（不监听后重设） */
  function restoreScroll(section) {
    const box = scrollBoxOf(section);
    if (!box) return;
    box.scrollTop = scrollMemo[section] || 0;
  }

  /** 每个滚动容器各挂一个监听，仅当所属分区可见时才记录，避免后台分区被写脏 */
  function bindScrollMemory() {
    for (const panel of panels) {
      const box = panel.querySelector('.sec-scroll');
      if (!box) continue;
      box.addEventListener(
        'scroll',
        () => {
          if (panel.dataset.sec !== activeSection) return;
          const pos = Math.max(0, Math.round(box.scrollTop));
          if (pos > 0) scrollMemo[panel.dataset.sec] = pos;
          else delete scrollMemo[panel.dataset.sec];
          scheduleScrollWrite();
        },
        { passive: true },
      );
    }
    // 关窗时补写一次：节流窗口内最后一段滚动也不丢
    window.addEventListener('beforeunload', () => {
      rememberScroll(activeSection);
      writeScrollMemo();
    });
  }

  let appInfo = null;
  let uiPrefs = null;
  let appearanceReady = false;
  let privacyReady = false;
  // 扩展分区首次进入时才拉清单：装载状态与文件系统耦合，进分区时读一次最新值
  let extensionsReady = false;

  function setStatus(text, isError = false) {
    if (!statusbarEl) return;
    statusbarEl.textContent = text;
    statusbarEl.classList.remove('ok', 'error');
    statusbarEl.classList.toggle('error', Boolean(isError));
    if (!isError) statusbarEl.classList.add('ok');
    // 成功提示 3 秒后恢复就绪，避免状态条长期滞留旧文案
    if (statusbarEl._timer) clearTimeout(statusbarEl._timer);
    if (!isError) {
      statusbarEl._timer = setTimeout(() => {
        statusbarEl.textContent = tr('settings.dynamic.ready', '就绪');
        statusbarEl.classList.remove('ok');
      }, 3000);
    }
  }

  function permissionText(name) {
    const key = String(name || 'unknown');
    return PERMISSION_CN[key] ? `${PERMISSION_CN[key]}（${key}）` : key;
  }

  function formatTime(value) {
    if (!value) return '—';
    try {
      return new Date(value).toLocaleString('zh-CN', { hour12: false });
    } catch {
      return String(value);
    }
  }

  function escapeText(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function renderKvGrid(container, pairs) {
    if (!container) return;
    container.textContent = '';
    for (const [key, value] of pairs) {
      const item = document.createElement('div');
      item.className = 'kv-item';

      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = key;

      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = escapeText(value);
      v.title = escapeText(value);

      item.appendChild(k);
      item.appendChild(v);
      container.appendChild(item);
    }
  }

  /** 生成一行说明文字（列表空态 / 失败提示用，避免重复 createElement 样板） */
  function hintLine(text) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = escapeText(text);
    return p;
  }

  /** 字节数转人类可读（更新源占用看板用；与主进程口径无关，只做展示） */
  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = n;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
  }

  /* ------------------------------------------------------------------ */
  /* 卡片折叠（清单 A1，v1.17.8）                                          */
  /* ------------------------------------------------------------------ */

  /**
   * 设置页有九个分区、四十来张卡片。原来全摊开，找一项要滚很久。
   * 这里给每张卡片加「铺开 / 收回」两态：收回时标题右侧仍然显示**当前值**，
   * 因为"收起来看不见现状"比"不折叠"更糟——用户还得挨个展开找。
   *
   * 不改 settings.html 的四十处结构，启动时统一增强：卡片头（.info-head）变成
   * 可点/可聚焦的折叠开关，值由 describeCardValue 统一推导。
   */

  /** 默认铺开的分区：常用区先给全，其余先收起；用户点过之后按他点的来 */
  const FOLD_OPEN_SECTIONS = ['appearance', 'network'];

  /** 卡片稳定 id：分区 + 标题 slug。标题改了 id 就变，等于「没记过」→ 回到分区默认 */
  function foldCardId(section, title) {
    const slug = String(title || '')
      .trim()
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return `${section}:${slug || 'card'}`;
  }

  /**
   * 收起态右侧显示的「当前值」。取值优先级写死在这里，界面不许各判一套：
   * 徽标（不是「—」时）→ 第一个复选框（开/关）→ 第一个下拉的选中项 →
   * 第一个文本框的值 → 第一条提示的首句 → 空（宁可空着，也不编一句假的）。
   */
  function describeCardValue(card) {
    if (!card) return '';

    const badge = card.querySelector('.info-head .badge');
    const badgeText = badge ? String(badge.textContent || '').trim() : '';
    if (badgeText && badgeText !== '—' && badgeText !== '-') return badgeText;

    const box = card.querySelector('input[type="checkbox"]');
    if (box) return box.checked ? tr('settings.dynamic.on', '开') : tr('settings.dynamic.off', '关');

    const select = card.querySelector('select');
    const option = select && select.selectedOptions ? select.selectedOptions[0] : null;
    const optionText = option ? String(option.textContent || '').trim() : '';
    if (optionText) return optionText;

    const text = card.querySelector('input[type="text"], input[type="number"], input[type="search"]');
    const value = text ? String(text.value || '').trim() : '';
    if (value) return value.length > 24 ? `${value.slice(0, 24)}…` : value;

    const hint = card.querySelector('.hint');
    if (hint) {
      // 先把换行与缩进压平再切句：卡片里的说明经常是缩进过的多行文本，
      // 直接按 \n 切会切出一个空串，收起态就变成"什么都没有"。
      const flat = String(hint.textContent || '').replace(/\s+/g, ' ').trim();
      const line = flat.split(/[。；]/)[0].trim();
      if (line) return line.length > 28 ? `${line.slice(0, 28)}…` : line;
    }

    // 纯状态卡（加固状态这类）：没有控件也没有说明，就取第一行事实的「值」
    const fact = card.querySelector('.kv-grid .kv-item .v');
    const factText = fact ? String(fact.textContent || '').trim() : '';
    if (factText) return factText.length > 24 ? `${factText.slice(0, 24)}…` : factText;

    return '';
  }

  /** 折叠记录（JSON 字符串 → 对象；坏数据一律当成"一条都没记过"） */
  function readFoldMap() {
    const raw = uiPrefs ? uiPrefs.settingsFold : '';
    if (!raw) return {};
    try {
      const parsed = JSON.parse(String(raw));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** 这张卡片该不该收起：用户记过就按记录，没记过按分区默认 */
  function foldStateOf(card) {
    const saved = readFoldMap();
    const id = card && card.dataset ? card.dataset.foldId : '';
    if (id && Object.prototype.hasOwnProperty.call(saved, id)) return Number(saved[id]) === 1;
    const panel = card ? card.closest('.sec-panel') : null;
    const sec = panel && panel.dataset.sec ? panel.dataset.sec : '';
    return !FOLD_OPEN_SECTIONS.includes(sec);
  }

  let foldSaveTimer = null;

  /** 把「与分区默认不同」的卡片状态写回偏好（只存差异，文件才不会被四十条撑大） */
  function persistFoldState() {
    if (foldSaveTimer) clearTimeout(foldSaveTimer);
    foldSaveTimer = setTimeout(async () => {
      foldSaveTimer = null;
      const map = {};
      for (const card of document.querySelectorAll('.info-card[data-fold-id]')) {
        const folded = card.classList.contains('is-folded');
        const panel = card.closest('.sec-panel');
        const sec = panel && panel.dataset.sec ? panel.dataset.sec : '';
        const normal = !FOLD_OPEN_SECTIONS.includes(sec);
        if (folded !== normal) map[card.dataset.foldId] = folded ? 1 : 0;
      }
      try {
        const res = await window.nyx.setUiPref('settingsFold', JSON.stringify(map));
        if (res && res.ok === false) {
          setStatus(tr('settings.dynamic.couldSaveFoldState', '折叠状态没能保存：{error}', { error: res.error || tr('settings.dynamic.unknownReason', '未知原因') }), true);
        } else if (res && res.ui) {
          uiPrefs = res.ui;
        }
      } catch {
        setStatus(tr('settings.dynamic.couldSaveFoldState2', '折叠状态没能保存：界面与内核的通道没有响应。'), true);
      }
    }, 260);
  }

  /** 应用一张卡片的折叠态；animate=false 用于首次渲染，避免进入设置页时整片闪一下 */
  function applyFold(card, folded, animate) {
    const body = card.querySelector('.info-body');
    const head = card.querySelector('.info-head');
    const value = card.querySelector('.fold-value');
    const reduce =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (value) setFoldValue(card);
    if (head) head.setAttribute('aria-expanded', folded ? 'false' : 'true');

    if (!body || !animate || reduce) {
      card.classList.toggle('is-folded', folded);
      if (body) body.style.maxHeight = '';
      return;
    }

    if (body.style.maxHeight) body.style.maxHeight = '';
    if (folded) {
      // 先量出真实高度并写死一个起点，再切到 0——中间强制一次重排（读 offsetHeight），
      // 否则浏览器会把"auto → 0"合并成一次跳变，动画看不到（用 requestAnimationFrame
      // 也可以，但后台标签里 rAF 会被节流甚至不触发，功能就得跟着一起坏）。
      body.style.maxHeight = `${body.scrollHeight}px`;
      void body.offsetHeight;
      card.classList.add('is-folded');
      body.style.maxHeight = '0px';
    } else {
      card.classList.remove('is-folded');
      // 分区不可见时（display:none）scrollHeight 是 0，把它写进 max-height 就等于
      // 「铺开了但高度 0」。量不到真实高度就直接给 auto，别拿 0 当目标值。
      const height = body.scrollHeight;
      if (!height) {
        body.style.maxHeight = '';
        return;
      }
      body.style.maxHeight = `${height}px`;
      window.setTimeout(() => {
        if (!card.classList.contains('is-folded')) body.style.maxHeight = '';
      }, 200);
    }
  }

  /**
   * 写卡片头右侧那个「当前值」。
   * 有些卡片头本来就有个状态徽标（比如「经代理」「已开启」），再写一遍同样的字就变成
   * 「经代理 经代理」——像两套数据打架。同字就不再显示，换字才显示。
   */
  function setFoldValue(card) {
    const value = card.querySelector('.fold-value');
    if (!value) return;
    const text = describeCardValue(card);
    value.textContent = text;
    const head = card.querySelector('.info-head');
    const badgeText = (head?.querySelector('.badge')?.textContent || '').trim();
    value.hidden = Boolean(badgeText) && badgeText === String(text || '').trim();
  }

  /** 刷新一批卡片显示的当前值（控件改完之后调用，别让收起态显示旧值） */
  function refreshFoldValues(root) {
    const scope = root || document;
    for (const card of scope.querySelectorAll('.info-card[data-fold-id]')) {
      setFoldValue(card);
    }
  }

  /** 把一张卡片的卡片头增强成折叠开关（head 保持 div，只加 role/tabindex，避免动四十处的结构） */
  function enhanceCardFold(sec, card) {
    const head = card.querySelector('.info-head');
    if (!head || card.dataset.foldId) return;

    const titleEl = head.querySelector('h3');
    const title = titleEl ? String(titleEl.textContent || '').trim() : '';
    card.dataset.foldId = foldCardId(sec, title);
    head.classList.add('fold-head');
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('title', tr('settings.dynamic.cardFoldTitle', '{title}：点击铺开或收回', { title }));

    const value = document.createElement('span');
    value.className = 'fold-value';
    // 插在标题后面。这里不能用 head.querySelector('.badge') 当锚点——有些卡片里嵌着
    // 另一层带 badge 的结构，取到的节点不是 head 的直接子节点，insertBefore 会直接抛错。
    const anchor = titleEl ? titleEl.nextSibling : head.firstChild;
    head.insertBefore(value, anchor || null);

    const caret = document.createElement('span');
    caret.className = 'fold-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.textContent = '⌄';
    head.appendChild(caret);

    applyFold(card, foldStateOf(card), false);
  }

  let foldWired = false;

  /** 启动时跑一次：加分区级「全部铺开 / 全部收回」，并增强每一张卡片 */
  /**
   * 标记「必须整行」的卡片（设置页重排版）。
   *
   * 宽窗口下分区里是两列卡片，但表格、站点名单、进程表这类内容塞进半列会看不清列；
   * 这里按**内容**判断（卡片里有没有 table / 名单 / 键值网格），不写死一堆 id——
   * 以后新加表格卡片也自动整行，不用回来改这份名单。
   * @param {Element} [root] 只处理某个分区；不传就整页
   */
  function markWideCards(root) {
    const scope = root && root.querySelectorAll ? root : document;
    for (const card of scope.querySelectorAll('.sec-scroll > .info-card')) {
      const wide = Boolean(
        card.querySelector('table, .agent-site-list, .kv-grid, .template-list, .proc-table, pre'),
      );
      card.classList.toggle('card-wide', wide);
    }
  }

  /** 取某个分区的面板元素 */
  function panelOf(section) {
    return panels.find((panel) => panel.dataset.sec === section) || null;
  }

  /**
   * 兜底点亮卡片：滚动渐显是 fx.js 用 IntersectionObserver 做的，
   * 但面板从 display:none 变可见时它不一定重新算交集——卡片就一直是 opacity:0，
   * 界面上表现为"这一页明明是空的"。这里直接把可见卡片补上 fx-in。
   * 同时清掉"展开态"卡片上写死的 max-height：那个值是在面板不可见时量的（0 或偏小），
   * 留着它就会把正文裁掉一半——卡片铺开着却只露出前几行。
   * @param {Element|null} root
   */
  /**
   * 按偏好把这个分区里的卡片折叠状态定一次（面板可见时调用）。
   * 只切 class 与内联高度，不写偏好、不动焦点，重复调用是安全的。
   */
  function applyFoldStateOfPanel(panel) {
    if (!panel) return;
    for (const card of panel.querySelectorAll('.info-card[data-fold-id]')) {
      applyFold(card, foldStateOf(card), false);
    }
  }

  function revealCards(root) {
    if (!root || !root.querySelectorAll) return;
    // 这一页在后台时，CSS 过渡会被浏览器冻在起始帧（opacity 0），连兜底计时器也被节流
    // （后台标签的 setTimeout 能延到一分钟）。那种情况下动画本来也没人看得见，
    // 直接给终值最稳：切回来时内容是亮的。
    const hiddenNow = document.hidden === true;
    for (const card of root.querySelectorAll('.fx-reveal:not(.fx-in)')) {
      card.classList.add('fx-in');
      if (hiddenNow) {
        card.style.setProperty('opacity', '1', 'important');
        card.style.setProperty('transform', 'none', 'important');
        continue;
      }
      // 兜底：面板刚从 display:none 变可见时，过渡也可能停在起始帧。
      // 渐显只是装饰，内容不许看不见——确认一次还没亮就直接定死。
      setTimeout(() => {
        if (Number(getComputedStyle(card).opacity) === 0) {
          card.style.setProperty('opacity', '1', 'important');
          card.style.setProperty('transform', 'none', 'important');
        }
      }, 400);
    }
    for (const body of root.querySelectorAll('.info-card:not(.is-folded) .info-body')) {
      if (body.style.maxHeight) body.style.maxHeight = '';
    }
  }

  function setupCardFolding() {
    if (foldWired) return;
    foldWired = true;

    for (const panel of panels) {
      const sec = panel.dataset.sec || '';
      const head = panel.querySelector('.sec-head');
      if (head && !head.querySelector('.sec-fold-tools')) {
        const tools = document.createElement('div');
        tools.className = 'sec-fold-tools';

        const openAll = document.createElement('button');
        openAll.type = 'button';
        openAll.className = 'btn btn-mini';
        openAll.dataset.foldAll = 'open';
        openAll.textContent = tr('settings.dynamic.expandAll', '全部铺开');

        const closeAll = document.createElement('button');
        closeAll.type = 'button';
        closeAll.className = 'btn btn-mini';
        closeAll.dataset.foldAll = 'close';
        closeAll.textContent = tr('settings.dynamic.collapseAll', '全部收回');

        tools.appendChild(openAll);
        tools.appendChild(closeAll);
        head.appendChild(tools);
      }

      const scroll = panel.querySelector('.sec-scroll');
      if (!scroll) continue;
      for (const card of scroll.querySelectorAll('section.info-card')) {
        enhanceCardFold(sec, card);
      }
    }

    markWideCards();

    document.addEventListener('click', (event) => {
      const all = event.target && event.target.closest ? event.target.closest('[data-fold-all]') : null;      if (all) {
        const panel = all.closest('.sec-panel');
        const folded = all.dataset.foldAll === 'close';
        if (panel) {
          for (const card of panel.querySelectorAll('.info-card[data-fold-id]')) {
            applyFold(card, folded, true);
          }
          persistFoldState();
          setStatus(folded ? tr('settings.dynamic.allCardsSectionCollapsed', '这个分区的卡片已全部收回。') : tr('settings.dynamic.allCardsSectionExpanded', '这个分区的卡片已全部铺开。'));
        }
        return;
      }

      const head = event.target && event.target.closest ? event.target.closest('.fold-head') : null;
      if (!head) return;
      const card = head.closest('.info-card');
      if (!card) return;
      const unfolding = card.classList.contains('is-folded');
      applyFold(card, !unfolding, true);
      persistFoldState();
    });

    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const head = event.target && event.target.closest ? event.target.closest('.fold-head') : null;
        if (!head) return;
        event.preventDefault();
        const card = head.closest('.info-card');
        if (!card) return;
        applyFold(card, !card.classList.contains('is-folded'), true);
        persistFoldState();
      },
      true
    );

    // 控件改完之后，收起态显示的值要跟着变（否则用户收起后看到的还是旧值）
    document.addEventListener(
      'change',
      (event) => {
        const card = event.target && event.target.closest ? event.target.closest('.info-card') : null;
        if (card && card.dataset.foldId) refreshFoldValues(card);
      },
      true
    );
  }

  /* ------------------------------------------------------------------ */
  /* 设置结构图（思维导图，v1.17.11 从头重构）                            */
  /* ------------------------------------------------------------------ */

  const MINDMAP = {
    pad: 12,
    colGap: 44,
    rowH: 30,
    rowGap: 6,
    minHeight: 260,
  };

  let mindmapBuilt = false;
  let mindmapKey = '';
  let mindmapResizeTimer = null;

  function collectMindmapData() {
    const list = byId('nav-list');
    if (!list) return null;
    const groups = [];
    for (const group of list.querySelectorAll('.nav-group')) {
      const labelEl = group.querySelector('.nav-group-label');
      const label = (labelEl && labelEl.textContent ? labelEl.textContent : '').trim();
      const items = [];
      for (const item of group.querySelectorAll('.nav-item')) {
        items.push({
          sec: item.dataset.sec || '',
          label: (item.textContent || '').trim(),
          source: item,
        });
      }
      if (items.length) groups.push({ label, items });
    }
    return groups.length ? groups : null;
  }

  /** 让结构图上的高亮跟着当前分区走（唯一权威仍是 .nav-item.active） */
  function syncMindmapActive(section) {
    const stage = byId('mindmap-stage');
    if (!stage) return;
    for (const node of stage.querySelectorAll('.mindmap-node')) {
      const on = node.dataset.sec === section;
      node.classList.toggle('is-active', on);
      node.setAttribute('aria-current', on ? 'true' : 'false');
    }
  }

  /**
   * 画结构图：根在上 → 四个分组依次往下 → 每个分组下面摊开它的分区。
   * 全部走文档流（不是绝对定位），所以节点不会互相压住、也不会被容器裁掉；
   * 竖向排布正好吃满"右侧整列、上下占满"的版面。
   */
  function buildMindmap() {
    const stage = byId('mindmap-stage');
    const root = byId('mindmap-root');
    const box = byId('mindmap');
    if (!stage || !root || !box) return;
    const data = collectMindmapData();
    if (!data) return;

    // 分区表没变就别重建 DOM：重建会把节点换成新元素——用户点到一半、或者先拿到节点
    // 引用再点（验收脚本正是这么点的），就会点在一个已经不在文档里的按钮上，什么也不发生。
    const key = data.map((group) => group.label + ':' + group.items.map((item) => item.sec).join(',')).join('|');
    if (mindmapBuilt && key === mindmapKey) {
      layoutMindmap();
      return;
    }
    mindmapKey = key;

    for (const old of stage.querySelectorAll('.mindmap-tree')) old.remove();

    const tree = document.createElement('div');
    tree.className = 'mindmap-tree';
    stage.appendChild(tree);

    const blocks = [];
    for (const group of data) {
      const block = document.createElement('div');
      block.className = 'mindmap-block';

      const groupEl = document.createElement('div');
      groupEl.className = 'mindmap-group';
      groupEl.textContent = group.label || tr('settings.dynamic.unnamedGroup', '未命名分组');
      block.appendChild(groupEl);

      const leaves = document.createElement('div');
      leaves.className = 'mindmap-leaves';
      const nodes = [];
      for (const item of group.items) {
        const node = document.createElement('button');
        node.type = 'button';
        node.className = 'mindmap-node';
        node.dataset.sec = item.sec;
        node.textContent = item.label;
        // 点节点 == 点原来的导航按钮：走同一条路径，不另开一套激活逻辑
        node.addEventListener('click', () => {
          if (item.source) item.source.click();
        });
        leaves.appendChild(node);
        nodes.push({ el: node, item });
      }
      block.appendChild(leaves);
      tree.appendChild(block);
      blocks.push({ groupEl, nodes });
    }

    layoutMindmap();
  }

  /**
   * 只重排现有节点：拉开行距把这一列填满。
   * 不碰节点元素本身——节点保留下来，点击、焦点、键盘顺序都不会因为窗口变化而丢。
   * 层级用 CSS 的竖脊（.mindmap-block 的左边框）表达，不再画 SVG 折线：
   * 分区是一行一个、左边缘对齐的，从分组中心拉出去的折线只会横穿按钮。
   */
  function layoutMindmap() {
    const box = byId('mindmap');
    if (!box) return;

    fitMindmap();

    const nodes = box.querySelectorAll('.mindmap-node').length;
    box.setAttribute('data-nodes', String(nodes));
    mindmapBuilt = true;
    syncMindmapActive(activeSection);
  }

  /**
   * 让整张图正好填满一列：内容不够高就把行距拉大（上下占满），
   * 内容太高就把行距压到最小；压到底还放不下时容器自己出现滚动条，绝不裁掉节点。
   */
  function fitMindmap() {
    const box = byId('mindmap');
    const stage = byId('mindmap-stage');
    if (!box || !stage) return;
    const avail = box.clientHeight;
    if (avail <= 0) return;

    let gap = 8;
    box.style.setProperty('--mm-gap', `${gap}px`);
    let need = stage.scrollHeight;
    while (need > avail - 6 && gap > 2) {
      gap -= 1;
      box.style.setProperty('--mm-gap', `${gap}px`);
      need = stage.scrollHeight;
    }
    while (need < avail - 6 && gap < 26) {
      gap += 1;
      box.style.setProperty('--mm-gap', `${gap}px`);
      need = stage.scrollHeight;
    }
    // 上面是"先压小、再拉大"，拉大那一步可能一步踩过头（差几像素变成要滚动）。
    // 多走一步回去，宁可底下空一行，也不要在右边挂一条滚动条。
    while (need > avail - 2 && gap > 2) {
      gap -= 1;
      box.style.setProperty('--mm-gap', `${gap}px`);
      need = stage.scrollHeight;
    }
  }

  function setupMindmap() {
    const stage = byId('mindmap-stage');
    if (!stage) return;
    buildMindmap();
    // 键盘：在结构图里按 ↑ ↓ 就能挨个分区走一遍、回车进去。
    // 鼠标用户看到的是一串按钮，键盘用户看到的是一串"能连着按的选项"，这是同一件事。
    stage.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const nodes = Array.from(stage.querySelectorAll('.mindmap-node'));
      if (!nodes.length) return;
      const at = nodes.indexOf(document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = nodes[(at + step + nodes.length) % nodes.length] || nodes[0];
      event.preventDefault();
      next.focus();
    });
    window.addEventListener('resize', () => {
      if (mindmapResizeTimer) clearTimeout(mindmapResizeTimer);
      mindmapResizeTimer = setTimeout(() => {
        mindmapResizeTimer = null;
        buildMindmap();
      }, 180);
    });
    // 字体加载完 / 面板变宽之后宽度会变，再画一次，免得连线差几个像素
    setTimeout(() => {
      if (mindmapBuilt) buildMindmap();
    }, 500);
  }

  /* ------------------------------------------------------------------ */
  /* 分区导航                                                            */
  /* ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ */
  /* 接入方式（VPN 接入外壳清单 B2）                                     */
  /* ------------------------------------------------------------------ */

  /** 最近一次生效的接入方式载荷；切换身份后复用，也用于保存失败时把选择器拨回去 */
  let netIdentityState = null;

  /** 三段式改造前的位置记录：只记搬过的东西，切回自定义服务端时原样搬回 */
  const NET_SHELL_RESTORE = [];

  /** 把节点搬到新父亲下，并记下"原来在哪、原来挨着谁"，用于还原 */
  function netShellMove(node, parent) {
    if (!node || !node.parentNode) return null;
    const record = { node, parent: node.parentNode, next: node.nextSibling };
    NET_SHELL_RESTORE.push(record);
    parent.appendChild(node);
    return record;
  }

  /** 三段式的小标题，每段一句、带序号；样式见 proxy-center.css 的 .net-step */
  function netShellStep(text) {
    const el = document.createElement('p');
    el.className = 'net-step net-shell-only';
    el.textContent = text;
    return el;
  }

  /**
   * 三段式外壳（VPN 接入外壳清单 B3）：① 接入通道 → ② 服务端与接入配置 → ③ 高级。
   *
   * 只在校园 / 单位两档生效：`自定义服务端` 必须与今天的界面**逐项一致**，
   * 所以那一档一律原样搬回并删掉所有外壳元素，不做任何布局改造。
   * 搬的是已有节点（id 与行为都不变），proxy-center.js 缓存的元素引用仍然有效。
   */
  function applyNetShellLayout(identity, terms) {
    const panel = panelOf('network');
    const layout = panel ? panel.querySelector('.layout') : null;
    const main = panel ? panel.querySelector('.panel-main') : null;
    const aside = panel ? panel.querySelector('.panel-side') : null;
    if (!panel || !layout || !main) return;

    if (identity === 'custom') {
      while (NET_SHELL_RESTORE.length) {
        const item = NET_SHELL_RESTORE.pop();
        if (item.next && item.next.parentNode === item.parent) item.parent.insertBefore(item.node, item.next);
        else item.parent.appendChild(item.node);
      }
      for (const el of panel.querySelectorAll('.net-shell-only')) el.remove();
      delete panel.dataset.netLayout;
      return;
    }

    if (panel.dataset.netLayout === 'shell') return;

    const kernelBar = main.querySelector('.kernel-bar');
    if (kernelBar) main.insertBefore(netShellStep('① 接入通道'), kernelBar);

    // ② 服务端与接入配置：整栏搬到 ① 之后，于是三段是一条竖线，而不是左右两栏
    if (aside) {
      main.appendChild(netShellStep(terms.serverTitle || '服务端与接入配置'));
      netShellMove(aside, main);
    }

    // ③ 高级：网卡、智能调度、统计、节点/自检/过滤/日志页全部收进可折叠的 details
    const advanced = document.createElement('details');
    advanced.className = 'net-advanced net-shell-only';
    const summary = document.createElement('summary');
    summary.textContent = tr('settings.dynamic.advancedStepTitle', '③ {title}', { title: terms.advancedTitle || tr('settings.dynamic.advancedTitle', '高级') });
    advanced.appendChild(summary);
    for (const selector of ['#iface-card', '#smart-card', '#stat-grid', '#tabs', '.tab-panels']) {
      const node = main.querySelector(selector);
      if (node) netShellMove(node, advanced);
    }
    main.appendChild(advanced);

    panel.dataset.netLayout = 'shell';
  }

  /**
   * 把选定的身份铺到界面上。
   *
   * 只改字：分区名、带 data-net-term 的标签、两个输入框的 placeholder、说明与声明。
   * 不碰任何控件的行为、不重启内核、不切换订阅——换身份是纯界面动作（清单验收第 3 条）。
   */
  /** 三段式的动态文案兜底：只扫文本与提示属性，日志区一律不碰（诊断原文不许被改写） */
  let netShellObserver = null;
  let netShellSweepTimer = 0;
  let netShellSweeping = false;
  const NET_SHELL_TEXT_SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION']);
  const NET_SHELL_ATTRS = ['title', 'aria-label', 'placeholder'];

  /**
   * 记下"换词前的原文"，切回自定义服务端时逐条还原（审计 F2）。
   *
   * 以前切回 custom 只是把 Observer 摘掉、再 return——已经改过的字留在原地，
   * 于是出现"静态标签回来了、空态和状态条还是外壳词"的半新半旧界面。
   * 这里用两个 Map（不用 WeakMap：切回时要能遍历）记录原值，custom 时先卸观察器再还原。
   * 每次还原后清空，所以容量上限就是这一个分区的文本节点数，不会随运行时间涨。
   */
  /**
   * 这一区当前该用哪门语言的词（'zh-CN' / 'en-US'）。
   * 语言是外层、身份是里层：切语言时必须**把身份那层重铺一遍**，否则会出现
   * 「英文标题 + 中文接入词」这种半新半旧的界面。
   */
  let netShellLocale = 'zh-CN';
  /** 上次铺词用的身份：换了档要先还原再重铺（否则 English 会被当成"原文"记下来） */
  let netShellIdentity = '';

  const netShellTextOriginals = new Map();
  const netShellAttrOriginals = new Map();

  function restoreNetShellText() {
    for (const [node, original] of netShellTextOriginals) {
      if (node.isConnected && node.nodeValue !== original) node.nodeValue = original;
    }
    netShellTextOriginals.clear();
    for (const [el, attrs] of netShellAttrOriginals) {
      if (!el.isConnected) continue;
      for (const [name, original] of Object.entries(attrs)) el.setAttribute(name, original);
    }
    netShellAttrOriginals.clear();
  }

  /**
   * 把分区里已经渲染出来的旧术语换成外壳叫法（清单 §3 映射表）。
   *
   * 为什么要在显示层扫一遍：状态条、空态提示、按钮 title 是拼出来的句子，
   * 逐条登记词条会漏；扫一遍能兜住现有与以后新增的句子。日志区（.log-box / pre / code）跳过：
   * 那是内核原始输出，改字等于篡改证据。用户数据（订阅备注名 / 地址 / 失败原文）同样跳过（审计 F5）。
   */
  function sweepNetShellText(identity) {
    const panel = panelOf('network');
    const shellize = window.nyx && window.nyx.netShellizeText;
    /**
     * custom 档也要扫：换词层在 custom 下列文原样返回，但**整句翻译跟语言走**——
     * 英文界面里 custom 的空态也得是英文（"No subscriptions yet…"），只是不换词。
     */
    const translateOnly = netShellLocale === 'en-US';
    if (!panel || typeof shellize !== 'function') return;
    if (!['campus', 'enterprise'].includes(identity) && !translateOnly) return;
    netShellSweeping = true;
    try {
      const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent || NET_SHELL_TEXT_SKIP.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
          // 日志区是内核原始输出；[data-net-keep] 是清单 §7.3 要求保留的事实陈述，
          // 以及订阅备注名、订阅地址、失败原文这些用户数据与错误原文（审计 F1 / F5）
          if (parent.closest('.log-box, pre, code, [data-net-keep]')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const next = shellize(node.nodeValue, identity, netShellLocale);
        if (next === node.nodeValue) continue;
        if (!netShellTextOriginals.has(node)) netShellTextOriginals.set(node, node.nodeValue);
        node.nodeValue = next;
      }
      for (const el of panel.querySelectorAll(NET_SHELL_ATTRS.map((name) => `[${name}]`).join(','))) {
        if (el.closest('[data-net-keep]')) continue;
        for (const name of NET_SHELL_ATTRS) {
          const value = el.getAttribute(name);
          if (!value) continue;
          const next = shellize(value, identity, netShellLocale);
          if (next === value) continue;
          if (!netShellAttrOriginals.has(el)) netShellAttrOriginals.set(el, {});
          const record = netShellAttrOriginals.get(el);
          if (!(name in record)) record[name] = value;
          el.setAttribute(name, next);
        }
      }
    } finally {
      netShellSweeping = false;
    }
  }

  /**
   * 挂 Observer：校园 / 单位两档要换词，英文下的 custom 也要翻整句，
   * 所以「要盯着」= 有换词，或界面是英文；真正缩回中文后 custom 就摘掉并还原。
   */
  function watchNetShellText(identity) {
    if (netShellObserver) {
      netShellObserver.disconnect();
      netShellObserver = null;
    }
    if (netShellSweepTimer) {
      window.clearTimeout(netShellSweepTimer);
      netShellSweepTimer = 0;
    }
    const panel = panelOf('network');
    const needsWatch = ['campus', 'enterprise'].includes(identity) || netShellLocale === 'en-US';
    if (!needsWatch) {
      // 先还原再走人：静态标签由 data-net-term 铺回旧词，动态句子靠这里还原
      restoreNetShellText();
      return;
    }
    sweepNetShellText(identity);
    if (!panel) return;
    netShellObserver = new MutationObserver(() => {
      if (netShellSweeping || netShellSweepTimer) return;
      netShellSweepTimer = window.setTimeout(() => {
        netShellSweepTimer = 0;
        sweepNetShellText(identity);
      }, 80);
    });
    netShellObserver.observe(panel, { childList: true, subtree: true, characterData: true });
  }

  function applyNetIdentity(payload) {
    if (!payload || payload.ok === false || !payload.terms) return;
    const terms = payload.terms;
    // 语言变了就先把上一门语言留下的换词还原掉，再按新语言重铺——
    // 否则 map 里记的"原文"是上一门语言的句子，还原时会把中文写回英文界面。
    const nextLocale = payload.locale === 'en-US' ? 'en-US' : 'zh-CN';
    const identityChanged = netShellIdentity !== payload.identity;
    if (nextLocale !== netShellLocale || identityChanged) {
      // 换档也要先还原：campus 扫过的空态记在 map 里，直接按 custom 重扫会拿英文去查表，
      // 结果是「切到自定义了，空态还写着接入配置」。
      restoreNetShellText();
      netShellLocale = nextLocale;
      netShellIdentity = payload.identity;
    }
    netIdentityState = payload;

    // 分区名跟着身份走：导航项、状态条、滚动记忆的键都读 SEC_LABELS
    const sectionName = terms.sectionLabel || SEC_LABELS.network;
    SEC_LABELS.network = sectionName;
    const navBtn = navEl ? navEl.querySelector('.nav-item[data-sec="network"]') : null;
    if (navBtn) navBtn.textContent = sectionName;

    const panel = panelOf('network');
    if (panel) {
      panel.dataset.netIdentity = payload.identity;
      for (const node of panel.querySelectorAll('[data-net-term]')) {
        const key = node.dataset.netTerm;
        if (typeof terms[key] === 'string' && terms[key]) node.textContent = terms[key];
      }
      for (const node of panel.querySelectorAll('[data-net-ph]')) {
        const key = node.dataset.netPh;
        if (typeof terms[key] === 'string' && terms[key]) node.placeholder = terms[key];
      }
    }

    // 身份决定分区内部结构：校园/单位走三段式，自定义服务端原样搬回（逐项与旧版一致）
    applyNetShellLayout(payload.identity, terms);
    // 静态字由 data-net-term 铺好，动态句子（状态条、空态、title）在这里兜一遍
    watchNetShellText(payload.identity);

    const select = byId('net-identity-select');
    if (select) {
      if (!select.options.length) {
        const auto = document.createElement('option');
        auto.value = 'auto';
        select.appendChild(auto);
      }
      // 选项按当前语言重铺（语言切换后 label 会变），不重建 select 本身
      const wanted = new Map((payload.options || []).map((opt) => [opt.id, opt]));
      for (const opt of payload.options || []) {
        let node = select.querySelector(`option[value="${opt.id}"]`);
        if (!node) {
          node = document.createElement('option');
          node.value = opt.id;
          select.appendChild(node);
        }
        node.textContent = opt.label;
        node.title = opt.note || '';
      }
      for (const node of Array.from(select.querySelectorAll('option'))) {
        if (node.value !== 'auto' && !wanted.has(node.value)) node.remove();
      }
      // 「跟随默认」这一项必须带出当前解析结果，否则用户不知道自动选了哪一档
      const auto = select.querySelector('option[value="auto"]');
      if (auto) auto.textContent = tr('settings.dynamic.followDefaultWithLabel', '{mode}（{label}）', { mode: tr('settings.networkFollowDefault', '跟随默认'), label: payload.label });
      select.value = payload.saved === 'auto' ? 'auto' : payload.identity;
    }

    const label = byId('net-identity-label');
    if (label) label.textContent = tr('settings.dynamic.accessModeLine', '接入方式：{label}', { label: payload.label });
    // 事实陈述必须原样；上面的身份说明与范围说明两行小字已移除（2026-11-19）
    const statement = byId('net-identity-statement');
    if (statement) statement.textContent = payload.statement || '';
    const bar = byId('net-identity-bar');
    if (bar) bar.dataset.identity = payload.identity;
  }

  /** 从主进程读当前该用哪一档；失败只报在状态条，不挡住分区里别的卡片 */
  async function loadNetIdentity() {
    if (!window.nyx || typeof window.nyx.netIdentity !== 'function') return;
    try {
      applyNetIdentity(await window.nyx.netIdentity());
    } catch (err) {
      setStatus(tr('settings.dynamic.couldReadAccessWording', '接入方式读取失败：{message}', { message: err && err.message ? err.message : err }), true);
    }
  }

  /** 只绑一次：改完立刻落盘并重铺界面，失败必须说出来并把选择器拨回去（不静默） */
  /* ---------------------- 脚本执行策略（清单 §7） ---------------------- */

let scriptPolicyWired = false;

function applyScriptPolicy(payload) {
  if (!payload || payload.ok === false) {
    const badge = byId('script-policy-badge');
    if (badge) {
      badge.textContent = tr('settings.dynamic.unreadable', '读不到');
      badge.className = 'badge warn';
    }
    return;
  }
  const badge = byId('script-policy-badge');
  if (badge) {
    const level = payload.policy && payload.policy.level;
    badge.textContent = payload.summary || '—';
    badge.className = level === 'block' ? 'badge bad' : level === 'safer' ? 'badge warn' : 'badge ok';
  }
  const select = byId('script-level-select');
  if (select && payload.policy && payload.policy.level) select.value = payload.policy.level;
  const hint = byId('script-level-hint');
  if (hint && payload.effective) hint.textContent = payload.effective;
  const sites = byId('script-sites');
  if (sites && typeof payload.sitesText === 'string' && document.activeElement !== sites) {
    sites.value = payload.sitesText;
  }
}

async function loadScriptPolicy() {
  try {
    const res = await window.nyx.scriptPolicyGet();
    applyScriptPolicy(res);
  } catch (err) {
    applyScriptPolicy({ ok: false, error: err.message });
  }
}

function wireScriptPolicy() {
  if (scriptPolicyWired) return;
  scriptPolicyWired = true;

  const select = byId('script-level-select');
  if (select) {
    select.addEventListener('change', async () => {
      const level = select.value;
      const res = await window.nyx.scriptPolicySet(level).catch((err) => ({ ok: false, error: err.message }));
      if (!res || res.ok === false) {
        setStatus(tr('settings.dynamic.couldChangeTier', '档位没改成：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
        loadScriptPolicy();
        return;
      }
      applyScriptPolicy(res);
      setStatus(tr('settings.dynamic.scriptTierSetPages', '脚本档位已改成「{selectedIndex}」，新打开的页面立即生效。', { selectedIndex: select.options[select.selectedIndex].textContent }));
    });
  }

  const save = byId('btn-script-sites-save');
  if (save) {
    save.addEventListener('click', async () => {
      const area = byId('script-sites');
      const text = area ? area.value : '';
      const res = await window.nyx.scriptPolicySitesSet(text).catch((err) => ({ ok: false, error: err.message }));
      const status = byId('script-sites-status');
      if (!res || res.ok === false) {
        const message = (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因');
        if (status) {
          status.textContent = tr('settings.dynamic.notSavedMsg', '没保存：{reason}', { reason: message });
          status.className = 'hint is-warn';
        }
        return;
      }
      applyScriptPolicy(res);
      if (status) {
        status.textContent = tr('settings.dynamic.savedFull', '已保存。');
        status.className = 'hint is-ok';
      }
    });
  }

  if (window.nyx.onScriptPolicyChanged) {
    window.nyx.onScriptPolicyChanged((payload) => applyScriptPolicy(payload));
  }
}

function wireNetIdentity() {
    const select = byId('net-identity-select');
    if (!select || select.dataset.wired === '1') return;
    select.dataset.wired = '1';
    select.addEventListener('change', async () => {
      const previous = netIdentityState && netIdentityState.saved ? netIdentityState.saved : 'auto';
      select.disabled = true;
      try {
        const payload = await window.nyx.setNetIdentity(select.value);
        if (!payload || payload.ok === false) {
          setStatus(tr('settings.dynamic.couldSaveAccessWording', '接入方式没能保存：{error}', { error: (payload && payload.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          select.value = previous;
          return;
        }
        applyNetIdentity(payload);
        setStatus(tr('settings.dynamic.accessWordingSwitched', '接入方式已切换为「{label}」', { label: payload.label }));
        document.dispatchEvent(new CustomEvent('nyx:net-identity', { detail: payload }));
      } catch (err) {
        setStatus(tr('settings.dynamic.couldSaveAccessWording', '接入方式没能保存：{error}', { error: err && err.message ? err.message : err }), true);
        select.value = previous;
      } finally {
        select.disabled = false;
      }
    });
  }

  function activate(section) {
    if (!SEC_LABELS[section]) return;

    // 切走前先记住上一个分区的位置；重复点同一个分区不做任何搬动，避免把位置倒回去
    if (activeSection !== section) rememberScroll(activeSection);

    for (const btn of navEl.querySelectorAll('.nav-item')) {
      btn.classList.toggle('active', btn.dataset.sec === section);
    }
    for (const panel of panels) {
      panel.classList.toggle('active', panel.dataset.sec === section);
    }
    activeSection = section;

    // 结构图上的高亮跟着走（图只是入口，状态还是 .nav-item.active 说了算）
    syncMindmapActive(section);

    // 面板此刻才由 display:none 变可见，只能在这里恢复一次位置
    restoreScroll(section);

    // 卡片宽度跟随分区内容（表格类整行、表单类两列）；面板刚变可见才量得准
    markWideCards();
    setTimeout(() => markWideCards(), 400);

    // 兜底：滚动渐显靠 IntersectionObserver，面板从 display:none 变可见时它不一定重算，
    // 结果就是"分区里明明有卡片却一片空白"。这里直接把当前分区的卡片点亮，内容不许看不见。
    revealCards(panelOf(section));

    // 折叠状态在这里再落实一次：init() 里增强卡片时各分区还是 display:none，
    // body 的高度量不出来，收起/铺开就定不准（表现为"默认该收起的隐私卡片全是铺开的"）。
    // 面板刚变可见时按记过的偏好重新定一次，代价只是几十次 class 切换。
    applyFoldStateOfPanel(panelOf(section));

    setStatus(tr('settings.dynamic.switched', '已进入「{detail}」', { detail: SEC_LABELS[section] }));

    // 通知「网络与代理」分区脚本：它据此按需加载代理数据，且只在自身分区可见时才写状态栏
    document.dispatchEvent(new CustomEvent('nyx:section-change', { detail: section }));

    if (section === 'agent') {
      loadAgentSection();
    }

    // 接入方式（VPN 接入外壳清单 B2）：进分区回读一次，别的窗口改过也能跟上叫法
    if (section === 'network') {
      wireNetIdentity();
      loadNetIdentity();
    }

    if (section === 'privacy') {
      if (!privacyReady) {
        loadPrivacy();
      }
      // 出站方式是随时可能被别的窗口改的（主进程也会改），每次进分区都重读
      loadPrivacyLink();
      // 录屏/被远控状态也可能随时变（用户刚开了个会议），每次进分区都重查一次
      loadScreenWatch();
      // 离线阅读缓存（候选③）：条目数会随浏览变化，进分区就回读
      loadOfflineCache();
      // 隐私自检（1.18.0）：只绑一次按钮，结果不主动跑（跑一次要观测页面，别偷偷跑）
      wirePrivacyCheck();
      // 修复历史（T2.3）：只读本地记录，进分区回读一次不会打扰任何人
      wireFixLogExport();
      loadPrivacyFixLog();
      // 脚本执行策略（清单 §7）：档位与例外名单都是随时可改的，进分区回读
      wireScriptPolicy();
      loadScriptPolicy();
      // 拦截引擎（1.22 M1 T1.3）：档位与放行名单同样随时可改
      wireBlocker();
      loadBlocker();
    }

    // 扩展清单按需拉取：装载状态与文件系统耦合，进分区时读一次最新值
    if (section === 'extensions') {
      if (!extensionsReady) loadExtensions();
      // 版本历史独立于已装清单（只依赖更新源），每次进入都刷一次（v1.16.0）
      loadExtensionHistory();
    }

    // 地址栏置顶列表（v1.12.0）：进外观分区时读一次最新值
    if (section === 'appearance') {
      loadPinnedList();
      wirePinnedIo();
      // 抓包慢请求阈值（v1.16.0）：与工具箱共用主进程偏好，进入分区就回读
      loadSlowMs();
      // agent 导航预算（v1.17.17）：同样存在主进程，进分区回读
      loadNavigateBudget();
      // 图形性能策略（A5）：进分区就回读，适配器信息也一并刷新
      loadGpuPolicy();
      // 标签休眠时长（G）：进分区回读，改完立刻生效
      loadTabSleep();
    }

    // 更新状态每次进入都刷一次：版本与升级包状态随时可能被后台改变
    if (section === 'about') {
      refreshUpdateStatus();
      // 更新源占用（v1.16.0）：体积随发版变化，每次进来重新统计
      loadFootprint();
      // 安全基线（C2）：运行时版本每次进来的真相，必须实时比对而不是缓存
      loadSecurityBaseline();
      // 安装包签名（第五轮 ②）：exe 的签名与证书有效期，内核侧有十分钟缓存
      loadSigningStatus();
      // 夜间安装器 e2e（第八轮 ③）：最近一次真机跑升级路径的结果，只读
      loadNightlyStatus();
    }

    // 诊断（清单 C1）：状态与错误记录随时会变，每次进入都重新拉
    if (section === 'diagnostics') {
      loadDiagnostics();
      // 调试旋钮（审计 P1-3）：这次运行到底放行了哪几个 NYX_*
      loadKnobs();
      // 外壳防护现值（清单 C3）：跟着诊断一起刷新——它是"现状"，不能缓存
      loadSecuritySwitches();
      // 进程详情（清单 A3）：也是"现状"，每次进来重新量
      loadProcessList();
    }

    // 卡片收起时显示的「当前值」要跟上本分区刚加载的数据（清单 A1）
    const current = panels.find((panel) => panel.dataset.sec === section);
    if (current) {
      refreshFoldValues(current);
      // 分区里的数据多半是异步回填的，加载完再补刷一次
      window.setTimeout(() => refreshFoldValues(current), 400);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 诊断（清单 C1）                                                     */
  /* ------------------------------------------------------------------ */

  /** 只绑一次按钮，避免每次切回分区重复绑定 */
  let diagWired = false;

  function wireDiagActions() {
    if (diagWired) return;
    diagWired = true;

    const refresh = byId('btn-diag-refresh');
    if (refresh) {
      refresh.addEventListener('click', () => loadDiagnostics());
    }

    const exportBtn = byId('btn-diag-export');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        try {
          const result = await window.nyx.exportDiagnostics();
          if (result && result.ok) {
            setStatus(tr('settings.dynamic.diagnosticsBundleExported', '诊断包已导出（{bytes}）', { bytes: formatBytes(result.bytes) }));
            await loadDiagnostics();
          } else if (result && result.canceled) {
            setStatus(tr('settings.dynamic.exportCancelled2', '已取消导出'));
          } else {
            setStatus(tr('settings.dynamic.exportFailedStatus', '导出失败：{reason}', { reason: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          }
        } catch (err) {
          setStatus(tr('settings.dynamic.exportFailedStatus', '导出失败：{reason}', { reason: err.message }), true);
        } finally {
          exportBtn.disabled = false;
        }
      });
    }

    const openBtn = byId('btn-diag-open');
    if (openBtn) {
      openBtn.addEventListener('click', async () => {
        const result = await window.nyx.openDiagnosticsFolder();
        if (!result || !result.ok) {
          setStatus(tr('settings.dynamic.couldOpenLogFolder', '打开日志目录失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
        }
      });
    }

    const clearBtn = byId('btn-diag-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        await window.nyx.clearDiagnostics();
        setStatus(tr('settings.dynamic.diagnosticsRecordsCleared', '诊断记录已清空'));
        await loadDiagnostics();
      });
    }
  }

  /** 把一条记录渲染成一行（时间 / 级别 / 内容 + 附加信息） */
  function buildDiagItem(entry) {
    const row = document.createElement('div');
    row.className = `diag-item is-${entry.level}`;
    row.dataset.code = entry.code;

    const time = document.createElement('span');
    time.className = 'diag-time';
    const at = new Date(entry.at);
    time.textContent = Number.isNaN(at.getTime())
      ? escapeText(entry.at)
      : at.toLocaleString('zh-CN', { hour12: false });
    time.title = escapeText(entry.at);

    const level = document.createElement('span');
    level.className = 'diag-level';
    level.textContent = entry.level === 'error' ? tr('settings.dynamic.levelError', '错误') : entry.level === 'warn' ? tr('settings.dynamic.levelWarn', '警告') : tr('settings.dynamic.levelInfo', '提示');

    const body = document.createElement('span');
    body.className = 'diag-body';
    body.textContent = escapeText(entry.message);

    const code = document.createElement('span');
    code.className = 'diag-code';
    code.textContent = escapeText(entry.code);
    body.appendChild(code);

    if (entry.extra !== undefined) {
      const extra = document.createElement('span');
      extra.className = 'diag-extra';
      extra.textContent = JSON.stringify(entry.extra);
      body.appendChild(extra);
    }

    row.appendChild(time);
    row.appendChild(level);
    row.appendChild(body);
    return row;
  }

  /**
   * 进程详情（清单 A3）。
   *
   * 一句话原则：**能对上 PID，就不假装改了映像名**。表里的 PID 与任务管理器一致，
   * 想分辨哪个进程是哪个标签，看「命令行」列里的 --nyx-tab / --nyx-host。
   */
  let lastProcessText = '';

  async function loadProcessList() {
    const badge = byId('proc-badge');
    const rowsEl = byId('proc-rows');
    const statusEl = byId('proc-status');
    if (!rowsEl) return;

    const refresh = byId('btn-proc-refresh');
    if (refresh && refresh.dataset.wired !== 'true') {
      refresh.dataset.wired = 'true';
      refresh.addEventListener('click', () => { loadProcessList(); });
    }
    const copy = byId('btn-proc-copy');
    if (copy && copy.dataset.wired !== 'true') {
      copy.dataset.wired = 'true';
      copy.addEventListener('click', async () => {
        if (!lastProcessText) {
          if (statusEl) statusEl.textContent = tr('settings.dynamic.refreshBeforeCopy', '先刷新一次进程列表再复制。');
          return;
        }
        if (!window.nyx.processCopy) return;
        const res = await window.nyx.processCopy({ text: lastProcessText });
        if (statusEl) {
          statusEl.className = res && res.ok === true ? 'hint' : 'hint is-warn';
          statusEl.textContent = res && res.ok === true ? tr('settings.dynamic.copiedForTaskManager', '已复制（可直接粘到任务管理器里对照）') : (res && res.error) || tr('settings.dynamic.copyFailed', '没能复制');
        }
      });
    }

    if (!window.nyx.processList) {
      if (badge) { badge.textContent = tr('settings.dynamic.unavailable', '不可用'); badge.className = 'badge bad'; }
      if (statusEl) statusEl.textContent = tr('settings.dynamic.unsupportedReadProcesses', '当前内核不支持读取进程信息。');
      return;
    }

    const res = await window.nyx.processList();
    if (!res || res.ok !== true) {
      if (badge) { badge.textContent = tr('settings.dynamic.unreadable', '读不到'); badge.className = 'badge bad'; }
      if (statusEl) {
        statusEl.className = 'hint is-warn';
        statusEl.textContent = (res && res.error) || tr('settings.dynamic.cannotReadProcessInfo', '读不到进程信息。');
      }
      return;
    }

    lastProcessText = res.text || '';
    if (badge) {
      badge.textContent = tr('settings.dynamic.processCount', '{count} 个进程 · {totalMb} MB', { count: res.count, totalMb: res.totalMb });
      badge.className = 'badge ok';
    }
    rowsEl.textContent = '';
    for (const row of res.rows || []) {
      const tr = document.createElement('tr');
      if (row.isMain) tr.className = 'proc-main';
      const pid = document.createElement('td');
      pid.className = 'proc-pid';
      pid.textContent = String(row.pid);
      const what = document.createElement('td');
      what.textContent = row.title ? `${row.label}（${row.title}）` : row.label;
      const mem = document.createElement('td');
      mem.className = 'proc-mem';
      mem.textContent = `${row.mb} MB`;
      tr.append(pid, what, mem);
      rowsEl.appendChild(tr);
    }
    if (statusEl) {
      statusEl.className = 'hint';
      statusEl.textContent = res.hint || '';
    }
  }

  /* ------------------------------------------------------------------ */
  /* 调试旋钮（审计 P1-3）                                                */
  /* ------------------------------------------------------------------ */

  /** 一次运行生效了哪几个 NYX_*：打包版应当是 0 个，验收运行会如实列出 */
  async function loadKnobs() {
    const badgeEl = byId('knobs-badge');
    const listEl = byId('knobs-list');
    const statusEl = byId('knobs-status');
    const refresh = byId('btn-knobs-refresh');
    if (refresh && refresh.dataset.wired !== 'true') {
      refresh.dataset.wired = 'true';
      refresh.addEventListener('click', () => loadKnobs());
    }

    let payload = null;
    try {
      payload = await window.nyx.diagnosticsKnobs();
    } catch (err) {
      if (badgeEl) {
        badgeEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
        badgeEl.className = 'badge bad';
      }
      if (statusEl) statusEl.textContent = tr('settings.dynamic.knobsReadFailed', '读不到旋钮状态：{reason}', { reason: err.message });
      return;
    }
    if (!payload || payload.ok !== true) {
      if (badgeEl) {
        badgeEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
        badgeEl.className = 'badge bad';
      }
      return;
    }

    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    const blocked = payload.allowed === false;

    if (badgeEl) {
      badgeEl.textContent = blocked
        ? tr('settings.dynamic.knobsBlocked', '已禁用')
        : entries.length
          ? tr('settings.dynamic.knobsActiveCount', '{count} 个生效', { count: entries.length })
          : tr('settings.dynamic.knobsIdle', '无旋钮生效');
      badgeEl.className = blocked ? 'badge ok' : entries.length ? 'badge warn' : 'badge ok';
    }

    if (listEl) {
      listEl.textContent = '';
      if (!entries.length) {
        listEl.appendChild(hintLine(
          blocked
            ? tr('settings.dynamic.knobsBlockedLine', '打包版：一个 NYX_* 都没有被读。想临时调试，得显式加 NYX_VERIFY=1 重启。')
            : tr('settings.dynamic.knobsIdleLine', '这次运行没有任何调试旋钮生效。'),
        ));
      }
      for (const entry of entries) {
        const row = document.createElement('div');
        row.className = 'diag-item';
        const name = document.createElement('span');
        name.className = 'diag-time';
        name.textContent = entry.name;
        const text = document.createElement('span');
        text.className = 'diag-msg';
        text.textContent = `${entry.value} · ${entry.what || ''}`;
        row.append(name, text);
        listEl.appendChild(row);
      }
    }

    if (statusEl) {
      const mcpOnly = Array.isArray(payload.mcpOnly) ? payload.mcpOnly : [];
      const parts = [];
      if (blocked) {
        parts.push(tr('settings.dynamic.knobsReasonBlocked', '原因：打包后默认不认这些变量（需要验收时用 NYX_VERIFY=1）。'));
      } else if (payload.reason === 'verify-run') {
        parts.push(tr('settings.dynamic.knobsReasonVerify', '原因：这次是 NYX_VERIFY=1 的验收运行。'));
      } else {
        parts.push(tr('settings.dynamic.knobsReasonDev', '原因：未打包运行（开发模式）。'));
      }
      if (mcpOnly.length) {
        parts.push(tr('settings.dynamic.knobsMcpOnly', '另有 {count} 个只影响 MCP 客户端进程、不改浏览器行为：{names}', {
          count: mcpOnly.length,
          names: mcpOnly.map((item) => item.name).join('、'),
        }));
      }
      statusEl.textContent = parts.join(' ');
    }
  }

  async function loadDiagnostics() {
    wireDiagActions();

    const statusEl = byId('diag-badge');
    const gridEl = byId('diag-grid');
    const listEl = byId('diag-list');
    const countEl = byId('diag-count');
    const emptyEl = byId('diag-empty');

    let status = null;
    try {
      status = await window.nyx.getDiagnosticsStatus();
    } catch (err) {
      if (statusEl) statusEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
      if (gridEl) renderKvGrid(gridEl, [[tr('settings.dynamic.levelError', '错误'), err.message]]);
      return;
    }
    if (!status || !status.ok) {
      if (statusEl) statusEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
      return;
    }

    const context = status.context || {};
    const counts = status.counts || { error: 0, warn: 0, info: 0, total: 0 };

    if (statusEl) {
      statusEl.textContent = counts.error
        ? tr('settings.dynamic.errorCount', '{count} 条错误', { count: counts.error })
        : counts.total
          ? tr('settings.dynamic.noErrors', '无错误')
          : tr('settings.dynamic.noRecordsYet', '暂无记录');
      statusEl.classList.toggle('is-bad', Boolean(counts.error));
    }

    if (gridEl) {
      renderKvGrid(gridEl, [
        [tr('settings.dynamic.appVersion', '应用版本'), context.appVersion || tr('settings.dynamic.unknownWord', '未知')],
        ['Electron', context.electron || tr('settings.dynamic.unknownWord', '未知')],
        ['Chromium', context.chrome || tr('settings.dynamic.unknownWord', '未知')],
        ['Node', context.node || tr('settings.dynamic.unknownWord', '未知')],
        [tr('settings.dynamic.runMode', '运行模式'), context.mode || tr('settings.dynamic.unknownWord', '未知')],
        [tr('settings.dynamic.connection', '连接方式'), context.link || tr('settings.dynamic.unknownWord', '未知')],
        [tr('settings.dynamic.proxy', '代理'), context.proxy || tr('settings.dynamic.unknownWord', '未知')],
        [tr('settings.dynamic.gPUPolicy', 'GPU 策略'), context.gpu || tr('settings.dynamic.unknownWord', '未知')],
        [tr('settings.dynamic.platform', '平台'), `${context.platform || tr('settings.dynamic.unknownWord', '未知')} / ${context.arch || tr('settings.dynamic.unknownWord', '未知')}`],
        [tr('settings.dynamic.logFile', '日志文件'), status.logPath || tr('settings.dynamic.unknownWord', '未知')],
      ]);
    }

    if (countEl) {
      countEl.textContent = tr('settings.dynamic.levelCountsLine', '错误 {error} / 警告 {warn} / 提示 {info}', { error: counts.error, warn: counts.warn, info: counts.info });
    }

    let list = { items: [] };
    try {
      list = await window.nyx.listDiagnostics(status.displayLimit || 20);
    } catch (err) {
      if (listEl) {
        listEl.textContent = '';
        listEl.appendChild(hintLine(tr('settings.dynamic.readRecordsFailed', '读取记录失败：{reason}', { reason: err.message })));
      }
      return;
    }

    const items = (list && list.items) || [];
    if (listEl) {
      listEl.textContent = '';
      for (const entry of items) listEl.appendChild(buildDiagItem(entry));
    }
    if (emptyEl) emptyEl.hidden = items.length > 0;
  }

  /* ------------------------------------------------------------------ */
  /* 外壳防护现值（清单 C3）                                              */
  /* ------------------------------------------------------------------ */

  let securitySwitchesWired = false;

  function wireSecuritySwitches() {
    if (securitySwitchesWired) return;
    securitySwitchesWired = true;

    const refresh = byId('btn-security-switches-refresh');
    if (refresh) refresh.addEventListener('click', () => loadSecuritySwitches());

    const probeBtn = byId('btn-security-probe');
    if (probeBtn) probeBtn.addEventListener('click', () => runSecurityProbe());
  }

  /** 一个窗口角色一行区块：三项开关 + 为什么这么设 */
  function buildSecurityRoleBlock(role) {
    const box = document.createElement('div');
    box.className = `sw-role${role.ok ? '' : ' is-bad'}`;

    const head = document.createElement('div');
    head.className = 'sw-role-head';

    const name = document.createElement('span');
    name.className = 'sw-role-name';
    name.textContent = role.label || role.role;
    head.appendChild(name);

    if (role.preload) {
      const pre = document.createElement('span');
      pre.className = 'sw-role-preload';
      pre.textContent = role.preload;
      head.appendChild(pre);
    }

    const tag = document.createElement('span');
    tag.className = 'sw-role-tag';
    tag.textContent = role.ok ? tr('settings.dynamic.matchesDeclared', '与声明一致') : role.note || tr('settings.dynamic.mismatchesDeclared', '与声明不一致');
    head.appendChild(tag);
    box.appendChild(head);

    const addLine = (keyText, valueText, bad) => {
      const line = document.createElement('div');
      line.className = `sw-row${bad ? ' is-bad' : ''}`;
      const key = document.createElement('span');
      key.className = 'sw-row-key';
      key.textContent = keyText;
      const value = document.createElement('span');
      value.className = 'sw-row-value';
      value.textContent = valueText;
      line.appendChild(key);
      line.appendChild(value);
      box.appendChild(line);
    };

    for (const row of role.rows || []) {
      const state = row.actual ? tr('settings.dynamic.on', '开') : tr('settings.dynamic.off', '关');
      if (row.match) {
        // 一致时刻意说明"是不是靠默认值成立"：靠默认值不算错，但值得提醒
        addLine(row.label, row.declared ? state : tr('settings.dynamic.notWrittenExplicitlyUsing', '{state}（没显式写，走默认值）', { state: state }), false);
      } else {
        addLine(row.label, `${state} —— ${row.note}`, true);
      }
    }

    if (role.why) addLine(tr('settings.dynamic.whyLike', '为什么这样'), role.why, false);
    return box;
  }

  /** 一个本地页面的 CSP 一行 */
  function buildCspBlock(item) {
    const row = document.createElement('div');
    row.className = `diag-item sw-csp-item${item.ok ? '' : ' is-bad'}`;

    const file = document.createElement('span');
    file.className = 'diag-time';
    file.textContent = item.file;
    file.title = item.file;

    const level = document.createElement('span');
    level.className = 'diag-level';
    level.textContent = item.ok ? tr('settings.dynamic.cspOk', '可以') : item.found ? tr('settings.dynamic.cspLoose', '偏宽') : tr('settings.dynamic.cspMissing', '缺失');

    const body = document.createElement('span');
    body.className = 'diag-body';
    body.textContent = item.ok
      ? tr('settings.dynamic.cspOriginRestricted', '来源限制正常')
      : (item.warnings || []).join('；') || tr('settings.dynamic.cspNeedsReview', '需要检查');

    row.appendChild(file);
    row.appendChild(level);
    row.appendChild(body);
    return row;
  }

  async function loadSecuritySwitches() {
    wireSecuritySwitches();

    const badgeEl = byId('security-switches-badge');
    const summaryEl = byId('security-switches-summary');
    const rolesEl = byId('security-switches-roles');
    const cspEl = byId('security-switches-csp');

    let data = null;
    try {
      data = await window.nyx.securitySwitches();
    } catch (err) {
      if (badgeEl) {
        badgeEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
        badgeEl.classList.add('is-bad');
      }
      if (summaryEl) renderKvGrid(summaryEl, [[tr('settings.dynamic.levelError', '错误'), err.message]]);
      return;
    }

    if (!data || data.error) {
      if (badgeEl) {
        badgeEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
        badgeEl.classList.add('is-bad');
      }
      if (summaryEl) renderKvGrid(summaryEl, [[tr('settings.dynamic.levelError', '错误'), (data && data.error) || tr('settings.dynamic.unknownReason', '未知原因')]]);
      return;
    }

    const summary = data.summary || {};
    if (badgeEl) {
      badgeEl.textContent = data.ok ? tr('settings.dynamic.allMatch', '全部一致') : tr('settings.dynamic.differs', '有差异');
      badgeEl.classList.toggle('is-bad', !data.ok);
    }

    if (summaryEl) {
      const notCreated = (data.notCreated || []).length;
      renderKvGrid(summaryEl, [
        [tr('settings.dynamic.windowsChecked', '已核对窗口'), tr('settings.dynamic.checked', '{windowCount} 个{detail}', { windowCount: summary.windowCount || 0, detail: notCreated ? tr('settings.dynamic.anotherWereCreatedRun', '（另有 {notCreated} 个本次启动未创建，没验到）', { notCreated: notCreated }) : '' })],
        [tr('settings.dynamic.switches', '开关项'), tr('settings.dynamic.itemsThemDifferDeclaration', '{rowCount} 项，其中 {badCount} 项与声明不一致', { rowCount: summary.rowCount || 0, badCount: summary.badCount || 0 })],
        [tr('settings.body.localPageCsp', '本地页面 CSP'), tr('settings.dynamic.filesThemNeedAttention', '{cspFiles} 个，其中 {cspBadCount} 个需要处理', { cspFiles: summary.cspFiles || 0, cspBadCount: summary.cspBadCount || 0 })],
        [
          tr('settings.dynamic.preloadSurface', 'preload 暴露面'),
          summary.preloadKeys
            ? tr('settings.dynamic.methodsThemWriteFiles', '{preloadKeys} 个方法，其中 {highRiskKeys} 个能写文件 / 开目录 / 重启', { preloadKeys: summary.preloadKeys, highRiskKeys: summary.highRiskKeys || 0 })
            : tr('settings.dynamic.notReadWindowReady', '没读到（窗口未就绪）'),
        ],
      ]);
    }

    if (rolesEl) {
      rolesEl.textContent = '';
      const roles = data.roles || [];
      if (!roles.length) {
        rolesEl.appendChild(hintLine(tr('settings.dynamic.noWindowChecked', '这一轮没有核对到任何窗口。')));
      } else {
        for (const role of roles) rolesEl.appendChild(buildSecurityRoleBlock(role));
      }
      for (const item of data.notCreated || []) {
        rolesEl.appendChild(hintLine(tr('settings.dynamic.windowNeverCreated', '{label}：本次启动还没创建过，没验到（不是通过）。', { label: item.label })));
      }
    }

    if (cspEl) {
      cspEl.textContent = '';
      const rows = data.csp || [];
      if (!rows.length) cspEl.appendChild(hintLine(tr('settings.dynamic.noLocalPages', '没有扫到本地页面。')));
      else for (const item of rows) cspEl.appendChild(buildCspBlock(item));
    }
  }

  /**
   * 注入演示（C3）：真的去尝试，然后把每一条的真实结果列出来。
   * 不显示"通过/失败"两个字的总结——用户要看到哪一条挡、哪一条没挡。
   */
  async function runSecurityProbe() {
    const btn = byId('btn-security-probe');
    const out = byId('security-probe-out');
    if (!btn || !out) return;

    btn.disabled = true;
    out.hidden = false;
    out.className = 'sw-probe-out';
    out.textContent = tr('settings.dynamic.injectingTrial', '正在临时窗口里尝试注入…');

    try {
      const result = await window.nyx.securityProbe();
      if (!result || result.ok !== true) {
        out.classList.add('is-bad');
        out.textContent = tr('settings.dynamic.demoIncomplete', '演示没能完成：{reason}', { reason: (result && (result.error || result.summary)) || tr('settings.dynamic.unknownReason', '未知原因') });
        setStatus(tr('settings.dynamic.theInjectionDemoCould', '注入演示没能跑起来，原因见下方'), true);
        return;
      }

      const lines = [result.summary || '', ''];
      for (const check of result.checks || []) {
        lines.push(`${check.blocked ? tr('settings.dynamic.blocked', '挡住  ') : tr('settings.dynamic.notBlocked', '没挡住')}  ${check.name} —— ${check.detail}`);
      }
      if (result.bridgeKeys && result.bridgeKeys.length) {
        lines.push('');
        lines.push(
          tr('settings.dynamic.exposedSurfaceMethods', '暴露面 {bridgeKeys} 个方法；改写它{bridgeWriteIgnored}', { bridgeKeys: result.bridgeKeys.length, bridgeWriteIgnored: result.bridgeWriteIgnored ? tr('settings.dynamic.hadEffectFrozenProxy', '无效（冻结代理）') : tr('settings.dynamic.tookEffectAnyway', '竟然生效了') }),
        );
      }

      const passed = Boolean(result.passed);
      out.classList.add(passed ? 'is-ok' : 'is-bad');
      out.textContent = lines.join('\n');
      setStatus(passed ? tr('settings.dynamic.injectionDemoEverything', '注入演示：全部挡住') : tr('settings.dynamic.injectionDemoSomething', '注入演示：有没挡住的，详情见下方'), !passed);
      if (passed) await loadSecuritySwitches();
    } catch (err) {
      out.classList.add('is-bad');
      out.textContent = tr('settings.dynamic.demoIncomplete', '演示没能完成：{reason}', { reason: err.message });
      setStatus(tr('settings.dynamic.theInjectionDemoCould', '注入演示没能跑起来，原因见下方'), true);
    } finally {
      btn.disabled = false;
    }
  }

  navEl.addEventListener('click', (event) => {
    const btn = event.target.closest('.nav-item');
    if (!btn) return;
    activate(btn.dataset.sec);
  });
  /* ------------------------------------------------------------------ */
  /* 外观：顶栏元素显隐（真实影响主窗口）                                 */
  /* ------------------------------------------------------------------ */

  async function loadUiPrefs() {
    const res = await window.nyx.getUiPrefs();
    uiPrefs = res && res.ui ? res.ui : null;
    if (!uiPrefs) {
      byId('appearance-state').textContent = tr('settings.dynamic.readFailed', '读取失败');
      return;
    }
    byId('pref-show-link-badge').checked = uiPrefs.showLinkBadge !== false;
    byId('pref-show-mode-switch').checked = uiPrefs.showModeSwitch !== false;
    if (byId('pref-toolbar-labels')) byId('pref-toolbar-labels').checked = uiPrefs.toolbarLabels !== false;
    if (byId('pref-motion-level')) byId('pref-motion-level').value = uiPrefs.motionLevel === 'lively' ? 'lively' : 'calm';
    if (byId('pref-font-scale')) byId('pref-font-scale').value = uiPrefs.fontScale || 'normal';
    applyFontScale(uiPrefs);
  if (byId('pref-mode-transition')) byId('pref-mode-transition').checked = uiPrefs.modeTransition !== false;
    applySettingsMotion(uiPrefs);
    // 主题回填 + 设置窗口自身立即换肤（主窗口由主进程 pushState 同步）
    byId('pref-theme').value = uiPrefs.theme || 'ink';
    document.documentElement.dataset.theme = uiPrefs.theme || 'ink';
    renderDisplayBadges(uiPrefs);
    if (byId('pref-close-to-tray')) byId('pref-close-to-tray').checked = uiPrefs.closeToTray !== false;
    applyTrayState(uiPrefs);
    byId('appearance-state').textContent = tr('settings.dynamic.applied', '已生效');
  }

  /**
   * 「窗口与托盘」这张卡的徽标：当前关窗到底会怎样（1.22 M3）。
   * 徽标必须跟着实际偏好走——用户改完只看到一句"保存成功"是看不出行为变了的。
   */
  function applyTrayState(prefs) {
    const badge = byId('tray-state');
    if (!badge) return;
    const stay = !prefs || prefs.closeToTray !== false;
    badge.textContent = stay
      ? tr('settings.badge.trayStay', '留在托盘')
      : tr('settings.badge.trayQuit', '关闭即退出');
  }

  /* ---------------- 快捷键（1.22 M3） ---------------- */

  /** 最近一次从主进程读到的快捷键状态（偏好值 / 实际生效 / 默认值） */
  let shortcutState = null;

  /** CommandOrControl → Ctrl，并给加号加空格：这块要给人看，不是给 Electron 看 */
  function prettyAccelerator(text) {
    return String(text || '').replace(/CommandOrControl/g, 'Ctrl').replace(/\+/g, ' + ');
  }

  /**
   * 显示"想要的"和"实际占上的"两件事。
   * 两者不一致时必须写出来：全局快捷键被别的程序占用时注册是静默失败的，
   * 只显示用户填的键＝让他在一个按下去没反应的键上等死。
   */
  function renderShortcuts() {
    if (!shortcutState) return;
    const panicInput = byId('pref-panic-shortcut');
    const stopInput = byId('pref-agent-stop-shortcut');
    if (panicInput) panicInput.value = prettyAccelerator(shortcutState.panic.pref);
    if (stopInput) stopInput.value = prettyAccelerator(shortcutState.agentStop.pref);

    const custom = Boolean(shortcutState.panic.pref || shortcutState.agentStop.pref);
    const badge = byId('shortcuts-state');
    if (badge) {
      badge.textContent = custom
        ? tr('settings.badge.shortcutsCustom', '已自定义')
        : tr('settings.badge.shortcutsDefault', '默认组合');
    }

    const hint = byId('shortcuts-hint');
    if (!hint) return;
    const panic = shortcutState.panic;
    const stop = shortcutState.agentStop;
    if (!panic.effective && !stop.effective) {
      hint.textContent = tr(
        'settings.dynamic.shortcutsUnavailable',
        '两个快捷键都没能注册上（被别的程序占着）：清场与急停只能用托盘菜单和工具栏按钮。',
      );
      return;
    }
    const none = tr('settings.dynamic.shortcutsNone', '无');
    hint.textContent = [
      tr('settings.dynamic.shortcutsPanicEffective', '清场实际：{key}', {
        key: prettyAccelerator(panic.effective) || none,
      }),
      tr('settings.dynamic.shortcutsStopEffective', '急停实际：{key}', {
        key: prettyAccelerator(stop.effective) || none,
      }),
    ].join('　·　');
  }

  async function loadShortcuts() {
    const res = await window.nyx.shortcutsGet();
    if (!res || !res.ok) {
      const hint = byId('shortcuts-hint');
      if (hint) {
        hint.textContent = tr('settings.dynamic.shortcutsReadFailed', '快捷键状态没读出来：{reason}', {
          reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因'),
        });
      }
      return;
    }
    shortcutState = res.state;
    renderShortcuts();
  }

  async function saveShortcuts(payload) {
    const res = await window.nyx.shortcutsSet(payload);
    if (!res || !res.ok) {
      const fieldLabel =
        res && res.field === 'agentStop'
          ? tr('settings.body.agentStopShortcutTitle', 'agent 急停')
          : tr('settings.body.panicShortcutTitle', '恐慌清场');
      setStatus(
        tr('settings.dynamic.shortcutsRejected', '{field}没保存：{reason}', {
          field: fieldLabel,
          reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因'),
        }),
        true,
      );
      return false;
    }
    shortcutState = res.state;
    renderShortcuts();
    setStatus(tr('settings.dynamic.shortcutsSaved', '快捷键已更新，立即生效。'));
    return true;
  }

  /** 「主题与显示」三个徽标（清单 D3）：当前主题 / 动效档位 / 顶栏小字，一眼看到改了没有 */
  const DISPLAY_THEME_LABELS = {
    ink: '墨夜',
    aurora: '极光',
    paper: '素纸',
    quiet: '静谧',
    cream: '奶白',
    sea: '海盐',
  };

  function renderDisplayBadges(ui) {
    const theme = (ui && ui.theme) || 'ink';
    const motion = (ui && ui.motionLevel) === 'lively' ? tr('settings.dynamic.lively', '活泼') : tr('settings.dynamic.restrained', '克制');
    const labels = (ui && ui.toolbarLabels) !== false;
    const setBadge = (id, text) => {
      const node = byId(id);
      if (node) node.textContent = text;
    };
    setBadge('display-theme-badge', DISPLAY_THEME_LABELS[theme] || theme);
    setBadge('display-motion-badge', tr('settings.dynamic.toolbarLabels', '{motion} · 顶栏小字{detail}', { motion: motion, detail: labels ? tr('settings.dynamic.on', '开') : tr('settings.dynamic.off', '关') }));
    setBadge('display-badge', `${DISPLAY_THEME_LABELS[theme] || theme}`);
  }

  /**
   * 动效档位（清单 B2）：设置页自己也吃这一套，否则"改了没反应"。
   * 时长/缓动的唯一来源仍是 src/core/motion.js，这里只把结果写成 CSS 变量。
   */
  function applySettingsMotion(ui) {
    const root = document.documentElement;
    if (!root) return;
    let reduced = false;
    try {
      reduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      reduced = false;
    }
    const level = (ui && ui.motionLevel) === 'lively' ? 'lively' : 'calm';
    const motion = (window.nyx && window.nyx.motionResolve)
      ? window.nyx.motionResolve({ level, reducedMotion: reduced })
      : { durationMs: 150, easing: 'ease', press: 'none', level, reduced };
    root.style.setProperty('--motion-ms', `${motion.durationMs}ms`);
    root.style.setProperty('--motion-ease', motion.easing);
    root.style.setProperty('--motion-press', motion.press || 'none');
    root.dataset.motion = motion.level;
    root.classList.toggle('motion-reduced', Boolean(motion.reduced));
  }

  /**
   * 界面字号档位（清单 D3 遗留项）：设置页自己也吃这一套。
   * 倍率唯一来源是 src/core/font-scale.js（经 preload 同步取），这里只写 CSS 变量。
   */
  function fontScaleLabel(key) {
    if (window.nyx && window.nyx.fontScaleLabel) return window.nyx.fontScaleLabel(key);
    return key === 'small' ? tr('settings.dynamic.small', '小') : key === 'large' ? tr('settings.dynamic.large', '大') : key === 'huge' ? tr('settings.dynamic.extraLarge', '特大') : tr('settings.dynamic.standard', '标准');
  }

  function applyFontScale(ui) {
    const root = document.documentElement;
    if (!root) return;
    const key = (ui && ui.fontScale) || 'normal';
    const factor = (window.nyx && window.nyx.fontScaleFactor) ? window.nyx.fontScaleFactor(key) : 1;
    root.style.setProperty('--font-scale', String(factor));
    root.dataset.fontScale = key;
  }

  async function saveUiPref(key, value) {
    const res = await window.nyx.setUiPref(key, value);
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.saveFailedReason', '保存失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      await loadUiPrefs();
      return;
    }
    uiPrefs = res.ui;
    if (key === 'closeToTray') {
      applyTrayState(res.ui);
      setStatus(
        res.ui && res.ui.closeToTray !== false
          ? tr('settings.dynamic.closeToTrayOn', '已改回「关闭窗口后留在托盘」：关窗口只是收起来，双击托盘图标回来。')
          : tr('settings.dynamic.closeToTrayOff', '已改成「关闭即退出」：下次关窗口会真正退出，并照常清理隐私分区。'),
      );
      return;
    }
    if (key === 'motionLevel') {
      applySettingsMotion(res.ui);
      const motionLabel = res.ui && res.ui.motionLevel === 'lively' ? tr('settings.dynamic.lively', '活泼') : tr('settings.dynamic.restrained', '克制');
      byId('appearance-hint').textContent = tr('settings.dynamic.motionSwitched', '动效已切到「{label}」，主窗口与设置页都已生效。', { label: motionLabel });
      setStatus(tr('settings.dynamic.appearanceSettingsUpdated', '外观设置已更新'));
      return;
    }
    const label =
      key === 'showLinkBadge'
        ? tr('settings.dynamic.egressLinkBadge', '出站链路徽标')
        : key === 'toolbarLabels'
          ? tr('settings.dynamic.toolbarButtonLabels', '顶栏按钮文字')
          : tr('settings.dynamic.privateModeSwitch', '隐私模式开关');
    byId('appearance-hint').textContent = tr('settings.dynamic.labelShownHidden', '{label}已{state}，主窗口顶栏已同步。', { label, state: value ? tr('settings.dynamic.shownWord', '显示') : tr('settings.dynamic.hiddenWord', '隐藏') });
    setStatus(tr('settings.dynamic.appearanceSettingsUpdated', '外观设置已更新'));
  }

  byId('pref-show-link-badge').addEventListener('change', (event) => {
    saveUiPref('showLinkBadge', event.target.checked);
  });

  byId('pref-show-mode-switch').addEventListener('change', (event) => {
    saveUiPref('showModeSwitch', event.target.checked);
  });

  if (byId('pref-close-to-tray')) {
    byId('pref-close-to-tray').addEventListener('change', (event) => {
      saveUiPref('closeToTray', event.target.checked);
    });
  }

  // 快捷键（1.22 M3）：保存 = 提交"想要的组合"，主进程校验+注册后把"实际生效的"回给我们
  if (byId('btn-shortcuts-save')) {
    byId('btn-shortcuts-save').addEventListener('click', () => {
      void saveShortcuts({
        panic: (byId('pref-panic-shortcut') || {}).value || '',
        agentStop: (byId('pref-agent-stop-shortcut') || {}).value || '',
      });
    });
  }

  if (byId('btn-shortcuts-reset')) {
    byId('btn-shortcuts-reset').addEventListener('click', async () => {
      const ok = await saveShortcuts({ panic: '', agentStop: '' });
      if (ok) {
        setStatus(tr('settings.dynamic.shortcutsRestored', '已恢复默认快捷键。'));
      }
    });
  }

  if (byId('pref-toolbar-labels')) {
    byId('pref-toolbar-labels').addEventListener('change', (event) => {
      saveUiPref('toolbarLabels', event.target.checked);
    });
  }

  if (byId('pref-motion-level')) {
    byId('pref-motion-level').addEventListener('change', (event) => {
      saveUiPref('motionLevel', event.target.value === 'lively' ? 'lively' : 'calm');
    });
  }

  // 界面字号档位：只缩放文字（倍率来自 src/core/font-scale.js），本页立即生效
  if (byId('pref-font-scale')) {
    byId('pref-font-scale').addEventListener('change', async (event) => {
      const key = event.target.value;
      const res = await window.nyx.setUiPref('fontScale', key);
      if (!res || !res.ok) {
        setStatus(tr('settings.dynamic.couldChangeFontSize', '字号没改成：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
        await loadUiPrefs();
        return;
      }
      uiPrefs = res.ui;
      applyFontScale(uiPrefs);
      setStatus(tr('settings.dynamic.fontSizeChanged', '界面字号已改为{detail}', { detail: fontScaleLabel(key) }));
    });
  }

  // 界面语言（i18n-2）：选项由主进程给（备选列表唯一来源是 src/core/i18n.js），
  // 这里只管画下拉、写偏好、把结果如实说出来。
  if (byId('pref-language')) {
    const select = byId('pref-language');
    let languageState = null;

    // 设置页骨架换词（i18n-3）：带 data-i18n 的元素按语言包贴字。
    // 缺键一律保留页面上写的中文原文——不写空串，也不把键名漏到界面。
    // 换词层（net-terms）自己的豁免子树不碰，否则「订阅地址」这类会被翻掉。
    /**
   * 富文本段落的白名单清洗。
   *
   * 卡片正文里有的段落带 `<strong>`（强调）或 `<code>`（命令），整段用 textContent 替换
   * 会把子元素吃掉、样式全丢，所以这类段落走 `data-i18n-html`：语言包里直接存带标签的
   * 句子。语言包是本仓库的静态文件，但**仍然按白名单来**——只放行 strong / code / br，
   * 其余尖括号先转义再回填，免得哪天真有一句带 `<img onerror=…>` 混进语言包。
   */
  const RICH_TAGS = new Set(['strong', 'code', 'br']);
  const escapeHtml = (text) => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const sanitizeRich = (html) => {
    const source = String(html || '');
    let out = '';
    let index = 0;
    const tagRe = /<\/?([a-zA-Z][\w-]*)\s*\/?>/g;
    let match = tagRe.exec(source);
    while (match) {
      out += escapeHtml(source.slice(index, match.index));
      const name = match[1].toLowerCase();
      if (RICH_TAGS.has(name)) {
        const selfClosing = name === 'br';
        out += selfClosing ? '<br>' : (match[0].startsWith('</') ? `</${name}>` : `<${name}>`);
      } else {
        out += escapeHtml(match[0]);
      }
      index = tagRe.lastIndex;
      match = tagRe.exec(source);
    }
    out += escapeHtml(source.slice(index));
    return out;
  };

  const applySettingsLanguage = (dict) => {
      if (!dict) return 0;
      settingsDict = dict;
      let changed = 0;
      for (const node of document.querySelectorAll('[data-i18n]')) {
        if (node.closest('[data-net-keep]')) continue;
        const key = node.getAttribute('data-i18n');
        const value = key ? dict[key] : '';
        if (typeof value === 'string' && value && node.textContent !== value) {
          node.textContent = value;
          changed += 1;
        }
      }
      // 属性型文案（卡片头的 title、输入框的 placeholder、单选组的 aria-label）：
      // 中文原文留在 HTML 里当兜底，缺键时保持原样。
      for (const [attr, selector] of [['title', '[data-i18n-title]'], ['placeholder', '[data-i18n-placeholder]'], ['aria-label', '[data-i18n-aria-label]']]) {
        for (const node of document.querySelectorAll(selector)) {
          if (node.closest('[data-net-keep]')) continue;
          const key = node.getAttribute(`data-i18n-${attr}`);
          const value = key ? dict[key] : '';
          if (typeof value === 'string' && value && node.getAttribute(attr) !== value) {
            node.setAttribute(attr, value);
            changed += 1;
          }
        }
      }
      // 富文本段落（带 <strong>/<code> 的句子）：语言包存带标签的整句，
      // 按白名单清洗后再贴，免得子元素被 textContent 吃掉、也免得标签乱跑。
      for (const node of document.querySelectorAll('[data-i18n-html]')) {
        if (node.closest('[data-net-keep]')) continue;
        const key = node.getAttribute('data-i18n-html');
        const value = key ? dict[key] : '';
        if (typeof value === 'string' && value) {
          const safe = sanitizeRich(value);
          if (node.innerHTML !== safe) {
            node.innerHTML = safe;
            changed += 1;
          }
        }
      }
      return changed;
    };
    window.nyxApplySettingsLanguage = applySettingsLanguage;

    /**
     * 代理中心的中英文对照表：语言一变就把 locale 交给它，并让它整块重铺。
     * 只看 window.PC 在不在——proxy-l10n.js 没加载时静默跳过（界面仍是中文，不影响功能）。
     */
    const syncProxyLanguage = (locale) => {
      if (typeof window.PC === 'undefined' || typeof window.PC.setLocale !== 'function') return;
      window.PC.setLocale(locale);
      document.dispatchEvent(new CustomEvent('nyx:language-change', { detail: locale }));
    };

    /**
     * 空状态文案跟着语言走，但**跑完的结果不许被覆盖**：
     * 用户跑完自检/读过基准之后再切语言，那一行必须还是结果，不能被打回「还没跑过」。
     * 所以这里只在「确实还没跑」时改写；有结果时由 renderPrivacyCheck / loadPrivacyBaseline 负责。
     */
    const localizePrivacyIdle = () => {
      const dict = settingsDict || {};
      if (!privacyCheckReport) {
        const summaryEl = byId('privacy-check-summary');
        // dataset.state 是「这一行现在装的是什么」的唯一凭据：只有没跑过（idle）才允许被语言切换改写。
        if (summaryEl && summaryEl.dataset.state !== 'done' && dict['settings.body.checkIdle']) {
          summaryEl.textContent = dict['settings.body.checkIdle'];
          summaryEl.className = 'hint';
          summaryEl.dataset.state = 'idle';
        }
        const badge = byId('privacy-check-badge');
        if (badge && dict['settings.body.badgeIdle']) badge.textContent = dict['settings.body.badgeIdle'];
      }
      if (privacyBaselineState === 'idle') {
        const headEl = byId('privacy-baseline-head');
        if (headEl && headEl.dataset.state !== 'done' && dict['settings.body.baselineIdle']) {
          headEl.textContent = dict['settings.body.baselineIdle'];
          headEl.className = 'hint';
          headEl.dataset.state = 'idle';
        }
      }
    };

    const renderLanguage = () => {
      if (!languageState) return;
      select.textContent = '';
      for (const choice of languageState.choices || []) {
        const option = document.createElement('option');
        option.value = choice.value;
        option.textContent = choice.label;
        select.appendChild(option);
      }
      select.value = languageState.resolved.locale;
      if (byId('lang-state')) byId('lang-state').textContent = languageState.describe || '';
      applySettingsLanguage(languageState.dict);
      localizePrivacyIdle();
      syncProxyLanguage(languageState.resolved.locale);
    };

    const loadLanguage = async () => {
      if (!window.nyx || typeof window.nyx.languageState !== 'function') {
        if (byId('lang-hint')) byId('lang-hint').textContent = tr('settings.dynamic.noLangApi', '这个版本没有语言接口，界面固定简体中文。');
        return;
      }
      const res = await window.nyx.languageState();
      if (!res || !res.ok) {
        if (byId('lang-hint')) {
          byId('lang-hint').textContent = tr('settings.dynamic.langReadFailedFallback', '语言读不出来：{reason}。界面暂时按中文显示。', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
        }
        return;
      }
      languageState = res;
      renderLanguage();
      if (byId('lang-hint')) {
        byId('lang-hint').textContent =
          res.resolved.source === 'preference'
            ? tr('settings.dynamic.langChosenHint', '当前用的是你选的语言。语言偏好只存本机，重启后保持。')
            : res.resolved.source === 'system'
              ? tr('settings.dynamic.langNotChosen', '你还没选过，现在跟随系统语言；选一次之后就按你的选择来。')
              : tr('settings.dynamic.noLangFallback', '系统和偏好里都没有支持的语言，先用简体中文。');
      }
    };

    select.addEventListener('change', async (event) => {
      const value = event.target.value;
      const previous = languageState && languageState.resolved ? languageState.resolved.locale : '';
      const res = await window.nyx.setLanguage(value);
      if (!res || !res.ok) {
        setStatus(tr('settings.dynamic.couldChangeLanguage', '语言没改成：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
        if (previous) select.value = previous;
        return;
      }
      languageState = res;
      renderLanguage();
      setStatus(tr('settings.dynamic.interfaceLanguageChanged', '界面语言已改为{describe}（外壳立即生效）', { describe: res.describe || value }));
      if (byId('lang-hint')) {
        byId('lang-hint').textContent = tr('settings.dynamic.langSavedHint', '已按你的选择保存。英文界面正在逐批覆盖，设置页其余分区与主进程提示暂时仍是中文。');
      }
    });

    loadLanguage().catch(() => {});
    if (typeof window.nyx.onLanguageChanged === 'function') {
      window.nyx.onLanguageChanged((payload) => {
        languageState = payload;
        renderLanguage();
        // 语言是外层、身份是里层：切了语言必须把网络分区那一层按新语言重铺一遍，
        // 否则会出现「英文标题 + 中文接入词」的半新半旧界面。
        loadNetIdentity().catch(() => {});
      });
    }
  }

  // 模式切换动画开关：关掉就是"瞬时切换"，切换逻辑本身完全不变
  if (byId('pref-mode-transition')) {
    byId('pref-mode-transition').addEventListener('change', (event) => {
      saveUiPref('modeTransition', event.target.checked);
    });
  }

  // 主题切换：只写偏好，主窗口由主进程 pushState 同步；设置窗口自己立即换肤
  byId('pref-theme').addEventListener('change', async (event) => {
    const theme = event.target.value;
    const res = await window.nyx.setUiPref('theme', theme);
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldSwitchTheme', '主题切换失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      await loadUiPrefs();
      return;
    }
    uiPrefs = res.ui;
    document.documentElement.dataset.theme = theme;
    renderDisplayBadges(res.ui);
    byId('appearance-hint').textContent = tr('settings.dynamic.themeSwitched', '主题已切换为{name}，主窗口已同步。', { name: `${
      event.target.selectedOptions[0].textContent
    }` });
    setStatus(tr('settings.dynamic.themeSwitched2', '主题已切换'));
  });

  byId('btn-appearance-reset').addEventListener('click', async () => {
    await saveUiPref('showLinkBadge', true);
    await saveUiPref('showModeSwitch', true);
    await saveUiPref('theme', 'ink');
    // 「回复默认外观」现在也管这一页的三项：动效回克制、顶栏小字回开
    await saveUiPref('motionLevel', 'calm');
    await saveUiPref('toolbarLabels', true);
    await loadUiPrefs();
    byId('appearance-hint').textContent =
      tr('settings.dynamic.appearanceDefaultsRestored', '已恢复默认外观：墨夜主题、克制动效、顶栏显示小字与链路徽标、模式开关。');
    setStatus(tr('settings.dynamic.appearanceRestoredDefaults', '外观已恢复默认'));
  });

  /* ------------------------------------------------------------------ */
  /* 隐私与安全                                                          */
  /* ------------------------------------------------------------------ */

  function renderPrivacy(status) {
    const badge = byId('privacy-badge');
    const grid = byId('privacy-grid');

    if (!status || status.ok === false) {
      badge.textContent = tr('settings.dynamic.unavailable', '不可用');
      badge.classList.remove('bad');
      renderKvGrid(grid, [[tr('settings.dynamic.status', '状态'), (status && status.error) || tr('settings.dynamic.privacyModuleReady', '隐私模块未就绪')]]);
      return;
    }

    const hardening = status.hardening || {};
    const network = status.network || {};
    const vault = status.vault || {};
    const permissions = status.permissions || {};

    const hardened = hardening.hardened === true || status.mode === 'private';
    badge.textContent = hardened ? tr('settings.dynamic.hardenedInstalled', '隐私加固已装配') : tr('settings.dynamic.normalModeNow', '当前为普通模式');

    const linkText = network.link === 'proxy' ? tr('settings.dynamic.proxy', '代理') : network.link === 'direct' ? tr('settings.dynamic.direct', '直连') : tr('settings.dynamic.unknownWord', '未知');

    renderKvGrid(grid, [
      [tr('settings.dynamic.currentMode', '当前模式'), status.mode === 'private' ? tr('settings.dynamic.fullPrivateMode', '全隐私模式') : tr('settings.dynamic.normalMode', '普通模式')],
      [tr('settings.dynamic.egressLink', '出站链路'), linkText],
      [tr('settings.dynamic.proxyPort', '代理端口'), status.proxyPort || '—'],
      [tr('settings.dynamic.webRTCPolicy', 'WebRTC 策略'), status.webrtcPolicy || '—'],
      [tr('settings.dynamic.hardeningAssembly', '加固装配'), hardening.hardened === true ? tr('settings.dynamic.assembled', '已装配') : hardened ? tr('settings.dynamic.appliedMode', '随模式生效') : tr('settings.dynamic.notAssembled', '未装配')],
      [tr('settings.dynamic.rememberedAuthorizations', '记住的授权'), tr('settings.dynamic.allowedDenied', '{rememberedAllow} 允许 / {rememberedDeny} 拒绝', { rememberedAllow: permissions.rememberedAllow || 0, rememberedDeny: permissions.rememberedDeny || 0 })],
      [tr('settings.dynamic.passwordEntries', '密码条目'), vault.credentialCount ?? vault.credentials ?? 0],
      [tr('settings.dynamic.formMemory', '表单记忆'), vault.formCount ?? vault.forms ?? 0],
      [tr('settings.dynamic.encryptionBackend', '加密后端'), vault.backend || '—'],
      [tr('settings.dynamic.encryptionAvailable', '加密可用'), vault.available ? tr('settings.dynamic.yes', '是') : tr('settings.dynamic.no', '否')],
    ]);

    // 用 toggle 而非 add：模式切回普通后红标必须跟着消失
    badge.classList.toggle('bad', vault.hardened === false && status.mode === 'private');
  }

  function renderPermissionDecisions(view) {
    const badge = byId('perm-badge');
    const wrap = byId('perm-table-wrap');
    wrap.textContent = '';

    const summary = (view && view.summary) || {};
    const decisions = (view && view.decisions) || [];
    badge.textContent = tr('settings.dynamic.decisionsCount', '本会话决策 {count} 条', { count: summary.decisions ?? decisions.length });

    if (!decisions.length) {
      const note = document.createElement('p');
      note.className = 'empty-note';
      note.textContent = tr('settings.dynamic.permissionDecisionsEmpty', '本会话尚未发生权限请求。站点申请摄像头、定位、通知等权限时，决策会记录在这里。');
      wrap.appendChild(note);
      return;
    }

    const table = document.createElement('table');
    table.className = 'mini-table';

    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const title of [tr('settings.dynamic.time', '时间'), tr('settings.dynamic.partition', '分区'), tr('settings.dynamic.source', '来源'), tr('settings.dynamic.permission', '权限'), tr('settings.dynamic.result', '结果'), tr('settings.dynamic.basis', '依据')]) {
      const th = document.createElement('th');
      th.textContent = title;
      headRow.appendChild(th);
    }
    head.appendChild(headRow);
    table.appendChild(head);

    const body = document.createElement('tbody');
    for (const item of decisions) {
      const row = document.createElement('tr');

      const cells = [
        { text: formatTime(item.at), className: 'mono' },
        { text: item.mode === 'private' ? tr('settings.dynamic.private', '隐私') : tr('settings.dynamic.normal', '普通') },
        { text: item.origin || '—' },
        { text: permissionText(item.permission) },
        { text: item.granted ? tr('settings.dynamic.allow', '允许') : tr('settings.dynamic.deny', '拒绝'), pill: item.granted ? 'ok' : 'bad' },
        { text: item.via || '—', className: 'mono' },
      ];

      for (const cell of cells) {
        const td = document.createElement('td');
        if (cell.pill) {
          const span = document.createElement('span');
          span.className = `pill ${cell.pill}`;
          span.textContent = cell.text;
          td.appendChild(span);
        } else {
          td.textContent = cell.text;
        }
        if (cell.className) td.classList.add(cell.className);
        row.appendChild(td);
      }

      body.appendChild(row);
    }
    table.appendChild(body);
    wrap.appendChild(table);
  }

  /**
   * 站点设备白名单：只读列表 + 逐站点撤销。
   * 数据来自 nyx:permissions:list 的 whitelist 字段；隐私模式不使用这份名单。
   */
  function renderPermissionWhitelist(view) {
    const badge = byId('perm-whitelist-badge');
    const hint = byId('perm-whitelist-hint');
    const wrap = byId('perm-whitelist-wrap');
    if (!badge || !wrap) return;
    wrap.textContent = '';

    const entries = (view && Array.isArray(view.whitelist)) ? view.whitelist : [];
    const error = (view && view.whitelistError) || '';
    badge.textContent = tr('settings.dynamic.whitelistCount', '白名单 {count} 个站点', { count: entries.length });
    badge.classList.toggle('bad', Boolean(error));

    if (hint) {
      hint.textContent = error
        ? tr('settings.dynamic.whitelistIoProblem', '白名单读写有问题：{reason}', { reason: error })
        : entries.length
          ? tr('settings.dynamic.siteRulesPermExplain', '这些站点在正常模式下不再询问对应设备；撤销后下次访问会重新询问。')
          : tr('settings.dynamic.whitelistEmpty', '还没有站点进入白名单。站点选择「始终允许」后会出现在这里。');
      hint.classList.toggle('warn-text', Boolean(error));
    }

    if (!entries.length) {
      const note = document.createElement('p');
      note.className = 'empty-note';
      note.textContent = tr('settings.dynamic.whitelistExplain', '摄像头、麦克风、屏幕共享等设备的「始终允许」会记录在这份名单里；隐私模式一律拒绝，不读这份名单。');
      wrap.appendChild(note);
      return;
    }

    const table = document.createElement('table');
    table.className = 'mini-table';

    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const title of [tr('settings.dynamic.source', '来源'), tr('settings.dynamic.allowedDevices', '允许的设备'), tr('settings.dynamic.recorded', '记录时间'), tr('settings.dynamic.actions', '操作')]) {
      const th = document.createElement('th');
      th.textContent = title;
      headRow.appendChild(th);
    }
    head.appendChild(headRow);
    table.appendChild(head);

    const body = document.createElement('tbody');
    for (const item of entries) {
      const row = document.createElement('tr');
      const labels = (item.labels && item.labels.length ? item.labels : item.keys || []).join('、');

      const originCell = document.createElement('td');
      originCell.textContent = item.origin || '—';
      originCell.className = 'mono';
      row.appendChild(originCell);

      const labelCell = document.createElement('td');
      labelCell.textContent = labels || '—';
      row.appendChild(labelCell);

      const timeCell = document.createElement('td');
      timeCell.textContent = formatTime(item.at);
      timeCell.className = 'mono';
      row.appendChild(timeCell);

      const actionCell = document.createElement('td');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-mini';
      button.textContent = tr('settings.dynamic.undo', '撤销');
      button.addEventListener('click', async () => {
        if (!window.confirm(tr('settings.dynamic.revokeDeviceAuthorization', '撤销该站点的设备授权？\n\n{origin}\n{labels}\n\n下次访问会重新询问。', { origin: item.origin, labels: labels }))) return;
        const res = await window.nyx.revokePermission(item.origin);
        if (!res || !res.ok) {
          setStatus(tr('settings.dynamic.couldRevoke', '撤销失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        setStatus(tr('settings.dynamic.revokedDeviceAuthorization', '已撤销 {origin} 的设备授权', { origin: item.origin }));
        await loadPrivacy();
      });
      actionCell.appendChild(button);
      row.appendChild(actionCell);

      body.appendChild(row);
    }
    table.appendChild(body);
    wrap.appendChild(table);
  }

  function renderVault(entries) {
    const badge = byId('vault-badge');
    const wrap = byId('vault-table-wrap');
    wrap.textContent = '';

    const credentials = (entries && entries.credentials) || [];
    const forms = (entries && entries.forms) || [];
    badge.textContent = tr('settings.dynamic.credAndFormsCount', '{passwords} 个站点密码 / {forms} 份表单记忆', { passwords: credentials.length, forms: forms.length });

    if (!credentials.length && !forms.length) {
      const note = document.createElement('p');
      note.className = 'empty-note';
      note.textContent = tr('settings.dynamic.passwordStoreEmpty', '密码库为空。页面提交登录表单并选择记住后，条目会出现在这里。');
      wrap.appendChild(note);
      return;
    }

    const table = document.createElement('table');
    table.className = 'mini-table';

    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const title of [tr('settings.dynamic.type', '类型'), tr('settings.dynamic.source', '来源'), tr('settings.dynamic.content', '内容'), tr('settings.dynamic.updated', '更新时间'), tr('settings.dynamic.actions', '操作')]) {
      const th = document.createElement('th');
      th.textContent = title;
      headRow.appendChild(th);
    }
    head.appendChild(headRow);
    table.appendChild(head);

    const body = document.createElement('tbody');

    for (const entry of credentials) {
      const row = document.createElement('tr');

      const typeCell = document.createElement('td');
      typeCell.textContent = tr('settings.dynamic.sitePasswords', '站点密码');
      row.appendChild(typeCell);

      const originCell = document.createElement('td');
      originCell.textContent = entry.origin || '—';
      row.appendChild(originCell);

      const contentCell = document.createElement('td');
      contentCell.textContent = entry.usernameHint ? tr('settings.dynamic.usernameLine', '用户名 {hint}', { hint: entry.usernameHint }) : tr('settings.dynamic.credNoUsername', '（无用户名）');
      row.appendChild(contentCell);

      const timeCell = document.createElement('td');
      timeCell.className = 'mono';
      timeCell.textContent = formatTime(entry.updatedAt || entry.at);
      row.appendChild(timeCell);

      const actionCell = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-mini btn-danger';
      btn.textContent = tr('settings.dynamic.delete', '删除');
      btn.addEventListener('click', () => removeCredential(entry.origin));
      actionCell.appendChild(btn);
      row.appendChild(actionCell);

      body.appendChild(row);
    }

    for (const entry of forms) {
      const row = document.createElement('tr');

      const typeCell = document.createElement('td');
      typeCell.textContent = tr('settings.dynamic.formMemory', '表单记忆');
      row.appendChild(typeCell);

      const originCell = document.createElement('td');
      originCell.textContent = entry.origin || '—';
      row.appendChild(originCell);

      const contentCell = document.createElement('td');
      contentCell.textContent = tr('settings.dynamic.fieldsCount', '{count} 个字段', { count: entry.fields || 0 });
      row.appendChild(contentCell);

      const timeCell = document.createElement('td');
      timeCell.className = 'mono';
      timeCell.textContent = formatTime(entry.updatedAt);
      row.appendChild(timeCell);

      const actionCell = document.createElement('td');
      actionCell.textContent = '—';
      row.appendChild(actionCell);

      body.appendChild(row);
    }

    table.appendChild(body);
    wrap.appendChild(table);
  }

  /* ------------------------------------------------------------------ */
  /* 隐私模式的出站方式（B3）                                             */
  /* ------------------------------------------------------------------ */

  /** 出站方式卡片是否已绑过事件（只绑一次，避免重复进入分区叠加监听） */
  let privacyLinkWired = false;

  /** 把主进程返回的取值与文案渲染到卡片上 */
  function renderPrivacyLink(payload) {
    const data = payload && payload.ok !== false ? payload : { link: 'proxy', options: [] };
    const link = data.link === 'direct' ? 'direct' : 'proxy';
    const options = Array.isArray(data.options) ? data.options : [];
    const direct = options.find((item) => item && item.value === 'direct');
    const lost = (direct && Array.isArray(direct.lost) && direct.lost) || [];

    const proxyRadio = byId('privacy-link-proxy');
    const directRadio = byId('privacy-link-direct');
    if (proxyRadio) proxyRadio.checked = link === 'proxy';
    if (directRadio) directRadio.checked = link === 'direct';

    const badge = byId('privacy-link-badge');
    if (badge) {
      badge.textContent = link === 'proxy' ? tr('settings.dynamic.linkProxy', '经代理') : tr('settings.dynamic.linkDirect', '真实 IP');
      badge.classList.toggle('warn', link === 'proxy');
      badge.classList.toggle('bad', link === 'direct');
    }

    const lostBox = byId('privacy-link-lost');
    if (lostBox) {
      lostBox.textContent = '';
      for (const line of lost) {
        const li = document.createElement('li');
        li.textContent = String(line);
        lostBox.appendChild(li);
      }
      lostBox.hidden = link !== 'direct' && lost.length === 0;
    }

    // 风险确认只在「已选真实 IP」时才需要保留勾选状态展示；改回代理就收起并清空，
    // 免得下次再选直连时拿旧的勾选当作"用户看过了"
    const ackRow = byId('privacy-link-ack-row');
    const ack = byId('privacy-link-ack');
    if (ackRow) ackRow.hidden = link !== 'direct';
    if (ack && link !== 'direct') ack.checked = false;

    const status = byId('privacy-link-status');
    if (status) {
      const isPrivate = data.mode === 'private';
      if (link === 'proxy') {
        status.textContent = isPrivate
          ? tr('settings.dynamic.linkStatusProxyPrivate', '当前：经代理（隐私模式生效中）')
          : tr('settings.dynamic.linkStatusProxy', '当前：经代理');
      } else {
        status.textContent = isPrivate
          ? tr('settings.dynamic.linkStatusDirectPrivate', '当前：真实 IP 直连（隐私模式正在直连，站点能看到你的真实 IP）')
          : tr('settings.dynamic.linkStatusDirect', '当前：真实 IP 直连');
      }
      status.classList.toggle('is-warn', link === 'direct');
    }
  }

  /** 读取并渲染出站方式；失败也要说清原因，不能静默停在「—」 */
  async function loadPrivacyLink() {
    if (!window.nyx.privacyLink) return;

    try {
      renderPrivacyLink(await window.nyx.privacyLink());
    } catch (err) {
      const status = byId('privacy-link-status');
      if (status) status.textContent = tr('settings.dynamic.readProxyModeFailed', '读取出站方式失败：{reason}', { reason: err.message });
    }

    if (!privacyLinkWired) wirePrivacyLink();
  }

  function wirePrivacyLink() {
    const proxyRadio = byId('privacy-link-proxy');
    const directRadio = byId('privacy-link-direct');
    const ack = byId('privacy-link-ack');
    const status = byId('privacy-link-status');
    if (!proxyRadio || !directRadio || !ack) return;

    privacyLinkWired = true;

    // 勾选框只影响"能不能提交"，不自己改链路
    ack.addEventListener('change', () => {
      if (status) {
        status.textContent = ack.checked
          ? tr('settings.dynamic.riskCheckedOn', '已勾选风险确认，选择「真实 IP」后立即生效')
          : tr('settings.dynamic.uncheckNoDirectIp', '取消勾选后无法选择「真实 IP」');
        status.classList.toggle('is-warn', ack.checked);
      }
      if (!ack.checked && directRadio.checked) {
        directRadio.checked = false;
        proxyRadio.checked = true;
      }
    });

    const apply = async (link) => {
      if (link === 'direct' && !ack.checked) {
        // 没勾确认就不发请求：直接把选择回退，并说清为什么
        directRadio.checked = false;
        proxyRadio.checked = true;
        if (status) {
          status.textContent = tr('settings.dynamic.confirmRiskFirst', '要把隐私模式改成直连，请先勾选「我已了解上述风险」。');
          status.classList.add('is-warn');
        }
        return;
      }

      if (status) {
        status.textContent = link === 'direct' ? tr('settings.dynamic.switchingToDirect', '正在改为真实 IP…') : tr('settings.dynamic.revertingToProxy', '正在改回经代理…');
        status.classList.remove('is-warn');
      }

      let res = null;
      try {
        res = await window.nyx.privacyLinkSet({ link, ack: link === 'direct' });
      } catch (err) {
        res = { ok: false, error: err.message };
      }

      if (!res || res.ok === false) {
        if (status) {
          status.textContent = tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          status.classList.add('is-warn');
        }
        await loadPrivacyLink();
        return;
      }

      setStatus(link === 'direct' ? tr('settings.dynamic.privateModeEgressSwitched', '隐私模式出站已改为真实 IP') : tr('settings.dynamic.privateModeEgressSwitched2', '隐私模式出站已改回经代理'));
      await loadPrivacyLink();
    };

    proxyRadio.addEventListener('change', () => {
      if (proxyRadio.checked) apply('proxy');
    });
    directRadio.addEventListener('change', () => {
      if (directRadio.checked) apply('direct');
    });
  }

  /* ---------------- 录屏 / 被远控检测（清单 C4） ---------------- */

  let screenWatchWired = false;

  /** 把检测结果渲染到卡片：徽标、结论、命中的程序清单、需要确认时的勾选框 */
  function renderScreenWatch(payload) {
    const badge = byId('screen-watch-badge');
    const status = byId('screen-watch-status');
    const hitsEl = byId('screen-watch-hits');
    const note = byId('screen-watch-note');
    const ackRow = byId('screen-watch-ack-row');
    const data = payload && typeof payload === 'object' ? payload : {};

    if (!badge || !status) return;

    const level = data.level === 'risk' || data.level === 'unknown' ? data.level : 'none';
    badge.textContent = level === 'risk' ? tr('settings.dynamic.atRisk', '有风险') : level === 'unknown' ? tr('settings.dynamic.cannotConfirm', '无法确认') : tr('settings.dynamic.notFound', '未发现');
    badge.className = `badge ${level === 'none' ? 'ok' : level === 'risk' ? 'bad' : 'warn'}`;

    status.textContent = data.title ? `${data.title}。${data.summary || ''}` : tr('settings.dynamic.noScanYet', '还没有检测结果');
    status.className = `hint ${level === 'none' ? 'is-ok' : 'is-warn'}`;

    if (hitsEl) {
      hitsEl.textContent = '';
      const hits = Array.isArray(data.hits) ? data.hits : [];
      hitsEl.hidden = hits.length === 0;
      for (const hit of hits) {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'hit-name';
        name.textContent = hit.label || hit.name;
        const cat = document.createElement('span');
        cat.className = 'hit-cat';
        cat.textContent = hit.categoryLabel || '';
        li.append(name, cat);
        hitsEl.append(li);
      }
    }

    if (note) {
      note.textContent = data.message || '';
      note.className = 'hint';
    }

    if (ackRow) {
      // 只有「无法确认」才需要勾确认：有风险时勾了也不许进（隐私模式不拿"我确认"换安全）
      const needAck = level === 'unknown';
      ackRow.hidden = !needAck;
      const ack = byId('screen-watch-ack');
      if (ack && !needAck) ack.checked = false;
    }
  }

  async function loadScreenWatch() {
    if (!window.nyx || typeof window.nyx.screenWatch !== 'function') {
      const status = byId('screen-watch-status');
      if (status) {
        status.textContent = tr('settings.dynamic.unsupportedScreenWatch', '当前内核不支持录屏检测。');
        status.className = 'hint is-warn';
      }
      return;
    }
    const status = byId('screen-watch-status');
    if (status) {
      status.textContent = tr('settings.dynamic.checkingLocalProcesses', '正在检查本机进程…');
      status.className = 'hint';
    }
    try {
      const res = await window.nyx.screenWatch();
      renderScreenWatch(res);
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.detectionFailedDetail', '检测失败：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') });
        status.className = 'hint is-warn';
      }
    }
    if (!screenWatchWired) wireScreenWatch();
  }

  function wireScreenWatch() {
    screenWatchWired = true;
    const checkBtn = byId('btn-screen-watch-check');
    const ack = byId('screen-watch-ack');

    if (checkBtn) {
      checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        try {
          await loadScreenWatch();
          setStatus(tr('settings.dynamic.localProcessesChecked', '已重新检查本机进程'));
        } finally {
          checkBtn.disabled = false;
        }
      });
    }

    if (ack) {
      ack.addEventListener('change', async () => {
        if (!ack.checked) return;
        try {
          const res = await window.nyx.screenWatchAck();
          if (res && res.ok) {
            setStatus(tr('settings.dynamic.yourConfirmationRecorded', '已记录你的确认：10 分钟内允许进入隐私模式（期间仍会重新检测）'));
          } else {
            setStatus(tr('settings.dynamic.couldRecordConfirmation', '没能记录确认，请重试'), true);
          }
        } catch (err) {
          setStatus(tr('settings.dynamic.couldRecordConfirmation2', '没能记录确认：{message}', { message: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
        }
      });
    }
  }

  /* ---------------- 离线阅读缓存（候选③） ---------------- */

  let offlineCacheWired = false;

  /** 渲染开关、条目数、文件落点；说明里不藏"关掉会清空"这件事 */
  function renderOfflineCache(payload) {
    const data = payload && payload.ok !== false ? payload : { enabled: false, count: 0, limit: 0, file: '' };
    const enabled = data.enabled !== false;
    const count = Number(data.count) || 0;

    const badge = byId('offline-badge');
    if (badge) {
      badge.textContent = enabled
        ? count
          ? tr('settings.dynamic.cachePages', '已保存 {n} 页', { n: count })
          : tr('settings.dynamic.cacheOn', '已开启')
        : tr('settings.dynamic.cacheOff', '已关闭');
      badge.className = `badge ${enabled ? 'ok' : 'warn'}`;
    }

    const box = byId('offline-cache-enabled');
    if (box) box.checked = enabled;

    const facts = byId('offline-facts');
    if (facts) {
      const limit = Number(data.limit) || 0;
      facts.textContent = count
        ? tr('settings.dynamic.snapshotCountLine', '当前保存了 {count} 页正文快照{limit} · 文件：{file}', { count, limit: limit ? tr('settings.dynamic.snapshotLimitSuffix', '（最多 {limit} 页，最旧的会被顶掉）', { limit }) : '', file: data.file || tr('settings.dynamic.unknownWord', '未知') })
        : tr('settings.dynamic.noSnapshotsYet', '还没有保存任何正文快照{limit} · 文件：{file}', { limit: limit ? tr('settings.dynamic.snapshotLimitSaved', '（最多保存 {limit} 页）', { limit }) : '', file: data.file || tr('settings.dynamic.unknownWord', '未知') });
    }

    // 隐私模式那半边（用户第 2 项）：加密是否可用、存了几条、为什么没存，都要说出来
    const privateBox = byId('offline-private-enabled');
    const privateEnabled = data.privateEnabled !== false;
    if (privateBox) {
      privateBox.checked = privateEnabled;
      // 系统密钥不可用时这个开关是摆设，直接禁掉并说明原因，别让人以为开了就有
      const usable = data.privateAvailable !== false;
      privateBox.disabled = !usable;
      privateBox.title = usable ? '' : (data.privateReason || tr('settings.dynamic.keyUnavailable', '系统密钥不可用，隐私模式的快照不会被保存。'));
    }
    const privateFacts = byId('offline-private-facts');
    if (privateFacts) {
      const info = data.private || {};
      const privateCount = Number(info.count) || 0;
      const parts = [];
      if (data.privateAvailable === false) {
        parts.push(data.privateReason || tr('settings.dynamic.keyUnavailable', '系统密钥不可用，隐私模式的快照不会被保存。'));
      } else if (privateEnabled) {
        parts.push(
          privateCount
            ? tr('settings.dynamic.privateModeSavedEncrypted', '隐私模式已加密保存 {privateCount} 条快照（最多 {limit} 条，{ttlHours} 小时后自动作废）', { privateCount: privateCount, limit: Number(info.limit) || 0, ttlHours: Number(info.ttlHours) || 24 })
            : tr('settings.dynamic.privateModeEncryptedSnapshots', '隐私模式还没有加密快照（最多 20 条，24 小时后自动作废）'),
        );
        parts.push(tr('settings.dynamic.stored', '落点：{privateFile}', { privateFile: data.privateFile || tr('settings.dynamic.unknownWord', '未知') }));
        parts.push(tr('settings.dynamic.encryptedWholeOnlyAddress', '整条加密，明面上只有地址哈希与时间；只有这台机器的这个账户能解开'));
      } else {
        parts.push(tr('settings.dynamic.privateModeSavesSnapshots', '隐私模式不保存快照（关掉了这一项）'));
      }
      if (data.privateNotice) parts.push(data.privateNotice);
      privateFacts.textContent = parts.join(' · ');
    }

    // 解不开的加密快照：换系统账户 / 密钥变了就会出现。
    // 必须给出口——只报错不给一键清理，用户最后只能删掉整个文件，连能解的也丢。
    const broken = Number(data.privateBroken) || 0;
    const brokenBox = byId('offline-private-broken');
    const brokenText = byId('offline-private-broken-text');
    if (brokenBox) brokenBox.hidden = broken <= 0;
    if (brokenText) {
      brokenText.textContent = broken
        ? data.privateBrokenNote ||
          tr('settings.dynamic.brokenSnapshots', '有 {count} 条加密快照解不开（多半是换了系统账户或系统密钥变了）。它们显示不出来，也不会自己恢复。', { count: broken })
        : '';
    }
  }

  /**
   * 站点名单渲染。普通模式与隐私模式两份名单字段相同、规则相同，
   * 只有落盘的键名和文案不同，所以共用一个渲染函数、传前缀区分。
   */
  function renderSiteGroup(prefix, data, wording) {
    const mode = byId(`${prefix}-mode`);
    if (mode) mode.value = data.mode === 'allowlist' ? 'allowlist' : 'all';
    const allow = byId(`${prefix}-allow`);
    if (allow && document.activeElement !== allow) allow.value = (data.allow || []).join('\n');
    const block = byId(`${prefix}-block`);
    if (block && document.activeElement !== block) block.value = (data.block || []).join('\n');
    const facts = byId(`${prefix}-facts`);
    if (facts) {
      const allowCount = (data.allow || []).length;
      const blockCount = (data.block || []).length;
      facts.textContent =
        (data.mode === 'allowlist'
          ? tr('settings.dynamic.sitesAllowlistFact', '{wording} {count} 个站点', { wording: wording.only, count: allowCount })
          : tr('settings.dynamic.sitesAllFact', '{wording}（除非在黑名单里）', { wording: wording.all })) +
        (blockCount
          ? tr('settings.dynamic.sitesBlockedFact', ' · {wording} {count} 个站点：{sites}', { wording: wording.never, count: blockCount, sites: (data.block || []).join('、') })
          : '');
    }
  }

  function renderCacheSites(payload) {
    const data = payload && payload.ok !== false ? payload : { mode: 'all', allow: [], block: [] };
    renderSiteGroup('offline-site', data, { only: tr('settings.dynamic.onlySitesList', '只缓存名单里的'), all: tr('settings.dynamic.allSites', '所有站点都缓存'), never: tr('settings.dynamic.never', '永不缓存') });
    const priv = data.private && typeof data.private === 'object' ? data.private : { mode: 'all', allow: [], block: [] };
    renderSiteGroup('offline-private-site', priv, {
      only: tr('settings.dynamic.privateModeOnlySites', '隐私模式只存名单里的'),
      all: tr('settings.dynamic.privateModeAllSites', '隐私模式所有站点都存（加密）'),
      never: tr('settings.dynamic.privateModeNever', '隐私模式永不存'),
    });
  }

  async function saveCacheSites(patch, okText, scope) {
    if (!window.nyx || typeof window.nyx.offlineCacheSitesSet !== 'function') {
      setOfflineStatus(tr('settings.dynamic.thisBuildCannotChange', '当前内核不支持修改站点名单。'), true);
      return;
    }
    try {
      const body = Object.assign({}, patch);
      if (scope === 'private') body.scope = 'private';
      const res = await window.nyx.offlineCacheSitesSet(body);
      if (!res || res.ok === false) {
        setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
        renderCacheSites(res);
        return;
      }
      renderCacheSites(res);
      setOfflineStatus(okText || tr('settings.dynamic.savedFull', '已保存。'), false);
    } catch (err) {
      setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
    }
  }

  async function loadCacheSites() {
    if (!window.nyx || typeof window.nyx.offlineCacheSites !== 'function') return;
    try {
      renderCacheSites(await window.nyx.offlineCacheSites());
    } catch (err) {
      setOfflineStatus(tr('settings.dynamic.couldReadSiteList', '读取站点名单失败：{message}', { message: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
    }
  }

  /**
   * 「只存这些」模板：每个模板一行，站点逐项列出来（不折叠成"等 N 个"），
   * 点「并进名单」才写盘，写之前不碰任何已有内容。
   */
  async function loadPrivateTemplates() {
    const list = byId('offline-private-template-list');
    if (!list) return;
    wireTemplateSave();
    wireTemplateIo();
    if (!window.nyx || typeof window.nyx.offlineCachePrivateTemplates !== 'function') {
      list.textContent = tr('settings.dynamic.unsupportedApplyTemplate', '当前内核不支持套模板。');
      return;
    }
    let res = null;
    try {
      res = await window.nyx.offlineCachePrivateTemplates();
    } catch (err) {
      list.textContent = tr('settings.dynamic.readTemplatesFailed', '读取模板失败：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }
    const templates = (res && Array.isArray(res.templates) && res.templates) || [];
    // 名单生效与否先说清楚：快照关着、或这台机器加密不可用时，名单改了也不会有任何效果
    const effective = res && res.effective ? res.effective : null;
    const statusLine = byId('offline-private-template-status');
    const showEffective = (force) => {
      if (!statusLine) return;
      if (effective && effective.active === false && (force || !statusLine.textContent)) {
        statusLine.className = 'hint is-warn';
        statusLine.textContent = effective.note || tr('settings.dynamic.listNotActive', '这份名单现在不会生效。');
      }
    };
    showEffective(false);
    if (!templates.length) {
      list.textContent = tr('settings.dynamic.noTemplates', '没有可用的模板。');
      return;
    }
    list.textContent = '';
    for (const template of templates) {
      const row = document.createElement('div');
      row.className = 'template-row';
      const head = document.createElement('div');
      head.className = 'template-head';
      const title = document.createElement('strong');
      title.textContent = template.custom ? tr('settings.dynamic.myTemplateLabel', '{label}（我的）', { label: template.label }) : template.label;
      const count = document.createElement('span');
      count.className = 'template-count';
      count.textContent = tr('settings.dynamic.siteCountShort', '{count} 个站点', { count: template.count });
      // 两种语义分开给两颗按钮：并进（默认）与替换（第九轮 ⑤）。替换会覆盖手写名单，
      // 所以它就明写成「替换名单」，不藏在同一个按钮的弹窗里。
      const runApply = async (mode) => {
        const status = byId('offline-private-template-status');
        const alsoNormalBox = byId('offline-private-template-also-normal');
        const alsoNormal = Boolean(alsoNormalBox && alsoNormalBox.checked);
        const applied = await window.nyx
          .offlineCachePrivateTemplateApply({ key: template.key, mode, alsoNormal })
          .catch(() => null);
        if (!applied || applied.ok === false) {
          if (status) {
            status.className = 'hint is-warn';
            status.textContent = tr('settings.dynamic.applyTemplateFailed', '没有套上：{reason}', { reason: (applied && applied.error) || tr('settings.dynamic.mainNoResponse', '主进程没有响应') });
          }
          setOfflineStatus(tr('settings.dynamic.couldApplyTemplate', '套模板失败'), true);
          return;
        }
        if (status) {
          const added = Array.isArray(applied.added) ? applied.added : [];
          const skipped = Array.isArray(applied.skipped) ? applied.skipped : [];
          const dropped = Array.isArray(applied.dropped) ? applied.dropped : [];
          const normal = applied.normal;
          status.className = 'hint is-ok';
          status.textContent =
            `${applied.message}` +
            (added.length ? '\n' + tr('settings.dynamic.templateAddedLines', '新加：{list}', { list: added.join('、') }) : '') +
            (skipped.length ? '\n' + tr('settings.dynamic.templateSkippedLines', '本来就在：{list}', { list: skipped.join('、') }) : '') +
            (dropped.length ? '\n' + tr('settings.dynamic.templateDroppedLines', '被换掉：{list}', { list: dropped.join('、') }) : '') +
            (normal && normal.ok === false ? '\n' + tr('settings.dynamic.templateNormalFailedLine', '普通模式的名单没改成：{reason}', { reason: normal.error }) : '');
        }
        renderCacheSites({ ok: true, mode: applied.private ? applied.private.mode : 'allowlist', allow: applied.private ? applied.private.allow : [], block: applied.private ? applied.private.block : [], private: applied.private });
        setOfflineStatus(mode === 'replace' ? tr('settings.dynamic.thePrivateModeList', '隐私模式名单已按模板切换') : tr('settings.dynamic.theTemplateMergedInto', '模板已并入隐私模式名单'));
      };
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'btn btn-mini';
      apply.textContent = tr('settings.dynamic.mergeIntoList', '并进名单');
      apply.setAttribute('aria-label', tr('settings.dynamic.templateMergeAria', '把「{label}」的 {count} 个站点并进隐私模式名单', { label: template.label, count: template.count }));
      apply.addEventListener('click', async () => {
        apply.disabled = true;
        try {
          await runApply('merge');
        } finally {
          apply.disabled = false;
        }
      });
      const switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'btn btn-mini';
      switchBtn.textContent = tr('settings.dynamic.replaceList', '替换名单');
      switchBtn.title = tr('settings.dynamic.replaceTitleHint', '把这份名单整个换成模板里的站点（屏蔽名单不动，换掉了哪几条会列在下面）');
      switchBtn.setAttribute('aria-label', tr('settings.dynamic.templateReplaceAria', '用「{label}」替换隐私模式名单（现在手写的那些会被换掉）', { label: template.label }));
      switchBtn.addEventListener('click', async () => {
        switchBtn.disabled = true;
        try {
          await runApply('replace');
        } finally {
          switchBtn.disabled = false;
        }
      });
      head.append(title, count, apply, switchBtn);
      if (template.custom) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-mini';
        remove.textContent = tr('settings.dynamic.delete', '删除');
        remove.setAttribute('aria-label', tr('settings.dynamic.templateDeleteAria', '删掉模板「{label}」（只删模板，不动名单）', { label: template.label }));
        remove.addEventListener('click', async () => {
          remove.disabled = true;
          const status = byId('offline-private-template-status');
          let res = null;
          try {
            res = await window.nyx.offlineCachePrivateTemplateRemove({ key: template.key });
          } catch (err) {
            res = { ok: false, error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') };
          }
          remove.disabled = false;
          if (status) {
            status.className = res && res.ok ? 'hint is-ok' : 'hint is-warn';
            status.textContent = res && res.ok
              ? (res.message || tr('settings.dynamic.templateDeleted', '已经删掉这个模板。'))
              : tr('settings.dynamic.templateDeleteFailed', '没能删掉：{reason}', { reason: (res && res.error) || tr('settings.dynamic.mainNoResponse', '主进程没有响应') });
          }
          if (res && res.ok) await loadPrivateTemplates();
        });
        head.append(remove);
      }
      const summaryText = document.createElement('p');
      summaryText.className = 'hint';
      summaryText.textContent = template.summary;
      const sites = document.createElement('p');
      sites.className = 'hint template-sites';
      sites.textContent = (template.sites || []).join('、');
      row.append(head, summaryText, sites);
      list.append(row);
    }
  }

  /**
   * 「存成模板」按钮：把当前隐私名单快照成一个模板。
   * 只绑一次；存完刷新列表，好让人立刻看到自己那条。
   */
  function wireTemplateSave() {
    const button = byId('btn-offline-private-template-save');
    if (!button || button.dataset.wired === 'true') return;
    button.dataset.wired = 'true';
    button.addEventListener('click', async () => {
      const status = byId('offline-private-template-status');
      const input = byId('offline-private-template-name');
      if (!window.nyx || typeof window.nyx.offlineCachePrivateTemplateSave !== 'function') {
        if (status) {
          status.className = 'hint is-warn';
          status.textContent = tr('settings.dynamic.unsupportedSaveTemplate', '当前内核不支持保存模板。');
        }
        return;
      }
      const name = input ? input.value.trim() : '';
      button.disabled = true;
      let res = null;
      try {
        res = await window.nyx.offlineCachePrivateTemplateSave({ name });
      } catch (err) {
        res = { ok: false, error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') };
      }
      button.disabled = false;
      if (status) {
        status.className = res && res.ok ? 'hint is-ok' : 'hint is-warn';
        status.textContent = res && res.ok
          ? (res.message || tr('settings.dynamic.templateSaved', '已存成模板。'))
          : tr('settings.dynamic.templateSaveFailed', '没能存成模板：{reason}', { reason: (res && res.error) || tr('settings.dynamic.mainNoResponse', '主进程没有响应') });
      }
      if (res && res.ok) {
        if (input) input.value = '';
        await loadPrivateTemplates();
      }
    });
  }

  /**
   * 模板搬走再搬回来（第九轮 ③）：模板是一份可搬走的清单，换机器不该靠手敲。
   * 导错文件（比如把站点名单导进来）由主进程按 kind 拒绝，这里只如实显示原因。
   */
  function wireTemplateIo() {
    const status = () => byId('offline-private-template-status');
    const say = (text, kind) => {
      const box = status();
      if (!box) return;
      box.className = kind === 'ok' ? 'hint is-ok' : 'hint is-warn';
      box.textContent = text;
    };
    const exportButton = byId('btn-offline-private-templates-export');
    if (exportButton && exportButton.dataset.wired !== 'true') {
      exportButton.dataset.wired = 'true';
      exportButton.addEventListener('click', async () => {
        if (!window.nyx || typeof window.nyx.offlineCachePrivateTemplatesExport !== 'function') {
          say(tr('settings.dynamic.thisBuildCannotExport', '当前内核不支持导出模板。'));
          return;
        }
        exportButton.disabled = true;
        let res = null;
        try {
          res = await window.nyx.offlineCachePrivateTemplatesExport();
        } catch (err) {
          res = { ok: false, error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') };
        }
        exportButton.disabled = false;
        if (res && res.ok) say(tr('settings.dynamic.exportedTemplates', '已导出 {count} 个模板：{path}', { count: res.count, path: res.path }), 'ok');
        else if (res && res.canceled) say(tr('settings.dynamic.exportCancelled', '已取消导出。'));
        else say(tr('settings.dynamic.couldExportTemplate', '没能导出模板：{error}', { error: (res && res.error) || tr('settings.dynamic.mainNoResponse', '主进程没有响应') }));
      });
    }
    const importButton = byId('btn-offline-private-templates-import');
    if (importButton && importButton.dataset.wired !== 'true') {
      importButton.dataset.wired = 'true';
      importButton.addEventListener('click', async () => {
        if (!window.nyx || typeof window.nyx.offlineCachePrivateTemplatesImport !== 'function') {
          say(tr('settings.dynamic.thisBuildCannotImport', '当前内核不支持导入模板。'));
          return;
        }
        importButton.disabled = true;
        let res = null;
        try {
          res = await window.nyx.offlineCachePrivateTemplatesImport({ mode: 'merge' });
        } catch (err) {
          res = { ok: false, error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') };
        }
        importButton.disabled = false;
        if (res && res.ok) {
          say(res.summary || tr('settings.dynamic.templateImported', '模板已导入。'), 'ok');
          await loadPrivateTemplates();
        } else if (res && res.canceled) {
          say(tr('settings.dynamic.importCancelled', '已取消导入。'));
        } else {
          say(tr('settings.dynamic.couldImportTemplate', '没能导入模板：{error}', { error: (res && res.error) || tr('settings.dynamic.mainNoResponse', '主进程没有响应') }));
        }
      });
    }
  }

  function wireCacheSites() {
    const mode = byId('offline-site-mode');
    if (mode) {
      mode.addEventListener('change', () => {
        saveCacheSites({ mode: mode.value }, mode.value === 'allowlist' ? tr('settings.dynamic.switchedOnlySitesList', '已切成「只缓存名单里的站点」。') : tr('settings.dynamic.switchedAllSites', '已切成「所有站点都缓存」。'));
      });
    }
    // 隐私模式那一份：同一个保存通道，只是多带 scope
    const privMode = byId('offline-private-site-mode');
    if (privMode) {
      privMode.addEventListener('change', () => {
        saveCacheSites(
          { mode: privMode.value },
          privMode.value === 'allowlist' ? tr('settings.dynamic.privateModeSwitchedOnly', '隐私模式已切成「只存名单里的站点」。') : tr('settings.dynamic.privateModeSwitchedAll', '隐私模式已切成「所有站点都存（加密）」。'),
          'private',
        );
      });
    }
    const bindList = (id, key, label, scope) => {
      const box = byId(id);
      if (!box) return;
      // 用 change（失焦/回车触发），不用 input —— 每敲一个字就写盘会把磁盘打满
      box.addEventListener('change', () => {
        const list = box.value
          .split(/\r?\n/)
          .map((item) => item.trim())
          .filter(Boolean);
        saveCacheSites({ [key]: list }, tr('settings.dynamic.savedSites', '已保存{label}：{detail} 个站点。', { label: label, detail: list.length }), scope);
      });
    };
    bindList('offline-site-allow', 'allow', tr('settings.dynamic.onlySitesListList', '「只缓存」名单'));
    bindList('offline-site-block', 'block', tr('settings.dynamic.neverCacheList', '「永不缓存」名单'));
    bindList('offline-private-site-allow', 'allow', tr('settings.dynamic.privateModeOnlyList', '隐私模式「只存」名单'), 'private');
    bindList('offline-private-site-block', 'block', tr('settings.dynamic.privateModeNeverList', '隐私模式「永不存」名单'), 'private');

    // 名单搬走 / 搬回来（候选⑤ + 第五轮 ③：普通模式与隐私模式各一份，别导错）
    const wireSiteIo = (scope, prefix, lineId, what) => {
      const line = byId(lineId);
      const setIo = (text, bad) => {
        if (!line) return;
        line.textContent = text || '';
        line.className = bad ? 'hint is-warn' : 'hint';
      };
      const payload = (extra) => ({ scope, ...(extra || {}) });

      const exportBtn = byId(`btn-${prefix}-export`);
      if (exportBtn && !exportBtn.dataset.wired) {
        exportBtn.dataset.wired = '1';
        exportBtn.addEventListener('click', async () => {
          if (!window.nyx || typeof window.nyx.offlineCacheSitesExport !== 'function') {
            setIo(tr('settings.dynamic.thisBuildCannotExport2', '当前内核不支持导出站点名单。'), true);
            return;
          }
          exportBtn.disabled = true;
          try {
            const res = await window.nyx.offlineCacheSitesExport(payload());
            if (!res || res.ok === false) {
              setIo((res && res.canceled ? '' : tr('settings.dynamic.couldExport', '没能导出{what}：', { what: what })) + ((res && res.error) || tr('settings.dynamic.unknownReason', '未知原因')), !(res && res.canceled));
              return;
            }
            setIo(tr('settings.dynamic.exportedKeptNever', '已导出{what}：{path}（只存 {allow} 个 / 永不存 {block} 个）', { what: what, path: res.path, allow: res.allow, block: res.block }), false);
          } catch (err) {
            setIo(tr('settings.dynamic.couldExport2', '没能导出{what}：{message}', { what: what, message: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
          } finally {
            exportBtn.disabled = false;
          }
        });
      }

      const importBtn = byId(`btn-${prefix}-import`);
      if (importBtn && !importBtn.dataset.wired) {
        importBtn.dataset.wired = '1';
        importBtn.addEventListener('click', async () => {
          if (!window.nyx || typeof window.nyx.offlineCacheSitesImport !== 'function') {
            setIo(tr('settings.dynamic.thisBuildCannotImport2', '当前内核不支持导入站点名单。'), true);
            return;
          }
          importBtn.disabled = true;
          try {
            const res = await window.nyx.offlineCacheSitesImport(payload({ mode: 'merge' }));
            if (!res || res.ok === false) {
              setIo((res && res.canceled ? '' : tr('settings.dynamic.couldImport', '没能导入{what}：', { what: what })) + ((res && res.error) || tr('settings.dynamic.unknownReason', '未知原因')), !(res && res.canceled));
              return;
            }
            renderCacheSites(res);
            const info = res.imported || {};
            setIo(
              `${info.summary || tr('settings.dynamic.importFinished', '导入完成。')}${info.rejectedCount ? tr('settings.dynamic.skippedEntries', '（跳过的条目：{rejected}）', { rejected: (info.rejected || []).join('、') }) : ''}`,
              false,
            );
          } catch (err) {
            setIo(tr('settings.dynamic.couldImport2', '没能导入{what}：{message}', { what: what, message: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
          } finally {
            importBtn.disabled = false;
          }
        });
      }
    };
    wireSiteIo('normal', 'offline-sites', 'offline-site-io', tr('settings.dynamic.theOfflineCacheSite', '离线缓存的站点名单'));
    wireSiteIo('private', 'offline-private-sites', 'offline-private-site-io', tr('settings.dynamic.thePrivateModeSite', '隐私模式的站点名单'));
  }

  function setOfflineStatus(text, bad) {
    const status = byId('offline-status');
    if (!status) return;
    status.textContent = text || '';
    status.className = bad ? 'hint is-warn' : 'hint';
  }

  async function loadOfflineCache() {
    if (!window.nyx || typeof window.nyx.offlineCacheGet !== 'function') {
      setOfflineStatus(tr('settings.dynamic.thisBuildCannotChange2', '当前内核不支持离线缓存设置。'), true);
      return;
    }
    try {
      const res = await window.nyx.offlineCacheGet();
      renderOfflineCache(res);
      if (res && res.ok === false) setOfflineStatus(res.error || tr('settings.dynamic.couldReadOfflineCache', '读取离线缓存状态失败'), true);
    } catch (err) {
      setOfflineStatus(tr('settings.dynamic.couldReadOfflineCache2', '读取离线缓存状态失败：{message}', { message: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
    }
    if (!offlineCacheWired) wireOfflineCache();
    await loadCacheSites();
    await loadPrivateTemplates();
    wireCacheSites();
  }

  function wireOfflineCache() {
    offlineCacheWired = true;

    const box = byId('offline-cache-enabled');
    if (box) {
      box.addEventListener('change', async () => {
        const enabled = box.checked;
        box.disabled = true;
        try {
          const res = await window.nyx.offlineCacheSet({ enabled });
          if (!res || res.ok === false) {
            box.checked = !enabled;
            setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
            return;
          }
          renderOfflineCache(res);
          if (!enabled) {
            setOfflineStatus(tr('settings.dynamic.offPageTextSnapshots', '已关闭：不再保存正文快照{cleared}。', { cleared: res.cleared ? tr('settings.dynamic.andClearedExistingPages', '，并清掉了原有的 {cleared} 页', { cleared: res.cleared }) : '' }), false);
          } else {
            setOfflineStatus(tr('settings.dynamic.onHttpSPages', '已开启：此后打开的 http(s) 页面会保存一份纯文字快照。'), false);
          }
        } catch (err) {
          box.checked = !enabled;
          setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
        } finally {
          box.disabled = false;
        }
      });
    }

    const privateBox = byId('offline-private-enabled');
    if (privateBox) {
      privateBox.addEventListener('change', async () => {
        const enabled = privateBox.checked;
        privateBox.disabled = true;
        try {
          const res = await window.nyx.offlineCacheSet({ enabled, private: true });
          if (!res || res.ok === false) {
            privateBox.checked = !enabled;
            setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
            return;
          }
          renderOfflineCache(res);
          if (!enabled) {
            setOfflineStatus(
              tr('settings.dynamic.privateModeLongerSaves', '隐私模式不再保存快照{privateCleared}。', { privateCleared: res.privateCleared ? tr('settings.dynamic.andRemovedEncryptedSnapshots', '，并清掉了已存的 {privateCleared} 条加密快照', { privateCleared: res.privateCleared }) : '' }),
              false,
            );
          } else {
            setOfflineStatus(tr('settings.dynamic.privateModeNowKeeps', '隐私模式已开启加密快照：只在这台机器的这个账户下能解开。'), false);
          }
        } catch (err) {
          privateBox.checked = !enabled;
          setOfflineStatus(tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
        } finally {
          privateBox.disabled = false;
        }
      });
    }

    const clearBtn = byId('btn-offline-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        clearBtn.disabled = true;
        try {
          const res = await window.nyx.offlineCacheClear();
          if (!res || res.ok === false) {
            setOfflineStatus(tr('settings.dynamic.nothingCleared', '没有清掉：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
            return;
          }
          renderOfflineCache(res);
          const privateCleared = Number(res && res.privateCleared) || 0;
          setOfflineStatus(
            res.cleared || privateCleared
              ? tr('settings.dynamic.clearedPlaintextSnapshots', '已清空 {cleared} 页明文快照{detail}。', { cleared: res.cleared || 0, detail: privateCleared ? tr('settings.dynamic.plusEncryptedSnapshots', '，以及 {privateCleared} 条加密快照', { privateCleared: privateCleared }) : '' })
              : tr('settings.dynamic.itAlreadyEmptyNothing', '本来就是空的，没有可清的。'),
            false,
          );
        } catch (err) {
          setOfflineStatus(tr('settings.dynamic.nothingCleared', '没有清掉：{error}', { error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
        } finally {
          clearBtn.disabled = false;
        }
      });
    }

    // 只清「解不开的」那些（候选③）：能解开的留着，不给"换过账户"的人一刀切
    const resetBtn = byId('btn-offline-private-reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        if (!window.nyx || typeof window.nyx.offlineCachePrivateReset !== 'function') {
          setOfflineStatus(tr('settings.dynamic.thisBuildCannotClear', '当前内核不支持清理加密快照。'), true);
          return;
        }
        resetBtn.disabled = true;
        try {
          const res = await window.nyx.offlineCachePrivateReset();
          if (!res || res.ok === false) {
            setOfflineStatus(tr('settings.dynamic.nothingCleared', '没有清掉：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
            return;
          }
          renderOfflineCache(res);
          const dropped = Number(res && res.dropped) || 0;
          const left = Number(res && res.privateLeft) || 0;
          setOfflineStatus(
            dropped
              ? `已清掉 ${dropped} 条解不开的快照${left ? `，还留着 ${left} 条能解开的` : '，现在没有加密快照了'}。`
              : tr('settings.dynamic.noSnapshotUnreadableNothing', '没有解不开的快照，什么都没动。'),
            false,
          );
        } catch (err) {
          setOfflineStatus(tr('settings.dynamic.nothingCleared', '没有清掉：{error}', { error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') }), true);
        } finally {
          resetBtn.disabled = false;
        }
      });
    }
  }

  /* ---------------- 图形性能（清单 A5） ---------------- */

  let gpuPolicyWired = false;

  /** 把主进程返回的策略、本次启动策略与适配器信息渲染到卡片上 */
  function renderGpuPolicy(payload) {
    const data = payload && payload.ok !== false ? payload : { policy: 'low-power', options: [] };
    const policy = ['low-power', 'high-performance', 'auto'].includes(data.policy) ? data.policy : 'low-power';
    const bootPolicy = ['low-power', 'high-performance', 'auto'].includes(data.bootPolicy)
      ? data.bootPolicy
      : policy;
    const options = Array.isArray(data.options) ? data.options : [];

    for (const value of ['low-power', 'high-performance', 'auto']) {
      const radio = byId(`gpu-policy-${value}`);
      if (radio) radio.checked = value === policy;
    }

    const option = options.find((item) => item && item.value === policy) || null;
    const bootOption = options.find((item) => item && item.value === bootPolicy) || null;

    const badge = byId('gpu-policy-badge');
    if (badge) {
      badge.textContent = (option && option.label) || policy;
      badge.classList.toggle('warn', policy !== bootPolicy);
      badge.classList.toggle('ok', policy === bootPolicy);
    }

    // 适配器这一行只报事实：Chromium 说它用的是哪张卡、我们取不到就说取不到
    const adapterLine = byId('gpu-adapter-line');
    if (adapterLine) {
      const gpu = data.gpu;
      if (gpu && gpu.ok) {
        adapterLine.textContent = tr('settings.dynamic.activeGpuLine', '当前适配器：{name}{count}', { name: gpu.activeName, count: gpu.deviceCount > 1 ? tr('settings.dynamic.gpuCountSuffix', '（共 {count} 张）', { count: gpu.deviceCount }) : '' });
      } else if (gpu && gpu.note) {
        adapterLine.textContent = tr('settings.dynamic.activeGpuUnknown', '当前适配器：未知（{note}）', { note: gpu.note });
      } else {
        adapterLine.textContent = tr('settings.dynamic.gpuUnknown', '当前适配器：未知（还没有取到显卡信息）');
      }
    }

    const hint = byId('gpu-policy-hint');
    if (hint) {
      const restart = policy !== bootPolicy;
      hint.textContent = restart
        ? tr('settings.dynamic.gpuRestartNeeded', '已选「{selected}」，但本次启动仍按「{current}」运行——显卡选择发生在启动之前，需要重启才生效。', { selected: (option && option.label) || policy, current: (bootOption && bootOption.label) || bootPolicy })
        : tr('settings.dynamic.bootingUnderLine', '本次启动正在按「{label}」运行。{hint}', { label: (bootOption && bootOption.label) || bootPolicy, hint: (option && option.hint) || '' });
      hint.classList.toggle('is-warn', restart);
      hint.classList.toggle('is-ok', !restart);
    }

    const restartBtn = byId('btn-gpu-restart');
    if (restartBtn) restartBtn.hidden = policy === bootPolicy;
    const restartHint = byId('gpu-restart-hint');
    if (restartHint) restartHint.textContent = policy === bootPolicy ? '' : tr('settings.dynamic.restartReopensTab', '重启会重新打开当前标签。');
  }

  /** 读取并渲染图形性能策略；失败要说原因，不能停在「读取中…」 */
  async function loadGpuPolicy() {
    if (!window.nyx.gpuPolicy) return;

    try {
      renderGpuPolicy(await window.nyx.gpuPolicy());
    } catch (err) {
      const hint = byId('gpu-policy-hint');
      if (hint) {
        hint.textContent = tr('settings.dynamic.readGpuPolicyFailed', '读取图形性能策略失败：{reason}', { reason: err.message });
        hint.classList.add('is-warn');
      }
    }

    if (!gpuPolicyWired) wireGpuPolicy();
  }

  function wireGpuPolicy() {
    const row = byId('gpu-policy-row');
    const restartBtn = byId('btn-gpu-restart');
    if (!row) return;

    gpuPolicyWired = true;

    const apply = async (policy) => {
      const hint = byId('gpu-policy-hint');
      if (hint) {
        hint.textContent = tr('settings.dynamic.saving', '正在保存…');
        hint.classList.remove('is-warn', 'is-ok');
      }

      let res = null;
      try {
        res = await window.nyx.gpuPolicySet({ policy });
      } catch (err) {
        res = { ok: false, error: err.message };
      }

      if (!res || res.ok === false) {
        if (hint) {
          hint.textContent = tr('settings.dynamic.notSavedReason', '没有保存：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          hint.classList.add('is-warn');
        }
        await loadGpuPolicy();
        return;
      }

      setStatus(res.restartRequired ? tr('settings.dynamic.graphicsPerformanceSaved', '图形性能已保存，重启后生效') : tr('settings.dynamic.graphicsPerformanceSaved2', '图形性能已保存'));
      await loadGpuPolicy();
    };

    row.addEventListener('change', (event) => {
      const input = event.target;
      if (!input || input.name !== 'gpu-policy' || !input.checked) return;
      apply(input.value);
    });

    if (restartBtn) {
      restartBtn.addEventListener('click', async () => {
        setStatus(tr('settings.dynamic.restarting', '正在重启…'));
        try {
          await window.nyx.restartApp();
        } catch (err) {
          setStatus(tr('settings.dynamic.couldRestart', '重启失败：{message}', { message: err.message }));
        }
      });
    }
  }

  /* ================= 标签休眠（清单 G 的后续） ================= */

  let tabSleepWired = false;
  let tabSleepState = null;

  function renderTabSleep(payload) {
    tabSleepState = payload || {};
    const badge = byId('tab-sleep-badge');
    const row = byId('tab-sleep-row');
    const hint = byId('tab-sleep-hint');
    const statusEl = byId('tab-sleep-status');
    const custom = byId('tab-sleep-custom');
    if (!badge || !row || !hint) return;

    const minutes = Number(tabSleepState.minutes);
    const off = minutes === 0;
    badge.textContent = off ? tr('settings.body.tabSleepOff', '已关闭') : tr('settings.body.tabSleepMinutes', '{n} 分钟', { n: minutes });
    badge.className = `badge ${off ? 'warn' : 'ok'}`;

    // 候选按钮按 payload 给的候选来渲染，选中项与真实值一致（自定义值不选中任何一项）
    const options = Array.isArray(tabSleepState.options) ? tabSleepState.options : [];
    row.textContent = '';
    for (const value of options) {
      const label = document.createElement('label');
      label.className = 'radio-item';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'tab-sleep';
      input.value = String(value);
      input.checked = value === minutes;
      const span = document.createElement('span');
      const strong = document.createElement('strong');
      strong.textContent = value === 0
        ? tr('settings.body.tabSleepNever', '不自动休眠')
        : tr('settings.body.tabSleepMinutes', '{n} 分钟', { n: value });
      span.appendChild(strong);
      label.appendChild(input);
      label.appendChild(span);
      row.appendChild(label);
    }

    hint.textContent = tabSleepState.envOverride
      ? tr('settings.dynamic.envOverrideLine', '本次启动被环境变量覆盖（{ms} ms）：{note}', { ms: tabSleepState.envMs, note: tabSleepState.envNote })
      : tabSleepState.hint || '';
    hint.classList.toggle('is-warn', Boolean(tabSleepState.envOverride));

    if (custom) {
      custom.value = minutes > 0 ? String(minutes) : '';
      custom.placeholder = off ? tr('settings.dynamic.disabledWord', '被关掉了') : tr('settings.dynamic.minutesUnit', '分钟');
    }
    if (statusEl) statusEl.textContent = '';
  }

  async function loadTabSleep() {
    if (!window.nyx.tabSleep) return;

    try {
      renderTabSleep(await window.nyx.tabSleep());
    } catch (err) {
      const hint = byId('tab-sleep-hint');
      if (hint) {
        hint.textContent = tr('settings.dynamic.readTabSleepFailed', '读取标签休眠设置失败：{reason}', { reason: err.message });
        hint.classList.add('is-warn');
      }
    }

    if (!tabSleepWired) wireTabSleep();
  }

  function wireTabSleep() {
    const row = byId('tab-sleep-row');
    const saveBtn = byId('btn-tab-sleep-save');
    const custom = byId('tab-sleep-custom');
    if (!row) return;

    tabSleepWired = true;

    const apply = async (minutes) => {
      const statusEl = byId('tab-sleep-status');
      if (statusEl) statusEl.textContent = tr('settings.dynamic.saving', '正在保存…');

      let res = null;
      try {
        res = await window.nyx.tabSleepSet({ minutes });
      } catch (err) {
        res = { ok: false, error: err.message };
      }

      if (!res || res.ok === false) {
        if (statusEl) statusEl.textContent = tr('settings.dynamic.notSavedReason', '没有保存：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
        await loadTabSleep();
        return;
      }

      setStatus(minutes === 0 ? tr('settings.dynamic.tabSleepOffBackground', '标签休眠已关闭（后台标签会一直留在内存里）') : tr('settings.dynamic.tabSleepSavedMemory', '标签休眠已保存：闲置 {minutes} 分钟后释放内存', { minutes: minutes }));
      await loadTabSleep();
      if (statusEl) statusEl.textContent = '';
    };

    row.addEventListener('change', (event) => {
      const input = event.target;
      if (!input || input.name !== 'tab-sleep' || !input.checked) return;
      apply(Number(input.value));
    });

    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        const raw = custom ? String(custom.value || '').trim() : '';
        const minutes = Number(raw);
        if (!raw || !Number.isFinite(minutes) || minutes < 1 || minutes > 240) {
          const statusEl = byId('tab-sleep-status');
          if (statusEl) statusEl.textContent = tr('settings.dynamic.tabSleepMinutesHint', '请输入 1–240 之间的分钟数（0 请用上面的「不自动休眠」）。');
          return;
        }
        apply(minutes);
      });
    }
  }

  async function loadPrivacy() {
    setStatus(tr('settings.dynamic.readingPrivacyState', '正在读取隐私状态…'));
    try {
      const [status, decisions, entries] = await Promise.all([
        window.nyx.getPrivacyStatus(),
        window.nyx.listPermissionDecisions(50),
        window.nyx.listVaultEntries(),
      ]);

      renderPrivacy(status);
      renderPermissionDecisions(decisions);
      renderPermissionWhitelist(decisions);
      renderVault(entries);

      // 标记位只在真正拿到数据后置位：中途失败要允许用户重进分区重试
      privacyReady = true;
      setStatus(tr('settings.dynamic.privacySecurityStateRefreshed', '隐私与安全：状态已刷新'));
    } catch (error) {
      privacyReady = false;
      setStatus(tr('settings.dynamic.couldReadPrivacySecurity', '读取隐私与安全状态失败：{message}', { message: (error && error.message) || error }), true);
    }
  }

  async function removeCredential(origin) {
    if (!origin) return;
    if (!window.confirm(tr('settings.dynamic.deleteSavedPasswordSite', '删除该站点的已保存密码？\n\n{origin}\n\n此操作不可撤销。', { origin: origin }))) return;

    const res = await window.nyx.removeVaultEntry(origin);
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldDelete', '删除失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      return;
    }
    setStatus(tr('settings.dynamic.deletedPassword', '已删除 {origin} 的密码', { origin: origin }));
    await loadPrivacy();
  }

  byId('btn-privacy-refresh').addEventListener('click', () => loadPrivacy());
  byId('btn-vault-refresh').addEventListener('click', () => loadPrivacy());

  byId('btn-perm-clear').addEventListener('click', async () => {
    if (!window.confirm(tr('settings.dynamic.clearPerSiteAuthorizations', '清空本会话「按站点记住的授权」？\n\n不会删除站点数据、Cookie 或缓存，仅让站点下次重新询问。'))) return;
    const res = await window.nyx.clearPermissionCache();
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldClear', '清空失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      return;
    }
    setStatus(tr('settings.dynamic.perSiteRememberedAuthorizations', '已清空按站点记住的授权'));
    await loadPrivacy();
  });

  byId('btn-perm-whitelist-clear').addEventListener('click', async () => {
    if (!window.confirm(tr('settings.dynamic.clearSiteDeviceAuthorization', '清空站点设备授权白名单？\n\n摄像头、麦克风等设备下次会重新询问；本会话按站点记住的授权也会一并清空。'))) return;
    const res = await window.nyx.clearPermissionWhitelist();
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldClearAllowList', '清空白名单失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      return;
    }
    setStatus(tr('settings.dynamic.siteDeviceAuthorization', '已清空站点设备授权白名单'));
    await loadPrivacy();
  });

  byId('btn-vault-clear').addEventListener('click', async () => {
    if (!window.confirm(tr('settings.dynamic.clearAllSavedPasswords', '清空全部密码与表单记忆？\n\n该操作不可撤销，所有已保存的站点密码与表单记忆都会被删除。'))) return;
    const res = await window.nyx.clearVault();
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldClear', '清空失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      return;
    }
    setStatus(tr('settings.dynamic.thePasswordVaultEmpty', '密码库已清空'));
    await loadPrivacy();
  });

  /* ------------------------------------------------------------------ */
  /* 启动与主页 / 下载 / 关于                                            */
  /* ------------------------------------------------------------------ */

  /** 启动方式 → 中文（取值与 core/startup-store.js 一一对应） */
  const STARTUP_MODE_CN = {
    newTab: '打开新标签页',
    blank: '打开空白页',
    custom: '打开指定网页',
  };

  let startupPrefs = null;

  /** 按行读取指定启动页：去空行、去重复（与主进程侧收敛口径一致） */
  function readStartupUrls() {
    const raw = (byId('home-startup-urls') && byId('home-startup-urls').value) || '';
    const seen = new Set();
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const url = line.trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }

  /** 回显「启动与主页」：输入框、启动方式单选、指定启动页与当前生效值 */
  function renderStartup(result) {
    if (!result || result.ok === false) {
      byId('home-newtab-badge').textContent = tr('settings.dynamic.unavailable', '不可用');
      byId('home-startup-badge').textContent = tr('settings.dynamic.unavailable', '不可用');
      byId('home-hint').textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }

    startupPrefs = result.prefs || {};
    const effective = result.effective || {};
    const mode = startupPrefs.startupMode || 'newTab';
    const urls = startupPrefs.startupUrls || [];

    byId('home-newtab-url').value = startupPrefs.newTabUrl || '';
    byId('startup-mode-newtab').checked = mode === 'newTab';
    byId('startup-mode-blank').checked = mode === 'blank';
    byId('startup-mode-custom').checked = mode === 'custom';
    byId('home-startup-urls').value = urls.join('\n');
    byId('startup-urls-row').hidden = mode !== 'custom';

    byId('home-newtab-badge').textContent = startupPrefs.newTabUrl ? tr('settings.dynamic.customized', '已自定义') : tr('settings.dynamic.blankPage', '空白页');
    byId('home-startup-badge').textContent =
      mode === 'blank' ? tr('settings.dynamic.blankPage', '空白页') : mode === 'custom' ? tr('settings.dynamic.customUrlsCount', '指定 {count} 条', { count: urls.length }) : tr('settings.dynamic.newTabWord', '新标签页');

    renderKvGrid(byId('startup-grid'), [
      [tr('settings.dynamic.effectiveNewTabAddress', '新标签页实际地址'), effective.newTabUrl || 'about:blank'],
      [tr('settings.dynamic.startupMode', '启动方式'), STARTUP_MODE_CN[mode] || mode],
      [tr('settings.dynamic.openStartup', '启动时打开'), (effective.startupTargets || []).join('  ｜  ') || '—'],
      [
        tr('settings.dynamic.addressSource', '地址来源'),
        startupPrefs.newTabUrl ? tr('settings.dynamic.settingsCentre', '设置中心') : effective.fromEnv === false ? tr('settings.dynamic.blankPage', '空白页') : tr('settings.dynamic.environmentVariableBlank', '环境变量 / 空白页'),
      ],
      [tr('settings.dynamic.tabLimit', '标签上限'), tr('settings.dynamic.tabs', '{maxTabs} 个', { maxTabs: (appInfo && appInfo.maxTabs) || '—' })],
    ]);
    byId('startup-badge').textContent = tr('settings.dynamic.applied', '已生效');
  }

  async function loadStartupPrefs() {
    const res = await window.nyx.getStartupPrefs();
    renderStartup(res);
    return res;
  }

  async function applyStartupPrefs() {
    if (!window.nyx.setStartupPrefs) {
      byId('home-hint').textContent = tr('settings.dynamic.settingUnsupportedHere', '当前版本不支持该设置（主进程接口未就绪）。');
      setStatus(tr('settings.dynamic.startupHomeSettingsUnavailable', '启动与主页配置不可用'), true);
      return;
    }

    const mode = byId('startup-mode-custom').checked
      ? 'custom'
      : byId('startup-mode-blank').checked
        ? 'blank'
        : 'newTab';
    const urls = readStartupUrls();

    const res = await window.nyx.setStartupPrefs({
      newTabUrl: byId('home-newtab-url').value || '',
      startupMode: mode,
      startupUrls: urls,
    });

    if (!res || !res.ok) {
      byId('home-hint').textContent = tr('settings.dynamic.saveFailedReason', '保存失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      setStatus(tr('settings.dynamic.couldSaveStartupHome', '启动与主页配置保存失败'));
      return;
    }

    renderStartup(res);
    byId('home-hint').textContent =
      mode === 'custom' && urls.length === 0
        ? tr('settings.dynamic.startupSavedEmpty', '已保存：指定网页为空，启动时改为打开新标签页。')
        : tr('settings.dynamic.startupSavedHint', '已保存：新标签页地址立即生效，启动方式与指定启动页在下次启动生效。');
    setStatus(tr('settings.dynamic.startupHomeSettingsUpdated', '启动与主页配置已更新'));
  }

  for (const value of ['newTab', 'blank', 'custom']) {
    // 取值驼峰、元素 id 全小写，这里统一转小写再取元素
    byId(`startup-mode-${value.toLowerCase()}`).addEventListener('change', () => {
      byId('startup-urls-row').hidden = !byId('startup-mode-custom').checked;
    });
  }

  byId('btn-home-apply').addEventListener('click', () => applyStartupPrefs());

  byId('btn-home-reset').addEventListener('click', async () => {
    if (!window.confirm(tr('settings.dynamic.restoreDefaultStartup', '恢复默认启动与主页配置？\n\n新标签页回到空白页，启动时打开新标签页，已填写的指定启动页会被清空。')))
      return;

    const res = await window.nyx.resetStartupPrefs();
    if (!res || !res.ok) {
      byId('home-hint').textContent = tr('settings.dynamic.restoreDefaultsFailed', '恢复默认失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      setStatus(tr('settings.dynamic.couldRestoreStartupHome', '启动与主页恢复默认失败'));
      return;
    }
    renderStartup(res);
    byId('home-hint').textContent = tr('settings.dynamic.startupDefaultsRestored', '已恢复默认：新标签为空白页、启动打开新标签页。');
    setStatus(tr('settings.dynamic.startupHomeRestoredDefaults', '启动与主页已恢复默认'));
  });

  // 输入框里回车即保存，省一次点击
  byId('home-newtab-url').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') applyStartupPrefs();
  });

  async function loadAppInfo() {
    const res = await window.nyx.getAppInfo();
    if (!res || res.ok === false) {
      byId('nav-version').textContent = '—';
      return;
    }
    appInfo = res;

    byId('nav-version').textContent = res.version ? `v${res.version}` : '—';

    // 「启动与主页」的当前生效值统一由 renderStartup 渲染（含配置与兜底口径）

    renderKvGrid(byId('about-grid'), [
      [tr('settings.dynamic.version', '版本'), res.version ? `v${res.version}` : '—'],
      [tr('settings.dynamic.kernel', '内核'), `Electron ${res.electron || '—'} / Chromium ${res.chrome || '—'}`],
      ['Node', res.node || '—'],
      [tr('settings.dynamic.platform2', '运行平台'), `${res.platform || '—'} ${res.arch || ''}`.trim()],
      [tr('settings.dynamic.userDataFolder', '用户数据目录'), res.userData || '—'],
      [tr('settings.dynamic.installFolder', '安装目录'), res.installDir || '—'],
    ]);
  }

  byId('btn-about').addEventListener('click', () => window.nyx.showAbout());


  /* ------------------------------------------------------------------ */
  /* 关于与更新                                                          */
  /* 从 proxy-center.js 迁入：软件更新属于本分区，不该寄生在网络代理脚本里 */
  /* ------------------------------------------------------------------ */

  function renderUpdate(state) {
    if (!state) return;

    const badge = byId('update-badge');
    const hint = byId('update-hint');
    const progress = byId('update-progress');
    const progressBar = byId('update-progress-bar');
    const btnCheck = byId('btn-check-update');
    const btnInstall = byId('btn-install-update');
    if (!badge || !hint) return;

    badge.textContent = tr('settings.dynamic.currentVersionLine', '当前版本 {version}', { version: state.currentVersion ? 'v' + state.currentVersion : '—' });

    const lines = [];
    if (state.latestVersion) lines.push(tr('settings.dynamic.latestVersion', '最新版本：{latestVersion}', { latestVersion: state.latestVersion }));
    if (state.source) lines.push(tr('settings.dynamic.updatesSourceLine', '更新源：{path}', { path: state.source }));

    if (state.phase === 'downloading') {
      lines.push(tr('settings.dynamic.downloadingUpdatePackage', '正在获取升级包：{progress}%', { progress: state.progress }));
    } else if (state.phase === 'ready') {
      lines.push(tr('settings.dynamic.theUpdatePackageReady', '升级包已就绪，可立即重启安装。'));
    } else if (state.phase === 'uptodate') {
      lines.push(tr('settings.dynamic.alreadyUpDate', '已是最新版本。'));
    } else if (state.error) {
      lines.push(tr('settings.dynamic.theLastCheckFailed', '上次检查出错：{error}', { error: state.error }));
    }

    if (!lines.length) {
      lines.push(tr('settings.dynamic.clickCheckUpdatesSee', '点「检查更新」查看是否有新版本。升级为覆盖安装：订阅、偏好与密码库都会保留。'));
    }
    if (state.notes) lines.push('', tr('settings.dynamic.releaseNotes', '更新说明：{notes}', { notes: state.notes }));

    hint.textContent = lines.join('\n');

    const downloading = state.phase === 'downloading';
    if (progress) progress.hidden = !downloading;
    if (downloading && progressBar) progressBar.style.width = `${state.progress}%`;
    if (btnCheck) btnCheck.disabled = downloading;
    if (btnInstall) btnInstall.hidden = !(state.phase === 'ready' && state.readyFile);
  }

  async function refreshUpdateStatus() {
    if (!window.nyx.getUpdateStatus) return;
    try {
      renderUpdate(await window.nyx.getUpdateStatus());
    } catch (error) {
      setStatus(tr('settings.dynamic.couldReadUpdateState', '读取更新状态失败：{message}', { message: (error && error.message) || error }), true);
    }
  }

  byId('btn-check-update').addEventListener('click', async () => {
    const btn = byId('btn-check-update');
    btn.disabled = true;
    setStatus(tr('settings.dynamic.checkingAppExtensionUpdates', '正在检查应用与扩展更新…'));
    try {
      // v1.12.0：统一入口——一次把「应用更新」和「扩展更新」都查了
      if (window.nyx.checkAllUpdates) {
        const all = await window.nyx.checkAllUpdates();
        const appResult = all && all.app;
        const extResult = (all && all.extensions) || {};
        const appText =
          appResult && appResult.ok && appResult.hasUpdate
            ? tr('settings.dynamic.aNewAppVersion', '应用有新版本 {latestVersion}（已弹出升级提示）', { latestVersion: appResult.latestVersion })
            : appResult && appResult.ok
              ? tr('settings.dynamic.theAppUpDate', '应用已是最新（{currentVersion}）', { currentVersion: appResult.currentVersion })
              : tr('settings.dynamic.appCheckFailed', '应用检查失败：{error}', { error: (appResult && appResult.error) || tr('settings.dynamic.unknownReason', '未知原因') });
        const extText = extResult.ok
          ? extResult.updatable > 0
            ? tr('settings.dynamic.extensionUpdatesAvailable', '扩展有 {updatable} 个更新（到「扩展插件」卡片点「全部更新」）', { updatable: extResult.updatable })
            : tr('settings.dynamic.allExtensionsUpDate', '扩展均为最新')
          : tr('settings.dynamic.extensionCheckUnavailable', '扩展检查不可用');
        setStatus(`${appText}；${extText}`);
        await refreshUpdateStatus();
        return;
      }

      // 兜底：老版本 preload 没有 checkAllUpdates 时退回只查应用
      const result = await window.nyx.checkForUpdates();
      if (result && result.ok && result.hasUpdate) {
        setStatus(tr('settings.dynamic.newVersionFoundUpgrade', '发现新版本 {latestVersion}，已弹出升级提示', { latestVersion: result.latestVersion }));
      } else if (result && result.ok) {
        setStatus(tr('settings.dynamic.alreadyLatestVersion', '当前已是最新版本（{currentVersion}）', { currentVersion: result.currentVersion }));
      } else {
        setStatus(tr('settings.dynamic.updateCheckFailed', '检查更新失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      }
    } catch (error) {
      setStatus(tr('settings.dynamic.updateCheckFailed', '检查更新失败：{error}', { error: (error && error.message) || error }), true);
    } finally {
      btn.disabled = false;
      await refreshUpdateStatus();
    }
  });

  byId('btn-install-update').addEventListener('click', async () => {
    const btn = byId('btn-install-update');
    btn.disabled = true;
    try {
      const result = await window.nyx.installUpdate();
      if (result && result.ok) {
        setStatus(tr('settings.dynamic.quittingInstallUpdate', '正在退出并安装升级包，装完会自动重新打开…'));
      } else {
        setStatus(tr('settings.dynamic.installFailed', '安装失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
        btn.disabled = false;
      }
    } catch (error) {
      setStatus(tr('settings.dynamic.installFailed', '安装失败：{error}', { error: (error && error.message) || error }), true);
      btn.disabled = false;
    }
  });

  byId('btn-update-folder').addEventListener('click', () => window.nyx.openUpdateFolder());

  // 订阅放模块顶层而非 activate()：后台推送（下载进度 / 升级包就绪）必须能实时落到界面
  if (window.nyx.onUpdateState) {
    window.nyx.onUpdateState((state) => renderUpdate(state));
  }


  /* ------------------------------------------------------------------ */
  /* 扩展插件（导入 / 启停 / 删除）                                       */
  /* ------------------------------------------------------------------ */

  /**
   * 支持度评级文案。
   * 评级由主进程按扩展实际声明的能力算出（内容脚本 / 后台形态 / 网络拦截权限），
   * 界面只做展示，不在渲染层重新推断——两边算法若各写一份必然会漂移。
   */
  const EXT_LEVEL_TEXT = {
    high: '支持度 高',
    medium: '支持度 中',
    low: '支持度 低',
  };

  /** 导入 / 操作的统一反馈：错误写进提示区，成功则整表重绘（清单以主进程为准） */
  async function runExtAction(label, run) {
    setStatus(`${label}…`);
    const res = await run();

    if (res && res.canceled) {
      setStatus(tr('settings.dynamic.cancelled', '{label}已取消', { label: label }));
      return null;
    }
    if (!res || !res.ok) {
      const message = (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因');
      if (res && Array.isArray(res.items)) renderExtensions(res.items);
      byId('ext-import-hint').textContent = tr('settings.dynamic.labelFailedReason', '{label}失败：{reason}', { label, reason: message });
      setStatus(tr('settings.dynamic.labelFailedReason', '{label}失败：{reason}', { label, reason: message }));
      return null;
    }
    if (Array.isArray(res.items)) renderExtensions(res.items);
    return res;
  }

  function renderExtensions(items) {
    const listEl = byId('ext-list');
    listEl.textContent = '';

    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = tr('settings.dynamic.noExtensionsYet', '还没有导入任何扩展。点上方「导入已解压目录」或「导入 .crx / .zip 包」开始。');
      listEl.appendChild(empty);
    } else {
      for (const item of items) listEl.appendChild(buildExtensionRow(item));
    }

    const enabled = items.filter((item) => item.enabled).length;
    const loaded = items.filter((item) => item.loaded).length;
    byId('ext-count').textContent = items.length
      ? tr('settings.dynamic.extCount', '{total} 个（启用 {enabled} · 已装载 {loaded}）', {
          total: items.length,
          enabled,
          loaded,
        })
      : tr('settings.dynamic.extCountZero', '0 个');
  }

  /** 单个扩展卡片（全部用 DOM API 拼装：扩展名称/描述来自外部文件，不进 innerHTML） */
  function buildExtensionRow(item) {
    const caps = item.capabilities || {};

    const row = document.createElement('div');
    row.className = 'ext-item';

    const head = document.createElement('div');
    head.className = 'ext-item-head';

    const name = document.createElement('span');
    name.className = 'ext-name';
    name.textContent = item.name;

    const version = document.createElement('span');
    version.className = 'badge';
    version.textContent = `v${item.version} · MV${item.manifestVersion}`;

    const level = document.createElement('span');
    level.className = `ext-level ext-level-${caps.level || 'medium'}`;
    level.textContent = EXT_LEVEL_TEXT[caps.level] || EXT_LEVEL_TEXT.medium;

    const state = document.createElement('span');
    state.className = `ext-state ${item.loaded ? 'on' : 'off'}`;
    if (!item.enabled) state.textContent = tr('settings.dynamic.extOff', '已停用');
    else {
      state.textContent = item.loaded
        ? tr('settings.dynamic.extOnLoaded', '已启用 · 已装载')
        : tr('settings.dynamic.extOnIdle', '已启用 · 未装载');
    }

    const actions = document.createElement('span');
    actions.className = 'ext-actions';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn btn-mini';
    toggle.textContent = item.enabled ? tr('settings.dynamic.disabledShort', '停用') : tr('settings.dynamic.enabledShort', '启用');
    toggle.addEventListener('click', () => toggleExtension(item));
    actions.appendChild(toggle);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-mini';
    remove.textContent = tr('settings.dynamic.delete', '删除');
    remove.addEventListener('click', () => removeExtension(item));
    actions.appendChild(remove);

    head.append(name, version, level, state, actions);
    row.appendChild(head);

    if (item.description) {
      const desc = document.createElement('p');
      desc.className = 'ext-desc';
      desc.textContent = item.description;
      row.appendChild(desc);
    }

    const from = document.createElement('p');
    from.className = 'ext-meta';
    from.textContent = tr('settings.dynamic.extSourceLine', '{source} · 作用范围：普通模式 · 仓库路径：{dir}', {
            source: item.source === 'crx'
              ? tr('settings.dynamic.sourceCrx', '安装包导入')
              : tr('settings.dynamic.sourceDir', '目录导入'),
            dir: item.dir,
          });
    row.appendChild(from);

    if (item.lastError) {
      const failed = document.createElement('p');
      failed.className = 'ext-error';
      failed.textContent = tr('settings.dynamic.loadFailedDetail', '装载失败：{reason}', { reason: item.lastError });
      row.appendChild(failed);

      // E1-3：原文照留，另给一句中文结论（用户看结论，作者看原文）
      if (item.lastErrorHint) {
        const hint = document.createElement('p');
        hint.className = 'ext-error-hint';
        hint.textContent = item.lastErrorHint;
        row.appendChild(hint);
      }
    }

    // E1-3：权限分组。只解释「它被允许了什么」，不改能力评级
    const groups = Array.isArray(caps.permissionGroups) ? caps.permissionGroups : [];
    if (groups.length) {
      const box = document.createElement('div');
      box.className = 'ext-perms';

      const title = document.createElement('p');
      title.className = 'ext-perms-title';
      title.textContent = tr('settings.dynamic.permissionCountLine', '它要求 {count} 项权限（按用途分组）：', { count: caps.permissionCount || 0 });
      box.appendChild(title);

      const list = document.createElement('ul');
      list.className = 'ext-perm-list';
      for (const group of groups) {
        const li = document.createElement('li');
        li.className = group.sensitive ? 'ext-perm is-sensitive' : 'ext-perm';

        const label = document.createElement('span');
        label.className = 'ext-perm-label';
        label.textContent = group.label;

        const detail = document.createElement('span');
        detail.className = 'ext-perm-detail';
        detail.textContent = `${(group.items || []).join('、')}｜${group.note || ''}`;

        li.append(label, detail);
        list.appendChild(li);
      }
      box.appendChild(list);
      row.appendChild(box);
    }

    const warnings = Array.isArray(caps.warnings) ? caps.warnings : [];
    if (warnings.length) {
      const list = document.createElement('ul');
      list.className = 'ext-warn';
      for (const text of warnings) {
        const li = document.createElement('li');
        li.textContent = text;
        list.appendChild(li);
      }
      row.appendChild(list);
    }

    return row;
  }

  async function loadExtensions(notice) {
    const res = await window.nyx.listExtensions();
    if (!res || !res.ok) {
      extensionsReady = false;
      byId('ext-count').textContent = tr('settings.dynamic.readFailed', '读取失败');
      const listEl = byId('ext-list');
      listEl.textContent = '';
      const failed = document.createElement('p');
      failed.className = 'hint';
      failed.textContent = tr('settings.dynamic.extListReadFailedDetail', '扩展清单读取失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      listEl.appendChild(failed);
      return;
    }

    extensionsReady = true;
    renderExtensions(res.items || []);
    if (res.storePath) {
      byId('ext-store-path').textContent = tr('settings.dynamic.extStorePathLine', '扩展仓库：{path}', { path: res.storePath });
    }
    if (notice) setStatus(notice);
  }

  /* ---------------- 扩展版本历史（v1.16.0） ---------------- */
  /*
     更新源里每个扩展可以带最近几个发布版本的历史（发布端写进 extensions.json）。
     这里只做展示与回滚：读、装都走主进程，设置页不碰文件系统。
  */

  async function loadExtensionHistory() {
    const box = byId('ext-history-list');
    const countEl = byId('ext-history-count');
    if (!box) return;

    if (typeof window.nyx.extOnlineHistory !== 'function') {
      if (countEl) countEl.textContent = tr('settings.dynamic.unsupported', '不支持');
      box.textContent = '';
      box.appendChild(hintLine(tr('settings.dynamic.unsupportedReadExtHistory', '当前内核不支持读取扩展版本历史。')));
      return;
    }

    box.textContent = '';
    box.appendChild(hintLine(tr('settings.dynamic.readingVersionHistory', '正在读取版本历史…')));

    const res = await window.nyx.extOnlineHistory().catch(() => null);
    box.textContent = '';

    // 主进程会给出中文原因（更新源未配置 / 没有 extensions.json），原样透出即可
    if (!res || res.ok === false) {
      if (countEl) countEl.textContent = tr('settings.dynamic.readFailed', '读取失败');
      box.appendChild(hintLine(tr('settings.dynamic.readVersionHistoryFailed', '读取版本历史失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') })));
      return;
    }

    const items = Array.isArray(res.items) ? res.items : [];
    let versionCount = 0;
    for (const entry of items) {
      if (Array.isArray(entry.history)) versionCount += entry.history.length;
    }
    if (countEl) {
      countEl.textContent = tr('settings.dynamic.extHistoryCount', '{exts} 个扩展 · {versions} 个版本', {
        exts: items.length,
        versions: versionCount,
      });
    }

    if (!items.length) {
      box.appendChild(hintLine(tr('settings.dynamic.noExtManifest', '更新源里没有扩展清单（extensions.json 未配置）。')));
      return;
    }
    for (const entry of items) box.appendChild(buildHistoryItem(entry));
  }

  function buildHistoryItem(entry) {
    const row = document.createElement('div');
    row.className = 'ext-item';

    const head = document.createElement('div');
    head.className = 'ext-item-head';

    const name = document.createElement('span');
    name.className = 'ext-name';
    name.textContent = entry.name || entry.key || tr('settings.dynamic.extFallback', '扩展');
    head.appendChild(name);

    const state = document.createElement('span');
    state.className = entry.installedVersion ? 'ext-state on' : 'ext-state';
    state.textContent = entry.installedVersion ? tr('settings.dynamic.installedVersionLine', '已安装 v{version}', { version: entry.installedVersion }) : tr('settings.dynamic.notInstalled', '未安装');
    head.appendChild(state);

    const current = document.createElement('span');
    current.className = 'ext-meta';
    current.textContent = tr('settings.dynamic.updateSourceVersion', '更新源当前版本 v{version}', { version: entry.version || '—' });
    head.appendChild(current);
    row.appendChild(head);

    const versions = document.createElement('div');
    versions.className = 'ext-history-versions';
    const history = Array.isArray(entry.history) ? entry.history : [];
    if (!history.length) {
      versions.appendChild(hintLine(tr('settings.dynamic.rollbackOnlyCurrent', '这个扩展在更新源里只有当前版本，没有可回滚的历史版本。')));
    } else {
      for (const version of history) versions.appendChild(buildHistoryVersionRow(entry, version));
    }
    row.appendChild(versions);
    return row;
  }

  function buildHistoryVersionRow(entry, version) {
    // 「装没装」和「是不是更新源里的最新版」是两件事：回滚之后最新版并没有被安装，
    // 这里必须按 installed 判断按钮，否则回滚完就再也滚不回去了（v1.16.0 回归修复）
    const installed = !!version.installed;
    const line = document.createElement('div');
    line.className = 'ext-history-row' + (installed ? ' is-current' : '');

    const tag = document.createElement('span');
    tag.className = 'ext-history-ver';
    tag.textContent = `v${version.version}`;
    line.appendChild(tag);

    const meta = document.createElement('span');
    meta.className = 'ext-history-meta';
    const bits = [];
    if (version.size) bits.push(formatBytes(version.size));
    if (version.at) bits.push(formatTime(version.at));
    if (version.current) bits.push(tr('settings.dynamic.updateSourceCurrent', '更新源最新'));
    if (installed) bits.push(tr('settings.dynamic.installed', '已安装'));
    meta.textContent = bits.join(' · ');
    line.appendChild(meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-mini';
    if (installed) {
      // 已安装的这一版不需要再回滚，但保留在列表里便于对照
      btn.textContent = version.current ? tr('settings.dynamic.currentVersion', '当前版本') : tr('settings.dynamic.installedVersion', '已安装版本');
      btn.disabled = true;
    } else if (version.current) {
      // 最新版没装（典型情况：刚回滚到旧版）：这一版不能走「回滚」，
      // 主进程会直接拒绝（回滚只认历史版本），要走在线安装那条路
      btn.textContent = tr('settings.dynamic.updateToThis', '更新到此版本');
      btn.addEventListener('click', () => applyLatestVersion(entry, btn));
    } else {
      btn.textContent = tr('settings.dynamic.rollbackToThis', '回滚到此版本');
      btn.addEventListener('click', () => rollbackExtensionTo(entry, version.version, btn));
    }
    line.appendChild(btn);
    return line;
  }

  /** 装回更新源里的当前版本（回滚之后想滚回去时用） */
  async function applyLatestVersion(entry, btn) {
    if (typeof window.nyx.extOnlineInstall !== 'function') {
      setStatus(tr('settings.dynamic.thisBuildCannotInstall', '当前内核不支持在线安装扩展'), true);
      return;
    }
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = tr('settings.dynamic.updating', '更新中…');
    const res = await window.nyx.extOnlineInstall({ key: entry.key }).catch(() => null);
    if (!res || res.ok === false) {
      btn.disabled = false;
      btn.textContent = original;
      setStatus(tr('settings.dynamic.updateFailed', '更新失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      return;
    }
    setStatus(tr('settings.dynamic.updatedV', '已把「{key}」更新到 v{version}', { key: entry.name || entry.key, version: entry.version || '—' }));
    await loadExtensionHistory();
    await loadExtensions();
  }

  async function rollbackExtensionTo(entry, version, btn) {
    if (typeof window.nyx.extOnlineRollback !== 'function') {
      setStatus(tr('settings.dynamic.thisBuildCannotRoll', '当前内核不支持回滚扩展版本'), true);
      return;
    }
    const label = entry.name || entry.key || tr('settings.dynamic.extFallback', '扩展');
    const confirmed = window.confirm(
      tr('settings.dynamic.rollBackVVersion', '确定把「{label}」回滚到 v{version}？\n当前已安装的版本会被覆盖，扩展自己的配置与存储保留。', { label: label, version: version }),
    );
    if (!confirmed) return;

    // 回滚要重新下载并装载扩展，期间禁用按钮避免重复点击
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = tr('settings.dynamic.rollingBack', '回滚中…');
    const res = await window.nyx.extOnlineRollback({ key: entry.key, version }).catch(() => null);
    if (!res || res.ok === false) {
      btn.disabled = false;
      btn.textContent = original;
      setStatus(tr('settings.dynamic.rollbackFailed', '回滚失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      return;
    }
    const restored = res.restored || {};
    setStatus(tr('settings.dynamic.rolledBackVRefresh', '已回滚「{name}」到 v{version}，刷新页面后生效', { name: restored.name || label, version: restored.version || version }));
    await loadExtensionHistory();
    await loadExtensions();
  }

  const extHistoryRefresh = byId('btn-ext-history-refresh');
  if (extHistoryRefresh) {
    extHistoryRefresh.addEventListener('click', () => {
      loadExtensionHistory();
    });
  }

  /**
   * 「全部更新」（v1.13.0）：把更新源里所有可更新的扩展一次装完。
   * 与「检查更新」里的扩展检查共用同一份 extensions.json。
   */
  const updateAllBtn = byId('btn-ext-update-all');
  if (updateAllBtn && window.nyx.extOnlineUpdateAll) {
    updateAllBtn.addEventListener('click', async () => {
      updateAllBtn.disabled = true;
      const original = updateAllBtn.textContent;
      updateAllBtn.textContent = tr('settings.dynamic.updating', '更新中…');
      setStatus(tr('settings.dynamic.updatingAllExtensions', '正在更新全部扩展…'));
      try {
        const result = await window.nyx.extOnlineUpdateAll();
        if (!result || result.ok === false) {
          setStatus(tr('settings.dynamic.updatingAllFailed', '全部更新失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        if (!result.total) {
          setStatus(tr('settings.dynamic.allExtensionsAlreadyUp', '所有扩展都已是最新'));
          return;
        }
        const updatedNames = (result.updated || []).map((item) => `${item.name} v${item.version}`).join('、');
        const failedCount = (result.failed || []).length;
        setStatus(
          failedCount
            ? tr('settings.dynamic.updatedFailed', '已更新 {updated} 个，失败 {failedCount} 个（{error}）', { updated: (result.updated || []).length, failedCount: failedCount, error: (result.failed || [])
                .map((item) => `${item.name}：${item.error}`)
                .join('；') })
            : tr('settings.dynamic.updatedExtensions', '已更新 {updated} 个扩展：{updatedNames}', { updated: (result.updated || []).length, updatedNames: updatedNames }),
          failedCount > 0,
        );
        await loadExtensions(tr('settings.dynamic.extensionsUpdatedRefresh', '扩展已更新，刷新页面后生效'));
      } finally {
        updateAllBtn.disabled = false;
        updateAllBtn.textContent = original;
      }
    });
  }

  /**
   * 地址栏置顶管理（v1.12.0）：拖动或 ↑↓ 调整顺序，× 直接移除。
   * 拖拽用原生 HTML5 drag 事件，不引入任何库；拖动过程中把被拖行做成半透明。
   */
  let pinnedIoWired = false;

  /**
   * 置顶导入 / 导出的按钮接线（v1.15.0）。
   * 只绑一次：进出外观分区不会重复叠加监听；真正的文件对话框在主进程。
   */
  function wirePinnedIo() {
    if (pinnedIoWired) return;
    pinnedIoWired = true;

    const exportBtn = byId('btn-pinned-export');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        if (!window.nyx.addressSuggestPinnedExport) return;
        const res = await window.nyx.addressSuggestPinnedExport().catch(() => null);
        if (!res) {
          setStatus(tr('settings.dynamic.exportFailedMainProcess', '导出失败：主进程没有响应'), true);
          return;
        }
        if (res.canceled) return;
        if (res.ok === false) {
          setStatus(tr('settings.dynamic.exportFailedStatus', '导出失败：{reason}', { reason: res.error || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        setStatus(tr('settings.dynamic.exportedPins', '已导出 {count} 条置顶到 {path}', { count: res.count, path: res.path }));
      });
    }

    const importBtn = byId('btn-pinned-import');
    if (importBtn) {
      importBtn.addEventListener('click', async () => {
        if (!window.nyx.addressSuggestPinnedImport) return;
        const res = await window.nyx.addressSuggestPinnedImport().catch(() => null);
        if (!res) {
          setStatus(tr('settings.dynamic.importFailedMainProcess', '导入失败：主进程没有响应'), true);
          return;
        }
        if (res.canceled) return;
        if (res.ok === false) {
          setStatus(tr('settings.dynamic.importFailed', '导入失败：{error}', { error: res.error || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        const extra = res.invalid ? tr('settings.dynamic.invalid', '，无效 {invalid} 条', { invalid: res.invalid }) : '';
        if (!res.added) {
          setStatus(tr('settings.dynamic.noNewPinsSkipped', '没有新增置顶（跳过 {skipped} 条{extra}），当前共 {total} 条', { skipped: res.skipped, extra: extra, total: res.total }));
        } else {
          setStatus(tr('settings.dynamic.importedPinsSkippedTotal', '已导入 {added} 条置顶（跳过 {skipped} 条{extra}），当前共 {total} 条', { added: res.added, skipped: res.skipped, extra: extra, total: res.total }));
        }
        await loadPinnedList();
      });
    }
  }

  /* ---------------- 地址栏置顶分组（v1.16.0） ---------------- */
  /*
     置顶项按「工作 / 学习 / 其他」分组，每组上限 5 条（上限与顺序由主进程判定）。
     组内调顺序用拖动或 ↑ ↓；跨组移动统一走行首的分组下拉，
     避免拖动跨组时既改分组又改顺序、结果难预期。
  */

  const PINNED_GROUP_FALLBACK = [
    { key: 'work', label: '工作' },
    { key: 'study', label: '学习' },
    { key: 'other', label: '其他' },
  ];
  const PINNED_GROUP_MAX = 5;

  async function loadPinnedList() {
    const box = byId('pinned-list');
    const countEl = byId('pinned-count');
    if (!box || !window.nyx.addressSuggestPinned) return;

    const res = await window.nyx.addressSuggestPinned().catch(() => null);
    const items = res && res.ok && Array.isArray(res.items) ? res.items : [];
    // 分组表由主进程下发（旧版内核没有 groups 时退回本地三组，保证界面不空）
    const groups =
      res && res.ok && Array.isArray(res.groups) && res.groups.length ? res.groups : PINNED_GROUP_FALLBACK;
    const groupMax = res && res.ok && Number(res.groupMax) > 0 ? Number(res.groupMax) : PINNED_GROUP_MAX;
    const groupKeys = groups.map((group) => group.key);
    const labelOf = (key) => {
      const hit = groups.find((group) => group.key === key);
      return hit ? hit.label : key;
    };
    const canGroup = typeof window.nyx.addressSuggestPinnedGroupSet === 'function';

    if (countEl) countEl.textContent = `${items.length} / ${groups.length * groupMax}`;
    box.textContent = '';

    if (!items.length) {
      box.appendChild(hintLine(tr('settings.dynamic.pinnedEmpty', '还没有置顶项。在地址栏建议里右键任意一条即可置顶。')));
      return;
    }

    // 老数据可能没有 group 字段（或写了非法值）：统一落到最后一组「其他」
    const fallbackKey = groupKeys[groupKeys.length - 1];
    const buckets = new Map(groupKeys.map((key) => [key, []]));
    for (const item of items) {
      const key = groupKeys.includes(item.group) ? item.group : fallbackKey;
      buckets.get(key).push(item);
    }

    const persistGroup = async (groupKey, order) => {
      const result = await window.nyx
        .addressSuggestPinnedReorder({ group: groupKey, urls: order })
        .catch(() => null);
      if (!result || result.ok === false) {
        setStatus(tr('settings.dynamic.couldReorderPins', '调整置顶顺序失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      }
      await loadPinnedList();
    };

    // 拖动状态跨整组共享：只在同组的行之间允许落点
    let dragUrl = '';
    let dragGroup = '';

    const buildRow = (item, index, groupItems, group) => {
      const row = document.createElement('div');
      row.className = 'ext-item';
      row.draggable = true;
      row.dataset.url = item.url;

      const head = document.createElement('div');
      head.className = 'ext-item-head';

      // 行首小组标签：一眼看清这一条属于哪组（分组标题之外还有冗余，方便拖动时确认）
      const tag = document.createElement('span');
      tag.className = 'pinned-group-tag';
      tag.textContent = group.label;
      head.appendChild(tag);

      const name = document.createElement('span');
      name.className = 'ext-name';
      name.textContent = item.title || item.url;
      head.appendChild(name);

      const order = document.createElement('span');
      order.className = 'badge';
      order.textContent = `#${index + 1}`;
      head.appendChild(order);

      // 分组下拉：唯一的跨组移动入口
      const select = document.createElement('select');
      select.className = 'pinned-group-select';
      select.dataset.url = item.url;
      select.title = tr('settings.dynamic.moveToGroup', '移动到其他分组');
      select.setAttribute('aria-label', tr('settings.dynamic.moveToGroup', '移动到其他分组'));
      for (const option of groups) {
        const opt = document.createElement('option');
        opt.value = option.key;
        opt.textContent = option.label;
        if (option.key === group.key) opt.selected = true;
        select.appendChild(opt);
      }
      if (!canGroup) select.disabled = true;
      select.addEventListener('change', async () => {
        const next = String(select.value || '');
        if (!next || next === group.key) return;
        if (!canGroup) {
          select.value = group.key;
          setStatus(tr('settings.dynamic.thisBuildCannotChange3', '当前内核不支持调整置顶分组'), true);
          return;
        }
        const result = await window.nyx
          .addressSuggestPinnedGroupSet({ url: item.url, group: next })
          .catch(() => null);
        if (!result || result.ok === false) {
          select.value = group.key;
          setStatus(tr('settings.dynamic.couldChangeGroup', '调整分组失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        setStatus(tr('settings.dynamic.moved', '已把「{url}」移到「{detail}」', { url: item.title || item.url, detail: labelOf(next) }));
        await loadPinnedList();
      });
      head.appendChild(select);

      row.appendChild(head);

      const desc = document.createElement('div');
      desc.className = 'ext-desc';
      desc.textContent = item.url;
      row.appendChild(desc);

      const actions = document.createElement('div');
      actions.className = 'ext-actions';

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'btn btn-mini';
      up.textContent = '↑';
      up.disabled = index === 0;
      up.addEventListener('click', () => {
        const order = groupItems.map((it) => it.url);
        [order[index - 1], order[index]] = [order[index], order[index - 1]];
        persistGroup(group.key, order);
      });
      actions.appendChild(up);

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'btn btn-mini';
      down.textContent = '↓';
      down.disabled = index === groupItems.length - 1;
      down.addEventListener('click', () => {
        const order = groupItems.map((it) => it.url);
        [order[index + 1], order[index]] = [order[index], order[index + 1]];
        persistGroup(group.key, order);
      });
      actions.appendChild(down);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-mini';
      remove.textContent = tr('settings.dynamic.unpin', '取消置顶');
      remove.addEventListener('click', async () => {
        const result = await window.nyx.addressSuggestPin({ url: item.url, title: item.title }).catch(() => null);
        if (!result || result.ok === false) {
          setStatus(tr('settings.dynamic.couldUnpin', '取消置顶失败：{error}', { error: (result && result.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        setStatus(tr('settings.dynamic.unpinned', '已取消置顶：{url}', { url: item.title || item.url }));
        await loadPinnedList();
      });
      actions.appendChild(remove);

      row.appendChild(actions);

      row.addEventListener('dragstart', (event) => {
        dragUrl = item.url;
        dragGroup = group.key;
        row.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', item.url);
        }
      });
      row.addEventListener('dragend', () => {
        dragUrl = '';
        dragGroup = '';
        row.classList.remove('is-dragging');
      });
      row.addEventListener('dragover', (event) => {
        // 只在同组内允许落点：跨组移动请用下拉，避免一次拖动改两件事
        if (!dragUrl || dragUrl === item.url || dragGroup !== group.key) return;
        event.preventDefault();
        row.classList.add('is-drop-target');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('is-drop-target');
        if (!dragUrl || dragUrl === item.url || dragGroup !== group.key) return;
        const order = groupItems.map((it) => it.url).filter((url) => url !== dragUrl);
        const targetIndex = order.indexOf(item.url);
        order.splice(targetIndex, 0, dragUrl);
        persistGroup(group.key, order);
      });

      return row;
    };

    for (const group of groups) {
      const groupItems = buckets.get(group.key) || [];

      const section = document.createElement('section');
      section.className = 'pinned-group';
      section.dataset.group = group.key;

      const head = document.createElement('div');
      head.className = 'pinned-group-head';
      const title = document.createElement('span');
      title.className = 'pinned-group-title';
      title.textContent = group.label;
      head.appendChild(title);
      const tally = document.createElement('span');
      tally.className = 'badge';
      tally.textContent = `${groupItems.length} / ${groupMax}`;
      head.appendChild(tally);
      section.appendChild(head);

      const body = document.createElement('div');
      body.className = 'pinned-group-body';
      if (!groupItems.length) {
        body.appendChild(
          hintLine(tr('settings.dynamic.groupNoPinnedItems', '「{label}」还没有置顶项：在地址栏建议里右键，选「置顶到{label}」。', { label: group.label })),
        );
      } else {
        groupItems.forEach((item, index) => {
          body.appendChild(buildRow(item, index, groupItems, group));
        });
      }
      section.appendChild(body);
      box.appendChild(section);
    }
  }


  /* ---------------- 抓包慢请求阈值（v1.16.0） ---------------- */
  /*
     阈值只有一份，存在主进程（toolbox-prefs）。抓包面板的「只看慢请求」与行尾「慢」标
     读的都是它，所以这里保存后不需要通知别处，面板下次渲染自然用新值。
  */

  async function loadSlowMs(notice) {
    const input = byId('net-slow-ms');
    const hint = byId('net-slow-hint');
    const badge = byId('net-slow-badge');
    const saveBtn = byId('btn-net-slow-save');
    if (!input) return;

    if (typeof window.nyx.tbSlowMs !== 'function') {
      if (saveBtn) saveBtn.disabled = true;
      input.disabled = true;
      if (hint) hint.textContent = tr('settings.dynamic.unsupportedReadThreshold', '当前内核不支持读取阈值（缺少主进程接口）。');
      return;
    }

    const res = await window.nyx.tbSlowMs().catch(() => null);
    if (!res || res.ok === false) {
      if (hint) hint.textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }
    input.min = String(res.min || 50);
    input.max = String(res.max || 10000);
    input.value = String(res.slowMs);
    if (badge) badge.textContent = `${res.slowMs} ms`;
    if (hint) hint.textContent = notice || tr('settings.dynamic.thresholdCurrentLine', '当前阈值 {slow} ms（默认 {fallback} ms）', { slow: res.slowMs, fallback: res.fallback });
  }

  const netSlowSave = byId('btn-net-slow-save');
  const netSlowInput = byId('net-slow-ms');
  if (netSlowSave && netSlowInput) {
    // 主线程接口缺失时按钮保持禁用，不给出"看起来能点但没反应"的假象
    if (typeof window.nyx.tbSlowMsSet !== 'function') {
      netSlowSave.disabled = true;
      netSlowInput.disabled = true;
    } else {
      const submitSlowMs = async () => {
        const hint = byId('net-slow-hint');
        const badge = byId('net-slow-badge');
        const raw = String(netSlowInput.value || '').trim();
        const ms = Number(raw);
        // 只接受整数：小数毫秒在界面上没有意义，也让主进程的上下限校验更直白
        if (!raw || !Number.isFinite(ms) || !Number.isInteger(ms) || ms < 50 || ms > 10000) {
          if (hint) hint.textContent = tr('settings.dynamic.thresholdRangeHint', '阈值需要是 50–10000 之间的整数毫秒数');
          return;
        }
        netSlowSave.disabled = true;
        try {
          const res = await window.nyx.tbSlowMsSet(ms).catch(() => null);
          if (!res || res.ok === false) {
            if (hint) hint.textContent = tr('settings.dynamic.saveFailedReason', '保存失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
            setStatus(tr('settings.dynamic.couldSaveSlowRequest', '慢请求阈值保存失败'), true);
            return;
          }
          netSlowInput.value = String(res.slowMs);
          if (badge) badge.textContent = `${res.slowMs} ms`;
          if (hint) hint.textContent = tr('settings.dynamic.slowThresholdSaved', '已保存：耗时 ≥ {ms} ms 记为慢请求', { ms: res.slowMs });
          setStatus(tr('settings.dynamic.slowRequestThresholdSaved', '慢请求阈值已保存为 {slowMs} ms', { slowMs: res.slowMs }));
        } finally {
          netSlowSave.disabled = false;
        }
      };
      netSlowSave.addEventListener('click', submitSlowMs);
      netSlowInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitSlowMs();
        }
      });
    }
  }

  /* ---------------- agent 导航预算（v1.17.17） ---------------- */
  /*
     与慢请求阈值同一套口径：值只有一份，存在主进程（toolbox-prefs.json）。
     动作通道每次导航前问它，所以保存后立刻生效，不用重启。
  */

  async function loadNavigateBudget(notice) {
    const input = byId('nav-budget-ms');
    const hint = byId('nav-budget-hint');
    const badge = byId('nav-budget-badge');
    const saveBtn = byId('btn-nav-budget-save');
    if (!input) return;

    if (typeof window.nyx.tbNavigateTimeout !== 'function') {
      if (saveBtn) saveBtn.disabled = true;
      input.disabled = true;
      if (hint) hint.textContent = tr('settings.dynamic.unsupportedReadValue', '当前内核不支持读取这个值（缺少主进程接口）。');
      return;
    }

    const res = await window.nyx.tbNavigateTimeout().catch(() => null);
    if (!res || res.ok === false) {
      if (hint) hint.textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }
    const minSec = Math.round((res.min || 3000) / 1000);
    const maxSec = Math.round((res.max || 60000) / 1000);
    input.min = String(minSec);
    input.max = String(maxSec);
    input.value = String(Math.round((res.navigateTimeoutMs || 15000) / 1000));
    if (badge) badge.textContent = tr('settings.dynamic.secondsCount', '{count} 秒', { count: Math.round((res.navigateTimeoutMs || 15000) / 1000) });
    const sitesBox = byId('nav-budget-sites');
    if (sitesBox) sitesBox.value = String(res.sitesText || '');
    const sitesHint = byId('nav-budget-sites-hint');
    if (sitesHint) {
      const count = Array.isArray(res.sites) ? res.sites.length : 0;
      sitesHint.textContent = count
        ? tr('settings.dynamic.siteRulesInUse', '已经在用 {count} 条站点规则（子域继承，最长匹配优先）；最多 50 条。', { count })
        : tr('settings.dynamic.siteRulesEmptyHint', '还没有站点规则；最多 50 条，秒数要在 3–60 之间。');
    }
    if (hint) {
      hint.textContent = notice
        || tr('settings.dynamic.navTimeoutNowLine', '现在是 {example}（默认 {fallback} 秒，可设 {min}–{max} 秒）', { example: res.example || '', fallback: Math.round((res.fallback || 15000) / 1000), min: minSec, max: maxSec });
    }
  }

  const navBudgetSave = byId('btn-nav-budget-save');
  const navBudgetInput = byId('nav-budget-ms');
  if (navBudgetSave && navBudgetInput) {
    if (typeof window.nyx.tbNavigateTimeoutSet !== 'function') {
      navBudgetSave.disabled = true;
      navBudgetInput.disabled = true;
    } else {
      const submitNavBudget = async () => {
        const hint = byId('nav-budget-hint');
        const badge = byId('nav-budget-badge');
        const raw = String(navBudgetInput.value || '').trim();
        const seconds = Number(raw);
        if (!raw || !Number.isFinite(seconds) || !Number.isInteger(seconds) || seconds < 3 || seconds > 60) {
          if (hint) hint.textContent = tr('settings.dynamic.siteRuleSecondsHint', '这个上限需要是 3–60 之间的整数秒数');
          return;
        }
        navBudgetSave.disabled = true;
        try {
          // 站点规则与全局值一起提交：只改全局值时也把当前文本带上，
          // 免得"改了个上限"把已配好的站点规则冲掉。
          const sitesBox = byId('nav-budget-sites');
          const res = await window.nyx
            .tbNavigateTimeoutSet({ navigateTimeoutMs: seconds * 1000, sitesText: sitesBox ? sitesBox.value : undefined })
            .catch(() => null);
          if (!res || res.ok === false) {
            if (hint) hint.textContent = tr('settings.dynamic.saveFailedReason', '保存失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
            setStatus(tr('settings.dynamic.couldSaveAgentNavigation', 'agent 导航上限保存失败'), true);
            return;
          }
          navBudgetInput.value = String(Math.round(res.navigateTimeoutMs / 1000));
          if (badge) badge.textContent = tr('settings.dynamic.secondsCount', '{count} 秒', { count: Math.round(res.navigateTimeoutMs / 1000) });
          if (sitesBox && typeof res.sitesText === 'string') sitesBox.value = res.sitesText;
          const sitesHint = byId('nav-budget-sites-hint');
          const siteCount = Array.isArray(res.sites) ? res.sites.length : 0;
          if (sitesHint) {
            sitesHint.textContent = siteCount
              ? tr('settings.dynamic.siteRulesInUseDup', '已经在用 {count} 条站点规则{suffix}；最多 50 条。', { count: siteCount, suffix: res.rewritten && res.rewritten.length ? tr('settings.dynamic.rewrittenSuffix', '（{list} 写了多次，按最后一条算）', { list: res.rewritten.join('、') }) : '' })
              : tr('settings.dynamic.siteRulesEmptyHint', '还没有站点规则；最多 50 条，秒数要在 3–60 之间。');
          }
          if (hint) hint.textContent = tr('settings.dynamic.navTimeoutSaved', '已保存：agent 打开网页最多等 {example}', { example: res.example });
          setStatus(tr('settings.dynamic.agentNavigationBudget', 'agent 导航上限已保存为 {example}', { example: res.example }));
        } finally {
          navBudgetSave.disabled = false;
        }
      };
      navBudgetSave.addEventListener('click', submitNavBudget);
      navBudgetInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitNavBudget();
        }
      });
    }
  }

  /* ---------------- 更新源占用（v1.16.0） ---------------- */
  /*
     体积统计在主进程做（要读盘），这里只负责格式化与按钮。
     清理命令也由主进程返回，避免设置页把发版脚本路径写死。
  */

  // 安全基线（C2）：把「声明的运行时版本」与「机器上真正跑的版本」摆在一起
let securityBaselineWired = false;

function wireSecurityBaseline() {
  if (securityBaselineWired) return;
  securityBaselineWired = true;

  for (const btn of document.querySelectorAll('[data-advisory]')) {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.advisory;
      if (typeof window.nyx.openSecurityAdvisory !== 'function') {
        setStatus(tr('settings.dynamic.thisBuildCannotOpen', '当前内核不支持打开安全公告'), true);
        return;
      }
      const res = await window.nyx.openSecurityAdvisory({ key }).catch((err) => ({
        ok: false,
        error: err && err.message ? err.message : String(err),
      }));
      if (!res || res.ok === false) {
        setStatus(tr('settings.dynamic.couldOpenAdvisoryPage', '没能打开公告页：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }), true);
      } else {
        setStatus(tr('settings.dynamic.openedSecurityAdvisory', '已在系统浏览器打开安全公告'));
      }
    });
  }
}

async function loadSecurityBaseline() {
  wireSecurityBaseline();

  const grid = byId('security-baseline-grid');
  const badge = byId('security-baseline-badge');
  const summary = byId('security-baseline-summary');
  if (!grid) return;

  if (typeof window.nyx.securityBaseline !== 'function') {
    if (badge) badge.textContent = tr('settings.dynamic.unsupported', '不支持');
    grid.textContent = '';
    if (summary) summary.textContent = tr('settings.dynamic.unsupportedReadSecurityBaseline', '当前内核不支持读取安全基线。');
    return;
  }

  const res = await window.nyx.securityBaseline().catch((err) => ({
    ok: false,
    error: err && err.message ? err.message : String(err),
  }));

  if (!res || (res.ok === false && !Array.isArray(res.items))) {
    if (badge) {
      badge.textContent = tr('settings.dynamic.readFailed', '读取失败');
      badge.className = 'badge bad';
    }
    grid.textContent = '';
    if (summary) {
      summary.textContent = tr('settings.dynamic.readBaselineFailed', '读取安全基线失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      summary.className = 'hint is-warn';
    }
    return;
  }

  const items = Array.isArray(res.items) ? res.items : [];
  renderKvGrid(
    grid,
    items.map((item) => [
      item.label,
      item.match ? tr('settings.dynamic.matchesDeclaration', '{actual}（与声明一致）', { actual: item.actual }) : tr('settings.dynamic.declared', '{actual}（声明 {declared}）', { actual: item.actual || tr('settings.dynamic.unknownWord', '未知'), declared: item.declared || '—' }),
    ]),
  );

  if (badge) {
    badge.textContent = res.ok ? tr('settings.dynamic.consistent', '一致') : tr('settings.dynamic.differs', '有差异');
    badge.className = res.ok ? 'badge ok' : 'badge bad';
  }
  if (summary) {
    summary.textContent = res.summary || (res.ok ? tr('settings.dynamic.baselineMatch', '运行时与安全基线一致') : tr('settings.dynamic.baselineMismatch', '运行时与安全基线不一致'));
    summary.className = res.ok ? 'hint' : 'hint is-warn';
  }
}

/**
 * 安装包签名（第五轮 ②）：把 exe 的签名状态、主体、指纹、证书到期日摆出来。
 * 判级与中文说法全在主进程（src/core/signing-status.js），界面只负责显示，
 * 免得同一套规则在两边各写一遍、哪天改成两套说法。
 */
async function loadSigningStatus(force) {
  const grid = byId('signing-grid');
  const badge = byId('signing-badge');
  const summary = byId('signing-summary');
  const btn = byId('btn-signing-recheck');
  if (!grid) return;

  if (btn && !btn.dataset.wired) {
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      btn.disabled = true;
      loadSigningStatus(true).finally(() => {
        btn.disabled = false;
      });
    });
  }

  if (typeof window.nyx.signingStatus !== 'function') {
    if (badge) badge.textContent = tr('settings.dynamic.unsupported', '不支持');
    grid.textContent = '';
    if (summary) summary.textContent = tr('settings.dynamic.unsupportedReadSigning', '当前内核不支持读取签名状态。');
    return;
  }

  const res = await window.nyx.signingStatus({ force: Boolean(force) }).catch((err) => ({
    ok: false,
    error: err && err.message ? err.message : String(err),
  }));

  // 这里的语义：`ok:false` 有两种情况——"读不出来"（level=unknown）
  // 和"读出来了，但没签名/签名过期"（level=unsigned/expired）。后者是个确定的答案，
  // 不能当成读取失败，否则界面会对着一个未签名的包说"读不出签名"。
  const level = res && typeof res.level === 'string' ? res.level : '';
  if (!res || level === '' || level === 'unknown') {
    if (badge) {
      badge.textContent = tr('settings.dynamic.cannotRead', '读不出');
      badge.className = 'badge bad';
    }
    renderKvGrid(grid, [[tr('settings.dynamic.conclusion', '结论'), (res && res.label) || tr('settings.dynamic.cannotReadSignature2', '读不出签名')]]);
    if (summary) {
      summary.textContent = (res && res.error) || tr('settings.dynamic.cannotReadSignature', '读不出这个可执行文件的签名。');
      summary.className = 'hint is-warn';
    }
    return;
  }

  const facts = Array.isArray(res.facts) ? res.facts : [];
  renderKvGrid(grid, [
    ...facts.map((item) => [item.label, item.value]),
    [tr('settings.dynamic.file', '文件'), res.executable || '—'],
    [tr('settings.dynamic.runForm', '运行形态'), res.packaged ? tr('settings.dynamic.installedBuild', '安装版') : tr('settings.dynamic.runningSourceInstalled', '开发运行（不是安装包）')],
  ]);

  if (badge) {
    const good = res.level === 'valid';
    const warn = res.level === 'expiring';
    badge.textContent = res.label || tr('settings.dynamic.unknownWord', '未知');
    badge.className = `badge ${good ? 'ok' : warn ? 'warn' : 'bad'}`;
  }
  if (summary) {
    summary.textContent = res.message || '';
    const bad = res.level !== 'valid' && res.level !== 'expiring';
    summary.className = bad ? 'hint is-warn' : 'hint';
  }
}

/**
 * 夜间安装器 e2e 的最近一次结果（第八轮 ③）。
 * 只读：跑一次要管理员权限、十几分钟，还会动真实安装目录，所以界面不提供"现在就跑"。
 */
async function loadNightlyStatus() {
  const grid = byId('nightly-grid');
  const badge = byId('nightly-badge');
  const summary = byId('nightly-summary');
  const btn = byId('btn-nightly-refresh');
  if (!grid) return;

  if (btn && !btn.dataset.wired) {
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      btn.disabled = true;
      loadNightlyStatus().finally(() => {
        btn.disabled = false;
      });
    });
  }

  if (typeof window.nyx.nightlyStatus !== 'function') {
    if (badge) {
      badge.textContent = tr('settings.dynamic.unsupported', '不支持');
      badge.className = 'badge';
    }
    grid.textContent = '';
    if (summary) {
      summary.textContent = tr('settings.dynamic.unsupportedReadNightlyE2e', '当前内核不支持读取夜间 e2e 结果。');
      summary.className = 'hint';
    }
    return;
  }

  const res = await window.nyx.nightlyStatus().catch((err) => ({
    ok: false,
    level: 'unknown',
    label: tr('settings.dynamic.cannotRead', '读不出'),
    text: tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: err && err.message ? err.message : String(err) }),
    rows: [],
  }));

  const level = res && typeof res.level === 'string' ? res.level : 'unknown';
  const rows = Array.isArray(res && res.rows) ? res.rows : [];
  if (rows.length) {
    renderKvGrid(grid, rows.map((item) => [item.label, item.value]));
  } else {
    grid.textContent = '';
  }
  if (badge) {
    badge.textContent = (res && res.label) || tr('settings.dynamic.unknownWord', '未知');
    badge.className = `badge ${level === 'pass' ? 'ok' : level === 'never' || level === 'stale' ? 'warn' : 'bad'}`;
  }
  if (summary) {
    summary.textContent = (res && res.text) || '';
    summary.className = level === 'pass' ? 'hint' : 'hint is-warn';
  }

  // 计划任务那一段（第九轮 ②）：读状态、改时间、删任务。跑一次 e2e 仍然不给按钮。
  const taskStatus = byId('nightly-task-status');
  if (typeof window.nyx.nightlyTask === 'function') {
    const task = await window.nyx.nightlyTask().catch((err) => ({
      ok: false,
      schedulable: false,
      text: tr('settings.dynamic.couldReadScheduledTask', '读取计划任务失败：{message}', { message: err && err.message ? err.message : String(err) }),
    }));
    renderNightlyTask(task);
  } else if (taskStatus) {
    taskStatus.textContent = tr('settings.dynamic.unsupportedScheduledTasks', '当前内核不支持管理计划任务。');
    taskStatus.className = 'hint';
  }
  wireNightlyTask();
}

/** 把计划任务的现状画出来：能不能管（安装版不能）、有没有注册、下次什么时候跑 */
function renderNightlyTask(task) {
  const statusLine = byId('nightly-task-status');
  const timeInput = byId('nightly-time');
  const registerBtn = byId('btn-nightly-register');
  const removeBtn = byId('btn-nightly-remove');
  const schedulable = Boolean(task && task.schedulable);
  if (registerBtn) registerBtn.disabled = !schedulable;
  if (removeBtn) removeBtn.disabled = !schedulable;
  if (timeInput) {
    timeInput.disabled = !schedulable;
    if (task && task.defaultTime && !timeInput.value) timeInput.value = task.defaultTime;
  }
  if (!statusLine) return;
  const parts = [];
  if (task && task.text) parts.push(task.text);
  if (!schedulable && task && task.schedulableError) parts.push(task.schedulableError);
  statusLine.textContent = parts.join(' ') || tr('settings.dynamic.cannotReadSchedState', '读不出计划任务的状态。');
  statusLine.className = schedulable ? 'hint' : 'hint is-warn';
}

/** 两个按钮只绑一次；注册 / 删除之后都以主进程复核过的那句话为准 */
function wireNightlyTask() {
  const registerBtn = byId('btn-nightly-register');
  const removeBtn = byId('btn-nightly-remove');
  const timeInput = byId('nightly-time');
  const statusLine = byId('nightly-task-status');
  const setStatus = (text, ok) => {
    if (!statusLine) return;
    statusLine.textContent = text;
    statusLine.className = ok ? 'hint' : 'hint is-warn';
  };

  if (registerBtn && !registerBtn.dataset.wired) {
    registerBtn.dataset.wired = '1';
    registerBtn.addEventListener('click', async () => {
      if (typeof window.nyx.nightlyTaskSet !== 'function') {
        setStatus(tr('settings.dynamic.thisBuildCannotRegister', '当前内核不支持注册计划任务。'), false);
        return;
      }
      const time = (timeInput && timeInput.value.trim()) || '';
      registerBtn.disabled = true;
      setStatus(tr('settings.dynamic.registering', '正在注册…'), true);
      const res = await window.nyx
        .nightlyTaskSet({ time, elevated: false })
        .catch((err) => ({ ok: false, text: tr('settings.dynamic.registrationFailed', '注册失败：{message}', { message: err && err.message ? err.message : String(err) }) }));
      registerBtn.disabled = false;
      setStatus((res && res.text) || tr('settings.dynamic.registrationResultUnknown', '注册结果未知。'), Boolean(res && res.ok));
      if (res && res.ok && timeInput) timeInput.value = res.time || time;
      await loadNightlyStatus();
    });
  }

  if (removeBtn && !removeBtn.dataset.wired) {
    removeBtn.dataset.wired = '1';
    removeBtn.addEventListener('click', async () => {
      if (typeof window.nyx.nightlyTaskRemove !== 'function') {
        setStatus(tr('settings.dynamic.thisBuildCannotRemove', '当前内核不支持删除计划任务。'), false);
        return;
      }
      removeBtn.disabled = true;
      setStatus(tr('settings.dynamic.removing', '正在删除…'), true);
      const res = await window.nyx
        .nightlyTaskRemove()
        .catch((err) => ({ ok: false, text: tr('settings.dynamic.couldDelete', '删除失败：{error}', { error: err && err.message ? err.message : String(err) }) }));
      removeBtn.disabled = false;
      setStatus((res && res.text) || tr('settings.dynamic.removalResultUnknown', '删除结果未知。'), Boolean(res && res.ok));
      await loadNightlyStatus();
    });
  }
}

async function loadFootprint() {
    const grid = byId('update-footprint-grid');
    const badge = byId('footprint-badge');
    const paths = byId('footprint-paths');
    if (!grid) return;

    if (typeof window.nyx.updateFootprint !== 'function') {
      if (badge) badge.textContent = tr('settings.dynamic.unsupported', '不支持');
      grid.textContent = '';
      if (paths) paths.textContent = tr('settings.dynamic.unsupportedReadUpdatesUsage', '当前内核不支持读取更新源占用。');
      return;
    }

    const res = await window.nyx.updateFootprint().catch(() => null);
    if (!res || res.ok === false) {
      if (badge) badge.textContent = tr('settings.dynamic.readFailed', '读取失败');
      grid.textContent = '';
      if (paths) paths.textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }

    const updates = res.updates || {};
    const archive = res.archive || {};
    const versions = Array.isArray(res.archiveVersions) ? res.archiveVersions.length : 0;
    const archiveDetail = versions ? tr('settings.dynamic.foldersArchivedVersions', '{dirs} 个目录 · {versions} 个历史版本', { dirs: archive.dirs || 0, versions: versions }) : tr('settings.dynamic.folders', '{dirs} 个目录', { dirs: archive.dirs || 0 });
    renderKvGrid(grid, [
      [tr('settings.dynamic.updateSource', '更新源'), tr('settings.dynamic.files', '{bytes}（{files} 个文件）', { bytes: formatBytes(updates.bytes), files: updates.files || 0 })],
      [tr('settings.dynamic.archive', '留档'), `${formatBytes(archive.bytes)}（${archiveDetail}）`],
      [tr('settings.dynamic.total', '合计'), formatBytes(res.total)],
    ]);
    if (badge) badge.textContent = formatBytes(res.total);
    if (paths) {
      paths.textContent = tr('settings.dynamic.updatesSourceLine', '更新源：{path}', { path: updates.path || '—' }) + '\n' + tr('settings.dynamic.archiveLine', '留档：{path}', { path: archive.path || '—' });
    }
    renderDeltaReport(res.delta || null, res.deltaFreshness || null);
  }

  /**
   * 把「上次量的差分命中率」画进卡片（没量过就说明怎么量，不假装有数字）。
   * `freshness` 由主进程算好一并带回来：判定只在一处，界面不自己再判一遍——
   * 否则"刚量完"和"打开卡片时读到的"会出现两套口径。
   */
  function renderDeltaReport(report, freshness) {
    const grid = byId('delta-grid');
    const text = byId('delta-text');
    if (!grid || !text) return;
    const fresh = freshness || null;
    if (!report) {
      grid.textContent = '';
      text.className = 'hint';
      text.textContent =
        (fresh && fresh.text) ||
        tr('settings.dynamic.diffRateNotMeasured', '差分命中率还没量过：点下面的「重新量一次」，用留档里的上一版和更新源里的当前版本量一遍。');
      return;
    }
    if (report.ok === false) {
      grid.textContent = '';
      text.className = 'hint is-warn';
      text.textContent = (fresh && fresh.text) || tr('settings.dynamic.lastMeasureFailedDetail', '上次没量成：{reason}', { reason: report.error || tr('settings.dynamic.unknownReason', '未知原因') });
      return;
    }
    renderKvGrid(grid, [
      [tr('settings.dynamic.hitRate', '命中率'), report.hitRateText || '—'],
      [tr('settings.dynamic.blockSizeBlocks', '块大小 / 块数'), tr('settings.dynamic.blocks', '{blockSize} · {blocks} 块', { blockSize: formatBytes(report.blockSize), blocks: report.blocks })],
      [tr('settings.dynamic.baselineTarget', '基线 → 目标'), `${(report.base && report.base.version) || '？'} → ${(report.target && report.target.version) || '？'}`],
    ]);
    // 过期的数字比没有数字更容易误导：这时候整段标成提醒色，而不是继续用"能走差分"的绿
    const stale = Boolean(fresh && fresh.needsRemeasure);
    text.className = stale ? 'hint is-warn' : report.level === 'diff' ? 'hint is-ok' : 'hint';
    text.textContent = report.text || '';
    if (report.at) {
      text.textContent += tr('settings.dynamic.measuredAtSuffix', '（{time} 实测）', { time: new Date(report.at).toLocaleString('zh-CN') });
    }
    if (fresh && fresh.text) text.textContent += `\n${fresh.text}`;
  }

  const footprintOpen = byId('btn-footprint-open');
  if (footprintOpen) {
    footprintOpen.addEventListener('click', async () => {
      const hint = byId('footprint-hint');
      if (typeof window.nyx.updateOpenSource !== 'function') {
        if (hint) hint.textContent = tr('settings.dynamic.unsupportedOpenUpdatesFolder', '当前内核不支持打开更新源文件夹。');
        return;
      }
      footprintOpen.disabled = true;
      try {
        const res = await window.nyx.updateOpenSource().catch(() => null);
        if (!res || res.ok === false) {
          if (hint) hint.textContent = tr('settings.dynamic.openFailedDetail', '打开失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          setStatus(tr('settings.dynamic.couldOpenUpdateSource', '打开更新源文件夹失败'), true);
          return;
        }
        if (hint) hint.textContent = tr('settings.dynamic.openedInFileManager', '已在文件管理器中打开：{path}', { path: res.path });
        setStatus(tr('settings.dynamic.updateSourceFolderOpened', '已打开更新源文件夹'));
      } finally {
        footprintOpen.disabled = false;
      }
    });
  }

  const footprintCopy = byId('btn-footprint-copy');
  if (footprintCopy) {
    footprintCopy.addEventListener('click', async () => {
      const hint = byId('footprint-hint');
      if (typeof window.nyx.updateCopyCleanCommand !== 'function') {
        if (hint) hint.textContent = tr('settings.dynamic.unsupportedCopyCleanup', '当前内核不支持复制清理命令。');
        return;
      }
      footprintCopy.disabled = true;
      try {
        const res = await window.nyx.updateCopyCleanCommand().catch(() => null);
        if (!res) {
          if (hint) hint.textContent = tr('settings.dynamic.copyFailedNoResponse', '复制失败：主进程没有响应');
          return;
        }
        // 失败时主进程也会带回命令原文，照常显示出来，用户还能手动复制
        if (res.ok === false) {
          if (hint) {
            hint.textContent = tr('settings.dynamic.copyCleanupFailed', '复制失败：{reason}{command}', { reason: res.error || tr('settings.dynamic.unknownReason', '未知原因'), command: res.command ? '\n' + res.command : '' });
          }
          setStatus(tr('settings.dynamic.couldCopyCleanupCommand', '复制清理命令失败'), true);
          return;
        }
        if (hint) hint.textContent = tr('settings.dynamic.cleanupCopied', '已复制清理命令（在发版机项目根目录执行）：{command}', { command: res.command ? '\n' + res.command : '' });
        setStatus(tr('settings.dynamic.cleanupCommandCopiedClipboard', '清理命令已复制到剪贴板'));
      } finally {
        footprintCopy.disabled = false;
      }
    });
  }

  const deltaCheck = byId('btn-delta-check');
  if (deltaCheck && !deltaCheck.dataset.wired) {
    deltaCheck.dataset.wired = '1';
    deltaCheck.addEventListener('click', async () => {
      if (typeof window.nyx.updateDeltaCheck !== 'function') {
        setStatus(tr('settings.dynamic.thisBuildCannotMeasure', '当前内核不支持实测差分命中率'), true);
        return;
      }
      const hint = byId('delta-text');
      deltaCheck.disabled = true;
      if (hint) {
        hint.className = 'hint';
        hint.textContent = tr('settings.dynamic.measureIntro', '正在量：要把两个安装包各切一遍块，可能要十几秒，别关窗口。');
      }
      try {
        const res = await window.nyx.updateDeltaCheck({}).catch(() => null);
        if (!res) {
          if (hint) {
            hint.className = 'hint is-warn';
            hint.textContent = tr('settings.dynamic.measureFailedNoResponse', '实测失败：主进程没有响应。');
          }
          setStatus(tr('settings.dynamic.measuringDeltaHitRate', '实测差分命中率失败'), true);
          return;
        }
        renderDeltaReport(res, res.freshness || null);
        setStatus(res.ok === false ? tr('settings.dynamic.theMeasurementFailedReason', '实测差分失败，原因见卡片') : tr('settings.dynamic.deltaHitRateUpdated', '差分命中率已更新'), res.ok === false);
      } finally {
        deltaCheck.disabled = false;
      }
    });
  }

  async function toggleExtension(item) {
    const next = !item.enabled;
    const res = await runExtAction(next ? tr('settings.dynamic.enableExtension', '启用扩展') : tr('settings.dynamic.disableExtension', '停用扩展'), () =>
      window.nyx.toggleExtension({ id: item.id, enabled: next }),
    );
    if (!res) return;

    if (res.loadError) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extEnabledLoadFailed', '「{name}」已启用，但装载失败：{error}', { name: item.name, error: res.loadError });
    } else {
      byId('ext-import-hint').textContent = next
        ? tr('settings.dynamic.extEnabledReloadNeeded', '「{name}」已启用，刷新页面后在该页生效。', { name: item.name })
        : tr('settings.dynamic.extDisabledReloadNote', '「{name}」已停用，当前已打开的页面刷新后不再注入。', { name: item.name });
    }
    setStatus(tr('settings.dynamic.extension', '扩展已{detail}：{name}', { detail: next ? tr('settings.dynamic.enabledShort', '启用') : tr('settings.dynamic.disabledShort', '停用'), name: item.name }));
  }

  async function removeExtension(item) {
    const res = await runExtAction(tr('settings.dynamic.deleteExtension', '删除扩展'), () => window.nyx.removeExtension({ id: item.id }));
    if (!res) return;
    byId('ext-import-hint').textContent = tr('settings.dynamic.extRemovedFromStore', '「{name}」已从扩展仓库删除。', { name: item.name });
    setStatus(tr('settings.dynamic.extensionDeleted', '扩展已删除：{name}', { name: item.name }));
  }

  byId('btn-ext-add-dir').addEventListener('click', async () => {
    const res = await runExtAction(tr('settings.dynamic.importExtensionFolder', '导入扩展目录'), () => window.nyx.addExtensionFromDir());
    if (!res) return;

    const name = res.extension ? res.extension.name : tr('settings.dynamic.extFallback', '扩展');
    if (res.loadError) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extCopiedLoadFailed', '「{name}」已复制进扩展仓库，但装载失败：{error}', { name, error: res.loadError });
    } else if (res.reloadHint) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extDirImportedEnabledReload', '「{name}」已导入并启用，点「刷新全部标签」让它在当前页面生效。', { name });
    } else {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extImportedNoInjection', '「{name}」已导入并启用（该扩展不注入页面，无需刷新标签）。', { name });
    }
    setStatus(`${res.updated ? tr('settings.dynamic.extensionsUpdated', '扩展已更新') : tr('settings.dynamic.extensionsImported', '扩展已导入')}：${name}`);
  });

  byId('btn-ext-add-crx').addEventListener('click', async () => {
    const res = await runExtAction(tr('settings.dynamic.importExtensionPackage', '导入扩展包'), () => window.nyx.addExtensionFromCrx());
    if (!res) return;

    const name = res.extension ? res.extension.name : tr('settings.dynamic.extFallback', '扩展');
    if (res.loadError) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extUnpackedLoadFailed', '「{name}」已从安装包解出并入库，但装载失败：{error}', { name, error: res.loadError });
    } else if (res.reloadHint) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extImportedEnabledReload', '「{name}」已从安装包导入并启用，点「刷新全部标签」让它在当前页面生效。', { name });
    } else {
      byId('ext-import-hint').textContent = tr('settings.dynamic.extImportedEnabled', '「{name}」已从安装包导入并启用。', { name });
    }
    setStatus(tr('settings.dynamic.extensionsImported2', '扩展已导入：{name}', { name: name }));
  });

  byId('btn-ext-reload').addEventListener('click', async () => {
    const res = await runExtAction(tr('settings.dynamic.reloadExtensions', '重新装载扩展'), () => window.nyx.reloadExtensions());
    if (!res) return;
    byId('ext-import-hint').textContent = tr('settings.dynamic.reloadAllDone', '全部重新装载完成：成功 {loaded}/{total} 个。', { loaded: res.loaded, total: res.total });
    setStatus(tr('settings.dynamic.extensionsReloaded', '扩展重新装载：{loaded}/{total}', { loaded: res.loaded, total: res.total }));
  });

  byId('btn-ext-reload-tabs').addEventListener('click', async () => {
    const res = await window.nyx.reloadTabsForExtensions();
    if (!res || !res.ok) {
      byId('ext-import-hint').textContent = tr('settings.dynamic.refreshTabsFailed', '刷新标签失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      setStatus(tr('settings.dynamic.couldRefreshTabs', '刷新标签失败'));
      return;
    }
    byId('ext-import-hint').textContent = tr('settings.dynamic.refreshedTabsHint', '已刷新 {count} 个标签，扩展内容脚本开始注入。', { count: res.reloaded });
    setStatus(tr('settings.dynamic.refreshedTabs', '已刷新 {reloaded} 个标签', { reloaded: res.reloaded }));
  });

  byId('btn-ext-open-store').addEventListener('click', async () => {
    const res = await window.nyx.openExtensionStore();
    if (!res || !res.ok) {
      setStatus(tr('settings.dynamic.couldOpenExtensionStore', '打开扩展仓库失败：{error}', { error: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') }));
      return;
    }
    setStatus(tr('settings.dynamic.extensionStoreOpenedFile', '已在文件管理器中打开扩展仓库'));
  });

  byId('btn-ext-refresh').addEventListener('click', () => loadExtensions(tr('settings.dynamic.extensionListRefreshed', '扩展清单已刷新')));

  async function loadHardware() {
    const badge = byId('hw-badge');
    const body = byId('hw-body');
    if (!body || !badge) return;
    try {
      const res = await window.nyx.getHardwareStatus();
      if (!res || !res.ok) throw new Error((res && res.error) || tr('settings.dynamic.probeFailedBadge', '探测失败'));
      badge.textContent = tr('settings.dynamic.probed', '已探测');
      body.textContent = '';

      // GPU 区块
      const gpuHead = document.createElement('div');
      gpuHead.className = 'set-row-title';
      gpuHead.textContent = tr('settings.dynamic.gpuHardwareAccel', 'GPU 硬件加速');
      body.appendChild(gpuHead);

      const gpuLine = document.createElement('p');
      gpuLine.className = 'hw-line';
      if (res.gpu && res.gpu.available) {
        const features = Object.entries(res.gpu.features || {})
          .filter(([, on]) => on)
          .map(([name]) => name);
        const featText = features.length ? features.join(' / ') : tr('settings.dynamic.compositionEffect', '合成未生效');
        gpuLine.textContent = tr('settings.dynamic.gpuDeviceLine', '{device}{driver} · {features}', {
          device: res.gpu.device,
          driver: res.gpu.driverVersion ? tr('settings.dynamic.driverSuffix', '（驱动 {version}）', { version: res.gpu.driverVersion }) : '',
          features: featText,
        });
        gpuLine.classList.add(res.gpu.accelerated ? 'hw-ok' : 'hw-bad');
      } else {
        gpuLine.textContent = tr('settings.dynamic.noGpuInfo', '未取到 GPU 信息。');
        gpuLine.classList.add('hw-bad');
      }
      body.appendChild(gpuLine);
    } catch (err) {
      badge.textContent = tr('settings.dynamic.probeFailedBadge', '探测失败');
      body.textContent = tr('settings.dynamic.hwProbeFailedDetail', '硬件探测失败：{reason}', { reason: err.message });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 下载：保存位置 / 下载前询问                                          */
  /* ------------------------------------------------------------------ */

  async function loadDownloadPrefs() {
    const res = await window.nyx.getUiPrefs();
    const ui = res && res.ui ? res.ui : null;
    if (!ui) return;
    const dir = ui.downloadDir || '';
    const dirInput = byId('download-dir');
    if (dirInput) dirInput.value = dir;
    const ask = byId('pref-download-ask');
    if (ask) ask.checked = ui.downloadAsk !== false;
  }

  function bindDownloadPrefs() {
    const pick = byId('btn-download-pick');
    if (pick) {
      pick.addEventListener('click', async () => {
        const res = await window.nyx.pickDownloadDir();
        if (!res || !res.ok) return;
        byId('download-dir').value = res.path;
        byId('download-hint').textContent = tr('settings.dynamic.pathSelectedApply', '已选择：{path}，点「应用」后生效。', { path: res.path });
      });
    }

    const open = byId('btn-download-open');
    if (open) {
      open.addEventListener('click', () => {
        window.nyx.openDownloadDir();
      });
    }

    const apply = byId('btn-download-apply');
    if (apply) {
      apply.addEventListener('click', async () => {
        const dir = (byId('download-dir').value || '').trim();
        const ask = byId('pref-download-ask').checked;
        const res = await window.nyx.setUiPref('downloadDir', dir);
        if (!res || !res.ok) {
          byId('download-hint').textContent = tr('settings.dynamic.saveDirFailed', '保存目录失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          setStatus(tr('settings.dynamic.couldSaveDownloadSettings', '下载设置保存失败'));
          return;
        }
        const res2 = await window.nyx.setUiPref('downloadAsk', ask);
        if (!res2 || !res2.ok) {
          byId('download-hint').textContent = tr('settings.dynamic.askSaveFailed', '询问开关保存失败：{reason}', { reason: (res2 && res2.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          setStatus(tr('settings.dynamic.couldSaveDownloadSettings', '下载设置保存失败'));
          return;
        }
        uiPrefs = res2.ui;
        byId('download-hint').textContent = tr('settings.dynamic.downloadApplied', '已应用：{where}，{how}。', { where: dir ? tr('settings.dynamic.saveToDir', '保存到 {dir}', { dir }) : tr('settings.dynamic.followSystemDownloadDir', '跟随系统下载目录'), how: ask ? tr('settings.dynamic.askBeforeSave', '下载前询问位置') : tr('settings.dynamic.silentSave', '静默保存') });
        setStatus(tr('settings.dynamic.downloadSettingsSaved', '下载设置已保存'));
      });
    }

    const reset = byId('btn-download-reset');
    if (reset) {
      reset.addEventListener('click', async () => {
        const res = await window.nyx.setUiPref('downloadDir', '');
        if (!res || !res.ok) {
          byId('download-hint').textContent = tr('settings.dynamic.restoreDefaultsFailed', '恢复默认失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          return;
        }
        const res2 = await window.nyx.setUiPref('downloadAsk', true);
        if (!res2 || !res2.ok) return;
        uiPrefs = res2.ui;
        byId('download-dir').value = '';
        byId('pref-download-ask').checked = true;
        byId('download-hint').textContent = tr('settings.dynamic.downloadDefaultsRestored', '已恢复默认：跟随系统下载目录，下载前询问位置。');
        setStatus(tr('settings.dynamic.downloadSettingsRestored', '下载设置已恢复默认'));
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */

  /**
   * 带超时的初始化步骤（清单 D3 顺手修）：失败或超时都只记一条警告，
   * 绝不让"一件小事没回来"变成"整页功能静默消失"。
   */
  async function settleInit(label, timeoutMs, fn) {
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve().then(fn),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            console.warn(`[Nyx] ${label}在 ${timeoutMs}ms 内没有返回，先跳过它继续初始化。`);
            resolve();
          }, timeoutMs);
        }),
      ]);
    } catch (err) {
      console.warn(`[Nyx] ${label}加载失败，继续初始化：`, err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 只体检、不动手。
   *
   * v1.12～1.17.17 这段时间里 settings.html 的面板开闭标签是不配平的，浏览器解析时
   * 会把 8 个面板踢出 main、把 9 张卡片挤到面板外面，于是"点结构图右侧不动"。
   * 当时用 normalizePanels()+CARD_HOME 在运行时搬家兜住界面。标记层已经修好
   * （section 开闭配平、卡片各自待在自己的分区里），所以这里只留一条体检：
   * 真出了结构问题要**叫出来**，而不是悄悄搬走——搬家会让"坏掉"永远没人知道。
   */
  function auditPanels() {
    const main = document.querySelector('.settings-main');
    if (!main) {
      console.warn('[Nyx] 设置页找不到内容区 .settings-main，所有分区都无法切换。');
      return [];
    }
    const stray = Array.from(document.querySelectorAll('.sec-panel')).filter(
      (panel) => panel.parentElement !== main
    );
    if (stray.length) {
      const names = stray.map((panel) => panel.dataset.sec || tr('settings.dynamic.unknown', '(未知)')).join('、');
      console.warn(`[Nyx] 有 ${stray.length} 个分区面板不在内容区里（${names}）：设置页标记结构坏了，请报这个现象。`);
    }
    return stray;
  }

  /* ------------------------------------------------------------------ */
  /* 隐私闲置自动关闭（1.22 M3 T3.5）                                     */
  /* ------------------------------------------------------------------ */

  /** 是否已经绑过事件（切分区只渲染不重复绑） */
  let privacyIdleWired = false;

  /** 选项与状态文案都跟着语言走：数字档位没必要在 HTML 里写死两份文案 */
  function idleCloseOptionLabel(minutes) {
    return minutes === '0'
      ? tr('settings.body.idleCloseOff', '不自动关闭')
      : tr('settings.body.idleCloseMinutes', '{n} 分钟', { n: minutes });
  }

  function renderPrivacyIdleClose(prefs) {
    const select = byId('privacy-idle-close');
    const badge = byId('privacy-idle-badge');
    const status = byId('privacy-idle-status');

    const raw = prefs && prefs.privacyIdleCloseMinutes;
    const minutes = ['0', '5', '15', '30', '60'].includes(String(raw)) ? String(raw) : '15';
    if (select) select.value = minutes;

    if (badge) {
      badge.textContent = minutes === '0'
        ? tr('settings.dynamic.idleCloseOff', '已关闭')
        : tr('settings.body.idleCloseMinutes', '{n} 分钟', { n: minutes });
    }

    if (status) {
      status.textContent = minutes === '0'
        ? tr('settings.dynamic.idleCloseStatusOff', '不会自动关闭：隐私模式会一直开到你手动退出。')
        : tr('settings.dynamic.idleCloseStatus', '隐私模式闲置 {n} 分钟没有任何操作就自动退出；正在下载或页面正在放声音时不会关。', { n: minutes });
      status.classList.toggle('is-ok', minutes !== '0');
    }
  }

  async function loadPrivacyIdleClose() {
    const select = byId('privacy-idle-close');
    if (!select || !window.nyx.getUiPrefs) return;

    for (const option of select.querySelectorAll('option[data-idle-min]')) {
      option.textContent = idleCloseOptionLabel(option.getAttribute('data-idle-min'));
    }

    try {
      const res = await window.nyx.getUiPrefs();
      uiPrefs = res && res.ui ? res.ui : uiPrefs;
      renderPrivacyIdleClose(uiPrefs);
    } catch (err) {
      const status = byId('privacy-idle-status');
      if (status) status.textContent = tr('settings.dynamic.idleCloseReadFailed', '读取闲置关闭设置失败：{reason}', { reason: err.message });
    }

    if (!privacyIdleWired) wirePrivacyIdleClose();
  }

  function wirePrivacyIdleClose() {
    const select = byId('privacy-idle-close');
    if (!select) return;
    privacyIdleWired = true;

    select.addEventListener('change', async () => {
      const value = String(select.value);
      // 复用统一的保存通道：失败时它自己会把真实值拉回来并给出原因
      await saveUiPref('privacyIdleCloseMinutes', value);
      renderPrivacyIdleClose(uiPrefs);

      const status = byId('privacy-idle-status');
      const stored = uiPrefs && String(uiPrefs.privacyIdleCloseMinutes);
      if (!status || stored !== value) return;
      status.textContent = value === '0'
        ? tr('settings.dynamic.idleCloseSavedOff', '已保存：不会自动关闭。')
        : tr('settings.dynamic.idleCloseSaved', '已保存：隐私模式闲置 {n} 分钟没操作就自动退出。', { n: value });
    });
  }

  async function init() {
    bindScrollMemory();
    // 折叠只依赖界面偏好，所以先把偏好等到手、立刻增强卡片，再让另外两件慢慢来。
    // （硬件探测在部分驱动/远程会话下会挂住；把它排在折叠前面就等于"一颗钉子钉住整页"。）
    await settleInit('界面偏好', 8000, loadUiPrefs);
    // 接入方式（清单 B2）：与界面偏好同批，失败不挡住折叠增强——词条没到手就还是 HTML 里的兜底中文
    settleInit('接入方式', 8000, loadNetIdentity);
    // 快捷键（1.22 M3）：单独一份状态，读不到只影响这张卡自己的提示
    settleInit('快捷键', 8000, loadShortcuts);
    // 隐私闲置自动关闭（1.22 M3 T3.5）：一张卡自己的状态，读不到只影响它的提示
    settleInit('闲置自动关闭', 8000, loadPrivacyIdleClose);
    wireNetIdentity();
    auditPanels();
    setupCardFolding();
    // 结构图：入口先画出来，用户一进来就能点（不依赖任何网络/硬件信息）
    setupMindmap();
    // 这两件不影响折叠，失败也只是少了版本号/硬件信息，放在后台各自跑
    settleInit('应用信息', 8000, loadAppInfo);
    settleInit('硬件信息', 8000, loadHardware);
    await loadStartupPrefs();
    bindDownloadPrefs();
    await loadDownloadPrefs();
    // 首次进入也要恢复（窗口重开时回到上次停留的位置）；若用户在初始化期间已切走则不干预
    if (activeSection === initialSection) restoreScroll(activeSection);
    setStatus(tr('settings.dynamic.settingsReady', '设置已就绪'));
    // 更新状态不依赖进入分区：后台推送也要能实时落到界面上
    refreshUpdateStatus();
  }

  // 主窗口切换模式等操作会推送新状态，这里同步界面偏好（顶栏显隐是全局项）
  window.nyx.onState((snapshot) => {
    const ui = snapshot && snapshot.ui ? snapshot.ui : null;
    if (!ui) return;
    uiPrefs = ui;
    const badge = byId('pref-show-link-badge');
    const toggle = byId('pref-show-mode-switch');
    if (badge) badge.checked = ui.showLinkBadge !== false;
    if (toggle) toggle.checked = ui.showModeSwitch !== false;
  });

  /* ---------------- agent 审计面与急停（清单 D） ---------------- */

  let agentWired = false;

  /** 从筛选控件收集条件；空值不传，免得后端把空串当成真的过滤条件 */
  function collectAgentFilters() {
    const out = { limit: 200 };
    const type = byId('agent-filter-type');
    const decision = byId('agent-filter-decision');
    const site = byId('agent-filter-site');
    const keyword = byId('agent-filter-keyword');
    const failed = byId('agent-filter-failed');
    if (type && type.value) out.type = type.value;
    if (decision && decision.value) out.decision = decision.value;
    if (site && site.value.trim()) out.site = site.value.trim();
    if (keyword && keyword.value.trim()) out.keyword = keyword.value.trim();
    if (failed && failed.checked) out.ok = false;
    return out;
  }

  function buildAgentRow(row) {
    const el = document.createElement('div');
    el.className = 'agent-row';
    if (row.ok === false) el.classList.add('is-failed');
    el.dataset.auditId = row.id || '';

    const time = document.createElement('span');
    time.className = 'agent-time';
    time.textContent = row.time || '—';
    el.appendChild(time);

    const type = document.createElement('span');
    type.className = 'agent-type';
    type.textContent = row.typeLabel || row.type || '—';
    el.appendChild(type);

    const decision = document.createElement('span');
    decision.className = `agent-decision is-${row.decision || 'allow'}`;
    decision.textContent = row.decisionLabel || row.decision || '—';
    el.appendChild(decision);

    const result = document.createElement('span');
    result.className = 'agent-result';
    const where = row.site ? `${row.site} · ` : '';
    const target = row.target ? ` → ${row.target}` : '';
    result.textContent = row.ok === false
      ? where + tr('settings.dynamic.agentResultFailed', '{reason}', { reason: row.error || tr('settings.dynamic.failedWord', '失败') }) + target
      : where + tr('settings.dynamic.agentResultOk', '成功') + target;
    result.title = result.textContent;
    el.appendChild(result);

    const ms = document.createElement('span');
    ms.className = 'agent-ms';
    ms.textContent = row.elapsedMs ? `${row.elapsedMs} ms` : '—';
    el.appendChild(ms);

    const params = document.createElement('div');
    params.className = 'agent-params';
    const parts = [tr('settings.dynamic.stage', '阶段 {stage}', { stage: row.stageLabel || row.stage || '—' })];
    if (row.paramsText) parts.push(row.paramsText);
    if (row.code) parts.push(tr('settings.dynamic.code', '码 {code}', { code: row.code }));
    if (row.rule) parts.push(tr('settings.dynamic.rule', '规则 {rule}', { rule: row.rule }));
    params.textContent = parts.join(' · ');
    el.appendChild(params);

    return el;
  }

  async function loadAgentStatus() {
    if (!window.nyx.agentStatus) return;
    try {
      const status = await window.nyx.agentStatus();
      const badge = byId('agent-badge');
      const hint = byId('agent-stop-status');
      const stopBtn = byId('btn-agent-stop');
      const resumeBtn = byId('btn-agent-resume');
      const stopped = Boolean(status && status.stopped);
      if (badge) {
        badge.textContent = stopped ? tr('settings.dynamic.stopped', '已停止') : tr('settings.dynamic.runningNow', '运行中');
        badge.className = `badge ${stopped ? 'bad' : 'ok'}`;
      }
      if (hint) {
        const shortcut = (status && status.stopShortcut) || '';
        hint.textContent = stopped
          ? tr('settings.dynamic.stoppedLine', '已停止：{reason}。恢复后动作会照常走权限判定与人工确认。', { reason: (status && status.stopReason) || tr('settings.dynamic.manualStop', '手动停止') })
          : tr('settings.dynamic.notStoppedHint', '当前没有停止。全局热键 {shortcut}，也可以点上面的按钮。', { shortcut });
        hint.className = stopped ? 'hint is-warn' : 'hint';
      }
      if (stopBtn) stopBtn.disabled = stopped;
      if (resumeBtn) resumeBtn.disabled = !stopped;
    } catch (err) {
      const hint = byId('agent-stop-status');
      if (hint) {
        hint.textContent = tr('settings.dynamic.readStopStateFailed', '读取急停状态失败：{reason}', { reason: err && err.message ? err.message : err });
        hint.className = 'hint is-warn';
      }
    }
  }

  async function loadAgentAudit() {
    const list = byId('agent-audit-list');
    const empty = byId('agent-audit-empty');
    const count = byId('agent-audit-count');
    const status = byId('agent-audit-status');
    if (!window.nyx.agentAudit) {
      if (status) status.textContent = tr('settings.dynamic.unsupportedReadAgentAudit', '当前内核不支持读取 agent 审计记录。');
      return;
    }
    if (status) {
      status.textContent = tr('settings.dynamic.readingNow', '正在读取…');
      status.className = 'hint';
    }
    try {
      const res = await window.nyx.agentAudit(collectAgentFilters());
      if (!res || res.ok === false) {
        if (status) {
          status.textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          status.className = 'hint is-warn';
        }
        return;
      }
      const rows = Array.isArray(res.rows) ? res.rows : [];
      if (list) {
        list.textContent = '';
        for (const row of rows) list.appendChild(buildAgentRow(row));
      }
      if (empty) empty.hidden = rows.length > 0;
      if (count) {
        const stats = res.stats || {};
        count.textContent = tr('settings.dynamic.agentCountBadge', '{shown} 条 / 共 {total}', { shown: rows.length, total: stats.total || rows.length });
        count.className = `badge${stats.failed ? ' bad' : ''}`;
      }
      if (status) {
        const stats = res.stats || {};
        status.textContent =
          tr('settings.dynamic.auditRetained', '内存里保留 {kept} 条，累计 {total} 条', { kept: stats.kept || rows.length, total: stats.total || rows.length }) +
          tr('settings.dynamic.auditCounts', '，敏感 {sensitive} 条，失败 {failed} 条', { sensitive: stats.sensitive || 0, failed: stats.failed || 0 }) +
          (stats.diskFailures ? tr('settings.dynamic.auditDiskFailures', '；落盘失败 {count} 次', { count: stats.diskFailures }) : '') +
          tr('settings.dynamic.auditFileLine', '。文件：{path}', { path: stats.filePath || '—' });
        status.className = stats.diskFailures || stats.memoryFailures ? 'hint is-warn' : 'hint';
      }
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.readFailedReason', '读取失败：{reason}', { reason: err && err.message ? err.message : err });
        status.className = 'hint is-warn';
      }
    }
  }

  async function exportAgentAudit(format) {
    const status = byId('agent-audit-status');
    if (!window.nyx.agentAuditExport) return;
    try {
      const res = await window.nyx.agentAuditExport({ format, filters: collectAgentFilters() });
      if (!res || res.ok === false) {
        if (status) {
          status.textContent = tr('settings.dynamic.exportNothingFailed', '没有导出：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          status.className = 'hint is-warn';
        }
        return;
      }
      if (status) {
        status.textContent = tr('settings.dynamic.exportedRecords', '已导出 {count} 条到 {path}（{size}）', { count: res.count, path: res.path, size: formatBytes(res.bytes) });
        status.className = 'hint';
      }
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.exportFailedStatus', '导出失败：{reason}', { reason: err && err.message ? err.message : err });
        status.className = 'hint is-warn';
      }
    }
  }

  function wireAgentSection() {
    if (agentWired) return;
    agentWired = true;
    const stopBtn = byId('btn-agent-stop');
    const resumeBtn = byId('btn-agent-resume');
    const refresh = byId('btn-agent-refresh');
    const csv = byId('btn-agent-export-csv');
    const json = byId('btn-agent-export-json');
    const clear = byId('btn-agent-clear');
    const status = byId('agent-audit-status');

    if (stopBtn) {
      stopBtn.addEventListener('click', async () => {
        stopBtn.disabled = true;
        const res = await window.nyx.agentStop(tr('settings.dynamic.settingsPageEmergency', '设置页按钮紧急停止'));
        if (res && res.ok === false && status) {
          status.textContent = tr('settings.dynamic.stopFailed', '没有停止：{reason}', { reason: res.error || tr('settings.dynamic.unknownReason', '未知原因') });
          status.className = 'hint is-warn';
        }
        await loadAgentStatus();
        await loadAgentAudit();
      });
    }
    if (resumeBtn) {
      resumeBtn.addEventListener('click', async () => {
        resumeBtn.disabled = true;
        await window.nyx.agentResume();
        await loadAgentStatus();
      });
    }
    if (refresh) {
      refresh.addEventListener('click', () => {
        loadAgentAudit();
      });
    }
    if (csv) csv.addEventListener('click', () => exportAgentAudit('csv'));
    if (json) json.addEventListener('click', () => exportAgentAudit('json'));
    if (clear) {
      clear.addEventListener('click', async () => {
        const res = await window.nyx.agentAuditClear();
        if (status) {
          status.textContent = res && res.ok === false
            ? tr('settings.dynamic.clearFailed', '没有清空：{reason}', { reason: res.error || tr('settings.dynamic.unknownReason', '未知原因') })
            : tr('settings.dynamic.clearedRecords', '已清空内存里的 {count} 条记录（磁盘上的 jsonl 不动）', { count: (res && res.cleared) || 0 });
          status.className = res && res.ok === false ? 'hint is-warn' : 'hint';
        }
        await loadAgentAudit();
      });
    }
    // 筛选条件一变就重查：不做"应用"按钮，少一步操作
    for (const id of ['agent-filter-type', 'agent-filter-decision']) {
      const el = byId(id);
      if (el) el.addEventListener('change', () => loadAgentAudit());
    }
    for (const id of ['agent-filter-site', 'agent-filter-keyword']) {
      const el = byId(id);
      if (el) {
        el.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') loadAgentAudit();
        });
      }
    }
    const failed = byId('agent-filter-failed');
    if (failed) failed.addEventListener('change', () => loadAgentAudit());
  }

  // ---------------------------------------------------------------- 站点三层授权（清单 E）

  let agentSitesWired = false;
  let agentSitesState = null;

  function renderSiteList(listId, emptyId, countId, rules, conflicts) {
    const list = byId(listId);
    const empty = byId(emptyId);
    const count = byId(countId);
    if (count) count.textContent = String(rules.length);
    if (!list) return;
    list.textContent = '';
    for (const rule of rules) {
      const li = document.createElement('li');
      const host = document.createElement('span');
      host.className = 'site-host';
      host.textContent = rule.target;
      li.appendChild(host);
      if (rule.mode === 'prefix') {
        // 前缀规则和域名规则长得像但管得窄，必须在行上标出来，否则用户会以为整站都放行了
        const tag = document.createElement('span');
        tag.className = 'site-mode';
        tag.textContent = tr('settings.dynamic.prefixWord', '前缀');
        li.appendChild(tag);
      }
      if (conflicts.includes(rule.target)) {
        const conflict = document.createElement('span');
        conflict.className = 'site-conflict';
        conflict.textContent = tr('settings.dynamic.inBothListsBlockWins', '同时在两张名单里：屏蔽优先');
        li.appendChild(conflict);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'site-remove';
      remove.textContent = tr('settings.dynamic.delete', '删除');
      remove.dataset.target = rule.target;
      remove.dataset.mode = rule.mode || 'host';
      remove.setAttribute('aria-label', tr('settings.dynamic.ruleDeleteAria', '从这张名单里删除 {target}', { target: rule.target }));
      li.appendChild(remove);
      list.appendChild(li);
    }
    if (empty) empty.hidden = rules.length > 0;
  }

  function renderAgentSites(payload) {
    agentSitesState = payload || null;
    if (!payload || payload.ok === false) {
      const badge = byId('agent-sites-badge');
      if (badge) {
        badge.textContent = tr('settings.dynamic.unreadable', '读不到');
        badge.className = 'badge bad';
      }
      const status = byId('agent-sites-status');
      if (status) {
        status.textContent = (payload && payload.error) || tr('settings.dynamic.siteListReadFailed', '站点名单读取失败。');
        status.className = 'hint is-warn';
      }
      return;
    }
    const policy = payload.policy || { globalEnabled: true, allow: [], block: [] };
    const global = byId('agent-sites-global');
    if (global) global.checked = policy.globalEnabled !== false;

    const badge = byId('agent-sites-badge');
    if (badge) {
      badge.textContent = policy.globalEnabled === false ? tr('settings.dynamic.cacheOff', '已关闭') : tr('settings.dynamic.cacheOn', '已开启');
      badge.className = policy.globalEnabled === false ? 'badge warn' : 'badge ok';
    }

    const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts : [];
    renderSiteList('agent-allow-list', 'agent-allow-empty', 'agent-allow-count', policy.allow || [], conflicts);
    renderSiteList('agent-block-list', 'agent-block-empty', 'agent-block-count', policy.block || [], conflicts);

    const sessionCount = byId('agent-session-count');
    const trusted = Array.isArray(payload.sessionTrusted) ? payload.sessionTrusted : [];
    if (sessionCount) {
      sessionCount.textContent = trusted.length
        ? tr('settings.dynamic.trustedThisSession', '本次会话信任 {count} 个站点：{sites}', { count: trusted.length, sites: trusted.join('、') })
        : tr('settings.dynamic.trustedSitesZero', '本次会话信任 0 个站点');
    }

    const current = byId('agent-sites-current');
    if (current && payload.current) {
      const map = { allow: tr('settings.dynamic.allow2', '放行'), deny: tr('settings.dynamic.deny', '拒绝'), ask: tr('settings.dynamic.askOnceWhenEntering', '进站时问你一次') };
      current.textContent = payload.current.site
        ? tr('settings.dynamic.currentSiteDecisionLine', '当前站点 {site}：{decision}（{layer}）', { site: payload.current.site, decision: map[payload.current.decision] || payload.current.decision, layer: payload.current.layer })
        : tr('settings.dynamic.tabSiteUnknown', '当前标签没有可识别的站点（本地页不受名单限制，但也不会放行）。');
    }
  }

  async function loadAgentSites() {
    if (!window.nyx.agentSites) return;
    try {
      const payload = await window.nyx.agentSites({});
      renderAgentSites(payload);
    } catch (err) {
      renderAgentSites({ ok: false, error: tr('settings.dynamic.couldReadSiteList', '读取站点名单失败：{message}', { message: err && err.message ? err.message : err }) });
    }
  }

  async function setAgentSites(patch, okText) {
    if (!window.nyx.agentSitesSet) return { ok: false, error: tr('settings.dynamic.thisBuildCannotChange4', '当前内核不支持改站点名单。') };
    const status = byId('agent-sites-status');
    try {
      const payload = await window.nyx.agentSitesSet(patch || {});
      if (payload && payload.ok === false) {
        renderAgentSites({ ...(agentSitesState || {}), ok: true, ...payload, error: '' });
        if (status) {
          status.textContent = tr('settings.dynamic.modeChangeFailed', '没改成：{reason}', { reason: payload.error || tr('settings.dynamic.unknownReason', '未知原因') });
          status.className = 'hint is-warn';
        }
        return payload;
      }
      renderAgentSites(payload);
      if (status) {
        status.textContent = okText || tr('settings.dynamic.savedShort', '已保存');
        status.className = 'hint is-ok';
      }
      return payload;
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.notSavedOk', '没保存成功：{reason}', { reason: err && err.message ? err.message : err });
        status.className = 'hint is-warn';
      }
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function wireAgentSites() {
    if (agentSitesWired) return;
    agentSitesWired = true;

    const global = byId('agent-sites-global');
    if (global) {
      global.addEventListener('change', () => {
        const on = global.checked;
        setAgentSites(
          { globalEnabled: on },
          on ? tr('settings.dynamic.agentAccessSitesList', '已开启 agent 访问：未命中名单的站点会逐站问你一次') : tr('settings.dynamic.agentAccessOffAgent', '已关闭 agent 访问：agent 现在什么也做不了'),
        );
      });
    }

    const addAllow = byId('btn-agent-allow-add');
    const allowInput = byId('agent-allow-input');
    const allowMode = byId('agent-allow-mode');
    // 名单导入导出（候选④）：导出给人备份，导入默认并入、不删已有条目
    const exportBtn = byId('btn-agent-sites-export');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        const status = byId('agent-sites-status');
        exportBtn.disabled = true;
        try {
          const res = await window.nyx.agentSitesExport();
          if (res && res.ok !== false && res.exported) {
            if (status) {
              status.textContent = tr('settings.dynamic.exportedLists', '已导出到 {path}（白名单 {allow} 条 / 屏蔽 {block} 条）', { path: res.exported.path, allow: res.exported.allow, block: res.exported.block });
              status.className = 'hint is-ok';
            }
          } else if (status) {
            status.textContent = (res && res.error) || tr('settings.dynamic.exportListFailed', '没能导出名单');
            status.className = res && res.canceled ? 'hint' : 'hint is-warn';
          }
        } catch (err) {
          if (status) {
            status.textContent = tr('settings.dynamic.exportListFailedReason', '没能导出名单：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') });
            status.className = 'hint is-warn';
          }
        } finally {
          exportBtn.disabled = false;
        }
      });
    }

    const importBtn = byId('btn-agent-sites-import');
    if (importBtn) {
      importBtn.addEventListener('click', async () => {
        const status = byId('agent-sites-status');
        importBtn.disabled = true;
        try {
          const res = await window.nyx.agentSitesImport({});
          if (res && res.ok !== false && res.imported) {
            renderAgentSites(res);
            if (status) {
              status.textContent = res.imported.rejectedCount
                ? tr('settings.dynamic.importSkippedEntries', '{summary} 跳过的条目：{items}', { summary: res.imported.summary, items: res.imported.rejected.join('；') })
                : res.imported.summary;
              status.className = res.imported.rejectedCount ? 'hint is-warn' : 'hint is-ok';
            }
          } else if (status) {
            status.textContent = (res && res.error) || tr('settings.dynamic.importListFailed', '没能导入名单');
            status.className = res && res.canceled ? 'hint' : 'hint is-warn';
          }
        } catch (err) {
          if (status) {
            status.textContent = tr('settings.dynamic.importListFailedReason', '没能导入名单：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') });
            status.className = 'hint is-warn';
          }
        } finally {
          importBtn.disabled = false;
        }
      });
    }

    if (addAllow && allowInput) {
      addAllow.addEventListener('click', () => {
        const value = allowInput.value.trim();
        const mode = allowMode && allowMode.value === 'prefix' ? 'prefix' : 'host';
        if (!value) {
          const status = byId('agent-sites-status');
          if (status) {
            status.textContent = mode === 'prefix' ? tr('settings.dynamic.prefixExample', '先填一个 URL 前缀，例如 example.com/admin') : tr('settings.dynamic.domainExample', '先填一个域名，例如 example.com');
            status.className = 'hint is-warn';
          }
          return;
        }
        setAgentSites({ addAllow: value, mode }, tr('settings.dynamic.addedAllowList', '已把 {value} 加进白名单', { value: value })).then((res) => {
          if (res && res.ok === false) return;
          allowInput.value = '';
        });
      });
    }

    const addBlock = byId('btn-agent-block-add');
    const blockInput = byId('agent-block-input');
    const blockMode = byId('agent-block-mode');
    if (addBlock && blockInput) {
      addBlock.addEventListener('click', () => {
        const value = blockInput.value.trim();
        const mode = blockMode && blockMode.value === 'prefix' ? 'prefix' : 'host';
        if (!value) {
          const status = byId('agent-sites-status');
          if (status) {
            status.textContent = mode === 'prefix' ? tr('settings.dynamic.prefixExample', '先填一个 URL 前缀，例如 example.com/admin') : tr('settings.dynamic.domainExample', '先填一个域名，例如 example.com');
            status.className = 'hint is-warn';
          }
          return;
        }
        setAgentSites({ addBlock: value, mode }, tr('settings.dynamic.addedBlockList', '已把 {value} 加进屏蔽名单', { value: value })).then((res) => {
          if (res && res.ok === false) return;
          blockInput.value = '';
        });
      });
    }

    for (const id of ['agent-allow-list', 'agent-block-list']) {
      const list = byId(id);
      if (!list) continue;
      list.addEventListener('click', (event) => {
        const button = event.target && event.target.closest ? event.target.closest('.site-remove') : null;
        if (!button) return;
        const target = button.dataset.target || '';
        const mode = button.dataset.mode || 'host';
        const patch = id === 'agent-allow-list' ? { removeAllow: target, mode } : { removeBlock: target, mode };
        setAgentSites(patch, tr('settings.dynamic.removedList', '已从名单里删掉 {target}', { target: target }));
      });
    }

    const clearSession = byId('btn-agent-session-clear');
    if (clearSession) {
      clearSession.addEventListener('click', () => {
        setAgentSites({ clearSession: true }, tr('settings.dynamic.thisSessionSTrust', '已清空本次会话的信任，之后再进这些站点会重新问你'));
      });
    }
  }

  // ── 接入模式（清单 A）─────────────────────────────────────────────
  // 两步确认：第一步只把"要切到哪个模式"记在内存里，第二步给风险清单 + 必须勾确认，
  // 而且第二次的提示不允许出现"不再提示"（清单 §3 的不可回退约束）。
  let agentModeWired = false;
  let agentModeState = null;
  let agentModePending = '';

  function renderAgentMode(payload) {
    agentModeState = payload || null;
    const info = payload || {};
    const badge = byId('agent-mode-badge');
    const facts = byId('agent-mode-facts');
    const banner = byId('agent-mode-banner');
    const step2 = byId('agent-mode-step2');
    const risks = byId('agent-mode-risks');
    const ack = byId('agent-mode-ack');
    const cancel = byId('btn-agent-mode-cancel');
    const restart = byId('btn-agent-mode-restart');
    const applyBtn = byId('btn-agent-mode-apply');
    const builtin = byId('agent-mode-builtin');
    const external = byId('agent-mode-external');

    if (badge) {
      const externalOn = info.mode === 'external';
      badge.textContent = info.label || (externalOn ? tr('settings.dynamic.externalCdp', '外部接入（CDP）') : tr('settings.dynamic.builtinRecommended', '内置（推荐）'));
      badge.className = externalOn ? 'badge bad' : 'badge ok';
    }
    if (builtin) builtin.checked = info.mode !== 'external';
    if (external) external.checked = info.mode === 'external';

    if (facts) {
      const lines = [info.summary || ''];
      lines.push(
        info.auditComplete === false
          ? tr('settings.dynamic.auditCompletenessIncomplete', '审计完整度：不完整（只看得到经过浏览器的部分）')
          : tr('settings.dynamic.auditCompletenessComplete', '审计完整度：完整（每个动作都经过统一通道）'),
      );
      if (info.mode === 'external') {
        lines.push(tr('settings.dynamic.externalEndpoint', '外部端点：{externalEndpoint}', { externalEndpoint: info.externalEndpoint || tr('settings.dynamic.portUnknown', '（端口未知）') }));
      }
      if (info.restartRequired) {
        lines.push(tr('settings.dynamic.notedButRunStill', '已记下「{mode}」，但本次启动仍按「{bootMode}」运行——重启后才生效。', { mode: info.label || info.mode, bootMode: info.bootLabel || info.bootMode }));
      } else {
        lines.push(tr('settings.dynamic.thisRunAlreadyUses', '当前启动就是这个模式，不需要重启。'));
      }
      facts.textContent = lines.filter(Boolean).join('　');
    }

    if (banner) {
      const show = info.auditComplete === false;
      banner.hidden = !show;
      banner.textContent = show ? info.banner || '' : '';
    }

    if (step2) step2.hidden = !agentModePending;
    if (agentModePending && risks) {
      risks.textContent = '';
      (info.risks || []).forEach((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        risks.appendChild(li);
      });
    }
    if (ack) ack.checked = false;
    if (cancel) cancel.hidden = !agentModePending;
    if (restart) restart.hidden = info.restartRequired !== true;
    if (applyBtn) applyBtn.textContent = agentModePending ? tr('settings.dynamic.confirmSwitchStep2', '确认切换（第二步）') : tr('settings.dynamic.switchAgentMode', '切换接入模式');
  }

  async function loadAgentMode() {
    const status = byId('agent-mode-status');
    if (!window.nyx || typeof window.nyx.agentMode !== 'function') {
      if (status) status.textContent = tr('settings.dynamic.unsupportedReadAgentMode', '当前内核不支持读取接入模式。');
      return null;
    }
    try {
      const res = await window.nyx.agentMode();
      renderAgentMode(res);
      if (status) status.textContent = '';
      return res;
    } catch (err) {
      if (status) status.textContent = tr('settings.dynamic.readAgentModeFailed', '读取接入模式失败：{reason}', { reason: err && err.message ? err.message : err });
      return null;
    }
  }

  async function applyAgentMode() {
    const status = byId('agent-mode-status');
    const ack = byId('agent-mode-ack');
    const pending = agentModePending || (agentModeState && agentModeState.mode === 'external' ? 'builtin' : 'external');
    if (!agentModePending) {
      // 第一步：只问一次，把目标模式记下来，等第二步确认
      agentModePending = pending;
      renderAgentMode(agentModeState || {});
      if (status) status.textContent = tr('settings.dynamic.confirmSwitchHint', '再点一次「确认切换」才会真正改，中间必须勾选上面的风险确认。');
      return;
    }
    if (!ack || ack.checked !== true) {
      if (status) status.textContent = tr('settings.dynamic.confirmExternalFirst', '请先勾选「我已了解外部接入会让审计不完整」。');
      return;
    }
    if (!window.nyx || typeof window.nyx.agentModeSet !== 'function') {
      if (status) status.textContent = tr('settings.dynamic.unsupportedSwitchAgentMode', '当前内核不支持切换接入模式。');
      return;
    }
    const btn = byId('btn-agent-mode-apply');
    if (btn) btn.disabled = true;
    try {
      const res = await window.nyx.agentModeSet({ target: agentModePending, stage: 2, ackRisk: true });
      agentModePending = '';
      renderAgentMode(res);
      if (status) {
        status.textContent = res && res.ok === false
          ? tr('settings.dynamic.noChangeMade', '没有改成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') })
          : tr('settings.dynamic.notedRestartNeeded', '已记下「{label}」，重启 Nyx 之后生效。', { label: (res && res.label) || '' });
        status.className = res && res.ok === false ? 'hint is-warn' : 'hint is-ok';
      }
    } catch (err) {
      if (status) status.textContent = tr('settings.dynamic.switchFailedDetail', '切换失败：{reason}', { reason: err && err.message ? err.message : err });
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function wireAgentMode() {
    if (agentModeWired) return;
    agentModeWired = true;
    const applyBtn = byId('btn-agent-mode-apply');
    if (applyBtn) applyBtn.addEventListener('click', () => applyAgentMode());
    const cancel = byId('btn-agent-mode-cancel');
    if (cancel) {
      cancel.addEventListener('click', () => {
        agentModePending = '';
        renderAgentMode(agentModeState || {});
        const status = byId('agent-mode-status');
        if (status) status.textContent = tr('settings.dynamic.cancelledNoChange', '已取消，没有改任何设置。');
      });
    }
    const restart = byId('btn-agent-mode-restart');
    if (restart) {
      restart.addEventListener('click', () => {
        if (window.nyx && typeof window.nyx.restartApp === 'function') window.nyx.restartApp();
      });
    }
  }

  /* ---------- 页面摘要（清单 F） ---------- */

  let digestSettingWired = false;

  function renderDigestSetting(payload) {
    const badge = byId('digest-badge');
    const toggle = byId('digest-setting-enabled');
    const status = byId('digest-setting-status');
    const enabled = Boolean(payload && payload.enabled);
    if (badge) {
      badge.textContent = enabled ? tr('settings.dynamic.cacheOn', '已开启') : tr('settings.dynamic.cacheOff', '已关闭');
      badge.className = `badge ${enabled ? 'ok' : 'warn'}`;
    }
    if (toggle) toggle.checked = enabled;
    if (status) {
      status.textContent = enabled
        ? tr('settings.dynamic.digestOnHint', '当前允许读取页面。生成摘要时会在右侧栏展示，也可以一键复制。')
        : tr('settings.dynamic.digestOffHint', '当前关闭：不会读取任何页面。需要时在这里或主界面右侧栏里打开。');
      status.className = 'hint';
    }
  }

  async function loadDigestSetting() {
    const status = byId('digest-setting-status');
    if (!window.nyx.digestGet) {
      if (status) {
        status.textContent = tr('settings.dynamic.unsupportedDigest', '当前内核不支持页面摘要。');
        status.className = 'hint is-warn';
      }
      return;
    }
    try {
      const res = await window.nyx.digestGet();
      renderDigestSetting(res);
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.readDigestSwitchFailed', '读取摘要开关失败：{reason}', { reason: String(err && err.message ? err.message : err) });
        status.className = 'hint is-warn';
      }
    }
  }

  function wireDigestSetting() {
    if (digestSettingWired) return;
    digestSettingWired = true;
    const toggle = byId('digest-setting-enabled');
    if (!toggle) return;
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      const status = byId('digest-setting-status');
      if (!window.nyx.digestSet) return;
      try {
        const res = await window.nyx.digestSet({ enabled });
        if (!res || res.ok !== true) {
          if (status) {
            status.textContent = res && res.error ? res.error : tr('settings.dynamic.toggleNotSaved', '开关没能保存');
            status.className = 'hint is-warn';
          }
          toggle.checked = !enabled;
          return;
        }
        renderDigestSetting(res);
      } catch (err) {
        toggle.checked = !enabled;
        if (status) {
          status.textContent = tr('settings.dynamic.switchSaveFailed', '开关没能保存：{reason}', { reason: String(err && err.message ? err.message : err) });
          status.className = 'hint is-warn';
        }
      }
    });
  }

  function loadAgentSection() {
    wireAgentSection();
    wireAgentSites();
    wireAgentMode();
    wireAgentDoc();
    wireDigestSetting();
    loadAgentStatus();
    loadAgentAudit();
    loadAgentSites();
    loadAgentMode();
    loadAgentDoc();
    loadDigestSetting();
    loadAgentSettings();
  }

  /**
   * 接入说明（清单 D1）。
   *
   * 这里刻意不"预览全文"：说明里含 token 文件位置与当前端口，全文摆在设置页上反而容易被
   * 顺手截屏外传。只显示字符数与模式，复制/保存都在主进程生成，界面只是一层壳。
   */
  let agentDocWired = false;

  function renderAgentDoc(res) {
    const badge = byId('agent-doc-badge');
    const size = byId('agent-doc-size');
    const ok = Boolean(res && res.ok);
    if (badge) {
      badge.textContent = ok ? tr('settings.dynamic.digestModeLine', '{mode} · {count} 字', { mode: res.mode === 'external' ? tr('settings.dynamic.externalModeShort', '外部接入') : tr('settings.dynamic.builtinModeShort', '内置'), count: res.markdown.length }) : tr('settings.dynamic.unreadable', '读不到');
      badge.className = `badge ${ok ? (res.auditComplete === false ? 'warn' : 'ok') : 'bad'}`;
    }
    if (size) size.textContent = ok ? tr('settings.dynamic.markdownLineCount', '共 {count} 行', { count: res.markdown.split('\n').length }) : '—';
  }

  async function loadAgentDoc() {
    if (!window.nyx || typeof window.nyx.agentDoc !== 'function') {
      setAgentDocStatus(tr('settings.dynamic.thisBuildCannotGenerate', '当前内核不支持生成接入说明。'), true);
      return;
    }
    try {
      const res = await window.nyx.agentDoc();
      renderAgentDoc(res);
      if (res && res.ok === false) setAgentDocStatus(res.error || tr('settings.dynamic.theAccessGuideCould', '接入说明没能生成。'), true);
    } catch (err) {
      setAgentDocStatus(tr('settings.dynamic.couldReadAccessGuide', '读取接入说明失败：{message}', { message: err && err.message ? err.message : err }), true);
    }
  }

  function setAgentDocStatus(text, bad) {
    const line = byId('agent-doc-status');
    if (!line) return;
    line.className = bad ? 'hint is-warn' : 'hint';
    line.textContent = text;
  }

  function wireAgentDoc() {
    if (agentDocWired) return;
    agentDocWired = true;
    const copy = byId('btn-agent-doc-copy');
    const save = byId('btn-agent-doc-save');
    if (copy) {
      copy.addEventListener('click', async () => {
        copy.disabled = true;
        try {
          const res = await window.nyx.agentDocCopy();
          if (res && res.ok) setAgentDocStatus(tr('settings.dynamic.copiedCharactersPaste', '已复制 {chars} 字，直接粘给你的 agent 就行。', { chars: res.chars }));
          else setAgentDocStatus((res && res.error) || tr('settings.dynamic.couldCopyAccessGuide', '没能复制接入说明。'), true);
        } catch (err) {
          setAgentDocStatus(tr('settings.dynamic.couldCopyAccessGuide2', '没能复制接入说明：{message}', { message: err && err.message ? err.message : err }), true);
        } finally {
          copy.disabled = false;
        }
      });
    }
    if (save) {
      save.addEventListener('click', async () => {
        save.disabled = true;
        try {
          const res = await window.nyx.agentDocSave();
          if (res && res.ok) setAgentDocStatus(tr('settings.dynamic.savedBytes', '已保存 {bytes} 字节：{path}', { bytes: res.bytes, path: res.path }));
          else if (res && res.code === 'CANCELED') setAgentDocStatus(tr('settings.dynamic.saveCancelled', '已取消保存。'));
          else setAgentDocStatus((res && res.error) || tr('settings.dynamic.couldSaveAccessGuide', '没能保存接入说明。'), true);
        } catch (err) {
          setAgentDocStatus(tr('settings.dynamic.couldSaveAccessGuide2', '没能保存接入说明：{message}', { message: err && err.message ? err.message : err }), true);
        } finally {
          save.disabled = false;
        }
      });
    }
  }

  /**
   * 让 agent 改设置（用户第 6 项）——这里只展示"哪些键能改 / 哪些锁死 / 免责"。
   * 修改入口只有 agent 动作通道（带人工确认与留痕），界面刻意不给旁路。
   */
  async function loadAgentSettings() {
    const badge = byId('agent-settings-badge');
    const keysList = byId('agent-settings-keys');
    const lockedList = byId('agent-settings-locked');
    const disclaimer = byId('agent-settings-disclaimer');
    const status = byId('agent-settings-status');
    if (!window.nyx.agentSettings) {
      if (status) {
        status.textContent = tr('settings.dynamic.unsupportedAgentSettings', '当前内核不支持由 agent 改设置。');
        status.className = 'hint is-warn';
      }
      return;
    }
    try {
      const payload = await window.nyx.agentSettings();
      if (!payload || payload.ok === false) {
        if (status) {
          status.textContent = tr('settings.dynamic.readEditableFailed', '读取可改设置失败：{reason}', { reason: (payload && payload.error) || tr('settings.dynamic.noReasonReturned', '没有返回原因') });
          status.className = 'hint is-warn';
        }
        return;
      }
      const keys = Array.isArray(payload.keys) ? payload.keys : [];
      const locked = Array.isArray(payload.locked) ? payload.locked : [];
      if (badge) {
        badge.textContent = tr('settings.dynamic.keysEditableCount', '{count} 个键可改', { count: keys.length });
        badge.className = 'badge ok';
      }
      if (keysList) {
        keysList.innerHTML = '';
        for (const item of keys) {
          const li = document.createElement('li');
          const name = document.createElement('span');
          name.className = 'site-host';
          name.textContent = item.key;
          const desc = document.createElement('span');
          desc.textContent = item.needsConfirm ? tr('settings.dynamic.labelNeedsConfirm', '　{label}（要确认）', { label: item.label }) : `　${item.label}`;
          li.append(name, desc);
          keysList.append(li);
        }
      }
      if (lockedList) {
        lockedList.innerHTML = '';
        for (const item of locked) {
          const li = document.createElement('li');
          const name = document.createElement('span');
          name.className = 'site-host';
          name.textContent = item.key;
          const desc = document.createElement('span');
          desc.textContent = `　${item.why}`;
          li.append(name, desc);
          lockedList.append(li);
        }
      }
      if (disclaimer && typeof payload.disclaimer === 'string' && payload.disclaimer) {
        disclaimer.textContent = payload.disclaimer;
      }
      // 场景预设：只列出来，不给界面按钮——套预设仍是 agent 的动作，要过确认与留痕
      const presetList = byId('agent-settings-preset-list');
      if (presetList) {
        presetList.innerHTML = '';
        const presets = Array.isArray(payload.presets) ? payload.presets : [];
        for (const item of presets) {
          const li = document.createElement('li');
          const name = document.createElement('span');
          name.className = 'site-host';
          name.textContent = item.preset;
          const desc = document.createElement('span');
          const parts = (Array.isArray(item.settings) ? item.settings : []).map((one) => one.summary);
          desc.textContent = `　${item.label}：${item.summary}（${parts.join('；')}）`;
          li.append(name, desc);
          presetList.append(li);
        }
        if (!presets.length) {
          const li = document.createElement('li');
          li.textContent = tr('settings.dynamic.noScenePresets', '当前内核没有提供场景预设。');
          presetList.append(li);
        }
      }
      // 撤销：不给界面单独开一条路（那会绕开人工确认与留痕），只如实说现在能撤哪一次、怎么撤
      const undoLine = byId('agent-settings-undo');
      if (undoLine) {
        const undoInfo = payload.undo && typeof payload.undo === 'object' ? payload.undo : {};
        const depth = Number(undoInfo.depth) || 0;
        undoLine.textContent = undoInfo.available
          ? tr('settings.dynamic.undoHintDetail', '撤销：可以撤销最近一次对「{key}」的修改（现在能连撤 {depth} 步，一次最多 {max} 步）——{how}。', { key: undoInfo.key, depth, max: undoInfo.maxSteps || 5, how: undoInfo.how || tr('settings.dynamic.undoHowFallback', '让 agent 发一次带 undo:true 的设置动作') })
          : tr('settings.dynamic.undoHintShort', '撤销：{how}。', { how: undoInfo.how || tr('settings.dynamic.undoNothingYet', '还没有哪个 agent 改过设置，暂时没有可撤销的') });
        undoLine.className = 'hint';
      }
      if (status) {
        status.textContent = tr('settings.dynamic.rateLimitHint', '一分钟内最多改 {count} 次；改完会立刻生效。', { count: (payload.rateLimit && payload.rateLimit.max) || 10 });
        status.className = 'hint';
      }
      await loadSettingAudit();
      return payload;
    } catch (err) {
      if (status) {
        status.textContent = tr('settings.dynamic.readEditableFailed', '读取可改设置失败：{reason}', { reason: err && err.message ? err.message : err });
        status.className = 'hint is-warn';
      }
    }
  }

  /**
   * 「谁改得多」（用户第七轮 C）：按设置项聚合动作留痕。
   * 只读：不提供一个能从界面直接改设置的入口。
   */
  async function loadSettingAudit() {
    const table = byId('agent-settings-audit-table');
    const rows = byId('agent-settings-audit-rows');
    const note = byId('agent-settings-audit-note');
    if (!table || !rows || !note) return;
    if (!window.nyx || typeof window.nyx.agentSettingsAudit !== 'function') {
      table.hidden = true;
      note.textContent = tr('settings.dynamic.unsupportedAgentChangeLog', '当前内核不支持查看 agent 改设置的记录。');
      note.className = 'hint is-warn';
      return;
    }
    // 时间范围（第八轮 ④）：界面只传「最近几天」，换算成时间戳是主进程的事
    const range = byId('agent-audit-range');
    const days = range ? Number(range.value) || 0 : 0;
    let payload = null;
    try {
      payload = await window.nyx.agentSettingsAudit({ limit: 20, days });
    } catch (err) {
      table.hidden = true;
      note.textContent = tr('settings.dynamic.agentChangesReadFailed', '读不出改动记录：{reason}', { reason: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') });
      note.className = 'hint is-warn';
      return;
    }
    if (!payload || payload.ok === false) {
      table.hidden = true;
      note.textContent = tr('settings.dynamic.agentChangesReadFailed', '读不出改动记录：{reason}', { reason: (payload && payload.error) || tr('settings.dynamic.noReasonReturned', '没有返回原因') });
      note.className = 'hint is-warn';
      return;
    }
    const keys = Array.isArray(payload.keys) ? payload.keys : [];
    rows.textContent = '';
    if (!keys.length) {
      table.hidden = true;
      note.textContent = payload.note || tr('settings.dynamic.noAgentChanges', '还没有 agent 改过设置。');
      note.className = 'hint';
      return;
    }
    for (const item of keys) {
      const tr = document.createElement('tr');
      const cells = [
        item.label || item.key,
        tr('settings.dynamic.times', '{count} 次', { count: item.count }),
        item.lastTime ? new Date(item.lastTime).toLocaleString() : '—',
        describeSettingValue(item.lastValue),
        (item.agents || []).join('、') || '—',
      ];
      for (const text of cells) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      rows.append(tr);
    }
    table.hidden = false;
    note.textContent = payload.note || '';
    note.className = 'hint';
    // 动作聚合（第九轮 ④）：和设置改动同一批记录、同一个时间窗，分开两块显示
    renderActionAudit(payload.actions);
  }

  /**
   * 「它都干过什么」：按动作类型与站点各数一遍。
   * 被拦下/被拒的只报数不进表格——它们不是"做过的事"，混进执行次数里会把风险说小。
   */
  function renderActionAudit(actions) {
    const table = byId('agent-actions-audit-table');
    const rows = byId('agent-actions-audit-rows');
    const note = byId('agent-actions-audit-note');
    const sitesLine = byId('agent-actions-sites');
    if (!table || !rows || !note) return;
    if (!actions || actions.ok === false) {
      table.hidden = true;
      note.textContent = tr('settings.dynamic.cannotReadActions', '读不出动作记录。');
      note.className = 'hint is-warn';
      if (sitesLine) sitesLine.textContent = '';
      return;
    }
    const types = Array.isArray(actions.types) ? actions.types : [];
    rows.textContent = '';
    note.textContent = actions.note || '';
    note.className = actions.empty ? 'hint' : 'hint';
    if (!types.length) {
      table.hidden = true;
    } else {
      for (const item of types) {
        const tr = document.createElement('tr');
        const cells = [
          item.label || item.type,
          tr('settings.dynamic.times', '{count} 次', { count: item.count }),
          Number.isFinite(item.lastAt) && item.lastAt > 0 ? new Date(item.lastAt).toLocaleString() : '—',
          (item.sites || []).slice(0, 3).join('、') || '—',
        ];
        for (const text of cells) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.append(td);
        }
        rows.append(tr);
      }
      table.hidden = false;
    }
    if (sitesLine) {
      const sites = Array.isArray(actions.sites) ? actions.sites : [];
      sitesLine.textContent = sites.length
        ? tr('settings.dynamic.topSitesLine', '主要在哪些站点：{sites}。', { sites: sites.slice(0, 6).map((item) => tr('settings.dynamic.siteCountSuffix', '{site}（{count} 次）', { site: item.site, count: item.count })).join('、') })
        : '';
    }
  }

  function describeSettingValue(value) {
    if (value === undefined) return '—';
    if (typeof value === 'boolean') return value ? tr('settings.dynamic.on', '开') : tr('settings.dynamic.off', '关');
    if (value === null) return '—';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  /**
   * 「谁改得多」的时间范围与导出（第八轮 ④）。
   * 导出走同步保存框，导出的是聚合后的表格（每个设置项一行），不是原始流水账。
   */
  function wireSettingAuditTools() {
    const range = byId('agent-audit-range');
    if (range && range.dataset.wired !== 'true') {
      range.dataset.wired = 'true';
      range.addEventListener('change', () => {
        loadSettingAudit();
      });
    }
    // 两张表各有一个导出按钮：同样的对话框、同样的时间范围，只有 kind 不同。
    bindAuditExport('btn-agent-audit-export', 'settings', 'agent-settings-audit-note');
    bindAuditExport('btn-agent-actions-export', 'actions', 'agent-actions-audit-note');
  }

  function bindAuditExport(buttonId, kind, noteId) {
    const button = byId(buttonId);
    if (!button || button.dataset.wired === 'true') return;
    button.dataset.wired = 'true';
    const what = kind === 'actions' ? tr('settings.dynamic.actionTrail', '动作记录') : tr('settings.dynamic.changeTrail', '改动记录');
    button.addEventListener('click', async () => {
      const note = byId(noteId);
      if (!window.nyx || typeof window.nyx.agentSettingsAuditExport !== 'function') {
        if (note) {
          note.textContent = tr('settings.dynamic.unsupportedExport', '当前内核不支持导出{what}。', { what });
          note.className = 'hint is-warn';
        }
        return;
      }
      const rangeSelect = byId('agent-audit-range');
      const days = rangeSelect ? Number(rangeSelect.value) || 0 : 0;
      button.disabled = true;
      if (note) {
        note.textContent = tr('settings.dynamic.exportingNow', '正在导出…');
        note.className = 'hint';
      }
      let res = null;
      try {
        res = await window.nyx.agentSettingsAuditExport({ days, kind });
      } catch (err) {
        res = { ok: false, error: err && err.message ? err.message : tr('settings.dynamic.unknownReason', '未知原因') };
      }
      button.disabled = false;
      if (!note) return;
      if (res && res.ok) {
        note.textContent = tr('settings.dynamic.exportedRows', '已导出 {rows} 行：{path}（{bytes} 字节）', { rows: res.rows, path: res.path, bytes: res.bytes });
        note.className = 'hint is-ok';
        return;
      }
      if (res && res.canceled) {
        note.textContent = tr('settings.dynamic.exportCancelled', '已取消导出。');
        note.className = 'hint';
        return;
      }
      note.textContent = tr('settings.dynamic.exportFailedDetail', '没能导出：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      note.className = 'hint is-warn';
    });
  }

  wireSettingAuditTools();

  /* ------------------------------------------------------------------ */
  /* 隐私自检（1.18.0 P2）                                               */
  /* ------------------------------------------------------------------ */

  let privacyCheckWired = false;
  let privacyFixLogWired = false;
  let privacyCheckReport = '';
  /** 基准那一行的状态：idle / loading / ready / error。只有 idle 时才允许被语言切换改写。 */
  let privacyBaselineState = 'idle';

  const PC_LEVEL_CLASS = { leak: 'is-bad', suspect: 'is-warn', unknown: 'is-neutral', masked: 'is-ok', pass: 'is-ok' };
  const PC_LEVEL_LABEL = { leak: '泄漏', suspect: '可疑', unknown: '测不到', masked: '已伪装', pass: '正常' };

  function pcCell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text === undefined || text === null || text === '' ? '—' : String(text);
    return td;
  }

  /**
   * 把一次自检画成四张表。
   * 只读文本、不用 innerHTML 拼字符串：观察值里可能带用户页面的内容，拼 HTML 就是自找注入。
   */
  /**
   * 一键修一项自检（1.22 M2 T2.2）。
   *
   * 规矩：只调 `privacyFix` 让主进程改设置；改完不自动重跑自检（那属于 T2.3），
   * 只把结果写在摘要行，并提示"重跑一次才算数"。要重开标签页的动作由主进程回
   * `needAck`，这里再问一次——不许点了按钮就悄悄换掉用户的页面。
   */
  async function runPrivacyFix(id, button, summaryEl) {
    if (!button || button.disabled) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = tr('settings.dynamic.fixApplying', '正在改…');
    try {
      let res = await window.nyx.privacyFix({ id });
      if (res && res.needAck === true) {
        const lines = [res.why || '', ...(res.steps || []), res.note || ''].filter(Boolean).join('\n');
        const ok = window.confirm(`${lines}\n\n${tr('settings.dynamic.fixConfirm', '现在执行吗？')}`);
        if (!ok) {
          if (summaryEl) summaryEl.textContent = tr('settings.dynamic.fixCancelled', '没有改：你取消了。');
          return;
        }
        res = await window.nyx.privacyFix({ id, ack: true });
      }
      if (!res || res.ok !== true) {
        const reason = (res && res.error) || tr('settings.dynamic.fixUnknownError', '没有拿到原因');
        if (summaryEl) summaryEl.textContent = tr('settings.dynamic.fixFailed', '没能修好：{reason}', { reason });
        setStatus(tr('settings.dynamic.fixFailed', '没能修好：{reason}', { reason }), true);
        return;
      }
      const doneText = res.applied || tr('settings.dynamic.fixApplied', '已按设置改好');
      if (summaryEl) summaryEl.textContent = tr('settings.dynamic.fixDone', '{applied}。重跑一次自检才算数。', { applied: doneText });
      setStatus(doneText);
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  function renderPrivacyCheck(res) {
    const badge = byId('privacy-check-badge');
    const summaryEl = byId('privacy-check-summary');
    const tableEl = byId('privacy-check-table');
    const notesEl = byId('privacy-check-notes');
    const copyBtn = byId('btn-privacy-check-copy');
    if (!badge || !summaryEl || !tableEl) return;

    const summary = (res && res.summary) || {};
    const worst = summary.worstLevel || 'unknown';
    badge.textContent = PC_LEVEL_LABEL[worst] || tr('settings.dynamic.cannotAssess', '测不到');
    badge.className = `badge ${worst === 'leak' ? 'bad' : worst === 'suspect' ? 'warn' : worst === 'unknown' ? '' : 'ok'}`.trim();
    summaryEl.textContent = tr('settings.dynamic.selfCheckSummary', '{headline}（用时 {ms} 毫秒）', { headline: summary.headline || tr('settings.dynamic.selfCheckDone', '自检完成'), ms: res && res.elapsedMs !== undefined ? res.elapsedMs : '?' });
    summaryEl.className = 'hint';
    summaryEl.dataset.state = 'done';

    tableEl.textContent = '';
    tableEl.hidden = false;
    const groups = (res && res.groups) || [];
    const rows = (res && res.rows) || [];
    for (const group of groups) {
      // 主进程给的是 `{key, title, about}`（`privacy-check.js` 的 GROUPS），不是 `{id, label}`。
      // 这里必须两个名字都认：写死一个名字的话，字段一改就会变成"每组都说没有可判的项"——
      // 表面上不报错，实际整张表是空的（2026-12-06 修的就是这个）。
      const groupKey = group.key || group.id || '';
      const groupLabel = group.title || group.label || groupKey;
      const items = rows.filter((row) => row.group === groupKey);
      const box = document.createElement('div');
      box.className = 'privacy-check-group';
      const titleRow = document.createElement('div');
      titleRow.className = 'privacy-group-head';
      const title = document.createElement('h4');
      title.textContent = groupLabel;
      titleRow.appendChild(title);
      // 分组重跑：只判这一组（观测仍是一次采集），跑完表格只剩这一组并在摘要里说明。
      const rerun = document.createElement('button');
      rerun.type = 'button';
      rerun.className = 'btn btn-small';
      rerun.textContent = tr('settings.dynamic.rerunGroup', '重跑这组');
      rerun.setAttribute('aria-label', tr('settings.dynamic.rerunGroupAria', '只重跑「{group}」这一组', { group: groupLabel }));
      rerun.addEventListener('click', () => {
        runPrivacyCheck({ groups: [groupKey] }).catch((err) => setStatus(tr('settings.dynamic.selfCheckError', '自检出错：{message}', { message: err.message }), true));
      });
      titleRow.appendChild(rerun);
      box.appendChild(titleRow);

      const table = document.createElement('table');
      const head = document.createElement('tr');
      for (const label of [tr('settings.dynamic.items', '项'), tr('settings.dynamic.result', '结果'), tr('settings.dynamic.observed', '观察值'), tr('settings.dynamic.realValue', '真实值'), tr('settings.dynamic.note', '说明'), tr('settings.dynamic.fixable', '能不能修')]) {
        const th = document.createElement('th');
        th.textContent = label;
        head.appendChild(th);
      }
      table.appendChild(head);

      if (!items.length) {
        // 注意：这里的变量不能叫 tr —— 外层 `tr()` 是取词函数，重名会把这一分支变成
        // 「调用元素当函数」的 TypeError（组内一项都没有时才会走到）。
        const emptyRow = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.className = 'pc-reason';
        td.textContent = tr('settings.dynamic.groupNoVerdict', '这一组这次没有可判的项。');
        emptyRow.appendChild(td);
        table.appendChild(emptyRow);
      }

      for (const row of items) {
        const rowEl = document.createElement('tr');
        const idCell = pcCell(`${row.id} ${row.title || ''}`, 'pc-id');
        rowEl.appendChild(idCell);
        const levelCell = pcCell(PC_LEVEL_LABEL[row.level] || tr('settings.dynamic.cannotAssess', '测不到'), `pc-level ${PC_LEVEL_CLASS[row.level] || 'is-neutral'}`);
        rowEl.appendChild(levelCell);
        rowEl.appendChild(pcCell(privacyCheckValueText(row.observed)));
        rowEl.appendChild(pcCell(privacyCheckValueText(row.truth)));
        rowEl.appendChild(pcCell(row.reason, 'pc-reason'));
        // 「能不能修」：可修的写「可修」并把怎么改放进 title；不可修的必须写「修不了」，
        // 原因同样放 title —— 不许空着让人以为只是还没做（1.22 M2 T2.1）。
        // 可修项额外给一个「一键修」按钮：它只改设置状态，改完要用户自己重跑自检（T2.2）。
        const fixCell = pcCell(
          row.fixable === true ? tr('settings.dynamic.fixableYes', '可修') : tr('settings.dynamic.fixableNo', '修不了'),
          `pc-level ${row.fixable === true ? 'is-pass' : 'is-neutral'}`,
        );
        fixCell.title = (row.fixable === true ? row.fixHow : row.fixWhy) || '';
        if (row.fixable === true) {
          const fixBtn = document.createElement('button');
          fixBtn.type = 'button';
          fixBtn.className = 'btn btn-small';
          fixBtn.textContent = tr('settings.dynamic.fixIt', '一键修');
          fixBtn.setAttribute('aria-label', tr('settings.dynamic.fixItAria', '一键修：{item}', { item: row.title || row.id }));
          fixBtn.title = row.fixHow || '';
          fixBtn.addEventListener('click', () => runPrivacyFix(row.id, fixBtn, summaryEl));
          fixCell.appendChild(fixBtn);
        }
        rowEl.appendChild(fixCell);
        table.appendChild(rowEl);
      }

      box.appendChild(table);
      tableEl.appendChild(box);
    }

    const notes = (res && res.notes) || [];
    notesEl.textContent = notes.length ? tr('settings.dynamic.notesLine', '补充说明：{notes}', { notes: notes.join('；') }) : '';
    notesEl.className = notes.length ? 'hint is-warn' : 'hint';

    privacyCheckReport = (res && res.report) || '';
    if (copyBtn) copyBtn.disabled = !privacyCheckReport;
  }

  /**
   * 对照基准（任务卡 T2）：把「基准那一版说的」跟「这次跑出来的」摆在一起。
   *
   * 只画差异，不画分数：基准里的结论也是人看的，没有"及格线"这回事。
   * 拿不到基准不算错——源码运行时本来就可能还没生成，给一句能照着做的提示即可。
   */
  async function loadPrivacyBaseline(rows) {
    const headEl = byId('privacy-baseline-head');
    const diffEl = byId('privacy-baseline-diff');
    if (!headEl) return;
    if (!window.nyx || !window.nyx.privacyBaseline) {
      privacyBaselineState = 'error';
      headEl.textContent = tr('settings.dynamic.baselineUnsupported', '对照基准：当前内核没有这个接口。');
      headEl.className = 'hint is-warn';
      if (diffEl) diffEl.hidden = true;
      return;
    }
    privacyBaselineState = 'loading';
    headEl.textContent = tr('settings.dynamic.baselineReading', '对照基准：正在读…');
    headEl.className = 'hint';
    if (diffEl) {
      diffEl.textContent = '';
      diffEl.hidden = true;
    }
    let res = null;
    try {
      res = await window.nyx.privacyBaseline({ rows: rows || null });
    } catch (err) {
      privacyBaselineState = 'error';
      headEl.textContent = tr('settings.dynamic.baselineUnreadableDetail', '对照基准：读不到（{detail}）', { detail: err.message });
      headEl.className = 'hint is-warn';
      return;
    }
    if (!res || res.ok === false) {
      privacyBaselineState = 'error';
      headEl.textContent = tr('settings.dynamic.baselineCompareError', '对照基准：{reason}', { reason: (res && res.error) || tr('settings.dynamic.baselineUnreadable', '读不到原因未知') });
      headEl.className = 'hint is-warn';
      return;
    }
    if (!res.baseline) {
      privacyBaselineState = 'idle';
      headEl.dataset.state = 'idle';
      headEl.textContent = tr('settings.dynamic.baselineCompareMissing', '对照基准：{reason}', { reason: res.error || tr('settings.dynamic.noBaselineYet', '还没有基准') });
      headEl.className = 'hint is-warn';
      return;
    }
    privacyBaselineState = 'ready';
    headEl.dataset.state = 'done';
    const head = `${res.baseline.headline || tr('settings.dynamic.baselineRead', '已读到基准')}｜${res.baseline.fileName}${res.baseline.fromUserData ? '' : tr('settings.dynamic.repositoryCopy', '（仓库副本）')}`;
    headEl.textContent = tr('settings.dynamic.baselineCompareHead', '对照基准：{headline}', { headline: head });
    headEl.className = 'hint';

    // 没传 rows（比如只是打开设置页）就只显示基准本身，不编造"一致"
    if (!res.compare) return;
    const lines = res.compare.lines || [];
    if (!diffEl) return;
    diffEl.textContent = '';
    if (!res.compare.comparable) {
      diffEl.hidden = true;
      headEl.textContent = tr('settings.dynamic.baselineCompareIncomparable', '对照基准：{reason}', { reason: res.compare.error || tr('settings.dynamic.notComparable', '这两份没法比') });
      headEl.className = 'hint is-warn';
      return;
    }
    diffEl.hidden = false;
    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      if (/→|和基准不一样/.test(line)) li.className = 'is-changed';
      if (/这一次没有/.test(line)) li.className = 'is-missing';
      diffEl.appendChild(li);
    }
  }

  /** 观察值/真实值可能是对象：压平成一句人话，别把 JSON 原样糊在表格里 */
  function privacyCheckValueText(value) {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) return value.length ? value.join('、') : tr('settings.dynamic.empty', '（空）');
    if (typeof value === 'object') {
      if (value.allowed) return value.allowed.length ? tr('settings.dynamic.allowed', '放行：{allowed}', { allowed: value.allowed.join('、') }) : tr('settings.dynamic.noDeviceAllowedDefault', '没有默认放行的设备');
      if (value.candidates) return value.candidates.length ? value.candidates.join('、') : tr('settings.dynamic.noCandidates', '没有候选');
      if (value.width !== undefined && value.height !== undefined) return `${value.width}×${value.height}${value.scaleFactor ? tr('settings.dynamic.scale', '（缩放 {scaleFactor}）', { scaleFactor: value.scaleFactor }) : ''}`;
      if (value.vendor !== undefined || value.renderer !== undefined) return `${value.vendor || ''} ${value.renderer || ''}`.trim();
      if (value.blocked !== undefined) return value.blocked ? tr('settings.dynamic.blocked2', '已被拦下') : tr('settings.dynamic.notBlocked2', '没有被拦');
      if (value.detected !== undefined) return value.detected ? tr('settings.dynamic.detected', '检测到') : tr('settings.dynamic.notDetected', '没有检测到');
      if (value.encrypted !== undefined) return value.encrypted ? tr('settings.dynamic.fullyEncrypted', '整条加密') : value.enabled === false ? tr('settings.dynamic.off2', '没开') : tr('settings.dynamic.notEncrypted', '未加密');
      return Object.keys(value).map((key) => `${key}=${value[key]}`).join('，');
    }
    if (typeof value === 'boolean') return value ? tr('settings.dynamic.yes', '是') : tr('settings.dynamic.no', '否');
    return String(value);
  }

  async function runPrivacyCheck(options) {
    if (!window.nyx || !window.nyx.privacyCheck) {
      setStatus(tr('settings.dynamic.thisBuildCannotRun', '当前内核不支持隐私自检（缺少主进程接口）。'), true);
      return;
    }
    const opts = options && typeof options === 'object' ? options : {};
    const groups = Array.isArray(opts.groups) && opts.groups.length ? opts.groups.slice() : null;
    const summaryEl = byId('privacy-check-summary');
    const btn = byId('btn-privacy-check');
    if (summaryEl) {
      summaryEl.textContent = groups
        ? tr('settings.dynamic.runningGroupProbe', '正在补跑这一组…')
        : tr('settings.dynamic.runningProbe', '正在跑（约一秒）…');
      summaryEl.className = 'hint';
    }
    if (btn) btn.disabled = true;
    try {
      // 主进程里有 3 秒硬上限；这里再兜一道，防止 IPC 本身没回来把界面挂住
      const res = await Promise.race([
        window.nyx.privacyCheck(groups ? { groups } : {}),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: tr('settings.dynamic.theSelfCheckTimed', '自检超时（4 秒没有回结果）') }), 4000)),
      ]);
      if (!res || res.ok === false) {
        const badge = byId('privacy-check-badge');
        if (badge) {
          badge.textContent = tr('settings.dynamic.runDidNotFinish', '没跑成');
          badge.className = 'badge bad';
        }
        if (summaryEl) {
          summaryEl.textContent = tr('settings.dynamic.selfCheckNotRun', '自检没跑成：{reason}', { reason: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
          summaryEl.className = 'hint is-warn';
        }
        return;
      }
      renderPrivacyCheck(res);
      // 自检跑完顺手比一次基准：失败只在基准那一行说明，不影响自检结果本身
      loadPrivacyBaseline((res && res.rows) || []).catch((err) => {
        const headEl = byId('privacy-baseline-head');
        if (headEl) {
          headEl.textContent = tr('settings.dynamic.baselineUnreadableDetail', '对照基准：读不到（{detail}）', { detail: err.message });
          headEl.className = 'hint is-warn';
        }
      });
      setStatus(tr('settings.dynamic.privacySelfCheckComplete', '隐私自检完成：{headline}', { headline: (res.summary && res.summary.headline) || tr('settings.dynamic.resultRefreshed', '结果已更新') }));
      if (groups && summaryEl) {
        // 只跑一组时，摘要必须写明"其它组这次没跑"，否则这张表会被当成完整结论。
        summaryEl.textContent = tr('settings.dynamic.onlyGroupRan', '{headline}（这次只跑了这一组，其它组的结果不是这次跑的）', { headline: (res.summary && res.summary.headline) || tr('settings.dynamic.resultRefreshed', '结果已更新') });
      }
      loadPrivacyFixLog();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /**
   * 修复历史（T2.3）：只显示"哪项、哪类动作、成没成"。
   *
   * 这里没有任何观察值/真实值可显示——不是靠前端自觉，而是记录时就没存（见 `privacy-fix-log.js`）。
   */
  async function loadPrivacyFixLog() {
    const lineEl = byId('privacy-fix-log-line');
    const exportBtn = byId('btn-privacy-fix-log-export');
    if (!lineEl) return;
    if (!window.nyx || !window.nyx.privacyFixLog) {
      lineEl.textContent = tr('settings.dynamic.fixLogUnsupported', '修复历史：当前内核没有这个接口。');
      lineEl.className = 'hint is-warn';
      if (exportBtn) exportBtn.disabled = true;
      return;
    }
    let res = null;
    try {
      res = await window.nyx.privacyFixLog();
    } catch (err) {
      lineEl.textContent = tr('settings.dynamic.fixLogReadFailed', '修复历史：读不到（{detail}）', { detail: err.message });
      lineEl.className = 'hint is-warn';
      if (exportBtn) exportBtn.disabled = true;
      return;
    }
    if (!res || res.ok === false) {
      lineEl.textContent = tr('settings.dynamic.fixLogReadFailed', '修复历史：读不到（{detail}）', { detail: (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因') });
      lineEl.className = 'hint is-warn';
      if (exportBtn) exportBtn.disabled = true;
      return;
    }
    if (!res.total) {
      lineEl.textContent = tr('settings.dynamic.fixLogEmpty', '修复历史：还没有修复记录。');
      lineEl.className = 'hint';
      if (exportBtn) exportBtn.disabled = true;
      return;
    }
    const latest = res.recent && res.recent[0] && res.recent[0].line ? res.recent[0].line : '';
    lineEl.textContent = tr('settings.dynamic.fixLogSummary', '修复历史：{n} 条（最多留 {cap} 条）。最近一次：{line}', { n: res.total, cap: res.cap, line: latest });
    lineEl.className = 'hint';
    if (exportBtn) exportBtn.disabled = false;
  }

  function wireFixLogExport() {
    if (privacyFixLogWired) return;
    const exportBtn = byId('btn-privacy-fix-log-export');
    if (!exportBtn) return;
    privacyFixLogWired = true;
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      try {
        const res = await window.nyx.privacyFixLogExport();
        if (!res || res.ok !== true) {
          if (res && res.cancelled === true) {
            setStatus(tr('settings.dynamic.fixLogExportCancelled', '没有导出：你取消了。'));
            return;
          }
          const reason = (res && res.error) || tr('settings.dynamic.unknownReason', '未知原因');
          setStatus(tr('settings.dynamic.fixLogExportFailed', '没能导出修复历史：{reason}', { reason }), true);
          return;
        }
        setStatus(tr('settings.dynamic.fixLogExported', '已导出 {n} 条记录：{path}', { n: res.count, path: res.path }));
      } finally {
        exportBtn.disabled = false;
      }
    });
  }

  function wirePrivacyCheck() {
    if (privacyCheckWired) return;
    const runBtn = byId('btn-privacy-check');
    const copyBtn = byId('btn-privacy-check-copy');
    if (!runBtn) return;
    privacyCheckWired = true;
    runBtn.addEventListener('click', () => {
      runPrivacyCheck().catch((err) => setStatus(tr('settings.dynamic.selfCheckError', '自检出错：{message}', { message: err.message }), true));
    });
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        if (!privacyCheckReport) return;
        // 走主进程写剪贴板（渲染层的 navigator.clipboard 在文件页里不可靠）
        const res = await window.nyx.digestCopy(privacyCheckReport);
        if (res && res.ok === false) {
          setStatus(tr('settings.dynamic.couldCopy', '复制失败：{error}', { error: res.error || tr('settings.dynamic.unknownReason', '未知原因') }), true);
          return;
        }
        setStatus(tr('settings.dynamic.selfCheckReportCopied', '自检报告已复制到剪贴板'));
      });
    }
  }

  // 主界面加载失败页（A4）的「打开诊断」会要求设置窗口直接落到「诊断」分区
  if (window.nyx.onSettingsSection) {
    window.nyx.onSettingsSection((section) => {
      if (!SEC_LABELS[section]) return;
      activate(section);
    });
  }

  /* ---------------------------------------------------------------- */
  /* 拦截引擎（1.22 M1 T1.3）                                           */
  /* ---------------------------------------------------------------- */

  let blockerWired = false;

  function blockerStatus(text, tone) {
    const el = byId('blocker-status');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-warn', tone === 'warn');
    el.classList.toggle('is-ok', tone === 'ok');
  }

  function renderBlocker(payload) {
    if (!payload || payload.ok !== true) {
      blockerStatus(tr('settings.dynamic.blockerReadFailed', '读不到拦截状态：{reason}', {
        reason: (payload && payload.error) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
      return;
    }
    const loaded = payload.loaded || {};
    const modeLabel = (payload.modes || []).find((item) => item.mode === payload.mode);
    const badge = byId('blocker-badge');
    if (badge) {
      badge.textContent = modeLabel ? modeLabel.label : payload.mode;
      badge.className = `badge ${loaded.ok === true && payload.mode !== 'off' ? 'ok' : 'warn'}`;
    }
    for (const mode of ['off', 'standard', 'strict']) {
      const el = byId(`blocker-mode-${mode}`);
      if (el) el.checked = payload.mode === mode;
    }
    const summary = byId('blocker-summary');
    if (summary) summary.textContent = payload.summary || '';

    // 列表本身的账：几条规则、哪个版本、校验有没有过。数字来自主进程，界面不自己算。
    const facts = byId('blocker-list-facts');
    if (facts) {
      if (loaded.ok !== true) {
        facts.textContent = loaded.error || tr('settings.dynamic.blockerListFailed', '列表没载入，现在不拦任何请求。');
        facts.classList.add('is-warn');
      } else {
        const stats = loaded.stats || {};
        const hosts = Number(stats.blockHosts) || 0;
        const paths = Number(stats.blockPaths) || 0;
        const ignored = Number(stats.ignoredOptions) || 0;
        facts.classList.remove('is-warn');
        facts.textContent = tr(
          'settings.dynamic.blockerListFacts',
          '规则 {total} 条（域名 {hosts} / 路径 {paths}），清单版本 {version}，校验 {sha}。{ignored}',
          {
            total: Number(stats.rules) || hosts + paths,
            hosts,
            paths,
            version: loaded.version || tr('settings.dynamic.unknown', '未知'),
            sha: loaded.sha256 ? String(loaded.sha256).slice(0, 8) : tr('settings.dynamic.unknown', '未知'),
            ignored: ignored > 0
              ? tr('settings.dynamic.blockerIgnoredOptions', '另有 {n} 条写法的 $ 选项被忽略（不参与匹配）。', { n: ignored })
              : '',
          },
        );
      }
    }

    const list = byId('blocker-allow-list');
    const empty = byId('blocker-allow-empty');
    if (list && empty) {
      list.textContent = '';
      for (const host of payload.allow || []) {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'site-host';
        name.textContent = host;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-mini';
        remove.dataset.allow = host;
        remove.textContent = tr('settings.dynamic.remove', '移除');
        remove.setAttribute('aria-label', tr('settings.dynamic.blockerAllowRemove', '不再放行 {host}', { host }));
        li.appendChild(name);
        li.appendChild(remove);
        list.appendChild(li);
      }
      empty.hidden = (payload.allow || []).length > 0;
    }
    renderBlockerLists(payload.lists || []);
  }

  /** 自定义列表（T1.5）：每行一个名字 + 启停 + 导出 + 删除；坏行数直接挂在行上 */
  function renderBlockerLists(lists) {
    const box = byId('blocker-lists');
    const empty = byId('blocker-lists-empty');
    if (!box || !empty) return;
    box.textContent = '';
    for (const item of lists) {
      const li = document.createElement('li');
      const label = document.createElement('label');
      label.className = 'blocker-list-toggle';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = item.enabled !== false;
      check.dataset.listToggle = item.id;
      check.setAttribute('aria-label', tr('settings.dynamic.blockerListToggleLabel', '启用「{name}」', { name: item.name }));
      const text = document.createElement('span');
      text.textContent = item.line || item.name;
      label.appendChild(check);
      label.appendChild(text);
      li.appendChild(label);

      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'btn btn-mini';
      exportBtn.dataset.listExport = item.id;
      exportBtn.textContent = tr('settings.dynamic.blockerListExport', '导出');
      exportBtn.setAttribute('aria-label', tr('settings.dynamic.blockerListExportLabel', '把「{name}」导出成文本文件', { name: item.name }));
      li.appendChild(exportBtn);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-mini btn-danger';
      removeBtn.dataset.listRemove = item.id;
      removeBtn.textContent = tr('settings.dynamic.remove', '移除');
      removeBtn.setAttribute('aria-label', tr('settings.dynamic.blockerListRemoveLabel', '删掉「{name}」', { name: item.name }));
      li.appendChild(removeBtn);

      if (Array.isArray(item.badLines) && item.badLines.length > 0) {
        const bad = document.createElement('ul');
        bad.className = 'blocker-bad-lines';
        for (const entry of item.badLines.slice(0, 8)) {
          const one = document.createElement('li');
          one.textContent = tr('settings.dynamic.blockerListBadLine', '第 {line} 行：{reason}', {
            line: Number(entry.lineNumber) || 0,
            reason: entry.reason || tr('settings.dynamic.unknownReason', '原因未知'),
          });
          bad.appendChild(one);
        }
        li.appendChild(bad);
      }
      box.appendChild(li);
    }
    empty.hidden = lists.length > 0;
  }

  function blockerListsStatus(text, tone) {
    const el = byId('blocker-lists-status');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-warn', tone === 'warn');
    el.classList.toggle('is-ok', tone === 'ok');
  }

  async function saveBlockers(patch, okText) {
    let res = null;
    try {
      res = await window.nyx.blockerLists(patch);
    } catch (err) {
      res = { ok: false, error: (err && err.message) || '' };
    }
    if (!res || res.ok !== true) {
      blockerListsStatus(tr('settings.dynamic.blockerListsFailed', '没改成：{reason}', {
        reason: (res && res.error) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
      return false;
    }
    renderBlocker(res);
    blockerListsStatus(okText || tr('settings.dynamic.blockerListsSaved', '已生效。'), 'ok');
    return true;
  }

  async function loadBlocker() {
    try {
      renderBlocker(await window.nyx.blockerState());
    } catch (err) {
      blockerStatus(tr('settings.dynamic.blockerReadFailed', '读不到拦截状态：{reason}', {
        reason: (err && err.message) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
    }
    // 明细与档位一起刷：用户点进这一页，最想看到的往往是「刚刚拦了什么」
    await loadBlockerStats();
  }

  async function loadBlockerStats() {
    const line = byId('blocker-stats-line');
    const list = byId('blocker-recent');
    const empty = byId('blocker-recent-empty');
    let res = null;
    try {
      res = await window.nyx.blockerStats();
    } catch (err) {
      res = { ok: false, error: (err && err.message) || '' };
    }
    if (!res || res.ok !== true) {
      if (line) {
        line.textContent = tr('settings.dynamic.blockerStatsReadFailed', '读不到拦截记录：{reason}', {
          reason: (res && res.error) || tr('settings.dynamic.unknownReason', '原因未知'),
        });
        line.classList.add('is-warn');
      }
      return;
    }
    if (line) {
      line.textContent = res.line || tr('settings.dynamic.blockerStatsNone', '这一段时间没有拦到任何请求。');
      line.classList.remove('is-warn');
    }
    if (list && empty) {
      list.textContent = '';
      for (const entry of res.recent || []) {
        const li = document.createElement('li');
        li.textContent = entry.line;
        list.appendChild(li);
      }
      empty.hidden = (res.recent || []).length > 0;
    }
  }

  async function clearBlockerStats() {
    let res = null;
    try {
      res = await window.nyx.blockerClearStats();
    } catch (err) {
      res = { ok: false, error: (err && err.message) || '' };
    }
    if (!res || res.ok !== true) {
      blockerStatus(tr('settings.dynamic.blockerStatsClearFailed', '没能清空记录：{reason}', {
        reason: (res && res.error) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
      return;
    }
    blockerStatus(tr('settings.dynamic.blockerStatsCleared', '已清空 {n} 条记录（档位与放行名单没变）。', {
      n: Number(res.removed) || 0,
    }), 'ok');
    await loadBlockerStats();
  }

  async function saveBlocker(patch) {
    let res = null;
    try {
      res = await window.nyx.blockerSet(patch);
    } catch (err) {
      blockerStatus(tr('settings.dynamic.blockerSaveFailed', '没改成：{reason}', {
        reason: (err && err.message) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
      return false;
    }
    if (!res || res.ok !== true) {
      blockerStatus(tr('settings.dynamic.blockerSaveFailed', '没改成：{reason}', {
        reason: (res && res.error) || tr('settings.dynamic.unknownReason', '原因未知'),
      }), 'warn');
      return false;
    }
    renderBlocker(res);
    blockerStatus(tr('settings.dynamic.blockerSaved', '已生效。'), 'ok');
    return true;
  }

  function wireBlocker() {
    if (blockerWired) return;
    blockerWired = true;
    for (const mode of ['off', 'standard', 'strict']) {
      const el = byId(`blocker-mode-${mode}`);
      if (!el) continue;
      el.addEventListener('change', () => {
        if (el.checked) saveBlocker({ mode });
      });
    }
    const add = byId('btn-blocker-allow-add');
    const input = byId('blocker-allow-input');
    if (add && input) {
      add.addEventListener('click', () => {
        const value = input.value.trim();
        if (!value) {
          blockerStatus(tr('settings.dynamic.blockerAllowNeedValue', '先填一个域名，再点加入放行。'), 'warn');
          return;
        }
        saveBlocker({ addAllow: value }).then((ok) => {
          if (ok) input.value = '';
        });
      });
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        add.click();
      });
    }
    const list = byId('blocker-allow-list');
    if (list) {
      list.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-allow]');
        if (!btn) return;
        saveBlocker({ removeAllow: btn.dataset.allow });
      });
    }
    const refresh = byId('btn-blocker-stats-refresh');
    if (refresh) refresh.addEventListener('click', () => { loadBlockerStats(); });
    const clear = byId('btn-blocker-clear-stats');
    if (clear) clear.addEventListener('click', () => { clearBlockerStats(); });

    const importBtn = byId('btn-blocker-list-import');
    if (importBtn) {
      importBtn.addEventListener('click', () => {
        const nameInput = byId('blocker-list-name');
        const textInput = byId('blocker-list-text');
        const text = textInput ? textInput.value : '';
        if (!text.trim()) {
          blockerListsStatus(tr('settings.dynamic.blockerListNeedText', '先把列表内容粘进来，再点导入。'), 'warn');
          return;
        }
        saveBlockers({ action: 'import', name: nameInput ? nameInput.value : '', text }, tr('settings.dynamic.blockerListImported', '列表已导入并立刻生效。')).then((ok) => {
          if (ok && textInput) textInput.value = '';
          if (ok && nameInput) nameInput.value = '';
        });
      });
    }
    const listsBox = byId('blocker-lists');
    if (listsBox) {
      listsBox.addEventListener('click', (event) => {
        const exportBtn = event.target.closest('[data-list-export]');
        if (exportBtn) {
          window.nyx.blockerLists({ action: 'export', id: exportBtn.dataset.listExport }).then((res) => {
            if (res && res.ok) {
              blockerListsStatus(tr('settings.dynamic.blockerListExported', '已导出到 {path}', { path: res.path }), 'ok');
            } else if (res && res.canceled) {
              blockerListsStatus(tr('settings.dynamic.blockerListExportCanceled', '你取消了导出。'), 'warn');
            } else {
              blockerListsStatus(tr('settings.dynamic.blockerListsFailed', '没改成：{reason}', {
                reason: (res && res.error) || tr('settings.dynamic.unknownReason', '原因未知'),
              }), 'warn');
            }
          });
          return;
        }
        const removeBtn = event.target.closest('[data-list-remove]');
        if (removeBtn) {
          saveBlockers({ action: 'remove', id: removeBtn.dataset.listRemove }, tr('settings.dynamic.blockerListRemoved', '列表已删除，规则立刻失效。'));
        }
      });
      listsBox.addEventListener('change', (event) => {
        const toggle = event.target.closest('[data-list-toggle]');
        if (!toggle) return;
        saveBlockers({ action: 'toggle', id: toggle.dataset.listToggle, enabled: toggle.checked },
          toggle.checked ? tr('settings.dynamic.blockerListEnabled', '已启用。') : tr('settings.dynamic.blockerListDisabled', '已停用。'));
      });
    }
  }

  init();
})();
