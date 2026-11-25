/**
 * 代理中心中英对照表（i18n-5 第二批）的回归。
 *
 * 覆盖三件事：
 * 1. 表本身：键是中文、值是英文、值里不许出现汉字。
 * 2. 文件与表对得上：`src/renderer/proxy-center.js` 里每条中文字面量都在表里，
 *    表里也没有死键（这一条能挡住「改了文案忘了补翻译」）。据此实现「覆盖率」，
 *    而不是靠人肉记「大概 170 条」。
 * 3. 机制：每条中文字面量都必须被 PC(...) 包住；六个标签表必须是 getter
 *    （否则语言切换后它们还停在加载时的语言）；页面要先加载 proxy-l10n.js。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CENTER = path.join(ROOT, 'src', 'renderer', 'proxy-center.js');
const L10N = path.join(ROOT, 'src', 'renderer', 'proxy-l10n.js');
const SETTINGS_HTML = path.join(ROOT, 'src', 'renderer', 'settings.html');
const SETTINGS_JS = path.join(ROOT, 'src', 'renderer', 'settings.js');

const CJK = /[\u4e00-\u9fa5]/;
const table = require(L10N);
const centerSource = fs.readFileSync(CENTER, 'utf8');

/** 从 index 处的 ${ 开始，返回配对的结束位置 */
function skipInterpolation(text, start) {
  let i = start + 2;
  let depth = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  throw new Error('模板串里的 ${ 没有配对的 }');
}

/** 扫出文件里所有带中文的字符串字面量（跳过注释），模板串归一成 {vN} */
function collectLiterals(source) {
  const items = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const start = i;
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      const inner = source.slice(start + 1, j - 1);
      if (CJK.test(inner)) items.push({ key: inner, start, end: j });
      i = j;
      continue;
    }
    if (ch === '`') {
      const start = i;
      let j = i + 1;
      const parts = [];
      let literal = '';
      while (j < source.length) {
        if (source[j] === '\\') {
          literal += source.slice(j, j + 2);
          j += 2;
          continue;
        }
        if (source[j] === '`') {
          j += 1;
          break;
        }
        if (source[j] === '$' && source[j + 1] === '{') {
          parts.push(literal);
          literal = '';
          const end = skipInterpolation(source, j);
          parts.push('__VAR__');
          j = end;
          continue;
        }
        literal += source[j];
        j += 1;
      }
      parts.push(literal);
      const plain = parts.filter((p) => p !== '__VAR__').join('');
      if (CJK.test(plain)) {
        let key = '';
        let n = 0;
        for (const part of parts) {
          if (part === '__VAR__') {
            n += 1;
            key += `{v${n}}`;
          } else {
            key += part;
          }
        }
        items.push({ key, start, end: j });
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return items;
}

const literals = collectLiterals(centerSource);

const checks = [];
async function check(label, fn) {
  try {
    const detail = await fn();
    checks.push({ label, ok: true, detail });
    console.log(`[✔] ${label}${detail === undefined ? '' : `｜${detail}`}`);
  } catch (error) {
    checks.push({ label, ok: false, error: error.message });
    console.log(`[✘] ${label}｜${error.message}`);
  }
}

async function main() {
  console.log('代理中心中英对照表回归');

  await check('对照表可用：pc / setLocale / getLocale / keys 都在', () => {
    assert.strictEqual(typeof table.pc, 'function');
    assert.strictEqual(typeof table.setLocale, 'function');
    assert.strictEqual(typeof table.getLocale, 'function');
    assert.ok(Array.isArray(table.keys()) && table.keys().length > 150, `键只有 ${table.keys().length} 条`);
    return `${table.keys().length} 条`;
  });

  await check('键都是中文、值都是英文且不含汉字', () => {
    const badKeys = [];
    const badValues = [];
    for (const key of table.keys()) {
      if (!CJK.test(key)) badKeys.push(key);
      const value = table.EXACT[key];
      if (typeof value !== 'string' || value.trim() === '') badValues.push(`空值：${key}`);
      else if (CJK.test(value)) badValues.push(`含汉字：${key} → ${value}`);
    }
    assert.deepStrictEqual(badKeys, []);
    assert.deepStrictEqual(badValues, []);
    return '全部通过';
  });

  await check('文件里每条中文字面量都在表里（不漏翻）', () => {
    const missing = literals.filter((item) => !table.hasKey(item.key)).map((item) => item.key);
    assert.deepStrictEqual([...new Set(missing)], []);
    return `${literals.length} 处`;
  });

  await check('表里没有死键（每条都被文件用到）', () => {
    const used = new Set(literals.map((item) => item.key));
    const dead = table.keys().filter((key) => !used.has(key));
    assert.deepStrictEqual(dead, []);
    return `${table.keys().length} 条全部有用`;
  });

  await check('每条中文字面量都被 PC(...) 包住（不留裸串）', () => {
    const naked = [];
    for (const item of literals) {
      const before = centerSource.slice(Math.max(0, item.start - 8), item.start);
      if (!/PC\(\s*$/.test(before)) naked.push(centerSource.slice(item.start, item.start + 24).replace(/\r?\n/g, ' '));
    }
    assert.deepStrictEqual(naked, []);
    return `${literals.length} 处已包裹`;
  });

  await check('六个标签表是 getter（切换语言后会重新求值）', () => {
    const names = ['STATE_LABELS', 'TEST_STATUS_LABELS', 'VERDICT_LABELS', 'LINK_LABELS', 'GROUP_TYPE_LABELS', 'TAB_LABELS'];
    const missing = names.filter((name) => !centerSource.includes(`const ${name} = {`));
    assert.deepStrictEqual(missing, []);
    const lazy = names.filter((name) => {
      const at = centerSource.indexOf(`const ${name} = {`);
      const block = centerSource.slice(at, centerSource.indexOf('\n};', at));
      // 值可能是 PC(...) 本身，也可能是 { text: PC(...), cls: 'x' } 这样的对象
      return /get [\w$'"]+\(\) \{ return [^;]*PC\(/.test(block);
    });
    assert.deepStrictEqual(lazy, names);
    return `${names.length} 张表都是 getter`;
  });

  await check('页面先加载 proxy-l10n.js，再加载 proxy-center.js', () => {
    const html = fs.readFileSync(SETTINGS_HTML, 'utf8');
    const l10nAt = html.indexOf('proxy-l10n.js');
    const centerAt = html.indexOf('proxy-center.js');
    assert.ok(l10nAt !== -1, '页面里没有 proxy-l10n.js');
    assert.ok(centerAt !== -1, '页面里没有 proxy-center.js');
    assert.ok(l10nAt < centerAt, 'proxy-l10n.js 必须排在 proxy-center.js 之前');
    return `${l10nAt} < ${centerAt}`;
  });

  await check('语言一变就通知代理中心重铺（settings.js → 事件 → rerender）', () => {
    const js = fs.readFileSync(SETTINGS_JS, 'utf8');
    assert.match(js, /const syncProxyLanguage = \(locale\) => \{/);
    assert.match(js, /window\.PC\.setLocale\(locale\)/);
    assert.match(js, /new CustomEvent\('nyx:language-change'/);
    assert.match(js, /syncProxyLanguage\(languageState\.resolved\.locale\)/);
    assert.match(centerSource, /addEventListener\('nyx:language-change'/);
    assert.match(centerSource, /function rerenderAfterLanguageChange\(\)/);
    return 'ok';
  });

  await check('英文下取词正确：可用 → Available', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.pc('可用'), 'Available');
    assert.strictEqual(table.pc('已过滤 {v1} 个', { v1: 3 }), '3 filtered out');
    return 'Available';
  });

  await check('中文下逐字不变（查表回落原文）', () => {
    table.setLocale('zh-CN');
    assert.strictEqual(table.pc('可用'), '可用');
    assert.strictEqual(table.pc('已过滤 {v1} 个', { v1: 3 }), '已过滤 3 个');
    return '原样返回';
  });

  await check('表里没有的串原样返回（IP、数字、时间不会被打坏）', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.pc('203.0.113.9'), '203.0.113.9');
    assert.strictEqual(table.pc('12:30'), '12:30');
    assert.strictEqual(table.pc(42), 42);
    return 'ok';
  });

  await check('漏传占位符时保留 {v1}，不静默变空串', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.pc('已过滤 {v1} 个'), '{v1} filtered out');
    assert.strictEqual(table.pc('已过滤 {v1} 个', { other: 1 }), '{v1} filtered out');
    return '{v1} 保留';
  });

  await check('脏语言值一律回落中文（不抛错、界面不至于空）', () => {
    for (const dirty of ['en', 'EN-us', '', null, undefined, 'zh-TW', 42]) {
      assert.strictEqual(table.setLocale(dirty), 'zh-CN');
      assert.strictEqual(table.pc('可用'), '可用');
    }
    table.setLocale('en-US');
    return 'ok';
  });

  await check('英文模板整条不含汉字（含占位符条目）', () => {
    const offenders = [];
    for (const key of table.keys()) {
      const value = table.EXACT[key];
      if (CJK.test(value)) offenders.push(key);
    }
    assert.deepStrictEqual(offenders, []);
    return `${table.keys().length} 条`;
  });

  await check('代理中心不再自己拼中文句子（状态栏失败原因也走表）', () => {
    assert.match(centerSource, /const PC = \(key, vars\) => \(/);
    assert.match(centerSource, /typeof globalThis\.PC !== 'undefined'/);
    // 失败原因统一是「xx失败：{v1}」这种模板，必须能在表里查到
    const reasons = ['启动失败：{v1}', '重载失败：{v1}', '测速失败：{v1}', '出口自查失败：{v1}', '设置失败：{v1}'];
    for (const key of reasons) assert.ok(table.hasKey(key), `表里缺 ${key}`);
    return `${reasons.length} 条原因模板都在`;
  });

  table.setLocale('zh-CN');
  const failed = checks.filter((item) => !item.ok);
  console.log(`\n代理中心中英对照表回归：${checks.length - failed.length} / ${checks.length} 通过`);
  if (failed.length) {
    console.log('失败项：');
    for (const item of failed) console.log(` - ${item.label}｜${item.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('代理中心对照表回归脚本自身出错：', err);
  process.exit(1);
});
