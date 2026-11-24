'use strict';

/**
 * 页面环境能力层（PageTools）回归。
 *
 * 这一条来自一个真实的噪声缺陷：新建标签时 onTabCreated 立刻调用 applySticky()，
 * 而调试通道是异步挂上的，于是默认设置下每开一个标签都会打一条
 * 「[Nyx] 视口应用失败： 该标签尚未挂上调试通道」——看起来像故障，其实是空转。
 * 更糟的是：用户真选了手机视口时，那几次重试之后仍然失败，设置**实际没生效**，
 * 而用户界面上没有任何提示（只进主进程 console）。
 *
 * 这里用假的 toolbox / webContents 跑真实的 PageTools，钉住四件事：
 *   1. 默认设置下一条 CDP 命令都不发（不再空转、不再刷假故障日志）；
 *   2. 有视口 / 限速 / 禁用 JS 时，先等通道就绪再下发（新标签也真的能生效）；
 *   3. 通道一直不就绪时给明确结论（ok:false + 中文原因），不抛异常、不无限等；
 *   4. UA 走原生接口，与通道无关。
 */

const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { PageTools } = require(path.join(ROOT, 'src', 'core', 'toolbox-devtools.js'));
const toolboxSource = require('node:fs').readFileSync(path.join(ROOT, 'src', 'core', 'toolbox.js'), 'utf8');
const devtoolsSource = require('node:fs').readFileSync(
  path.join(ROOT, 'src', 'core', 'toolbox-devtools.js'),
  'utf8',
);

let passed = 0;
const failures = [];

function check(label, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  [OK] ${label}`);
    return;
  }
  failures.push(label);
  console.log(`  [X]  ${label}${detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
}

/** 造一个假 toolbox：记下每一次 sendCommand，通道就绪由外部开关控制 */
function makeToolbox(options = {}) {
  const state = { calls: [], attached: Boolean(options.attached) };
  const toolbox = {
    state,
    hasChannelUnderTest: true,
    status: () => ({ attached: state.attached }),
    async sendCommand(wcId, method, params) {
      state.calls.push({ wcId, method, params });
      return {};
    },
  };
  if (options.withHasChannel !== false) {
    toolbox.hasChannel = () => state.attached;
  }
  return toolbox;
}

function makeWc(id = 7) {
  const wc = {
    id,
    ua: null,
    isDestroyed: () => false,
    setUserAgent(value) {
      wc.ua = value;
    },
    async reload() {},
    async executeJavaScript() {
      return null;
    },
  };
  return wc;
}

function makeTools(toolbox, wc) {
  return new PageTools({ toolbox, getActiveWebContents: () => wc, push: () => {} });
}

async function main() {
  console.log('页面环境能力层回归');

  // ---------- 1. 默认设置：一条命令都不发 ----------
  {
    const toolbox = makeToolbox({ attached: false });
    const wc = makeWc();
    const tools = makeTools(toolbox, wc);
    const startedAt = Date.now();
    const result = await tools.applySticky(wc);
    const elapsed = Date.now() - startedAt;
    check('默认设置不发任何 CDP 命令（不再撞未就绪的通道）', toolbox.state.calls.length === 0, toolbox.state.calls);
    check('默认设置立刻返回，不等通道', elapsed < 200, `${elapsed}ms`);
    check('默认设置明确回 skipped: default', result && result.ok === true && result.skipped === 'default', result);
    check('默认 UA 仍走原生接口（写入空串等于不覆盖）', wc.ua === '', wc.ua);
  }

  // ---------- 2. 选了手机视口：等通道就绪后真的下发 ----------
  {
    const toolbox = makeToolbox({ attached: false });
    const wc = makeWc();
    const tools = makeTools(toolbox, wc);
    tools.sticky.devicePreset = 'iphone-14';
    const readyTimer = setTimeout(() => {
      toolbox.state.attached = true;
    }, 300);
    const startedAt = Date.now();
    const result = await tools.applySticky(wc);
    const elapsed = Date.now() - startedAt;
    clearTimeout(readyTimer);

    const metrics = toolbox.state.calls.find((c) => c.method === 'Emulation.setDeviceMetricsOverride');
    check('通道晚到 300ms 时仍然把视口下发下去', Boolean(metrics), toolbox.state.calls.map((c) => c.method));
    check(
      '下发的尺寸取自已选预设（iphone-14 = 390×844@3）',
      Boolean(metrics) && metrics.params.width === 390 && metrics.params.height === 844 && metrics.params.deviceScaleFactor === 3,
      metrics && metrics.params,
    );
    const touch = toolbox.state.calls.find((c) => c.method === 'Emulation.setTouchEmulationEnabled');
    check('移动预设同时打开触摸模拟', Boolean(touch) && touch.params.enabled === true, touch && touch.params);
    check('确实是等了通道（耗时不小于 250ms）', elapsed >= 250, `${elapsed}ms`);
    check('等待之后返回 ok: true', result && result.ok === true, result);
  }

  // ---------- 3. 通道一直不就绪：给结论，不抛、不无限等 ----------
  {
    const toolbox = makeToolbox({ attached: false });
    const wc = makeWc();
    const tools = makeTools(toolbox, wc);
    tools.sticky.devicePreset = 'ipad-air';
    const startedAt = Date.now();
    let threw = null;
    let result = null;
    try {
      result = await tools.applySticky(wc);
    } catch (err) {
      threw = err;
    }
    const elapsed = Date.now() - startedAt;
    check('通道始终不就绪时不抛异常', threw === null, threw && threw.message);
    check('回 ok:false 并带中文原因', Boolean(result) && result.ok === false && /调试通道/.test(result.error || ''), result);
    check('没有下发任何命令', toolbox.state.calls.length === 0, toolbox.state.calls.length);
    check('等待有上限（4–6 秒之间收工）', elapsed >= 3500 && elapsed < 6500, `${elapsed}ms`);
  }

  // ---------- 4. 限速 / 禁用 JS 也算「需要 CDP」 ----------
  {
    const tools = makeTools(makeToolbox({ attached: true }), makeWc());
    check('默认设置下 needsEmulation 为 false', tools.needsEmulation() === false);
    tools.sticky.throttle = 'slow3g';
    check('选了限速就认为需要 CDP', tools.needsEmulation() === true);
    tools.sticky.throttle = 'off';
    tools.sticky.disabledJs = true;
    check('禁用 JS 也算需要 CDP', tools.needsEmulation() === true);
    tools.sticky.disabledJs = false;
    tools.sticky.devicePreset = 'desktop';
    check('选了桌面视口也算需要 CDP', tools.needsEmulation() === true);
  }

  // ---------- 5. 自定义 UA 在默认设置下也照样写入 ----------
  {
    const wc = makeWc();
    const toolbox = makeToolbox({ attached: false });
    const tools = makeTools(toolbox, wc);
    tools.sticky.uaPreset = 'custom';
    tools.sticky.customUA = 'Mozilla/5.0 (测试) NyxTest/1';
    const result = await tools.applySticky(wc);
    check('自定义 UA 不依赖通道就写入了', wc.ua === 'Mozilla/5.0 (测试) NyxTest/1', wc.ua);
    check('写了 UA 也不额外发 CDP 命令', toolbox.state.calls.length === 0, toolbox.state.calls.length);
    check('仍然回 ok: true', result && result.ok === true, result);
  }

  // ---------- 6. 老 toolbox 没有 hasChannel 时不被钉死 ----------
  {
    const toolbox = makeToolbox({ attached: true, withHasChannel: false });
    const wc = makeWc();
    const tools = makeTools(toolbox, wc);
    tools.sticky.devicePreset = 'iphone-se';
    const result = await tools.applySticky(wc);
    check('没有 hasChannel 的旧 toolbox 仍能应用设置', Boolean(result) && result.ok === true, result);
    check(
      '旧 toolbox 下命令照发',
      toolbox.state.calls.some((c) => c.method === 'Emulation.setDeviceMetricsOverride'),
      toolbox.state.calls.map((c) => c.method),
    );
  }

  // ---------- 7. 静态约束：实现长这样才算对 ----------
  check(
    'toolbox.js 暴露 hasChannel 且看的是通道是否已挂上',
    /hasChannel\(wcId\)\s*{[\s\S]{0,160}collector\.attached/.test(toolboxSource),
  );
  {
    const applyAt = devtoolsSource.indexOf('async applySticky(wc)');
    const needsAt = devtoolsSource.indexOf('this.needsEmulation()', applyAt);
    const waitAt = devtoolsSource.indexOf('waitForChannel(wc.id, CHANNEL_WAIT_MS)', applyAt);
    const cdpAt = devtoolsSource.indexOf("this.cdp(wc.id, 'Emulation.setDeviceMetricsOverride'", applyAt);
    check(
      'applySticky 先判 needsEmulation → 等通道 → 才发命令（顺序即语义）',
      applyAt > 0 && needsAt > applyAt && waitAt > needsAt && cdpAt > waitAt,
      { applyAt, needsAt, waitAt, cdpAt },
    );
  }
  check(
    '通道未就绪时先 waitForChannel，且等待有上限常量',
    /waitForChannel\(wc\.id, CHANNEL_WAIT_MS\)/.test(devtoolsSource) &&
      /const CHANNEL_WAIT_MS = \d+/.test(devtoolsSource) &&
      /const CHANNEL_POLL_MS = \d+/.test(devtoolsSource),
  );
  check(
    '等待循环有 deadline，不是 while (true)',
    /const deadline = Date\.now\(\) \+ /.test(devtoolsSource) && !/while \(true\)/.test(devtoolsSource),
  );
  check('通道不就绪时给的是明确中文结论而不是静默返回', /视口与限速没有应用：/.test(devtoolsSource));

  console.log('');
  if (failures.length) {
    console.log(`共 ${passed + failures.length} 项，失败 ${failures.length} 项：${failures.join('；')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`共 ${passed} 项，全部通过`);
}

main().catch((err) => {
  console.error('回归脚本自身出错：', err);
  process.exitCode = 1;
});
