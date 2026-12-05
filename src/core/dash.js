'use strict';

/**
 * MPEG-DASH（MPD）清单解析：纯逻辑，不碰网络、不碰磁盘、不读时钟。
 *
 * 为什么单独成模块：DASH 的地址规则比 HLS 绕得多（BaseURL 四层逐级拼接、
 * SegmentTemplate 的 $Number$ / $Time$ 两套计数、SegmentTimeline 的 r=-1 重复、
 * SegmentList / SegmentBase 两种完全不同的分片表达），把这些规则写成纯函数
 * 就能用 20 多条断言离线跑完，不用起 Electron、不用真网络。
 *
 * 三条边界（与 hls.js 保持一致）：
 * - 不做 DRM 破解：只要清单里出现 ContentProtection 就判 drm 并拒绝；
 * - 不新增依赖：XML 只按 DASH 需要的程度手写解析（元素、属性、文本、实体）；
 * - 隐私模式不落盘：这里只解析，落盘由下载层决定。
 *
 * 已知边界（1.21.0 P0）：只看第一个 Period；SegmentBase 单文件索引式不下载。
 */

/** 单份清单允许的最大分片数（防止坏清单把内存和用户带宽吃光） */
const MAX_SEGMENTS = 5000;

/** 解析阶段最多展开这么多段：比上限多 1，用来区分"正好到上限"与"明显超了" */
const EXPAND_LIMIT = MAX_SEGMENTS + 1;

/** 只认 XML 里最常见的五个命名实体；数字实体另外处理 */
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/* ------------------------------ 实体与 XML ------------------------------ */

/** 还原 `&amp;` / `&#38;` / `&#x26;` 这类实体；认不出就原样保留，不抛错 */
function decodeEntities(text) {
  return String(text || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : match;
  });
}

/** `mpd:SegmentTemplate` → `SegmentTemplate`；没有前缀就原样返回 */
function localNameOf(name) {
  const text = String(name || '');
  const colon = text.lastIndexOf(':');
  return colon >= 0 ? text.slice(colon + 1) : text;
}

/**
 * 从 `<` 位置读一个标签，直到引号外的 `>`。
 * 返回 `{ name, localName, attrs, close, selfClosing, end }`；读到文件尾返回 null。
 */
function readTag(source, start) {
  let cursor = start + 1;
  let quote = '';
  while (cursor < source.length) {
    const ch = source[cursor];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      break;
    }
    cursor += 1;
  }
  if (cursor >= source.length) return null;
  let body = source.slice(start + 1, cursor);
  let close = false;
  let selfClosing = false;
  if (body.startsWith('/')) {
    close = true;
    body = body.slice(1);
  }
  if (body.endsWith('/')) {
    selfClosing = true;
    body = body.slice(0, -1);
  }
  body = body.trim();
  if (!body) return { name: '', localName: '', attrs: {}, close: false, selfClosing: true, end: cursor + 1 };
  const space = body.search(/\s/);
  const name = (space < 0 ? body : body.slice(0, space)).trim();
  const attrText = space < 0 ? '' : body.slice(space);
  const attrs = {};
  if (attrText) {
    const pattern = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let match = pattern.exec(attrText);
    while (match) {
      const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
      attrs[match[1]] = decodeEntities(value);
      match = pattern.exec(attrText);
    }
  }
  return { name, localName: localNameOf(name), attrs, close, selfClosing, end: cursor + 1 };
}

/**
 * 极简 XML 树：只保留元素与文本，忽略注释 / 声明 / DOCTYPE / CDATA 标记。
 * DASH 清单不需要完整 XML 语义，这样就不引第三方库。
 */
function parseXml(text) {
  const document = { name: '#document', localName: '#document', attrs: {}, children: [], text: '' };
  const stack = [document];
  const source = String(text || '');
  const appendText = (chunk, decode) => {
    const current = stack[stack.length - 1];
    const value = decode ? decodeEntities(chunk) : chunk;
    if (value) current.text += value;
  };
  let index = 0;
  while (index < source.length) {
    const lt = source.indexOf('<', index);
    if (lt < 0) {
      appendText(source.slice(index), true);
      break;
    }
    if (lt > index) appendText(source.slice(index, lt), true);
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      appendText(end < 0 ? source.slice(lt + 9) : source.slice(lt + 9, end), false);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      const end = source.indexOf('>', lt + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    const tag = readTag(source, lt);
    if (!tag) {
      index = source.length;
      break;
    }
    index = tag.end;
    if (tag.close) {
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth].localName === tag.localName) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }
    if (!tag.name) continue;
    const node = { name: tag.name, localName: tag.localName, attrs: tag.attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!tag.selfClosing) stack.push(node);
  }
  return document;
}

/* ------------------------------ 节点取值 ------------------------------ */

/** 属性读取：先按原名，再按去前缀的本地名（兼容 `mpd:type` 这类写法） */
function attr(node, name, fallback) {
  if (!node || !node.attrs) return fallback;
  const attrs = node.attrs;
  if (Object.prototype.hasOwnProperty.call(attrs, name)) return attrs[name];
  const lower = String(name).toLowerCase();
  for (const key of Object.keys(attrs)) {
    if (localNameOf(key).toLowerCase() === lower) return attrs[key];
  }
  return fallback;
}

/** 直接子元素里挑出指定本地名的，保持文档顺序 */
function children(node, localName) {
  const list = node && Array.isArray(node.children) ? node.children : [];
  return localName ? list.filter((child) => child.localName === localName) : list;
}

/** 第一个同名子元素，没有就 null */
function firstChild(node, localName) {
  return children(node, localName)[0] || null;
}

/** 元素的直接文本（BaseURL 会用到），去首尾空白 */
function textOf(node) {
  return node && typeof node.text === 'string' ? node.text.trim() : '';
}

/** 深度优先遍历整棵树（DRM 判定要在任何层级找 ContentProtection） */
function walk(node, visitor) {
  if (!node) return;
  visitor(node);
  for (const child of node.children || []) walk(child, visitor);
}

/** 字符串转数字；空串 / 非法值给 fallback（默认 0） */
function toNumber(value, fallback) {
  const num = Number(String(value === undefined || value === null ? '' : value).trim());
  if (Number.isFinite(num)) return num;
  return fallback === undefined ? 0 : fallback;
}

/** 秒数保留三位小数，避免 0.1 + 0.2 这类浮点噪音进断言与界面 */
function roundSeconds(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 1000) / 1000;
}

/* ------------------------------ 地址与时长 ------------------------------ */

/**
 * 逐层拼 BaseURL：父地址 + 相对地址，出来的是绝对地址。
 * 父地址不合法时尽量拼出能看的串（不抛错），保证解析不因一个坏 BaseURL 整份失败。
 */
function joinBaseUrl(parentBase, childText) {
  const text = String(childText || '').trim();
  const parent = String(parentBase || '').trim();
  if (!text) return parent;
  try {
    return new URL(text, parent).href;
  } catch {
    // 绝对地址自己就能成立；相对地址只能靠字符串拼接兜住
    try {
      return new URL(text).href;
    } catch {
      if (!parent) return text;
      return parent.endsWith('/') ? `${parent}${text}` : `${parent}/${text}`;
    }
  }
}

/** 分片地址补全：base 是这一档码率自己的绝对目录地址 */
function resolveUrl(raw, baseUrl) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    return new URL(text, String(baseUrl || '')).href;
  } catch {
    try {
      return new URL(text).href;
    } catch {
      return text;
    }
  }
}

/**
 * 解析字节区间写法：`"0-2047"` / `"2048-"` → `{start, end}`（end 为闭区间，缺省 -1 表示"到末尾"）。
 * 认不出就回 null——宁可让调用方说"没有索引区间"，也不要编一个 0-0 去取一个字节。
 */
function parseRange(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const match = /^(\d+)\s*-\s*(\d*)$/.exec(text);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] === '' ? -1 : Number(match[2]);
  if (!Number.isFinite(start) || start < 0) return null;
  if (end >= 0 && end < start) return null;
  return { start, end };
}

/**
 * 解析 ISO 8601 时长：`PT1H2M3.5S` / `PT30S` / `P1DT2H` → 秒。
 * 解析不了返回 0（调用方据此说"没写总时长"，不编一个数）。
 */
function parseIsoDuration(text) {
  const source = String(text || '').trim();
  if (!source) return 0;
  const match = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(source);
  if (!match) return 0;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  if (!Number.isFinite(total) || total < 0) return 0;
  return Math.round(total * 1e6) / 1e6;
}

/* ------------------------------ 模板与时间线 ------------------------------ */

/** `$$` 的占位哨兵：NUL 不可能出现在清单里，替换完再还原成字面 `$` */
const DOLLAR_ESCAPE = '\u0000';

/**
 * 替换 SegmentTemplate 里的占位符：
 * `$RepresentationID$`、`$Number$`、`$Bandwidth$`、`$Time$`，
 * 也认 `$Number%05d$` 这种 printf 写法（按宽度补零）。未知占位符原样保留。
 *
 * `$$` 是 DASH 规定的转义（MPEG-DASH §5.3.9.4.4，替换成字面 `$`）。
 * 顺序必须是「先把 `$$` 换成哨兵 → 再替换 `$Xxx$` → 最后还原哨兵」：
 * 如果直接按 `$…$` 正则一遍扫过，`$$Number$` 会让第一个 `$` 跟后面的 `$` 配对失败，
 * 从第二个 `$` 起又被当成 `$Number$`，结果错解成「$ + 段号」；先换成非 `$` 的哨兵
 * 就切断了这种跨转义符配对，`$$Number$` 才会老老实实变成字面 `$Number$`。
 */
function resolveTemplate(template, vars) {
  const source = String(template || '');
  if (!source) return '';
  const table = vars || {};
  const guarded = source.split('$$').join(DOLLAR_ESCAPE);
  const replaced = guarded.replace(/\$([A-Za-z][A-Za-z0-9]*)(?:%0?(\d*)d)?\$/g, (match, name, width) => {
    if (!Object.prototype.hasOwnProperty.call(table, name)) return match;
    const value = table[name];
    if (value === undefined || value === null) return match;
    const text = String(value);
    if (width) {
      const target = Math.max(1, Number(width) || 0);
      return text.padStart(target, '0');
    }
    return text;
  });
  return replaced.split(DOLLAR_ESCAPE).join('$');
}

/**
 * 把 `<SegmentTimeline>` 展开成 `[{ t, d }]`（t 是段起始时间，单位 timescale ticks）。
 * r 的语义：缺省 0 表示只出现一次；正数表示额外重复 r 次；-1 表示一直重复到
 * 下一个 `<S>` 的 t、Period 结束，或者（两者都没有时）MAX_SEGMENTS 上限。
 */
function expandTimeline(timelineNode, options) {
  const opts = options || {};
  const limit = Number.isInteger(opts.limit) ? opts.limit : EXPAND_LIMIT;
  const periodEndTicks = Number.isFinite(opts.periodEndTicks) ? opts.periodEndTicks : null;
  const items = children(timelineNode, 'S');
  const out = [];
  let cursor = 0;
  for (let index = 0; index < items.length; index += 1) {
    if (out.length >= limit) break;
    const node = items[index];
    const duration = toNumber(attr(node, 'd', ''), 0);
    if (!(duration > 0)) break; // 没有 d 的 S 算不出来，后面的也别瞎猜
    const rawT = attr(node, 't', '');
    const hasT = String(rawT === undefined || rawT === null ? '' : rawT).trim() !== '';
    const start = hasT ? toNumber(rawT, 0) : cursor;
    const rawR = attr(node, 'r', '');
    const repeat = String(rawR === undefined || rawR === null ? '' : rawR).trim() === '' ? 0 : toNumber(rawR, 0);
    let count = 1;
    if (repeat >= 0) {
      count = repeat + 1;
    } else {
      const next = items[index + 1];
      const nextT = next ? attr(next, 't', '') : '';
      const nextHasT = next ? String(nextT === undefined || nextT === null ? '' : nextT).trim() !== '' : false;
      if (nextHasT) {
        count = Math.ceil((toNumber(nextT, 0) - start) / duration);
      } else if (next) {
        // 下一条没写 t，默认接着这一条走；r=-1 没有可数的终点，按一条处理
        count = 1;
      } else if (periodEndTicks !== null) {
        count = Math.ceil((periodEndTicks - start) / duration);
      } else {
        // 契约：没有下一个 S、也没有 Period 终点时，重复到 MAX_SEGMENTS 为止
        count = Math.max(1, MAX_SEGMENTS - out.length);
      }
    }
    if (!Number.isFinite(count) || count <= 0) count = 1;
    const room = limit - out.length;
    if (room <= 0) break;
    count = Math.min(count, room);
    for (let step = 0; step < count; step += 1) {
      out.push({ t: start + step * duration, d: duration });
    }
    cursor = start + count * duration;
  }
  return out;
}

/* ------------------------------ 分片构建 ------------------------------ */

/**
 * SegmentTemplate 的写法有两种：带 SegmentTimeline（$Time$ 有真实起点）和只给
 * duration（按 Period 总时长平均切，$Time$ 用"序号 × 每段 ticks"推）。
 */
function buildTemplateSegments(options) {
  const template = options.template;
  const base = options.base;
  const id = options.id;
  const bandwidth = options.bandwidth;
  const media = options.media;
  const result = { init: null, segments: [], reason: '' };
  const timescale = Math.max(1, toNumber(attr(template, 'timescale', '1'), 1));
  const startNumber = toNumber(attr(template, 'startNumber', '1'), 1);
  // §5.3.9.2.2：@presentationTimeOffset 是「这份 Representation 首帧在媒体时间轴上的位置」
  // （除以 @timescale 后就是相对 Period 起点的秒数）。SegmentTimeline 的 S@t 记在媒体时间轴上
  // （所以真实清单里首条 S@t 通常正好等于 pto），而 $Time$ 要的是 MPD 起点时间，
  // 因此必须按 (t - presentationTimeOffset) 算——不减就会把整条时间轴顶到 pto 那么远。
  const presentationTimeOffset = Number.isFinite(options.presentationTimeOffset)
    ? Number(options.presentationTimeOffset)
    : 0;
  const initTemplate = String(attr(template, 'initialization', '') || '').trim();

  if (initTemplate) {
    const url = resolveTemplate(initTemplate, {
      RepresentationID: id,
      Bandwidth: bandwidth,
      Number: startNumber,
      Time: 0,
    });
    result.init = { url: resolveUrl(url, base) };
  }

  // startTicks 是**MPD 起点时间**（相对 Period 起点的 tick），不是媒体时间轴上的 t：
  // SegmentTimeline 那条路要先减掉 presentationTimeOffset 再进来。
  const makeSegment = (position, startTicks, durationTicks) => ({
    url: resolveUrl(
      resolveTemplate(media, {
        RepresentationID: id,
        Bandwidth: bandwidth,
        Number: startNumber + position,
        Time: startTicks,
      }),
      base,
    ),
    index: position,
    duration: roundSeconds(durationTicks / timescale),
  });

  const timelineNode = firstChild(template, 'SegmentTimeline');
  if (timelineNode) {
    const entries = expandTimeline(timelineNode, {
      periodEndTicks: options.periodDuration > 0 ? options.periodDuration * timescale : null,
    });
    // S@t 记在媒体时间轴上（首条 S@t 通常等于 pto），减掉 pto 才是 MPD 起点时间
    result.segments = entries.map((entry, position) => makeSegment(position, entry.t - presentationTimeOffset, entry.d));
    if (!result.segments.length) {
      result.reason = '这份码率的 SegmentTimeline 里没有可用的 <S> 分段条目。';
    }
    return result;
  }

  const segmentTicks = toNumber(attr(template, 'duration', ''), 0);
  if (!(segmentTicks > 0)) {
    result.reason = '这份码率的 SegmentTemplate 既没有 SegmentTimeline，也没有 duration 属性，算不出每段多长。';
    return result;
  }
  if (!(options.periodDuration > 0)) {
    result.reason = '清单里没写总时长（mediaPresentationDuration / Period@duration），算不出要下多少段。';
    return result;
  }
  const total = Math.ceil((options.periodDuration * timescale) / segmentTicks - 1e-9);
  const count = Math.max(0, Math.min(EXPAND_LIMIT, total));
  for (let position = 0; position < count; position += 1) {
    // 时长型（无 SegmentTimeline）没有媒体时间轴原点，段起点直接从 Period 起点按序号数；
    // 这里的 pto 不该再减一次——真减了第一段就变成负时间，地址直接废掉。
    result.segments.push(makeSegment(position, position * segmentTicks, segmentTicks));
  }
  return result;
}

/** SegmentList：Init 用 `<Initialization sourceURL>`，分片逐个列在 `<SegmentURL media>` */
function buildListSegments(options) {
  const list = options.list;
  const base = options.base;
  const result = { init: null, segments: [], reason: '' };
  const timescale = Math.max(1, toNumber(attr(list, 'timescale', '1'), 1));
  const defaultTicks = toNumber(attr(list, 'duration', ''), 0);
  const initNode = firstChild(list, 'Initialization');
  if (initNode) {
    const initUrl = String(attr(initNode, 'sourceURL', '') || '').trim();
    const initRange = parseRange(attr(initNode, 'range', ''));
    // 初始化段也可以不写 sourceURL：那时它就躺在 BaseURL 指的那个文件里，靠 @range 定位
    // （单文件多段的清单就是这么写的）。所以兜底是 base 本身，不是空串。
    const resolved = initUrl ? resolveUrl(initUrl, base) : base;
    if (resolved) {
      result.init = { url: resolved };
      if (initRange) result.init.range = initRange;
    }
  }

  const timelineNode = firstChild(list, 'SegmentTimeline');
  const entries = timelineNode
    ? expandTimeline(timelineNode, {
        periodEndTicks: options.periodDuration > 0 ? options.periodDuration * timescale : null,
      })
    : [];

  // SegmentList@duration 是"每段多长"的默认值，SegmentTimeline 在时逐段按 S@d 覆盖（Timeline 优先）
  let openRange = '';
  let rangeLess = 0;
  for (const node of children(list, 'SegmentURL')) {
    const media = String(attr(node, 'media', '') || '').trim();
    // MPEG-DASH §5.3.9.3.1：SegmentURL@media 是可选属性。缺省时这一段就在 BaseURL
    // 指向的那个文件里，具体位置由 @mediaRange 给出——这正是"只识别不产分片"的那个缺口。
    const url = media ? resolveUrl(media, base) : base;
    if (!url) continue;
    const position = result.segments.length;
    const durationTicks = entries[position] ? entries[position].d : defaultTicks;
    const segment = {
      url,
      index: position,
      duration: roundSeconds(durationTicks / timescale),
    };
    // 统一成和 SegmentBase/indexRange 一样的 {start,end}，别把原始字符串漏给上层
    const rawRange = attr(node, 'mediaRange', '');
    const mediaRange = parseRange(rawRange);
    if (mediaRange) {
      // 只给起点（"1000-"）时不知道文件有多长，取不到这一段的边界。
      // 这时若把 byteRange 丢掉，下载层会"不带 Range"取整份文件、每段都写整份——
      // 文件长度对、内容全错，而且是静默的。所以宁可明确拒绝。
      if (mediaRange.end < 0) {
        openRange = rawRange;
        break;
      }
      segment.byteRange = mediaRange;
    } else if (!media) {
      // 连 media 也没写：这一段就是 base 那个整文件，只在"只有一段"时说得通。
      rangeLess += 1;
    }
    result.segments.push(segment);
  }
  if (openRange) {
    result.segments = [];
    result.reason =
      `这份码率的分片只给了起点（mediaRange="${openRange}"），不知道文件多长、也就取不到这一段的边界。` +
      '这一版不支持这种只写起点的清单，先不下，免得下回来是一个长度对、内容全错的文件。';
    return result;
  }
  if (rangeLess > 1) {
    // 多个分片都不带 media 与 mediaRange → 每一段都会是"整份 base 文件"，拼出来必然错。
    result.segments = [];
    result.reason =
      '这份码率的 ' + String(rangeLess) + ' 个分片都指向同一个整文件、又没写字节区间，' +
      '没法判断每一段该取哪一块。这一版不下这种清单。';
    return result;
  }
  if (!result.segments.length) {
    result.reason = '这份码率的 SegmentList 里没有可用的 SegmentURL 分片地址。';
  }
  return result;
}

/** SegmentTemplate 在 AdaptationSet 与 Representation 两级都可能有，属性逐项合并（近的赢） */
function mergeSegmentTemplate(parent, child) {
  if (!parent && !child) return null;
  if (!parent) return child;
  if (!child) return parent;
  const attrs = { ...parent.attrs, ...child.attrs };
  const timeline = firstChild(child, 'SegmentTimeline') || firstChild(parent, 'SegmentTimeline');
  return { attrs, children: timeline ? [timeline] : [] };
}

/** SegmentList 同理：属性叠加，Initialization / SegmentTimeline / SegmentURL 按"近的优先" */
function mergeSegmentList(parent, child) {
  if (!parent && !child) return null;
  if (!parent) return child;
  if (!child) return parent;
  const attrs = { ...parent.attrs, ...child.attrs };
  const init = firstChild(child, 'Initialization') || firstChild(parent, 'Initialization');
  const timeline = firstChild(child, 'SegmentTimeline') || firstChild(parent, 'SegmentTimeline');
  const urls = children(child, 'SegmentURL').length ? children(child, 'SegmentURL') : children(parent, 'SegmentURL');
  const merged = [];
  if (init) merged.push(init);
  if (timeline) merged.push(timeline);
  merged.push(...urls);
  return { attrs, children: merged };
}

/**
 * 从 `<Representation>` 生成一档码率的计划数据。
 * 分片来源优先级：SegmentTemplate → SegmentList → SegmentBase。
 */
function buildRepresentation(input) {
  const repNode = input.representation;
  const asNode = input.adaptationSet || null;
  const id = String(attr(repNode, 'id', '') || '').trim();
  const bandwidth = toNumber(attr(repNode, 'bandwidth', ''), 0);
  const width = toNumber(attr(repNode, 'width', ''), 0) || toNumber(attr(asNode, 'width', ''), 0);
  const height = toNumber(attr(repNode, 'height', ''), 0) || toNumber(attr(asNode, 'height', ''), 0);
  const mimeType = String(attr(repNode, 'mimeType', '') || attr(asNode, 'mimeType', '') || '');
  const codecs = String(attr(repNode, 'codecs', '') || attr(asNode, 'codecs', '') || '');
  const repBase = joinBaseUrl(input.baseUrl, textOf(firstChild(repNode, 'BaseURL')));

  let init = null;
  let segments = [];
  let segmentBase = false;
  let indexRange = null;
  let reason = '';

  const template = mergeSegmentTemplate(firstChild(asNode, 'SegmentTemplate'), firstChild(repNode, 'SegmentTemplate'));
  const templateMedia = template ? String(attr(template, 'media', '') || '').trim() : '';

  // SegmentTemplate@presentationTimeOffset 与 Period@presentationTimeOffset 叠加：
  // 规范把 pto 定义在 SegmentBase 系成员上（§5.3.9.2.2，Period 上那份是表示整段时间轴起点的同义属性），
  // 真实清单里两个都写的情况（多 Period 拼接 / 插广告）很常见，按"一起叠加"算总偏移才不会算回旧地址。
  const templatePto = template ? toNumber(attr(template, 'presentationTimeOffset', ''), 0) : 0;
  const presentationTimeOffset = templatePto + toNumber(input.periodPresentationTimeOffset, 0);

  if (template && templateMedia) {
    const built = buildTemplateSegments({
      template,
      media: templateMedia,
      id,
      bandwidth,
      base: repBase,
      periodDuration: input.periodDuration,
      presentationTimeOffset,
    });
    init = built.init;
    segments = built.segments;
    reason = built.reason;
  } else {
    const list = mergeSegmentList(firstChild(asNode, 'SegmentList'), firstChild(repNode, 'SegmentList'));
    if (list) {
      const built = buildListSegments({
        list,
        base: repBase,
        periodDuration: input.periodDuration,
      });
      init = built.init;
      segments = built.segments;
      reason = built.reason;
    } else {
      const baseNode = firstChild(repNode, 'SegmentBase') || firstChild(asNode, 'SegmentBase');
      if (baseNode) {
        // 单文件索引式：分片表在文件内部的 sidx 里，清单本身不产出分片。
        // 这里只把"去哪取索引"记下来，真正的展开在下载前一步（main.js 取字节 + sidx.js 解析）。
        segmentBase = true;
        const initNode = firstChild(baseNode, 'Initialization');
        const sourceUrl = initNode ? String(attr(initNode, 'sourceURL', '') || '').trim() : '';
        const initRange = initNode ? parseRange(attr(initNode, 'range', '')) : null;
        // 没写 sourceURL 就是"初始化段在同一个文件里"（SegmentBase 的常见写法），
        // 这时它仍然要带上自己的 range：整文件取一遍会把整部片子拉下来。
        if (initNode && (sourceUrl || initRange)) {
          init = initRange
            ? { url: sourceUrl ? resolveUrl(sourceUrl, repBase) : repBase, range: initRange }
            : { url: resolveUrl(sourceUrl, repBase) };
        }
        // indexRange="起步-结束"：没有它就只能整文件一次取完（长片必然撞上限）。
        indexRange = parseRange(attr(baseNode, 'indexRange', ''));
      } else if (template) {
        reason = '这份码率的 SegmentTemplate 缺少 media 属性，拼不出分片地址。';
      } else {
        reason = '这份码率没有给出分片方式（没有 SegmentTemplate / SegmentList / SegmentBase），拿不到分片地址。';
      }
    }
  }

  const totalDuration = roundSeconds(segments.reduce((sum, item) => sum + (item.duration || 0), 0));
  const rep = {
    id,
    bandwidth,
    width,
    height,
    mimeType,
    codecs,
    init,
    segments,
    totalDuration,
    segmentCount: segments.length,
    segmentBase,
    // 单文件索引（SegmentBase）要的是"这个文件在哪"，那就是这一档的 BaseURL；
    // 不留下它，planDashDownload 只能说"不支持"，说不出"去取哪个地址"。
    baseUrl: repBase,
    // indexRange="起步-结束"：有它就能先取索引、再按 Range 分段；没有就只能整文件取
    indexRange,
    // 生效的 presentationTimeOffset（tick，Period@ 与 SegmentTemplate@ 之和）：
    // $Time$ 已经按它减过，露出来是为了让上层能解释"同一份清单为什么拼出的地址变了"
    presentationTimeOffset,
    // 清单级信息挂在每一档上：planDashDownload(rep) 只接一档也能说清为什么不能下
    drm: Boolean(input.drm),
    drmReason: input.drmReason || '',
    live: Boolean(input.live),
  };
  if (reason) rep.reason = reason;
  return rep;
}

/* ------------------------------ DRM 与清单 ------------------------------ */

/**
 * DRM 判定：只要任何层级出现 `<ContentProtection>` 就按受保护处理（宁可错拒，
 * 也不把加密内容下成乱码）；括号里的名字按 widevine / playready / mp4protection /
 * cenc 的顺序取，都认不出就写 ContentProtection。
 */
function detectDrm(root) {
  const flags = { widevine: false, playready: false, mp4protection: false, cenc: false };
  let seen = false;
  walk(root, (node) => {
    if (node.localName !== 'ContentProtection') return;
    seen = true;
    const chunks = [];
    for (const key of Object.keys(node.attrs)) chunks.push(key, String(node.attrs[key] || ''));
    if (node.text) chunks.push(node.text);
    for (const chunk of chunks) {
      const text = String(chunk).toLowerCase();
      if (text.includes('urn:mpeg:dash:mp4protection') || text.includes('mp4protection')) flags.mp4protection = true;
      if (text.includes('widevine')) flags.widevine = true;
      if (text.includes('playready')) flags.playready = true;
      if (text.includes('cenc')) flags.cenc = true;
    }
  });
  if (!seen) return { drm: false, drmReason: '' };
  const label = flags.widevine
    ? 'widevine'
    : flags.playready
      ? 'playready'
      : flags.mp4protection
        ? 'mp4protection'
        : flags.cenc
          ? 'cenc'
          : 'ContentProtection';
  return { drm: true, drmReason: `这份清单声明了 DRM 保护（${label}），不做破解，已停止。` };
}

/**
 * 解析 MPD 文本。
 *
 * @param {string} text MPD 内容
 * @param {string} baseUrl MPD 自己的绝对地址（相对 BaseURL 按它补全）
 * @returns {object} 成功 `{ok:true, ...}`；失败 `{ok:false, isDash, reason}`
 */
function parseMpd(text, baseUrl) {
  const source = text === undefined || text === null ? '' : String(text);
  if (!source.trim()) {
    return { ok: false, isDash: false, reason: '清单是空的，没有内容可以解析。' };
  }
  // isDash 只看"像不像 MPD"，和解析成不成功无关：坏 XML 也要让调用方知道这是 DASH
  const looksDash = /<(?:[A-Za-z_][\w.-]*:)?MPD[\s/>]/i.test(source);
  const document = parseXml(source);
  const root = (document.children || []).find((node) => node.localName === 'MPD') || null;
  if (!root) {
    return {
      ok: false,
      isDash: looksDash,
      reason: looksDash
        ? '清单里有 <MPD>，但 XML 结构不完整，没能解析出根元素。'
        : '这不是 DASH 清单（没找到 <MPD> 根元素）。',
    };
  }

  const typeText = String(attr(root, 'type', 'static') || 'static').trim().toLowerCase();
  const live = typeText === 'dynamic';
  const type = live ? 'dynamic' : 'static';
  const mpdDuration = parseIsoDuration(attr(root, 'mediaPresentationDuration', ''));
  const minBufferTime = parseIsoDuration(attr(root, 'minBufferTime', ''));
  const mpdBase = joinBaseUrl(String(baseUrl || '').trim(), textOf(firstChild(root, 'BaseURL')));
  const drmInfo = detectDrm(root);

  const periodNodes = children(root, 'Period');
  const multiPeriod = periodNodes.length > 1;

  /**
   * 建一个 Period 的码率列表。
   *
   * 多 Period 的清单（常见于插播广告、分段拼接的片子）每个 Period 有自己的 BaseURL 与时长，
   * 码率编号也可能不一样；所以这里按 Period 分别解析，交给 planDashPeriods 去配档。
   */
  const buildPeriod = (node, index) => {
    const hasOwn = Boolean(node);
    const pBase = hasOwn ? joinBaseUrl(mpdBase, textOf(firstChild(node, 'BaseURL'))) : mpdBase;
    const start = hasOwn ? parseIsoDuration(attr(node, 'start', '')) : 0;
    const ownDuration = hasOwn ? parseIsoDuration(attr(node, 'duration', '')) : 0;
    let duration = ownDuration;
    if (!(duration > 0) && mpdDuration > 0) {
      // 单 Period 的常见写法：Period 不写 duration，用 MPD 的总时长减掉起点
      duration = Math.max(0, mpdDuration - start);
    }
    const reps = [];
    // Period 级的 presentationTimeOffset（与 SegmentTemplate 上那份叠加，见 buildRepresentation）
    const periodPto = hasOwn ? toNumber(attr(node, 'presentationTimeOffset', ''), 0) : 0;
    const adaptationSets = hasOwn ? children(node, 'AdaptationSet') : [];
    if (adaptationSets.length) {
      for (const asNode of adaptationSets) {
        const asBase = joinBaseUrl(pBase, textOf(firstChild(asNode, 'BaseURL')));
        for (const repNode of children(asNode, 'Representation')) {
          reps.push(
            buildRepresentation({
              representation: repNode,
              adaptationSet: asNode,
              baseUrl: asBase,
              periodDuration: duration,
              periodPresentationTimeOffset: periodPto,
              drm: drmInfo.drm,
              drmReason: drmInfo.drmReason,
              live,
            }),
          );
        }
      }
    } else {
      // 容错：极简清单可能把 Representation 直接挂在 Period 下
      for (const repNode of children(node || root, 'Representation')) {
        reps.push(
          buildRepresentation({
            representation: repNode,
            adaptationSet: null,
            baseUrl: pBase,
            periodDuration: duration,
            periodPresentationTimeOffset: periodPto,
            drm: drmInfo.drm,
            drmReason: drmInfo.drmReason,
            live,
          }),
        );
      }
    }
    return { index, start, duration, baseUrl: pBase, presentationTimeOffset: periodPto, representations: reps };
  };

  const periods = (periodNodes.length ? periodNodes : [null]).map((node, index) =>
    buildPeriod(node, index),
  );
  const representations = periods[0].representations;

  if (!representations.length) {
    return { ok: false, isDash: true, reason: '这份 DASH 清单里没有找到任何码率（Representation），没法选档。' };
  }
  const emptyPeriod = periods.findIndex((item) => !item.representations.length);
  if (multiPeriod && emptyPeriod >= 0) {
    return {
      ok: false,
      isDash: true,
      reason: `第 ${emptyPeriod + 1} 段（Period）里没有码率，这种清单缺一段就拼不完整，先不下。`,
      multiPeriod: true,
    };
  }

  return {
    ok: true,
    isDash: true,
    type,
    live,
    drm: drmInfo.drm,
    drmReason: drmInfo.drmReason,
    representations,
    periods,
    duration: mpdDuration > 0 ? mpdDuration : periods[0].duration,
    minBufferTime,
    baseUrl: mpdBase,
    multiPeriod,
  };
}

/* ------------------------------ 下载计划与文案 ------------------------------ */

/**
 * 判断一档码率能不能下。
 *
 * 判定顺序（与界面提示一一对应）：没有分片 → 有 DRM → 直播 → SegmentBase → 超上限。
 * 注意 SegmentBase 本身就不产出分片，所以要把它和"完全没有分片信息"分开判，
 * 否则永远只会报"没有分片"，说不出"单文件索引还没支持"。
 *
 * @param {object} rep parseMpd 返回的某一档
 * @returns {{ok:true, segments:Array, totalDuration:number}|{ok:false, reason:string}}
 */
function planDashDownload(rep) {
  const segments = rep && Array.isArray(rep.segments) ? rep.segments : [];
  const segmentBase = Boolean(rep && rep.segmentBase);
  if (!segments.length && !segmentBase) {
    return {
      ok: false,
      reason: (rep && rep.reason) || '这份码率没有分片（清单里没有分片地址），现在下不了。',
    };
  }
  if (rep && rep.drm) {
    return { ok: false, reason: rep.drmReason || '这份内容受 DRM 保护，本工具不处理。' };
  }
  if (rep && rep.live) {
    return { ok: false, reason: '这是直播流（type="dynamic"），直播要边下边等，1.21.0 不做。' };
  }
  if (segmentBase) {
    const fileUrl = rep && rep.baseUrl ? String(rep.baseUrl) : '';
    if (!fileUrl) {
      return {
        ok: false,
        reason: '这份清单用的是单文件索引（SegmentBase），但没有给出文件地址（BaseURL），拿不到要下的东西。',
      };
    }
    const totalDuration = roundSeconds(rep.totalDuration || 0);
    // 有 indexRange 就能按索引分段取（sidx 在文件里，先取那一小段、再按 Range 拿每一段）；
    // 没有 indexRange 时索引位置未知，只能整文件一次取完，长片会撞上单段 64 MB 上限。
    if (rep.indexRange && Number.isFinite(rep.indexRange.start)) {
      return {
        ok: true,
        needsIndex: true,
        segments: [],
        indexUrl: fileUrl,
        indexRange: rep.indexRange,
        init: rep.init || null,
        totalDuration,
        notice: '这份清单是单文件索引（SegmentBase）：先取文件里的索引，再按字节区间分段取。',
      };
    }
    return {
      ok: true,
      wholeFile: true,
      segments: [{ url: fileUrl, index: 0, duration: totalDuration, byteRange: null }],
      totalDuration,
      notice: '这份清单是单文件索引（SegmentBase），但没有给出索引区间：整个文件一次取完再存，不做文件内分段；超过 64 MB 会被拒绝。',
    };
  }
  if (segments.length > MAX_SEGMENTS) {
    return {
      ok: false,
      reason: `分段太多（${segments.length} 段，上限 ${MAX_SEGMENTS} 段），为了不让一次下载失控，这条先不下。`,
    };
  }
  const totalDuration = roundSeconds(segments.reduce((sum, item) => sum + (item.duration || 0), 0));
  return { ok: true, segments, totalDuration };
}

/**
 * 在一段的码率列表里找"和第一段同一档"的那个。
 *
 * 多段清单里同一档的 `id` 大多是同一个（`video-1`），但换 CDN 时会变；
 * 所以先按 id 认，再按 `mimeType` + `codecs` 完全相同且带宽最接近来认。
 * 编码不同不能拼：拼出来播放器只认第一段的编码参数，后面会花屏或直接失败。
 */
function matchRepresentation(list, reference) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length || !reference) return null;
  const byId = items.find((item) => item.id && reference.id && item.id === reference.id);
  if (byId && byId.codecs === reference.codecs) return byId;
  const sameCodec = items.filter(
    (item) => item.mimeType === reference.mimeType && item.codecs === reference.codecs,
  );
  // 编码对不上就不许凑：拼出来的文件播放器只认第一段的编码参数，
  // 后面那段会花屏甚至直接打不开。清单里没写 codecs 时才退回"按带宽最接近"。
  if (reference.codecs && !sameCodec.length) return null;
  const pool = sameCodec.length ? sameCodec : items;
  const target = Number(reference.bandwidth) || 0;
  return pool.reduce((best, item) => {
    if (!best) return item;
    const gap = Math.abs((Number(item.bandwidth) || 0) - target);
    const bestGap = Math.abs((Number(best.bandwidth) || 0) - target);
    return gap < bestGap ? item : best;
  }, null);
}

/**
 * 多段清单（多个 `<Period>`）的下载计划：按顺序把各段的分片接起来。
 *
 * 为什么单独一个函数：`planDashDownload` 吃的是"一档码率"，多段清单里每一段都是独立的一档，
 * 直接在它里面展开会把「初始化段」「段数上限」「SegmentBase」这些判断混在一起。
 *
 * 拼法：第 1 段的初始化段 + 各段的媒体分片。后续段的初始化段**不重复拼**——
 * 同一份文件的 moov 只需要一份，多拼一遍反而会让播放器读到第二个 moov 而停住。
 *
 * @param {object} parsed parseMpd 的返回值
 * @param {object} [options] 透传给 pickRepresentation（`{prefer, index}`）
 */
function planDashPeriods(parsed, options) {
  const info = parsed || {};
  if (info.ok === false) return { ok: false, reason: info.reason || '这份 DASH 清单现在看不了。' };
  if (info.live) {
    return { ok: false, reason: '这是直播流（type="dynamic"），直播要边下边等，1.21 不做。' };
  }
  if (info.drm) {
    return { ok: false, reason: info.drmReason || '这份内容受 DRM 保护，本工具不处理。' };
  }
  const periods = Array.isArray(info.periods) ? info.periods : [];
  if (periods.length < 2) {
    return { ok: false, reason: '这不是多段清单（只有一个 Period）。' };
  }
  const first = pickRepresentation(info, options || {});
  if (!first) {
    return { ok: false, reason: '这份清单里没有可用的码率，选不出要下的那一档。' };
  }
  const picked = [];
  for (const period of periods) {
    const target = matchRepresentation(period.representations, first);
    if (!target) {
      return {
        ok: false,
        reason: `第 ${period.index + 1} 段里没有和第一段同编码（${first.codecs || '未知编码'}）的码率，拼起来放不出来。`,
      };
    }
    if (target.segmentBase) {
      return {
        ok: false,
        reason: `第 ${period.index + 1} 段用的是单文件索引（SegmentBase），这种段不能和别的段拼成一个文件。`,
      };
    }
    if (!target.segments.length) {
      return { ok: false, reason: target.reason || `第 ${period.index + 1} 段没有分片地址，下不了。` };
    }
    picked.push(target);
  }

  const segments = [];
  const firstInit = first.init && first.init.url ? first.init : null;
  if (firstInit) {
    segments.push({ url: firstInit.url, index: 0, duration: 0, byteRange: null, role: 'init' });
  }
  for (const rep of picked) {
    for (const seg of rep.segments) {
      segments.push({
        url: seg.url,
        index: segments.length,
        duration: seg.duration || 0,
        byteRange: seg.byteRange || null,
        role: 'media',
      });
    }
  }
  if (segments.length > MAX_SEGMENTS) {
    return {
      ok: false,
      reason: `分段太多（${segments.length} 段，上限 ${MAX_SEGMENTS} 段），为了不让一次下载失控，这条先不下。`,
    };
  }
  const totalDuration = roundSeconds(picked.reduce((sum, rep) => sum + (rep.totalDuration || 0), 0));
  return {
    ok: true,
    multiPeriod: true,
    segments,
    totalSegments: segments.length,
    initIncluded: Boolean(firstInit),
    totalDuration,
    notice: `多段清单：共 ${periods.length} 段（Period），按顺序拼成一个文件；后续段的初始化段不重复拼。`,
  };
}

/** 码率转人话：5200000 → `5.2 Mbps`；太小就写 Kbps */
function formatBandwidth(bandwidth) {
  const value = Number(bandwidth) || 0;
  if (value <= 0) return '';
  if (value >= 1000000) {
    const mbps = Math.round(value / 100000) / 10;
    return `${Number.isInteger(mbps) ? String(mbps) : mbps.toFixed(1)} Mbps`;
  }
  const kbps = Math.round(value / 100) / 10;
  return `${Number.isInteger(kbps) ? String(kbps) : kbps.toFixed(1)} Kbps`;
}

/** 秒数转人话：24 → `24`，24.5 → `24.5` */
function formatSeconds(value) {
  const num = Number(value) || 0;
  const rounded = Math.round(num * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 给界面用的一句中文摘要，例如
 * `DASH · 1920×1080 · 5.2 Mbps · 6 段 · 约 24 秒（未加密）`。
 * 直播开头加 `直播 · `，受保护时结尾换成 `（有 DRM 保护）`。
 *
 * @param {object} parsed parseMpd 的返回值
 * @param {object} [rep] 指定哪一档；不给就按最高码率挑
 */
function describePlan(parsed, rep) {
  const info = parsed || {};
  if (info.ok === false) return info.reason || '这份 DASH 清单现在看不了。';
  const target = rep || pickRepresentation(info, { prefer: 'highest' }) || null;
  const parts = [];
  if (info.live) parts.push('直播');
  parts.push('DASH');
  if (target && target.width && target.height) parts.push(`${target.width}×${target.height}`);
  const bandwidth = formatBandwidth(target ? target.bandwidth : 0);
  if (bandwidth) parts.push(bandwidth);
  // 单文件索引（SegmentBase）没有分片可数，说"0 段"会让人以为没东西可下；
  // 有 indexRange 时下一步会去取文件里的 sidx 展开段数，这里只说"要取索引"。
  if (target && target.segmentBase && target.indexRange) {
    parts.push('单文件索引（按区间取）');
  } else if (target && target.segmentBase) {
    parts.push('单文件（整文件下载）');
  } else {
    parts.push(`${target && Number.isFinite(target.segmentCount) ? target.segmentCount : 0} 段`);
  }
  const seconds = target && target.totalDuration > 0 ? target.totalDuration : Number(info.duration) || 0;
  parts.push(seconds > 0 ? `约 ${formatSeconds(seconds)} 秒` : '时长未知');
  const suffix = info.drm || (target && target.drm) ? '（有 DRM 保护）' : '（未加密）';
  return `${parts.join(' · ')}${suffix}`;
}

/**
 * 选一档码率：默认按带宽最高，`prefer:'lowest'` 按最低；同带宽保持清单原顺序。
 * 没有码率时返回 null。
 */
function pickRepresentation(parsed, options) {
  const list = parsed && Array.isArray(parsed.representations) ? parsed.representations : [];
  if (!list.length) return null;
  const prefer = options && options.prefer === 'lowest' ? 'lowest' : 'highest';
  let chosen = list[0];
  for (const rep of list) {
    const current = Number(rep && rep.bandwidth) || 0;
    const best = Number(chosen && chosen.bandwidth) || 0;
    if (prefer === 'lowest' ? current < best : current > best) chosen = rep;
  }
  return chosen;
}

module.exports = {
  MAX_SEGMENTS,
  parseMpd,
  parseRange,
  resolveTemplate,
  parseIsoDuration,
  planDashDownload,
  planDashPeriods,
  matchRepresentation,
  describePlan,
  pickRepresentation,
};
