/**
 * 工具箱面板中英对照表（i18n-12）的回归。
 *
 * 覆盖四件事：
 * 1. 表本身：键是中文、值是英文、值里不许出现汉字；条数够用。
 * 2. 表与源码对得上：表里的每条键都真在 `toolbox-ui.js` 里出现（没有死键），
 *    且每一处出现都被 `TB(...)` 包住（不许留裸串）。
 * 3. 接线：`index.html` 先加载 `toolbox-l10n.js` 再加载 `toolbox-ui.js`；
 *    外壳的语言广播能把面板整块重铺（`bindToolboxLanguage` → `applyToolboxLanguage`
 *    → `switchPane(currentPaneName())`）。
 * 4. 取词行为：英文、中文、未知串、占位符、脏语言值五种。
 *
 * 另有一条**预算**断言：源码里还有多少条纯中文短句没进表（本批只翻纯文本短句，
 * 模板长句留给下一批）。预算只许降不许涨，涨了就说明又写了新的中文硬编码。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const UI = path.join(ROOT, 'src', 'renderer', 'toolbox-ui.js');
const L10N = path.join(ROOT, 'src', 'renderer', 'toolbox-l10n.js');
const INDEX_HTML = path.join(ROOT, 'src', 'renderer', 'index.html');

const CJK = /[\u4e00-\u9fa5]/;
const UNTRANSLATED_BUDGET = 140;

const table = require(L10N);
const uiSource = fs.readFileSync(UI, 'utf8');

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
      if (CJK.test(inner)) items.push({ key: inner, start, end: j, plain: true });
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
      const plainText = parts.filter((part) => part !== '__VAR__').join('');
      if (CJK.test(plainText)) {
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
        items.push({ key, start, end: j, plain: !parts.includes('__VAR__') });
      }
      i = j;
      continue;
    }
    i += 1;
  }
  return items;
}

const literals = collectLiterals(uiSource);
const plainLiterals = literals.filter((item) => item.plain);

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
  console.log('工具箱面板中英对照表回归');

  await check('对照表可用：tb / setLocale / getLocale / keys 都在，条数够用', () => {
    assert.strictEqual(typeof table.tb, 'function');
    assert.strictEqual(typeof table.setLocale, 'function');
    assert.strictEqual(typeof table.getLocale, 'function');
    const keys = table.keys();
    assert.ok(Array.isArray(keys), 'keys() 不是数组');
    assert.ok(keys.length >= 200, `键只有 ${keys.length} 条`);
    return `${keys.length} 条`;
  });

  await check('键都是中文、值都是英文且不含汉字', () => {
    const badKeys = table.keys().filter((key) => !CJK.test(key));
    const badValues = table
      .keys()
      .filter((key) => {
        const value = table.EXACT[key];
        return typeof value !== 'string' || value.trim() === '' || CJK.test(value);
      });
    assert.deepStrictEqual(badKeys, []);
    assert.deepStrictEqual(badValues, []);
    return '全部通过';
  });

  await check('表里没有死键：每条键都真在 toolbox-ui.js 里出现', () => {
    const present = new Set(literals.map((item) => item.key));
    // 有些中文出现在模板串里（`${n} 刚打开`），归一后的键是 `{v1} 刚打开`，
    // 与单条 `刚打开` 不同名；这类按"原文出现过"算有用，不做死键。
    const dead = table.keys().filter((key) => !present.has(key) && !uiSource.includes(key));
    assert.deepStrictEqual(dead, []);
    return `${table.keys().length} 条全部有用`;
  });

  await check('每处用到的键都被 TB(...) 包住（静态标签表除外）', () => {
    const naked = [];
    for (const item of literals) {
      if (!table.hasKey(item.key)) continue;
      const before = uiSource.slice(Math.max(0, item.start - 14), item.start);
      if (/TB\(\s*$/.test(before)) continue;
      // 静态标签表（`label: '视频'`）是加载时求值的中文表值，本批刻意不包（包了会停在
      // 加载时的语言，比"不翻"更糟），留给"按需翻译"的下一批。
      if (/(label|title)\s*:\s*$/.test(before)) continue;
      naked.push(uiSource.slice(item.start, item.start + 20).replace(/\r?\n/g, ' '));
    }
    assert.deepStrictEqual(naked, []);
    return `${literals.filter((item) => table.hasKey(item.key)).length} 处已包裹`;
  });

  await check('至少 200 处真的走了 TB(...)（不是只有表没有接线）', () => {
    const count = (uiSource.match(/\bTB\(/g) || []).length;
    assert.ok(count >= 200, `TB( 只出现 ${count} 次`);
    return `${count} 处`;
  });

  await check('未翻译的纯中文短句还在预算内（只许降不许涨）', () => {
    const left = plainLiterals.filter((item) => !table.hasKey(item.key));
    assert.ok(
      left.length <= UNTRANSLATED_BUDGET,
      `还有 ${left.length} 条纯文本没进表（预算 ${UNTRANSLATED_BUDGET}）：${left
        .slice(0, 8)
        .map((item) => item.key)
        .join(' / ')}`,
    );
    return `剩 ${left.length} 条（预算 ${UNTRANSLATED_BUDGET}）`;
  });

  await check('页面先加载 toolbox-l10n.js，再加载 toolbox-ui.js', () => {
    const html = fs.readFileSync(INDEX_HTML, 'utf8');
    const l10nAt = html.indexOf('toolbox-l10n.js');
    const uiAt = html.indexOf('toolbox-ui.js');
    assert.ok(l10nAt !== -1, 'index.html 里没有 toolbox-l10n.js');
    assert.ok(uiAt !== -1, 'index.html 里没有 toolbox-ui.js');
    assert.ok(l10nAt < uiAt, 'toolbox-l10n.js 必须排在 toolbox-ui.js 之前');
    return `${l10nAt} < ${uiAt}`;
  });

  await check('语言一变就整块重铺（读一次 + 订阅广播 + 重跑当前页签）', () => {
    assert.match(uiSource, /const TB = \(key, vars\) =>/);
    assert.match(uiSource, /typeof globalThis\.ToolboxL10n !== 'undefined'/);
    assert.match(uiSource, /function bindToolboxLanguage\(\) \{/);
    assert.match(uiSource, /typeof api\.languageState !== 'function'/);
    assert.match(uiSource, /api\.onLanguageChanged\(/);
    assert.match(uiSource, /function applyToolboxLanguage\(locale\) \{/);
    assert.match(uiSource, /globalThis\.ToolboxL10n\.setLocale\(locale\)/);
    assert.match(uiSource, /switchPane\(currentPaneName\(\)\)/);
    assert.match(uiSource, /bindToolboxLanguage\(\);/);
    return 'ok';
  });

  await check('英文下取词正确：复制 → Copy', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.tb('复制'), 'Copy');
    assert.strictEqual(table.tb('只看慢请求'), 'Only slow requests');
    return 'Copy';
  });

  await check('中文下逐字不变（查表回落原文）', () => {
    table.setLocale('zh-CN');
    assert.strictEqual(table.tb('复制'), '复制');
    assert.strictEqual(table.tb('只看慢请求'), '只看慢请求');
    return '原样返回';
  });

  await check('表里没有的串原样返回（IP、时间、数字不会被打坏）', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.tb('203.0.113.9'), '203.0.113.9');
    assert.strictEqual(table.tb('12:30'), '12:30');
    assert.strictEqual(table.tb(42), 42);
    assert.strictEqual(table.tb(''), '');
    return 'ok';
  });

  await check('漏传占位符时保留 {v1}，不静默变空串', () => {
    table.setLocale('en-US');
    assert.strictEqual(table.tb('{v1} 条'), '{v1} 条');
    assert.strictEqual(table.tb('{v1} 条', { v1: 3 }), '3 条');
    assert.strictEqual(table.tb('{v1} 条', { other: 1 }), '{v1} 条');
    return '{v1} 保留';
  });

  await check('脏语言值一律回落中文（不抛错、界面不至于空）', () => {
    for (const dirty of ['en', '', null, undefined, 'zh-TW', 42]) {
      assert.strictEqual(table.setLocale(dirty), 'zh-CN');
      assert.strictEqual(table.tb('复制'), '复制');
    }
    // 大小写不敏感是刻意的：`EN-us` / `en-US` 都当英文，`en`（没地区）仍回落中文。
    assert.strictEqual(table.setLocale('EN-us'), 'en-US');
    assert.strictEqual(table.setLocale('en'), 'zh-CN');
    table.setLocale('en-US');
    return 'ok';
  });

  table.setLocale('zh-CN');
  const failed = checks.filter((item) => !item.ok);
  console.log(`\n工具箱面板中英对照表回归：${checks.length - failed.length} / ${checks.length} 通过`);
  if (failed.length) {
    console.log('失败项：');
    for (const item of failed) console.log(` - ${item.label}｜${item.error}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('工具箱对照表回归脚本自身出错：', err);
  process.exit(1);
});
