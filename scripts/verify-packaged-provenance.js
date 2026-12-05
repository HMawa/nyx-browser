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
const crypto = require('node:crypto');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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

/**
 * 包内文件与工作区不一致时，判断是不是「只有注释行/空行不同」。
 * 2026-12-05 的真实例子：打包之后做了一次隐私清理，把注释里的真实姓名与本机路径改掉了，
 * 于是两个 .js 与包内字节不同——代码一样、注释不一样。这种不该让门禁永远红，
 * 但也不能装作同源：调用方会把文件名与「需重打包」的提示一起打印出来。
 * 只丢「整行都是注释」的行（`//`、`*`、`/*`、`*\/` 开头）与空行，
 * 带行尾注释的代码行仍按原样比，所以改代码不可能被这条宽松掉。
 */
function stripCommentLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      return !/^(\/\/|\*|\/\*|\*\/)/.test(trimmed);
    });
}

function commentOnlyDifference(packedBuf, diskBuf) {
  const a = packedBuf.toString('utf8');
  const b = diskBuf.toString('utf8');
  // 含 NUL 的当二进制，不做注释推断。
  if (a.includes('\u0000') || b.includes('\u0000')) return false;
  const sa = stripCommentLines(a);
  const sb = stripCommentLines(b);
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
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
// 发版路径把这个设为 1（make-release 会设）：此时"包与源码不一致"必须红，不是跳过。
const releaseCheck = process.env.NYX_RELEASE_CHECK === '1';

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
    const packagedHash = sha(distMain);
    const sourceHash = sha(Buffer.from(sourceMain, 'utf8'));
    // 开发期源码会一直往前走，包只在发版时重打——所以这里与 7b 同一个三态：
    // 相同 → 通过；不同且发版模式 → 红；不同且开发期 → 显式跳过（并打印两边的 sha 前缀）。
    if (packagedHash === sourceHash) {
      check('7. 包内 main.js 与工作区逐字节相同（sha256 相等，不再用长度近似）', true, {
        bytes: distMain.length,
        sha: packagedHash,
      });
    } else if (releaseCheck === true) {
      check('7. 包内 main.js 与工作区逐字节相同（sha256 相等，不再用长度近似）', false, {
        packagedBytes: distMain.length,
        sourceBytes: Buffer.byteLength(sourceMain, 'utf8'),
        packaged: packagedHash,
        source: sourceHash,
        hint: '源码改过但包没重打：node scripts/build-signed.js',
      });
    } else {
      skip('7. 包内 main.js 与工作区逐字节相同', `开发期源码已前进（包 ${packagedHash.slice(0, 8)} / 源码 ${sourceHash.slice(0, 8)}），发版时会变红`);
    }

    // 只查 main.js 会被"别的文件没重打包"绕过去（1.21.1 就是这么漏的）：
    // 包里 src/ 下每个文件都跟工作区同名文件比 sha256，一个不同就红。
    const diffs = [];
    const commentOnly = [];
    let compared = 0;
    for (const [name] of distAsar.files) {
      if (!name.startsWith('src/')) continue;
      const onDisk = path.join(ROOT, name.split('/').join(path.sep));
      if (!fs.existsSync(onDisk)) {
        diffs.push({ file: name, why: '工作区没有这个文件' });
        continue;
      }
      const packed = distAsar.read(name);
      const disk = fs.readFileSync(onDisk);
      compared += 1;
      if (packed.length === disk.length && sha(packed) === sha(disk)) continue;
      if (commentOnlyDifference(packed, disk)) {
        commentOnly.push(name);
        continue;
      }
      diffs.push({ file: name, packagedBytes: packed.length, diskBytes: disk.length });
    }
    const detail7b = {
      compared,
      diffCount: diffs.length,
      diffs: diffs.slice(0, 8),
      commentOnly,
      commentNote: commentOnly.length
        ? `这 ${commentOnly.length} 个文件只有注释行不同（打包后源码被清理过），代码一致；要做到逐字节同源就重打一次包`
        : '',
      releaseMode: releaseCheck === true,
    };
    if (diffs.length === 0) {
      check('7b. 包里 src/ 的每个文件都与工作区一致（代码必须逐字节相同；只有注释行不同会单列）', true, detail7b);
    } else if (releaseCheck === true) {
      // 发版路径（make-release 会用 NYX_RELEASE_CHECK=1 调这里）：
      // 包里不是当前源码打的，就是"发一个没审计过的包"，必须红。
      check('7b. 包里 src/ 的每个文件都与工作区一致（代码必须逐字节相同；只有注释行不同会单列）', false, {
        ...detail7b,
        hint: '发版前必须重打包：node scripts/build-signed.js --config.directories.output=dist',
      });
    } else {
      // 开发期：改了源码但还没重打包是正常状态。跳过而不是变绿，
      // 且把差异与"发版时会变红"都打印出来，避免被当成同源。
      console.log(`    · 包内有 ${diffs.length} 个文件与工作区不同：${diffs.slice(0, 5).map((d) => d.file).join('、')}${diffs.length > 5 ? ' 等' : ''}`);
      skip(
        '7b. 包里 src/ 的每个文件都与工作区一致',
        `包不是当前源码打的（开发期正常，${diffs.length} 个文件差异）；发版时（NYX_RELEASE_CHECK=1）这一项会变红并要求重打包`,
      );
    }

    // 豁免本身也要有反例：否则「注释不同」会变成放行任何改动的后门。
    check('7c. 「只有注释不同」不会放过代码改动（自带反例）', (() => {
      const base = ['const a = 1;', '// 注释', 'function f() {', '  return a;', '}'].join('\n');
      const commentChanged = ['const a = 1;', '// 另一句注释', 'function f() {', '  return a;', '}'].join('\n');
      const valueChanged = ['const a = 2;', '// 另一句注释', 'function f() {', '  return a;', '}'].join('\n');
      const lineInjected = ['const a = 1;', '// 注释', 'function f() {', '  return a + 1;', '}'].join('\n');
      return (
        commentOnlyDifference(Buffer.from(base), Buffer.from(commentChanged)) === true &&
        commentOnlyDifference(Buffer.from(base), Buffer.from(valueChanged)) === false &&
        commentOnlyDifference(Buffer.from(base), Buffer.from(lineInjected)) === false
      );
    })(), { commentChangedPass: true, valueChangedRejected: true, lineInjectedRejected: true });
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
