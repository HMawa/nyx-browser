'use strict';

/**
 * 隐私自检的「一键修复」规划器（1.22 M2 T2.2）。
 *
 * 三条硬规矩（与计划 §4.2 T2.2 一致）：
 * 1. 修复**只改设置状态**（模式 / 界面语言 / 隐私出站方式），绝不注入脚本去改页面的判定结果；
 * 2. 规划是纯函数：不读文件、不读环境变量、不碰 Electron——这样能在纯 Node 里断言，
 *    也能保证「界面上看到的那套说明」与「真正执行的改动」是同一份东西；
 * 3. 改不了的项必须说清原因，不许把红项悄悄变成绿项。
 *
 * 这个模块只产出「要改什么」，由主进程去执行（执行层再校验一次当前状态，
 * 避免用户点按钮的同时在别处改了设置导致覆盖）。
 */

/** 时区地区 → 界面语言档（本版本只有简中与英文两档）。 */
const REGION_LANGUAGE = {
  CN: 'zh-CN',
  TW: 'zh-CN',
  HK: 'zh-CN',
  MO: 'zh-CN',
  SG: 'zh-CN',
  MY: 'zh-CN',
};

const FIXABLE_IDS = ['A2', 'A4', 'C1', 'C2'];

function str(value) {
  return value === undefined || value === null ? '' : String(value);
}

/** 从 IANA 时区取地区；`Asia/Shanghai` → `CN`，认不出回空串。 */
function regionOfTimeZone(timeZone) {
  const map = {
    'Asia/Shanghai': 'CN',
    'Asia/Chongqing': 'CN',
    'Asia/Harbin': 'CN',
    'Asia/Urumqi': 'CN',
    'Asia/Hong_Kong': 'HK',
    'Asia/Macau': 'MO',
    'Asia/Taipei': 'TW',
    'Asia/Singapore': 'SG',
    'Asia/Kuala_Lumpur': 'MY',
  };
  const key = str(timeZone);
  if (map[key]) return map[key];
  // 认不出具体城市时，退一步按大区猜：`Asia/` 开头一律当作中文环境，`Europe/`、`America/`
  // 等当作英文环境——这只用来给出"建议语言"，不参与任何安全判定。
  if (key.startsWith('Asia/')) return 'ASIA';
  if (key.startsWith('Europe/') || key.startsWith('America/') || key.startsWith('Africa/') || key.startsWith('Australia/')) return 'EN';
  return '';
}

/** 给某个地区推荐界面语言档；认不出回空串（不猜）。 */
function languageForRegion(region) {
  const key = str(region).toUpperCase();
  if (!key) return '';
  if (key === 'ASIA') return 'zh-CN';
  if (key === 'EN') return 'en-US';
  return REGION_LANGUAGE[key] || '';
}

/**
 * 规划某一项的修复动作。
 *
 * @param {string} id 项编号
 * @param {{mode?:string, language?:string, timeZone?:string, privacyLink?:string}} [context]
 * @returns {{ok:boolean, id:string, kind?:string, value?:string, why?:string,
 *            steps?:string[], note?:string, reason?:string}}
 */
function planFix(id, context) {
  const key = str(id).toUpperCase();
  const ctx = context && typeof context === 'object' ? context : {};
  const mode = str(ctx.mode) === 'private' ? 'private' : 'normal';
  const language = str(ctx.language);
  const privacyLink = str(ctx.privacyLink);

  if (key === 'C1' || key === 'A2') {
    if (mode === 'private') {
      return {
        ok: false,
        id: key,
        reason:
          '已经是隐私模式，WebRTC 已经被限成「只走代理、禁用非代理 UDP」。这一项还红，通常是自检页面在策略生效之前就加载好了——重开一个隐私标签页再测一次。',
      };
    }
    return {
      ok: true,
      id: key,
      kind: 'mode',
      value: 'private',
      why:
        key === 'C1'
          ? '隐私模式会把 WebRTC 限成「只走代理」，直连候选就发不出去。'
          : 'UA-CH 与 UA 不自洽，多数情况是同一批请求里 WebRTC 策略与 UA 档位不配套；切到隐私模式整体对齐。',
      steps: ['切到隐私模式（会重开标签页）', '在隐私标签页里重跑这一组自检'],
      note: '切换模式会重开所有标签页；打开中的页面不会自动恢复内容。',
    };
  }

  if (key === 'A4') {
    const region = regionOfTimeZone(ctx.timeZone);
    const target = languageForRegion(region);
    if (!target) {
      return {
        ok: false,
        id: key,
        reason: '认不出当前时区属于哪个语言地区，所以不敢替你选语言档——这一项请手动在「主题与显示 → 界面语言」里挑一个与出口地区一致的。',
      };
    }
    if (language === target) {
      return {
        ok: false,
        id: key,
        reason: `界面语言已经与地区（${region}）一致。这一项还红说明冲突来自出口地区在另一个区：要么换出口，要么接受这条红并知道它的含义。`,
      };
    }
    return {
      ok: true,
      id: key,
      kind: 'language',
      value: target,
      why: `时区属于 ${region}，建议把界面语言换成 ${target}，让语言、时区、地区三者自洽。`,
      steps: [`把界面语言切成 ${target}`, '完全退出浏览器再打开', '重跑这一组自检'],
      note: '切语言会重铺界面文案；已打开的标签页不受影响。',
    };
  }

  if (key === 'C2') {
    if (privacyLink === 'proxy') {
      return {
        ok: false,
        id: key,
        reason: '隐私模式已经设成「经代理」。这一项还红说明有流量在代理就绪之前就放行了：先去「隐私与安全 → 隐私模式的出站方式」确认代理可用，再重开隐私标签页。',
      };
    }
    return {
      ok: true,
      id: key,
      kind: 'privacy-link',
      value: 'proxy',
      why: '隐私模式当前不是「经代理」，出口地址自然可能暴露真实网络。',
      steps: ['把隐私模式的出站方式改成「经代理」', '重开隐私标签页', '重跑这一组自检'],
      note: '代理不可用时隐私模式会停在「连不上」，而不是偷偷直连——这是刻意的。',
    };
  }

  return {
    ok: false,
    id: key,
    reason: '这一项不在一键修复的范围里：改设置改不掉它，具体原因见自检结果里那一行的说明。',
  };
}

/** 一句话描述计划（界面提示与断言都用它，避免两处措辞不一致）。 */
function describePlan(plan) {
  if (!plan || plan.ok !== true) return `没法一键修：${(plan && plan.reason) || '没有计划'}`;
  const steps = Array.isArray(plan.steps) ? plan.steps.join(' → ') : '';
  return `可一键修：${plan.why}${steps ? `（${steps}）` : ''}`;
}

module.exports = {
  FIXABLE_IDS,
  REGION_LANGUAGE,
  describePlan,
  languageForRegion,
  planFix,
  regionOfTimeZone,
};
