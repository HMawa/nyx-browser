'use strict';

/**
 * 隐私自检「一键修复」的回归（1.22 M2 T2.2）。
 *
 * 只跑纯 Node：规划器是纯函数，接线靠静态守卫。真机点击属于 e2e 的范围，
 * 这里不启动 Electron——但它能保证三件最容易退化的事：
 * 1. 可修项集合与自检里声明的一致（不许一边说可修、一边没有执行路径）；
 * 2. 规划器只产出三种动作，且每种都带「怎么做」与「会不会重开标签」；
 * 3. 主进程的执行层：切模式必须先要 ack，失败必须回原因并落诊断。
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const fix = require(path.join(ROOT, 'src', 'core', 'privacy-fix'));
const check = require(path.join(ROOT, 'src', 'core', 'privacy-check'));

const results = [];
let passed = 0;
let failed = 0;

function ok(name, fn) {
  try {
    fn();
    passed += 1;
    results.push(`  ✔ ${name}`);
  } catch (err) {
    failed += 1;
    results.push(`  ✘ ${name}｜${err.message}`);
  }
}

/* ---------- 规划器 ---------- */

ok('可修项集合与自检里声明的 fixable 完全一致', () => {
  const declared = Object.keys(check.TITLES).filter((id) => check.describeFix(id).fixable).sort();
  assert.deepStrictEqual(fix.FIXABLE_IDS.slice().sort(), declared, '两处说法必须一致');
});

ok('普通模式下 C1 / A2 都规划成"切隐私模式"', () => {
  for (const id of ['C1', 'A2']) {
    const plan = fix.planFix(id, { mode: 'normal' });
    assert.strictEqual(plan.ok, true, `${id} 应可修`);
    assert.strictEqual(plan.kind, 'mode');
    assert.strictEqual(plan.value, 'private');
    assert.ok(plan.steps.length >= 2, '要给步骤');
    assert.ok(/重开/.test(plan.note || ''), '要提前说会重开标签页');
  }
});

ok('已经是隐私模式时不再"修"，而是说清为什么还红', () => {
  const plan = fix.planFix('C1', { mode: 'private' });
  assert.strictEqual(plan.ok, false);
  assert.ok(plan.reason.length > 20, '要给具体原因');
  assert.ok(/隐私模式/.test(plan.reason), '原因里要点明已经是隐私模式');
});

ok('A4 按时区推荐语言档：Asia/Shanghai + en-US → zh-CN', () => {
  const plan = fix.planFix('A4', { language: 'en-US', timeZone: 'Asia/Shanghai' });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.kind, 'language');
  assert.strictEqual(plan.value, 'zh-CN');
});

ok('A4 语言已经一致时不瞎改，说明冲突来自出口', () => {
  const plan = fix.planFix('A4', { language: 'zh-CN', timeZone: 'Asia/Shanghai' });
  assert.strictEqual(plan.ok, false);
  assert.ok(/出口/.test(plan.reason), '要把下一步指给出口');
});

ok('A4 认不出时区时拒绝猜', () => {
  const plan = fix.planFix('A4', { language: 'en-US', timeZone: 'Mars/Olympus' });
  assert.strictEqual(plan.ok, false);
  assert.ok(/认不出/.test(plan.reason));
});

ok('C2 只在出站方式不是"经代理"时给出改动', () => {
  const plan = fix.planFix('C2', { privacyLink: 'direct' });
  assert.strictEqual(plan.ok, true);
  assert.strictEqual(plan.kind, 'privacy-link');
  assert.strictEqual(plan.value, 'proxy');
  const again = fix.planFix('C2', { privacyLink: 'proxy' });
  assert.strictEqual(again.ok, false, '已经是经代理就不该再"修"');
  assert.ok(/代理就绪/.test(again.reason), '要把注意力引到代理可用性');
});

ok('不可修项一律拒绝，并指回自检说明', () => {
  for (const id of ['A1', 'A5', 'B1', 'C3', 'D4']) {
    const plan = fix.planFix(id, {});
    assert.strictEqual(plan.ok, false, `${id} 不该可修`);
    assert.ok(/不在一键修复的范围/.test(plan.reason), `${id} 要有统一拒绝文案`);
  }
});

ok('规划器只产出三种动作，别的一概不认识', () => {
  const kinds = new Set();
  for (const id of fix.FIXABLE_IDS) {
    for (const ctx of [{ mode: 'normal' }, { mode: 'private' }, { language: 'en-US', timeZone: 'Asia/Shanghai' }, { privacyLink: 'direct' }]) {
      const plan = fix.planFix(id, ctx);
      if (plan.ok) kinds.add(plan.kind);
    }
  }
  assert.deepStrictEqual([...kinds].sort(), ['language', 'mode', 'privacy-link']);
});

ok('describePlan 成功时带怎么改，失败时带原因', () => {
  assert.ok(/可一键修：/.test(fix.describePlan(fix.planFix('C1', { mode: 'normal' }))));
  assert.ok(/没法一键修：/.test(fix.describePlan(fix.planFix('A1', {}))));
});

ok('规划器是纯函数：不 require 任何东西、不读环境变量', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'core', 'privacy-fix.js'), 'utf8');
  assert.ok(!/require\(/.test(src), '不许 require');
  assert.ok(!/process\.env/.test(src), '不许读环境变量');
  assert.ok(!/ipcRenderer|electron/.test(src.replace(/不碰 Electron/g, '')), '不许碰 Electron');
});

/* ---------- 主进程执行层 ---------- */

const mainText = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const preloadText = fs.readFileSync(path.join(ROOT, 'src', 'preload.js'), 'utf8');
const settingsText = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'settings.js'), 'utf8');

ok('主进程注册了 nyx:privacy:fix，并且用当下状态重新规划', () => {
  assert.ok(mainText.includes("ipcMain.handle('nyx:privacy:fix'"), '要有这个通道');
  assert.ok(/const plan = privacyFix\.planFix\(id, context\)/.test(mainText), '要用当下状态规划');
  assert.ok(mainText.includes("require('./core/privacy-fix')"), '要真的 require 规划器');
});

ok('切模式必须先要确认：不带 ack 只回计划、不执行', () => {
  const start = mainText.indexOf("ipcMain.handle('nyx:privacy:fix'");
  const body = mainText.slice(start, start + 2400);
  assert.ok(/plan\.kind === 'mode' && !\(payload && payload\.ack === true\)/.test(body), '要有 ack 闸门');
  assert.ok(/needAck: true/.test(body), '要回 needAck');
  const ackIndex = body.indexOf('needAck: true');
  const modeIndex = body.indexOf("plan.kind === 'mode'");
  assert.ok(ackIndex > modeIndex, 'ack 闸门必须在执行之前');
});

ok('三种动作各有失败分支：回中文原因并落诊断', () => {
  const start = mainText.indexOf("ipcMain.handle('nyx:privacy:fix'");
  const body = mainText.slice(start, start + 6000);
  assert.ok(/PRIVACY_FIX_FAILED/.test(body), '失败要落诊断');
  assert.ok(/一键修复没生效：/.test(body), '失败要回中文原因');
  assert.ok(/PRIVACY_FIX_APPLIED/.test(body), '成功也要留痕');
});

ok('preload 暴露 privacyFix，界面按钮只在可修项上出现', () => {
  assert.ok(preloadText.includes("privacyFix: (payload) => ipcRenderer.invoke('nyx:privacy:fix'"), 'preload 要有');
  assert.ok(settingsText.includes('runPrivacyFix(row.id, fixBtn'), '按钮要接到执行函数');
  assert.ok(/if \(row\.fixable === true\) \{/.test(settingsText), '只有可修项才放按钮');
});

ok('一键修不自动重跑自检（T2.3 才做），而是提示"重跑才算数"', () => {
  assert.ok(/重跑一次自检才算数/.test(settingsText) || settingsText.includes("settings.dynamic.fixDone"), '要有这句提示');
  const start = settingsText.indexOf('async function runPrivacyFix(');
  const body = settingsText.slice(start, start + 2200);
  assert.ok(!/window\.nyx\.privacyCheck\(\)/.test(body), '这一版不许自动重跑');
});

ok('界面会为"要重开标签页"的动作二次确认，取消时不改任何东西', () => {
  const start = settingsText.indexOf('async function runPrivacyFix(');
  const body = settingsText.slice(start, start + 2200);
  assert.ok(/res\.needAck === true/.test(body), '要识别 needAck');
  assert.ok(/window\.confirm\(/.test(body), '要真的问一次');
  assert.ok(/没有改：你取消了/.test(body) || body.includes('fixCancelled'), '取消要说清没改');
});

ok('两个语言包都有这一组键，且英文里没有中文', () => {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'zh-CN.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'en-US.json'), 'utf8'));
  const keys = [
    'settings.dynamic.fixIt',
    'settings.dynamic.fixItAria',
    'settings.dynamic.fixApplying',
    'settings.dynamic.fixConfirm',
    'settings.dynamic.fixCancelled',
    'settings.dynamic.fixFailed',
    'settings.dynamic.fixApplied',
    'settings.dynamic.fixDone',
    'settings.dynamic.fixUnknownError',
  ];
  for (const key of keys) {
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `中文缺 ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `英文缺 ${key}`);
    assert.ok(!/[\u4e00-\u9fff]/.test(en[key]), `英文里不许有中文：${key}`);
  }
});

ok('修复说明与提示文案里不出现本机真值', () => {
  const zh = fs.readFileSync(path.join(ROOT, 'src', 'locales', 'zh-CN.json'), 'utf8');
  const start = zh.indexOf('一键修');
  const tail = zh.slice(start, start + 1200);
  assert.ok(!/Mozilla\//.test(tail), '不许出现 UA 真值');
  assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(tail), '不许出现 IP');
});

/* ---------- T2.3：分组重跑 + 修复历史 ---------- */

const fixLog = require(path.join(ROOT, 'src', 'core', 'privacy-fix-log'));

ok('修复历史只认三种动作，目标值只留白名单里的确定值', () => {
  assert.deepStrictEqual(fixLog.KINDS.slice().sort(), ['language', 'mode', 'privacy-link']);
  assert.strictEqual(fixLog.normalizeTarget('mode', 'private'), 'private');
  assert.strictEqual(fixLog.normalizeTarget('mode', 'PRIVATE-MODE-9'), '', '不认识的目标必须清空');
  assert.strictEqual(fixLog.normalizeTarget('privacy-link', 'proxy'), 'proxy');
  assert.strictEqual(fixLog.normalizeTarget('language', 'en-US'), 'en-US');
  assert.strictEqual(fixLog.normalizeTarget('language', '../../etc'), '');
  assert.strictEqual(fixLog.normalizeEntry({ id: 'c1', kind: 'mode', target: 'private' }, 1e12).id, 'C1');
  assert.strictEqual(fixLog.normalizeEntry({ id: 'C1', kind: 'unknown' }, 1), null, '未知动作必须丢掉');
});

ok('修复历史上限 50 条、新的在前、不落真值字段', () => {
  let list = [];
  for (let i = 0; i < 60; i += 1) {
    list = fixLog.appendEntry(list, { id: 'A2', kind: 'mode', target: 'private', ok: true, ts: 1e12 + i }, 1e12).list;
  }
  assert.strictEqual(list.length, 50);
  assert.strictEqual(list[0].ts, 1e12 + 59, '新的必须在最前面');
  for (const entry of list) {
    assert.deepStrictEqual(Object.keys(entry).sort(), ['id', 'kind', 'ok', 'target', 'ts'], '字段必须只有这五个');
  }
});

ok('导出的是 Markdown，且明确写着不含真值', () => {
  const md = fixLog.exportMarkdown([{ id: 'C1', kind: 'mode', target: 'private', ok: true, ts: 1e12 }], { at: '2026-12-06T10:00:00.000Z', version: '1.22.0' });
  assert.ok(/^# Nyx 隐私自检修复历史/.test(md));
  assert.ok(md.includes('没有观察值、没有真实值'));
  assert.ok(md.includes('| 项 |') || md.includes('| 时间 | 项 |'));
  assert.ok(!/Mozilla\//.test(md) && !/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(md), '不许把 UA/IP 带出来');
});

ok('主进程按分组判项：不认识的组直接拒绝，只跑一组时摘要写明', () => {
  assert.ok(mainText.includes("ipcMain.handle('nyx:privacy:check'"), '必须还有自检入口');
  assert.ok(/Array\.isArray\(input\.groups\)/.test(mainText), '要认 groups');
  const start = mainText.indexOf("ipcMain.handle('nyx:privacy:check'");
  const body = mainText.slice(start, start + 1500);
  assert.ok(body.includes('没有这组：'), '不认识的组要报出来');
  assert.ok(/privacyCheck\.ITEM_GROUPS\[id\]/.test(body), '判项要按 ITEM_GROUPS 过滤');
  assert.ok(mainText.includes('这次只跑了'), '只跑一组时必须有说明');
  assert.ok(mainText.includes('groupsRun:'), '要回 groupsRun');
});

ok('主进程把修复历史落盘并支持导出，失败不静默', () => {
  assert.ok(mainText.includes("require('./core/privacy-fix-log')"));
  assert.ok(mainText.includes('PRIVACY_FIX_LOG_SAVE_FAILED'));
  assert.ok(mainText.includes("ipcMain.handle('nyx:privacy:fix-log'"));
  assert.ok(mainText.includes("ipcMain.handle('nyx:privacy:fix-log-export'"));
  assert.ok(mainText.includes('privacyFixLog.exportMarkdown('));
  assert.ok(/knobs\.read\('NYX_PRIVACY_FIX_LOG_PATH'\)/.test(mainText), '验收落点必须走已登记的旋钮');
  assert.ok(mainText.includes('notePrivacyFix(plan, true)'), '成功要记一条');
  assert.ok((mainText.match(/notePrivacyFix\(plan, false\)/g) || []).length >= 3, '每个失败分支都要记');
});

ok('界面认得出主进程给的分组字段（key/title），不再写死 id/label', () => {
  assert.ok(/group\.key \|\| group\.id/.test(settingsText), '分组 key 必须兼容两种命名');
  assert.ok(/group\.title \|\| group\.label/.test(settingsText), '分组标签必须兼容两种命名');
  assert.ok(settingsText.includes('重跑这组') || settingsText.includes('settings.dynamic.rerunGroup'));
  assert.ok(/runPrivacyCheck\(\{ groups: \[groupKey\] \}\)/.test(settingsText), '重跑必须只带这一组');
  assert.ok(settingsText.includes('只跑了这一组'), '只跑一组时界面要说清');
});

ok('界面能读修复历史并导出，取消不报错', () => {
  assert.ok(settingsText.includes('loadPrivacyFixLog'));
  assert.ok(settingsText.includes('privacyFixLogExport'));
  assert.ok(settingsText.includes('fixLogExportCancelled'), '取消要有专门说法');
  assert.ok(preloadText.includes('privacyFixLog:'), 'preload 要有读接口');
  assert.ok(preloadText.includes('privacyFixLogExport:'), 'preload 要有导出接口');
  // 真缺陷守卫：settings.js 里没有 toast 这个函数，写上就是点一次抛一次 ReferenceError
  // （真机 e2e 抓到过一次）。这里的提示一律用页面自己的 setStatus。
  assert.ok(!/\btoast\(/.test(settingsText), 'settings.js 里不许调用不存在的 toast()');
});

ok('T2.3 的键在两个语言包都齐，且英文无中文', () => {
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'zh-CN.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'locales', 'en-US.json'), 'utf8'));
  const keys = [
    'settings.dynamic.rerunGroup',
    'settings.dynamic.rerunGroupAria',
    'settings.dynamic.runningGroupProbe',
    'settings.dynamic.onlyGroupRan',
    'settings.dynamic.fixLogUnsupported',
    'settings.dynamic.fixLogReadFailed',
    'settings.dynamic.fixLogEmpty',
    'settings.dynamic.fixLogSummary',
    'settings.dynamic.fixLogExportCancelled',
    'settings.dynamic.fixLogExportFailed',
    'settings.dynamic.fixLogExported',
    'settings.body.exportFixLog',
    'settings.body.fixLogReading',
  ];
  for (const key of keys) {
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `中文缺 ${key}`);
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `英文缺 ${key}`);
    assert.ok(!/[\u4e00-\u9fff]/.test(en[key]), `英文里不许有中文：${key}`);
  }
});

/* ---------- 汇总 ---------- */

process.stdout.write(`${results.join('\n')}\n\n`);
process.stdout.write(`[一键修复] 共 ${results.length} 项，通过 ${passed} 项，失败 ${failed} 项\n`);
if (failed > 0) process.exitCode = 1;
