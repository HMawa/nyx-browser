'use strict';

/**
 * 隐私模式闲置自动关闭回归（1.22 M3 T3.5）。
 *
 * 判定做成纯函数（`src/core/idle-close.js`），这里先把它按七种情形钉死，
 * 再检查主进程接线：定时采样、活动心跳、下载/放声音让路、设置项白名单、
 * 以及"关之前先把原因记进诊断"。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const {
  IDLE_CLOSE_MS,
  IDLE_CLOSE_MINUTES,
  minutesToMs,
  idleCloseMsFromPref,
  decideIdleClose,
} = require(path.join(ROOT, 'src/core/idle-close.js'));

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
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
const ok = (value, message) => {
  if (!value) throw new Error(message || '断言为假');
};

console.log('隐私闲置自动关闭回归');

/* ---------------- 一、判定（纯函数） ---------------- */

const base = { mode: 'private', idleMs: IDLE_CLOSE_MS, thresholdMs: IDLE_CLOSE_MS, downloadsActive: false, audibleTabs: false, tabCount: 2 };

check('默认阈值 15 分钟，档位是 0/5/15/30/60', () => {
  eq(IDLE_CLOSE_MS, 15 * 60 * 1000);
  eq(IDLE_CLOSE_MINUTES.join(','), '0,5,15,30,60');
  eq(minutesToMs(15), 900000);
  eq(minutesToMs(0), 0);
  eq(minutesToMs('abc'), 0);
});

check('偏好值翻毫秒：认识的档位照办，脏值退回 15 分钟', () => {
  eq(idleCloseMsFromPref('30'), 1800000);
  eq(idleCloseMsFromPref(0), 0);
  eq(idleCloseMsFromPref('0'), 0);
  eq(idleCloseMsFromPref('7'), IDLE_CLOSE_MS);
  eq(idleCloseMsFromPref(''), IDLE_CLOSE_MS);
  eq(idleCloseMsFromPref(undefined), IDLE_CLOSE_MS);
});

check('普通模式一律不关', () => {
  eq(decideIdleClose({ ...base, mode: 'normal' }).code, 'NOT_PRIVATE');
});

check('关掉自动关闭后永远不关（哪怕闲置很久）', () => {
  const out = decideIdleClose({ ...base, thresholdMs: 0, idleMs: 99 * 60000 });
  eq(out.close, false);
  eq(out.code, 'DISABLED');
});

check('没到阈值不关，且原因里带上"到哪儿了"', () => {
  const out = decideIdleClose({ ...base, idleMs: 5 * 60000 });
  eq(out.close, false);
  eq(out.code, 'ACTIVE');
  ok(/5 \/ 15/.test(out.reason), `原因里应写清 5 / 15 分钟，实际：${out.reason}`);
});

check('刚好到阈值就关，并回报闲置几分钟', () => {
  const out = decideIdleClose(base);
  eq(out.close, true);
  eq(out.code, 'CLOSE');
  eq(out.idleMinutes, 15);
  ok(/15 分钟/.test(out.reason), '关掉的原因要说清闲置了几分钟');
});

check('还有下载在跑：不关', () => {
  const out = decideIdleClose({ ...base, downloadsActive: true });
  eq(out.close, false);
  eq(out.code, 'DOWNLOADING');
});

check('页面正在放声音：不关', () => {
  const out = decideIdleClose({ ...base, audibleTabs: true });
  eq(out.close, false);
  eq(out.code, 'PLAYING_AUDIO');
});

check('已经没有隐私标签：不关（没什么可关的）', () => {
  const out = decideIdleClose({ ...base, tabCount: 0 });
  eq(out.close, false);
  eq(out.code, 'NOTHING_TO_CLOSE');
});

check('不传参数也不炸（返回"当前是普通模式"）', () => {
  eq(decideIdleClose().code, 'NOT_PRIVATE');
});

/* ---------------- 二、偏好与接线（静态） ---------------- */

const uiStore = read('src/core/ui-store.js');
const main = read('src/main.js');
const preload = read('src/preload.js');
const renderer = read('src/renderer/renderer.js');
const settingsHtml = read('src/renderer/settings.html');
const settingsJs = read('src/renderer/settings.js');
const knobs = read('src/core/env-knobs.js');
const zh = JSON.parse(read('src/locales/zh-CN.json'));
const en = JSON.parse(read('src/locales/en-US.json'));
const verifyAll = read('scripts/verify-all.js');

check('偏好项有默认值也有档位白名单（字符串型，才过得了 prefs-set 的白名单）', () => {
  ok(uiStore.includes("privacyIdleCloseMinutes: '15'"), '默认值应是字符串 15');
  ok(/privacyIdleCloseMinutes: \['0', '5', '15', '30', '60'\]/.test(uiStore), '档位白名单应包含 0/5/15/30/60');
});

check('主进程按 20 秒采样，且启动时把定时器挂上', () => {
  ok(/const IDLE_CLOSE_TICK_MS = 20 \* 1000;/.test(main), '应有 20 秒采样间隔');
  ok(/function startPrivacyIdleWatch\(\)/.test(main), '应有 startPrivacyIdleWatch');
  ok(/startPrivacyIdleWatch\(\);/.test(main.slice(main.indexOf('createTray();'))), 'bootstrap 里应真的调起来');
});

check('判定用 sessions.getMode() 与下载摘要，不自己猜状态', () => {
  ok(/mode: sessions\.getMode\(\)/.test(main), '模式应取自 sessions.getMode()');
  ok(/runtime\.downloads\.summary\(\)/.test(main), '下载状态应取自 downloads.summary()');
  ok(/summary\.active > 0/.test(main), '应只看进行中的下载');
});

check('关之前先把原因写进诊断，关失败要当面提示', () => {
  const body = main.slice(main.indexOf('async function checkPrivacyIdleClose('), main.indexOf('const IDLE_CLOSE_TICK_MS'));
  ok(body.includes("diagnostics.info('PRIVACY_IDLE_CLOSED'"), '关之前应记 PRIVACY_IDLE_CLOSED');
  ok(body.indexOf("diagnostics.info('PRIVACY_IDLE_CLOSED'") < body.indexOf('await switchModeTracked'), '记录必须在切模式之前（切完模式就不是 privacy 了）');
  ok(body.includes("code: 'PRIVACY_IDLE_CLOSE_FAILED'"), '切换失败应有独立提示');
});

check('活动心跳：外壳 ping + 页面按键 + 打开新标签都算', () => {
  ok(preload.includes("activityPing: () => ipcRenderer.send('nyx:activity-ping')"), 'preload 应有 activityPing');
  ok(/ipcMain\.on\('nyx:activity-ping', \(\) => markActivity\(\)\)/.test(main), '主进程应处理 ping');
  ok(/before-input-event/.test(main) || /before-input-event/.test(read('src/core/tabs.js')), '页面按键也应算活动');
  ok(/function openInNewTab\(url\) \{\s*markActivity\(\);/.test(main), 'openInNewTab 应记一次活动');
  ok(/'pointerdown', 'keydown', 'wheel'/.test(renderer), '外壳应监听 pointerdown / keydown / wheel');
  ok(/ACTIVITY_PING_GAP_MS = 10 \* 1000/.test(renderer), '心跳应节流到 10 秒');
});

check('设置页有下拉框，选项文案跟着语言走', () => {
  ok(settingsHtml.includes('id="privacy-idle-close"'), '设置页缺下拉框');
  ok(settingsHtml.includes('data-idle-min="0"') && settingsHtml.includes('data-idle-min="60"'), '缺档位选项');
  ok(/function loadPrivacyIdleClose\(\)/.test(settingsJs), '缺 loadPrivacyIdleClose');
  ok(settingsJs.includes("settleInit('闲置自动关闭', 8000, loadPrivacyIdleClose)"), '启动时应加载这张卡');
  ok(settingsJs.includes("saveUiPref('privacyIdleCloseMinutes', value)"), '改下拉框要走统一的保存通道');
});

check('验收旋钮在清单里（打包后不认，除非 NYX_VERIFY=1）', () => {
  ok(knobs.includes("NYX_IDLE_CLOSE_MS"), 'env-knobs 缺 NYX_IDLE_CLOSE_MS');
});

check('中英文案都在，且没有漏翻（中英同文会被 i18n 脚本判失败）', () => {
  const keys = [
    'settings.card.idleClose',
    'settings.body.idleCloseHead',
    'settings.body.idleCloseIntro',
    'settings.body.idleCloseLabel',
    'settings.body.idleCloseMinutes',
    'settings.body.idleCloseOff',
    'settings.dynamic.idleCloseOff',
    'settings.dynamic.idleCloseStatusOff',
    'settings.dynamic.idleCloseStatus',
    'settings.dynamic.idleCloseSavedOff',
    'settings.dynamic.idleCloseSaved',
    'settings.dynamic.idleCloseReadFailed',
  ];
  for (const key of keys) {
    if (!zh[key]) throw new Error(`zh-CN 缺 ${key}`);
    if (!en[key]) throw new Error(`en-US 缺 ${key}`);
    if (zh[key] === en[key]) throw new Error(`${key} 中英同文（会被 verify-i18n 判失败）`);
  }
});

check('verify-all 收进了这一步', () => {
  ok(verifyAll.includes("script: 'verify-idle-close.js'"), 'verify-all 缺 verify-idle-close.js');
});

console.log(`\n共 ${passed + failures.length} 项：通过 ${passed}，失败 ${failures.length}`);
if (failures.length) {
  for (const f of failures) console.log(`  ✘ ${f.name}: ${f.message}`);
  process.exit(1);
}
