'use strict';

/**
 * 「更多」菜单浮层的预加载脚本（more-menu.html 专用，v1.20.1）。
 *
 * 浮层是独立无边框透明 BrowserWindow（sandbox 开启），不共享主窗口 preload。
 * 只暴露四件事：
 *   - onData：接收主进程推来的菜单项（文案已由外壳按当前语言算好）；
 *   - pick：选中某一项（kind + 可选 extId），主进程转发给外壳执行；
 *   - close：主动收起；
 *   - resize：把量到的高度报回去，让窗口刚好裹住面板。
 * 不开 nodeIntegration、不暴露 ipcRenderer 本体、不读任何本机路径。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 主题前置：浮层跟随主窗口主题，避免浅色主题下先闪一下深色 */
(function applyEarlyTheme() {
  const apply = (snap) => {
    const theme = (snap && snap.ui && snap.ui.theme) || 'ink';
    const root = document.documentElement;
    if (root) {
      root.dataset.theme = theme;
    } else {
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          document.documentElement.dataset.theme = theme;
        },
        { once: true },
      );
    }
  };
  ipcRenderer.invoke('nyx:get-state').then(apply).catch(() => {});
})();

contextBridge.exposeInMainWorld('moreMenu', {
  /** 订阅菜单数据：{ items: [{ kind, icon, iconImage, title, hint }], extensions: [...] } */
  onData: (handler) => {
    const listener = (_event, payload) => handler(payload || {});
    ipcRenderer.on('nyx:more:data', listener);
    return () => ipcRenderer.removeListener('nyx:more:data', listener);
  },

  /** 选中一项：主进程会转发给外壳，按 kind 触发对应动作，然后收起浮层 */
  pick: (payload) => ipcRenderer.invoke('nyx:more:pick', payload || {}),

  /** 主动收起浮层（幂等） */
  close: () => ipcRenderer.invoke('nyx:more:close'),

  /** 报内容高度，主进程据此调窗口大小（宽度固定） */
  resize: (payload) => ipcRenderer.invoke('nyx:more:resize', payload || {}),
});
