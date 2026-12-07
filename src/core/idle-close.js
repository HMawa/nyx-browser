'use strict';

/**
 * 隐私模式闲置自动关闭（1.22 M3 T3.5）。
 *
 * 背景：隐私模式承诺"不落盘"，但很多人切进隐私模式后就去干别的了，浏览器
 * 一直挂在那儿——窗口还在、分区还在、进程还占着内存。这里按"真的很久没人动"
 * 自动把它收掉，回到普通模式（切换本身就是完整拆掉隐私分区）。
 *
 * 为什么不做成"系统闲置时间"：用系统级闲置会把"人在别的程序里打字、Nyx 只是
 * 摆着"也算活动，隐私窗口就一直不关；反过来只看 Nyx 自己的活动更贴近本意。
 * 所以主进程自己记最后一次操作时间，本模块只负责判定——纯函数，好测。
 *
 * 三条必须让路的情形：还有下载在跑（下到一半被关最气人）、页面正在放声音
 * （视频/音乐看到一半）、以及本来就没有隐私标签可关。
 */

/** 默认阈值：15 分钟没操作就关 */
const IDLE_CLOSE_MS = 15 * 60 * 1000;

/** 设置页给的档位（分钟）；0 = 不自动关闭 */
const IDLE_CLOSE_MINUTES = Object.freeze([0, 5, 15, 30, 60]);

/** 分钟 → 毫秒；0/负数/非数字都当"不自动关闭" */
function minutesToMs(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 60 * 1000);
}

/** 把偏好值翻成毫秒；不认识的档位退回默认 15 分钟（不让脏值把功能关掉） */
function idleCloseMsFromPref(value) {
  // 空值是"还没设过"，不是"设成了 0"——Number('') 也是 0，这里必须先挡掉
  if (value === undefined || value === null || value === '') return IDLE_CLOSE_MS;
  const n = Number(value);
  if (!Number.isFinite(n) || !IDLE_CLOSE_MINUTES.includes(n)) return IDLE_CLOSE_MS;
  return minutesToMs(n);
}

/**
 * 现在能不能关。
 * 返回 `{ close, code, reason }`；`code` 供诊断用，`reason` 是中文白话，
 * 关掉之后会原样告诉用户"为什么刚才自己关了"。
 */
function decideIdleClose({ mode, idleMs, thresholdMs, downloadsActive, audibleTabs, tabCount } = {}) {
  const threshold = Number.isFinite(Number(thresholdMs)) ? Number(thresholdMs) : IDLE_CLOSE_MS;
  const idle = Number.isFinite(Number(idleMs)) && Number(idleMs) > 0 ? Number(idleMs) : 0;

  if (mode !== 'private') return { close: false, code: 'NOT_PRIVATE', reason: '当前是普通模式，不需要关闭' };
  if (!(threshold > 0)) return { close: false, code: 'DISABLED', reason: '闲置自动关闭已关掉' };
  if (idle < threshold) return { close: false, code: 'ACTIVE', reason: `还没到闲置阈值（${Math.round(idle / 60000)} / ${Math.round(threshold / 60000)} 分钟）` };
  if (downloadsActive) return { close: false, code: 'DOWNLOADING', reason: '还有下载在跑，等它下完再说' };
  if (audibleTabs) return { close: false, code: 'PLAYING_AUDIO', reason: '有页面正在放声音，先不关' };
  if (!(Number(tabCount) > 0)) return { close: false, code: 'NOTHING_TO_CLOSE', reason: '已经没有可关的隐私标签' };

  const idleMinutes = Math.max(1, Math.round(idle / 60000));
  return {
    close: true,
    code: 'CLOSE',
    reason: `隐私模式已经 ${idleMinutes} 分钟没有任何操作，自动关闭了`,
    idleMinutes,
  };
}

module.exports = { IDLE_CLOSE_MS, IDLE_CLOSE_MINUTES, minutesToMs, idleCloseMsFromPref, decideIdleClose };
