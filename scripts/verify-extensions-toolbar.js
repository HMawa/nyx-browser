/**
 * 扩展工具栏入口与弹窗（v1.20.0，扩展补完 E1-2）的回归。
 *
 * 不启动 Electron：manifest 解析是纯函数（`describeAction` / `safeRelativePath` /
 * `pickIconPath`），窗口部分用源码契约守（分区、导航限制、沙箱角色、诊断留痕）。
 *
 * 最后一条是真跑一次 ExtensionManager.init()：老索引里没有 action 字段的条目，
 * 必须在启动时补读 manifest，否则升级上来的用户看不到自己扩展的图标。
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ExtensionManager, describeAction, readManifest } = require('../src/core/extensions');

const ROOT = path.join(__dirname, '..');
const checks = [];

async function check(label, fn) {
  try {
    await fn();
    checks.push({ ok: true, label });
    console.log(`✔ ${label}`);
  } catch (err) {
    checks.push({ ok: false, label, error: err && err.message ? err.message : String(err) });
    console.log(`✘ ${label}｜${err && err.message ? err.message : err}`);
  }
}

function readFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-ext-toolbar-'));

/** 造一个扩展目录：只写 manifest.json（够 readManifest 用），图标文件按需写 */
function makeExtension(name, manifest) {
  const dir = path.join(WORK, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return dir;
}

async function main() {
  /* ---------------- 一、manifest 解析 ---------------- */

  await check('MV3 的 action：弹窗路径、标题、图标（多尺寸取最大键）都解析出来', () => {
    const dir = makeExtension('mv3', {
      manifest_version: 3,
      name: '抓图助手',
      version: '1.2.3',
      action: {
        default_popup: 'popup/index.html',
        default_title: '抓图助手',
        default_icon: { 16: 'icons/16.png', 128: 'icons/128.png', 48: 'icons/48.png' },
      },
    });
    const info = readManifest(dir);
    assert.strictEqual(info.action.hasAction, true);
    assert.strictEqual(info.action.popup, 'popup/index.html');
    assert.strictEqual(info.action.title, '抓图助手');
    assert.strictEqual(info.action.iconPath, 'icons/128.png', '多尺寸必须取最大的那一个');
  });

  await check('MV2 的 browser_action 同样认（老扩展不能因为写法旧就没入口）', () => {
    const dir = makeExtension('mv2', {
      manifest_version: 2,
      name: '老扩展',
      version: '0.1.0',
      browser_action: { default_popup: 'popup.html', default_icon: 'icon.png' },
      background: { scripts: ['bg.js'] },
    });
    const info = readManifest(dir);
    assert.strictEqual(info.action.hasAction, true);
    assert.strictEqual(info.action.popup, 'popup.html');
    assert.strictEqual(info.action.iconPath, 'icon.png');
    // 没写 default_title 时退回扩展名，菜单里不至于显示空行
    assert.strictEqual(info.action.title, '老扩展');
  });

  await check('没声明 action 的扩展：hasAction 为 false，四个字段都是空串', () => {
    const dir = makeExtension('noaction', {
      manifest_version: 3,
      name: '纯内容脚本',
      version: '1.0.0',
      content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }],
    });
    const info = readManifest(dir);
    assert.deepStrictEqual(info.action, {
      hasAction: false,
      popup: '',
      title: '',
      iconPath: '',
      optionsPage: '',
    });
  });

  await check('弹窗路径不许逃出扩展目录：`../`、绝对路径、盘符一律置空', () => {
    const esc = describeAction(
      { action: { default_popup: '../../evil.html' } },
      {},
      'x',
    );
    assert.strictEqual(esc.popup, '');
    const abs = describeAction({ action: { default_popup: '/etc/passwd' } }, {}, 'x');
    assert.strictEqual(abs.popup, '');
    const drive = describeAction({ action: { default_popup: 'C:/Windows/system32/x.html' } }, {}, 'x');
    assert.strictEqual(drive.popup, '');
    // 正常带子目录的写法要保留
    const ok = describeAction({ action: { default_popup: './popup/index.html' } }, {}, 'x');
    assert.strictEqual(ok.popup, 'popup/index.html');
  });

  await check('action 没给图标时回落 manifest.icons（很多扩展只写在这里）', () => {
    const dir = makeExtension('fallback-icon', {
      manifest_version: 3,
      name: '回落图标',
      version: '1.0.0',
      icons: { 32: 'icon32.png', 16: 'icon16.png' },
      action: { default_popup: 'p.html' },
    });
    const info = readManifest(dir);
    assert.strictEqual(info.action.iconPath, 'icon32.png');
  });

  await check('没有弹窗时给出选项页（options_page / options_ui.page）', () => {
    const flat = describeAction(
      { options_page: 'options.html', action: { default_title: '只有设置' } },
      {},
      'name',
    );
    assert.strictEqual(flat.hasAction, true);
    assert.strictEqual(flat.popup, '');
    assert.strictEqual(flat.optionsPage, 'options.html');

    const nested = describeAction(
      { options_ui: { page: 'opts/options.html' }, action: {} },
      {},
      'name',
    );
    assert.strictEqual(nested.optionsPage, 'opts/options.html');
  });

  /* ---------------- 二、主进程窗口契约 ---------------- */

  const mainSource = readFile('src/main.js');

  /**
   * 取一段处理函数的源码。
   * 用固定长度切片会在函数变长后静默截断（第一版 2600 字就把后半段切掉了，断言红得莫名其妙），
   * 所以按"下一个 ipcMain.handle 之前"截，函数怎么长都不受影响。
   */
  function handlerBlock(marker) {
    const at = mainSource.indexOf(marker);
    assert.ok(at > 0, `找不到 ${marker}`);
    const next = mainSource.indexOf('ipcMain.handle(', at + marker.length);
    return mainSource.slice(at, next > at ? next : undefined);
  }

  await check('主进程有两条通道：清单（nyx:ext:actions）与打开弹窗（nyx:ext:open-popup）', () => {
    assert.match(mainSource, /ipcMain\.handle\('nyx:ext:actions'/);
    assert.match(mainSource, /ipcMain\.handle\('nyx:ext:open-popup'/);
  });

  await check('清单只列「已启用 + 已装载 + 有运行时 id + 声明了 action」的扩展', () => {
    const block = handlerBlock("ipcMain.handle('nyx:ext:actions'");
    assert.match(block, /item\.enabled/);
    assert.match(block, /item\.loaded/);
    assert.match(block, /item\.runtimeId/);
    assert.match(block, /item\.action\.hasAction/);
    assert.match(block, /icon: extensionIconDataUrl\(item\)/);
  });

  await check('弹窗跑在普通分区、沙箱开、无 preload，并登记到安全窗口现值表', () => {
    const block = handlerBlock("ipcMain.handle('nyx:ext:open-popup'");
    assert.match(block, /partition: 'persist:nyx-normal'/);
    assert.match(block, /sandbox: true/);
    assert.match(block, /nodeIntegration: false/);
    // 只查扩展弹窗自己那份 webPreferences：block 会一直切到下一个 ipcMain.handle，
    // 中间现在还有「更多」菜单浮层（它自己的 preload 是应该有的），拿整段断言会误判
    const prefsMatch = block.match(/const prefs = \{([\s\S]*?)\};/);
    assert.ok(prefsMatch, '找不到扩展弹窗的 webPreferences 对象');
    assert.doesNotMatch(prefsMatch[1], /preload:/, '扩展页面不该挂 preload');
    assert.match(block, /registerSecurityWindow\('ext-popup'/);
  });

  await check('弹窗只在自己源里导航，外链交给系统浏览器（不把窗口变成浏览器）', () => {
    const block = handlerBlock("ipcMain.handle('nyx:ext:open-popup'");
    assert.match(block, /setWindowOpenHandler/);
    assert.match(block, /action: 'deny'/);
    assert.match(block, /will-navigate/);
    assert.match(block, /chrome-extension:\/\/\$\{item\.runtimeId\}\//);
  });

  await check('打开失败要留痕（诊断 EXT_POPUP_LOAD_FAILED）并关掉残留窗口', () => {
    const block = handlerBlock("ipcMain.handle('nyx:ext:open-popup'");
    assert.match(block, /EXT_POPUP_LOAD_FAILED/);
    assert.match(block, /closeExtensionPopup\(\)/);
    assert.match(block, /EXT_POPUP_OPEN/);
  });

  await check('安全窗口角色表里有 ext-popup，且要求沙箱开', () => {
    const source = readFile('src/core/security-switches.js');
    assert.match(source, /role: 'ext-popup'/);
    const at = source.indexOf("role: 'ext-popup'");
    const block = source.slice(at, at + 420);
    assert.match(block, /sandbox: true/);
    assert.match(block, /nodeIntegration: false/);
  });

  await check('旧索引会补读 manifest（升级上来的用户不用卸了重装）', () => {
    const source = readFile('src/core/extensions.js');
    const at = source.indexOf('for (const item of this.items) {');
    assert.ok(at > 0);
    const block = source.slice(at, at + 400);
    assert.match(block, /if \(item\.action\) continue;/);
    assert.match(block, /readManifest\(item\.dir\)/);
    assert.match(block, /item\.action = info\.action/);
  });

  await check('过时的「没有工具栏图标入口」警告已经删掉（现在有入口了）', () => {
    const source = readFile('src/core/extensions.js');
    assert.doesNotMatch(source, /没有浏览器工具栏图标入口/);
  });

  /* ---------------- 三、界面接线 ---------------- */

  await check('界面有扩展清单容器与两个接口调用，图标按首字母兜底', () => {
    const html = readFile('src/renderer/index.html');
    assert.match(html, /id="more-ext-list"/);
    const js = readFile('src/renderer/renderer.js');
    assert.match(js, /async function renderMoreExtensions/);
    assert.match(js, /window\.nyx\.extensionActions\(\)/);
    assert.match(js, /window\.nyx\.openExtensionPopup\(/);
    assert.match(js, /slice\(0, 1\)\.toUpperCase\(\)/, '没有图标时用首字母块兜底');
    // v1.20.1：菜单搬进独立浮层窗口，清单只当数据源，不再改外壳高度
    assert.doesNotMatch(js, /applyShellExtra\(moreMenuHeight\(\)\)/, '浮层化之后不许再让外壳加高');
    assert.match(js, /collectMoreMenuExtensions\(\)/, '浮层数据源要读隐藏菜单里的扩展行');
    const css = readFile('src/renderer/style.css');
    assert.match(css, /\.more-ext\s*\{/);
    const preload = readFile('src/preload.js');
    assert.match(preload, /extensionActions: \(\) => ipcRenderer\.invoke\('nyx:ext:actions'\)/);
    assert.match(preload, /openExtensionPopup: \(payload\) => ipcRenderer\.invoke\('nyx:ext:open-popup'/);
  });

  /* ---------------- 四、真跑一次 init（老索引补读现场验证） ---------------- */

  await check('init() 之后老索引条目带上了 action（真读 manifest，不是靠字段猜）', () => {
    const stateDir = path.join(WORK, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const extDir = makeExtension('legacy-installed', {
      manifest_version: 3,
      name: '已装的老扩展',
      version: '2.0.0',
      action: { default_popup: 'popup.html', default_icon: 'icon.png' },
    });
    fs.writeFileSync(
      path.join(stateDir, 'extensions.json'),
      JSON.stringify(
        {
          version: 1,
          items: [
            {
              id: 'legacy',
              name: '已装的老扩展',
              version: '2.0.0',
              description: '',
              manifestVersion: 3,
              source: extDir,
              dir: extDir,
              enabled: true,
              capabilities: { level: 'high', hasAction: true },
              addedAt: Date.now(),
              updatedAt: Date.now(),
              lastError: null,
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const manager = new ExtensionManager({
      stateDir,
      getSession: () => null,
      log: () => {},
    });
    const ready = manager.init();
    assert.ok(ready.count >= 1, '索引里那一条要在');
    const listed = manager.list().find((item) => item.id === 'legacy');
    assert.ok(listed, '清单里要能找到它');
    assert.ok(listed.action, '补读之后 action 不能还是 null');
    assert.strictEqual(listed.action.hasAction, true);
    assert.strictEqual(listed.action.popup, 'popup.html');
    assert.strictEqual(listed.action.iconPath, 'icon.png');
  });

  /* ---------------- 汇总 ---------------- */

  const failed = checks.filter((item) => !item.ok);
  console.log('');
  console.log(`共 ${checks.length} 项，失败 ${failed.length} 项`);
  if (failed.length) {
    for (const item of failed) console.log(`  ✘ ${item.label}｜${item.error}`);
    process.exitCode = 1;
  }
  try {
    fs.rmSync(WORK, { recursive: true, force: true });
  } catch {
    /* 临时目录清不掉不影响结论 */
  }
}

main().catch((err) => {
  console.error('回归脚本自身出错：', err);
  process.exitCode = 1;
});
