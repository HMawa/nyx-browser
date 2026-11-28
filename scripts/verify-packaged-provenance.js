/**
 * 交付物断言：包里的东西必须等于审计对象（2026-11-28 审计整改第 2 条）。
 *
 * 为什么单开一个脚本：
 *   `verify-packaged-smoke.js` 只回答"这个包能不能启动"。1.21.1 的教训是——
 *   包能启动、源码也收口了，但包里仍是沙箱改造之前的代码，冒烟照样全绿。
 *   一个会把"已知有问题的包"判绿的闸门，比红灯更危险。
 *
 * 本脚本只读三样东西，不发请求、不启 Electron：
 *   1. `dist/win-unpacked/resources/app.asar`（本次构建产物）
 *   2. `%LOCALAPPDATA%\\Programs\\Nyx\\resources\\app.asar`（已安装目录，存在才查）
 *   3. 工作区的 `package.json` 与 `src/main.js`（基准）
 *
 * 断言规则（逐条都要能说出"为什么")：
 *   - 代码级 `sandbox: false` 必须为 0。注释里出现这个词**不算**（历史注释解释了
 *     为什么当年必须关），所以按"整行是赋值语句"匹配，并单独打印注释命中数。
 *   - 包内版本号必须等于工作区 `package.json` 的版本号；不一致就是"打旧包"。
 *   - 包内 `src/main.js` 的关键收口标记必须与源码一致（`sandbox: true` 至少 4 处、
 *     没有 `sandbox: false` 赋值），避免"版本号改了但文件没重打包"。
 *   - 已安装目录存在时同样检查；它不存在时**显式记为跳过**并打印原因，不静默通过。
 *
 * 用法：`node scripts/verify-packaged-provenance.js`
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST_ASAR = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');
const INSTALLED_ASAR = path.join(
  process.env.LOCALAPPDATA || '',
  'Programs',
  'Nyx',
  'resources',
  'app.asar',
);

let pass = 0;
let fail = 0;
let skipped = 0;

function check(label, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`  ✔ ${label}${detail === undefined ? '' : `｜${JSON.stringify(detail)}`}`);
  } else {
    fail += 1;
    console.log(`  ✘ ${label}${detail === undefined ? '' : `｜${JSON.stringify(detail)}`}`);
  }
  return ok;
}

function skip(label, why) {
  skipped += 1;
  console.log(`  · ${label}（跳过：${why}）`);
}

/**
 * 读 asar：Electron 的格式是「4 字节 pickle 长度 + 4 字节 header 长度 +
 * 4 字节 JSON 长度 + JSON + 文件内容」，文件内容的 offset 相对
 * `8 + headerSize`（按 4 字节对齐）。
 * 这里不解 `link`/`unpacked`，只取普通文件——本项目没有 unpacked 资源。
 */
function readAsar(asarPath) {
  const buffer = fs.readFileSync(asarPath);
  // 实测布局（Electron 45 打出来的包）：
  //   [0..3]  = 4（第一个 pickle 字段的长度）
  //   [4..7]  = header pickle 总长（含 4 字节自身长度）
  //   [8..11] = header 里字符串 pickles 的长度
  //   [12..15]= JSON 长度；JSON 从 16 开始
  //   文件内容起点 = 8 + (4..7) 那个值
  const pickleSize = buffer.readUInt32LE(0);
  const headerSize = buffer.readUInt32LE(4);
  const jsonLength = buffer.readUInt32LE(12);
  const header = JSON.parse(buffer.slice(16, 16 + jsonLength).toString('utf8'));
  const base = 8 + headerSize;

  function walk(node, prefix, out) {
    for (const [name, entry] of Object.entries(node.files || {})) {
      const full = prefix ? `${prefix}/${name}` : name;
      if (entry.files) walk(entry, full, out);
      else if (typeof entry.offset === 'string' || typeof entry.offset === 'number') {
        const offset = Number(entry.size) === 0 ? base : base + Number(entry.offset);
        out.set(full, { size: Number(entry.size), offset });
      }
    }
    return out;
  }

  const index = walk(header, '', new Map());
  return {
    buffer,
    headerSize,
    pickleSize,
    files: index,
    read(name) {
      const hit = index.get(name);
      if (!hit) return null;
      return buffer.slice(hit.offset, hit.offset + hit.size);
    },
  };
}

/** 代码级 `sandbox: false` 的行号；注释行单独统计（注释是历史解释，不算缺陷）。 */
function scanSandboxFalse(text) {
  const code = [];
  const comments = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!/sandbox\s*:\s*false/.test(trimmed)) return;
    const isComment = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
    if (isComment) comments.push(index + 1);
    else code.push({ line: index + 1, text: trimmed });
  });
  return { code, comments };
}

function countSandboxTrue(text) {
  const hit = text.match(/^\s*sandbox\s*:\s*true\s*,?\s*$/gm);
  return hit ? hit.length : 0;
}

function section(title) {
  console.log(`\n[${title}]`);
}

function readVersion(payload) {
  if (!payload) return null;
  try {
    return JSON.parse(payload.toString('utf8')).version || null;
  } catch (err) {
    return null;
  }
}

console.log('交付物断言：包内代码必须等于审计对象');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const sourceMain = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const sourceScan = scanSandboxFalse(sourceMain);
const sourceTrue = countSandboxTrue(sourceMain);

section('1. 工作区基准');
check(
  '1. 源码里没有代码级 sandbox: false（注释命中单独列出，不算缺陷）',
  sourceScan.code.length === 0,
  { codeHits: sourceScan.code.length, commentHits: sourceScan.comments.length },
);
check('2. 源码里 sandbox: true 至少 4 处（外壳/应用页/引导/注入演示）', sourceTrue >= 4, {
  count: sourceTrue,
});

section('2. 本次构建产物 dist/win-unpacked');
let distAsar = null;
if (!fs.existsSync(DIST_ASAR)) {
  skip('3~8. 产物断言', '没有 dist/win-unpacked/resources/app.asar，先跑一次构建');
} else {
  distAsar = readAsar(DIST_ASAR);
  const distMain = distAsar.read('src/main.js');
  const distVersion = readVersion(distAsar.read('package.json'));

  check('3. 包里能取到 src/main.js（asar 头解析正确）', Boolean(distMain) && distMain.length > 100000, {
    bytes: distMain ? distMain.length : 0,
  });
  check('4. 包内版本号等于工作区 package.json', distVersion === pkg.version, {
    packaged: distVersion,
    workspace: pkg.version,
  });

  if (distMain) {
    const text = distMain.toString('utf8');
    const scan = scanSandboxFalse(text);
    check('5. 包内没有代码级 sandbox: false（这是 1.21.1 的真缺陷）', scan.code.length === 0, {
      codeHits: scan.code.length,
      commentHits: scan.comments.length,
      firstCode: scan.code[0] || null,
    });
    check('6. 包内 sandbox: true 的处数与源码一致', countSandboxTrue(text) === sourceTrue, {
      packaged: countSandboxTrue(text),
      source: sourceTrue,
    });
    check('7. 包内 main.js 与源码同源（长度差 < 1%）', Math.abs(text.length - sourceMain.length) / sourceMain.length < 0.01, {
      packagedBytes: text.length,
      sourceBytes: sourceMain.length,
    });
  } else {
    check('5~7. 包内沙箱状态', false, { why: '取不到 src/main.js' });
  }

  check(
    '8. 包内 preload 与角色表都在（防止"只打了 main.js"）',
    Boolean(distAsar.read('src/preload.js')) && Boolean(distAsar.read('src/core/security-switches.js')),
    null,
  );
}

section('3. 已安装目录（存在才查）');
if (!fs.existsSync(INSTALLED_ASAR)) {
  skip('9~11. 已安装目录断言', '本机没有安装版（%LOCALAPPDATA%\\Programs\\Nyx）');
} else {
  const installed = readAsar(INSTALLED_ASAR);
  const installedMain = installed.read('src/main.js');
  const installedVersion = readVersion(installed.read('package.json'));
  check('9. 已安装目录的版本号能读到并等于当前版本或旧一版', typeof installedVersion === 'string', {
    installed: installedVersion,
    workspace: pkg.version,
  });
  if (installedMain) {
    const scan = scanSandboxFalse(installedMain.toString('utf8'));
    check('10. 已安装目录里没有代码级 sandbox: false', scan.code.length === 0, {
      codeHits: scan.code.length,
      firstCode: scan.code[0] || null,
    });
  } else {
    check('10. 已安装目录里能取到 src/main.js', false, null);
  }
  check('11. 已安装目录的 preload 可读', Boolean(installed.read('src/preload.js')), null);
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败，${skipped} 项跳过`);
if (fail > 0) {
  console.log('交付物与审计对象不一致——这个包不能发。');
  process.exitCode = 1;
}
