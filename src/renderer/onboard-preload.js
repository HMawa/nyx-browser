/**
 * 首装引导窗口的专用 preload（审计 P1-1 第一步）。
 *
 * 为什么另起一个文件，而不是复用 `src/preload.js`：
 * 那个文件 require 了项目内的三个模块（动效、字号、网络用语），
 * 而**沙箱里的 preload 只能 require('electron')**，拿不到本地模块；
 * 于是引导窗口只能 `sandbox: false`，等于让一个不需要 Node 能力的页面
 * 白拿整套 241 条通道。
 *
 * 引导页实际只调四个接口（`onboardState` / `onboardFinish`，以及
 * `page-i18n.js` 要的 `languageState` / `onLanguageChanged`），
 * 这里就只暴露这四个——沙箱可以开，通道面从 241 条降到 4 条。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nyx', {
  /** 这次该用哪种语言 + 该语言的整包文案（与外壳同一份来源，主进程读 src/locales） */
  languageState: () => ipcRenderer.invoke('nyx:i18n:state'),

  /** 订阅语言变化：切语言后主进程广播，引导页据此重画 */
  onLanguageChanged: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('nyx:i18n:changed', listener);
    return () => ipcRenderer.removeListener('nyx:i18n:changed', listener);
  },

  /** 引导当前状态（是否还需要引导、已选过什么） */
  onboardState: () => ipcRenderer.invoke('nyx:onboard:state'),

  /** 提交引导选择；skipAll 为 true 表示「全部默认」，一次落盘并关窗 */
  onboardFinish: (payload) => ipcRenderer.invoke('nyx:onboard:finish', payload || {}),
});
