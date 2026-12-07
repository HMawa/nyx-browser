'use strict';

/**
 * 用户自定义快捷键的解析与校验（纯逻辑，零 Electron 依赖）。
 *
 * 为什么需要校验而不是"存下来试一下"：全局快捷键注册失败是**静默**的
 * （globalShortcut.register 只回 false），用户填了 `Ctrl+Tab` 这种保留组合，
 * 界面上看起来"设置成功了"，实际按下去毫无反应——安全功能（恐慌清场 / agent 急停）
 * 出了这种事比没有更糟。所以这里先在纯函数里把"能不能填"判掉，
 * 注册那一步再把"这次能不能占上"（被别的程序占用）如实回报。
 *
 * 规范形式：Electron Accelerator 字符串，修饰键统一成
 * `CommandOrControl` / `Control` / `Alt` / `Shift` / `Super`，主键大写或单词。
 */

/** 允许的主键（小写比较）：字母、数字、F1–F24、少量具名键 */
const NAMED_KEYS = new Set([
  'space',
  'enter',
  'tab',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'esc',
  'escape',
  'pause',
  'printscreen',
]);

/** 系统 / 浏览器保留组合，注册必定失败或会把用户锁在门外，一律拒绝 */
const RESERVED = [
  { match: /^(commandorcontrol|control)\+alt\+delete$/i, reason: 'Ctrl+Alt+Delete 是系统安全组合键，任何程序都抢不到。' },
  { match: /^alt\+f4$/i, reason: 'Alt+F4 是系统关窗组合键，注册不上。' },
  { match: /^(commandorcontrol|control)\+shift\+escape$/i, reason: 'Ctrl+Shift+Esc 是任务管理器，系统不让抢。' },
  { match: /^(commandorcontrol|control)\+escape$/i, reason: 'Ctrl+Esc 是开始菜单，系统不让抢。' },
  { match: /^super\+/i, reason: '带 Win 键的组合归系统所有，注册不上。' },
  { match: /^(commandorcontrol|control)\+tab$/i, reason: 'Ctrl+Tab 要留给标签切换，换个组合。' },
  { match: /^(commandorcontrol|control)\+shift\+tab$/i, reason: 'Ctrl+Shift+Tab 要留给标签切换，换个组合。' },
  { match: /^(commandorcontrol|control)\+w$/i, reason: 'Ctrl+W 是关标签，换个组合。' },
  { match: /^(commandorcontrol|control)\+t$/i, reason: 'Ctrl+T 是新标签，换个组合。' },
];

/** 修饰键的归一化别名 */
const MODIFIER_ALIASES = new Map([
  ['ctrl', 'CommandOrControl'],
  ['control', 'CommandOrControl'],
  ['cmd', 'CommandOrControl'],
  ['command', 'CommandOrControl'],
  ['commandorcontrol', 'CommandOrControl'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['shift', 'Shift'],
  ['super', 'Super'],
  ['meta', 'Super'],
  ['win', 'Super'],
]);

const EMPTY_RESULT = { ok: true, accelerator: '', isDefault: true };

/**
 * 把一个用户输入的组合键解析成规范 Accelerator。
 *
 * @param {string} raw 用户原文，例如 `ctrl+shift+q`
 * @returns {{ok:boolean, accelerator:string, isDefault?:boolean, code?:string, reason?:string}}
 *   空字符串视为"用默认"，返回 ok 且 isDefault；
 *   不合法时给中文原因（能直接显示在输入框下面）。
 */
function normalizeAccelerator(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ...EMPTY_RESULT };

  const parts = text
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length > 4) {
    return fail('TOO_MANY', '最多三个修饰键加一个主键，键太多了。');
  }

  // 单个 F1–F24 可以单独成键（不抢普通字符键），其余单键必须有修饰键
  if (parts.length === 1) {
    const solo = normalizeKey(parts[0]);
    if (solo && /^F([1-9]|1[0-9]|2[0-4])$/.test(solo)) return { ok: true, accelerator: solo, isDefault: false };
    return fail('NOT_ENOUGH', '要写成「修饰键 + 主键」的样子，例如 Ctrl+Shift+X。');
  }

  const keyPart = parts[parts.length - 1];
  const modifierParts = parts.slice(0, -1);
  const modifiers = [];
  for (const part of modifierParts) {
    const mapped = MODIFIER_ALIASES.get(part.toLowerCase());
    if (!mapped) {
      return fail('BAD_MODIFIER', `认不出修饰键「${part}」：只能用 Ctrl / Alt / Shift / Win。`);
    }
    if (!modifiers.includes(mapped)) modifiers.push(mapped);
  }

  const key = normalizeKey(keyPart);
  if (!key) {
    return fail('BAD_KEY', `认不出主键「${keyPart}」：用字母、数字、F1–F24，或方向键这类名字。`);
  }

  // 单按功能键（F1–F24）可以不带修饰键；其余必须带，否则等于把某个普通键抢走
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!modifiers.length && !isFunctionKey) {
    return fail('NO_MODIFIER', `「${key}」必须和 Ctrl / Alt / Shift / Win 搭配，否则会把整个键抢走。`);
  }

  const accelerator = [...modifiers, key].join('+');
  for (const rule of RESERVED) {
    if (rule.match.test(accelerator)) return fail('RESERVED', rule.reason);
  }

  return { ok: true, accelerator, isDefault: false };
}

/** 主键归一化：字母大写、数字原样、具名键与 F 键统一大小写 */
function normalizeKey(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase();
  if (/^[0-9]$/.test(lower)) return lower;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  if (NAMED_KEYS.has(lower)) {
    const pretty = {
      pageup: 'PageUp',
      pagedown: 'PageDown',
      printscreen: 'PrintScreen',
      backspace: 'Backspace',
      escape: 'Escape',
      esc: 'Escape',
      delete: 'Delete',
      insert: 'Insert',
      home: 'Home',
      end: 'End',
      space: 'Space',
      enter: 'Enter',
      tab: 'Tab',
      up: 'Up',
      down: 'Down',
      left: 'Left',
      right: 'Right',
      pause: 'Pause',
    };
    return pretty[lower] || lower;
  }
  return '';
}

function fail(code, reason) {
  return { ok: false, accelerator: '', code, reason };
}

/**
 * 把 Accelerator 说成人话（设置页提示用）：CommandOrControl → Ctrl（Windows/Linux）。
 * @param {string} accelerator
 */
function describeAccelerator(accelerator) {
  const text = String(accelerator || '').trim();
  if (!text) return '';
  return text.replace(/CommandOrControl/g, 'Ctrl').replace(/\+/g, ' + ');
}

module.exports = {
  NAMED_KEYS,
  RESERVED,
  normalizeAccelerator,
  normalizeKey,
  describeAccelerator,
};
