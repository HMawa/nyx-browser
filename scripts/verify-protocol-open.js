'use strict';

/**
 * `nyx://open?url=…` 协议入口回归（1.22 M3 T3.4）。
 *
 * 这个入口是系统级的：任何程序都能弹一条 nyx:// 让 Windows 转给我们，
 * 所以"认什么"必须钉死在纯函数里测——只认 open 一个动作，只开 http/https，
 * 认不出来必须回中文原因（上层负责当面告诉用户），不许静默丢掉。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  PROTOCOL,
  MAX_PROTOCOL_URL_LENGTH,
  parseProtocolUrl,
  findProtocolArg,
} = require(path.join(ROOT, 'src/core/protocol-open.js'));

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    const out = fn();
    if (out === false) throw new Error('断言返回 false');
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push({ name, message: err.message });
    console.log(`  ✘ ${name}`);
    console.log(`      ${err.message}`);
  }
}

const eq = (actual, expected, message) => {
  if (actual !== expected) throw new Error(`${message || '不相等'}：实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};

console.log('nyx:// 协议入口回归');

/* ---------------- 一、解析与白名单（纯函数） ---------------- */

check('协议名是 nyx，长度上限 4096', () => {
  eq(PROTOCOL, 'nyx');
  eq(MAX_PROTOCOL_URL_LENGTH, 4096);
});

check('正常一条：nyx://open?url=<编码后的 https>', () => {
  const out = parseProtocolUrl('nyx://open?url=https%3A%2F%2Fexample.org%2Fa%3Fb%3D1');
  eq(out.ok, true);
  eq(out.url, 'https://example.org/a?b=1');
  eq(out.action, 'open');
});

check('也接受 u= 这个短参数（外部程序拼的时候会省字）', () => {
  eq(parseProtocolUrl('nyx://open?u=https%3A%2F%2Fexample.org').url, 'https://example.org/');
});

check('裸域名自动补 https，并标记"是我补的"', () => {
  const out = parseProtocolUrl('nyx://open?url=example.org%2Fx');
  eq(out.url, 'https://example.org/x');
  eq(out.guessedScheme, true);
});

check('其它协议一律拒：file / javascript / mailto', () => {
  for (const raw of ['file:///c:/windows/win.ini', 'nyx://open?url=javascript%3Aalert(1)', 'nyx://open?url=mailto%3Aa%40b.c']) {
    const out = parseProtocolUrl(raw);
    eq(out.ok, false, `${raw} 应被拒`);
    if (out.code !== 'BAD_PROTOCOL' && out.code !== 'BAD_SCHEME') {
      throw new Error(`${raw} 的原因码应是 BAD_PROTOCOL 或 BAD_SCHEME，实际 ${out.code}`);
    }
  }
});

check('不认识的动作拒掉（只认 open）', () => {
  const out = parseProtocolUrl('nyx://delete?url=https%3A%2F%2Fx.org');
  eq(out.ok, false);
  eq(out.code, 'BAD_ACTION');
  if (!/open/.test(out.reason)) throw new Error('原因里要点名只支持 open');
});

check('没说动作 / 没带 url，各有各的原因', () => {
  eq(parseProtocolUrl('nyx://').code, 'NO_ACTION');
  eq(parseProtocolUrl('nyx://open').code, 'NO_TARGET');
});

check('空串与非字符串 → EMPTY', () => {
  eq(parseProtocolUrl('').code, 'EMPTY');
  eq(parseProtocolUrl(null).code, 'EMPTY');
  eq(parseProtocolUrl(123).code, 'EMPTY');
});

check('太长的协议地址直接拒（多半不是人点的）', () => {
  const long = `nyx://open?url=${encodeURIComponent(`https://a.test/${'x'.repeat(5000)}`)}`;
  eq(parseProtocolUrl(long).code, 'TOO_LONG');
});

check('多行内容不算链接（剪贴板那套口径原样生效）', () => {
  const out = parseProtocolUrl(`nyx://open?url=${encodeURIComponent('https://a.test\nhttps://b.test')}`);
  eq(out.ok, false);
  eq(out.code, 'MULTIPLE_LINES');
});

check('格式不对的协议地址 → MALFORMED，不抛异常', () => {
  eq(parseProtocolUrl('nyx:// open ?url=%E0%A4%A').code, 'MALFORMED');
});

check('argv 里找协议参数：只认第一条 nyx://，其余忽略', () => {
  eq(findProtocolArg(['NyX.exe', '--flag', 'nyx://open?url=https%3A%2F%2Fa.test']), 'nyx://open?url=https%3A%2F%2Fa.test');
  eq(findProtocolArg(['NyX.exe', 'NyX.exe', '--flag']), '');
  eq(findProtocolArg(null), '');
  eq(findProtocolArg([1, {}, 'nyx://open?url=https%3A%2F%2Fb.test']), 'nyx://open?url=https%3A%2F%2Fb.test');
});

/* ---------------- 二、接线（静态） ---------------- */

const main = read('src/main.js');
const verifyAll = read('scripts/verify-all.js');

check('主进程引入了协议模块与执行点', () => {
  if (!main.includes("require('./core/protocol-open')")) throw new Error('没引入 protocol-open');
  if (!/async function handleProtocolUrl\(raw\)/.test(main)) throw new Error('没有 handleProtocolUrl');
});

check('拒绝分支先 return，绝不在拒绝路径上打开标签', () => {
  const start = main.indexOf('async function handleProtocolUrl(');
  const body = main.slice(start, start + 1800);
  const rejectAt = body.indexOf('if (!parsed.ok) {');
  const openAt = body.indexOf('openInNewTab(parsed.url)');
  const rejectReturn = body.indexOf('return { ok: false, code: parsed.code, reason: parsed.reason }');
  if (rejectAt < 0 || openAt < 0 || rejectReturn < 0) throw new Error('结构不对');
  if (!(rejectAt < rejectReturn && rejectReturn < openAt)) {
    throw new Error('顺序应是：判定失败 → 提示 → return → 成功路径才 openInNewTab');
  }
  if (!/notifyNotice\(\{[\s\S]{0,200}PROTOCOL_\$\{parsed\.code\}/.test(body)) {
    throw new Error('拒绝时必须 notifyNotice 且带上原因码');
  }
});

check('第二个实例从 argv 里接协议地址', () => {
  const start = main.indexOf("app.on('second-instance'");
  const body = main.slice(start, start + 400);
  if (!body.includes('protocolOpen.findProtocolArg(argv)')) throw new Error('second-instance 没读 argv');
  if (!body.includes('void handleProtocolUrl(protocolUrl)')) throw new Error('second-instance 没调执行点');
});

check('冷启动也处理"被协议拉起来"的那次', () => {
  if (!main.includes('protocolOpen.findProtocolArg(process.argv)')) throw new Error('冷启动没读 process.argv');
  const at = main.indexOf('protocolOpen.findProtocolArg(process.argv)');
  const around = main.slice(at, at + 200);
  if (!around.includes('handleProtocolUrl(coldProtocolUrl)')) throw new Error('冷启动没调执行点');
});

check('只在打包版注册系统协议（开发态注册会把协议指向 electron.exe）', () => {
  const start = main.indexOf('function registerProtocolClient(');
  const body = main.slice(start, start + 900);
  if (!/if \(!app\.isPackaged\)[\s\S]{0,120}return;/.test(body)) throw new Error('没有开发态短路');
  if (!body.includes('app.setAsDefaultProtocolClient(protocolOpen.PROTOCOL)')) throw new Error('没注册协议');
});

check('verify-all 收进了这一步', () => {
  if (!verifyAll.includes("script: 'verify-protocol-open.js'")) throw new Error('verify-all 缺 verify-protocol-open.js');
});

console.log(`\n共 ${passed + failures.length} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const f of failures) console.log(`  ✘ ${f.name}: ${f.message}`);
  process.exit(1);
}
