#!/usr/bin/env node
'use strict';

/**
 * Nyx MCP 服务（stdio 传输）。
 *
 * 作用：把 Nyx 的本地 HTTP 接口包装成标准 MCP 工具，供 AI 客户端直接调用。
 * 前提：桌面端 Nyx 已在运行（本进程只做转发，不启动浏览器）。
 *
 * 启动：npm run mcp
 *
 * 运行参数解析优先级：
 *   1. 环境变量 NYX_TOKEN / NYX_API_PORT / NYX_API_HOST
 *   2. 桌面端写入的用户数据目录（api-token.txt / api-port.txt）
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 调试旋钮同样过闸门（审计 P1-3）。本进程由用户自己的 AI 客户端用 node 起，不是安装包托管的一部分：
// 这里的 NYX_TOKEN / NYX_API_HOST / NYX_API_PORT / NYX_USER_DATA 只决定"客户端连到哪个本地接口"，
// 改它最多把自己的客户端指错地方，改不了浏览器自身行为——所以按"非打包进程"语义构造闸门，
// 并在注释里写明理由，免得后来人以为这里漏了打包判断。
const envKnobs = require('../core/env-knobs');
const knobs = envKnobs.createKnobs({ isPackaged: false, env: process.env });

/** 推算 Electron 桌面端的 userData 目录（productName = Nyx） */
function resolveUserDataDir() {
  if (knobs.has('NYX_USER_DATA')) return knobs.read('NYX_USER_DATA');
  const home = os.homedir();
  switch (process.platform) {
    case 'win32':
      return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Nyx');
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Nyx');
    default:
      return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Nyx');
  }
}

function readIfExists(file) {
  try {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  } catch {
    /* 忽略 */
  }
  return '';
}

function resolveRuntime() {
  const dir = resolveUserDataDir();
  const token = knobs.read('NYX_TOKEN') || readIfExists(path.join(dir, 'api-token.txt'));
  const port = knobs.read('NYX_API_PORT') || readIfExists(path.join(dir, 'api-port.txt')) || '17321';
  const host = knobs.read('NYX_API_HOST') || '127.0.0.1';
  return { token, port, host, baseUrl: `http://${host}:${port}` };
}

/** 调用桌面端本地接口 */
async function callApi(runtime, action) {
  if (!runtime.token) {
    throw new Error('未找到访问 Token，请先启动 Nyx 桌面端（Token 位于用户数据目录 api-token.txt）');
  }
  const response = await fetch(`${runtime.baseUrl}/action`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nyx-Token': runtime.token,
    },
    body: JSON.stringify(action),
  });
  const payload = await response.json().catch(() => ({ ok: false, error: '响应不是合法 JSON' }));
  if (!response.ok || payload.ok === false) {
    // 把动作被拒 / 被急停的原因原样带回给客户端，别只说"失败"
    const code = payload.code ? `（${payload.code}）` : '';
    throw new Error(`${payload.error || `接口返回 ${response.status}`}${code}`);
  }
  return payload;
}

/** 统一把结果转成 MCP 文本内容 */
function toContent(payload) {
  const data = payload.data || {};
  // 截图返回 base64，单独以图片内容块返回，避免文本过长
  if (data.base64) {
    return {
      content: [
        { type: 'text', text: `截图成功：${data.width}x${data.height}（PNG）` },
        { type: 'image', data: data.base64, mimeType: 'image/png' },
      ],
    };
  }
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

/**
 * 工具注册兼容层。
 * SDK 1.10+ 使用 registerTool(name, config, handler)；
 * 更早版本使用 tool(name, description, inputSchema, handler)。两者都做兼容。
 */
function defineTool(server, name, config, handler) {
  if (typeof server.registerTool === 'function') {
    server.registerTool(name, config, handler);
    return;
  }
  if (typeof server.tool === 'function') {
    server.tool(name, config.description, config.inputSchema, handler);
    return;
  }
  throw new Error('当前 @modelcontextprotocol/sdk 版本不支持注册工具，请升级依赖');
}

async function main() {
  const runtime = resolveRuntime();

  // 兼容 ESM-only 依赖：动态 import
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { z } = await import('zod');

  const server = new McpServer({ name: 'nyx-browser', version: '0.1.0' });

  const invoke = (action) => async () => {
    try {
      return toContent(await callApi(runtime, action));
    } catch (err) {
      return { content: [{ type: 'text', text: `调用失败：${err.message}` }], isError: true };
    }
  };

  defineTool(
    server,
    'nyx_navigate',
    {
      title: '导航',
      description: '让 Nyx 浏览器当前标签跳转到指定网址',
      inputSchema: { url: z.string().describe('目标网址，如 https://example.com') },
    },
    async ({ url }) => (await invoke({ type: 'navigate', params: { url } })()),
  );

  defineTool(
    server,
    'nyx_read_page',
    {
      title: '读取页面结构（首选）',
      description:
        '把当前页面读成结构化数据，而不是截图：网址、标题、是否加载完成、视口尺寸、正文摘要，'
        + '以及可交互元素清单（每个元素带稳定 id / 角色 / 名字 / 当前值 / 是否禁用 / 是否在视口内）。'
        + '要点击或输入时用这些 id（nyx_click / nyx_type 的 elementId 参数）；id 在页面没变化时两次读一致，'
        + '元素不存在会明确报 ELEMENT_NOT_FOUND，不要靠坐标猜。',
      inputSchema: {
        maxText: z.number().optional().describe('正文摘要最大字符数，默认 6000'),
        maxElements: z.number().optional().describe('可交互元素最多返回多少个，默认 300'),
      },
    },
    async ({ maxText, maxElements }) => (await invoke({ type: 'readPage', params: { maxText, maxElements } })()),
  );

  defineTool(
    server,
    'nyx_screenshot',
    {
      title: '截图（仅人工辅助）',
      description:
        '截取 Nyx 当前标签的可视区域，返回 PNG 图片。只用于给人看或排错；'
        + '要理解页面请用 nyx_read_page，不要靠看图猜元素位置。',
      inputSchema: {},
    },
    async () => (await invoke({ type: 'screenshot', params: {} })()),
  );

  defineTool(
    server,
    'nyx_click',
    {
      title: '点击元素',
      description:
        '优先按 nyx_read_page 返回的稳定 elementId 点击；没有 id 时才回退 CSS 选择器。'
        + '按 id 找不到会返回 ELEMENT_NOT_FOUND，此时应重新读取页面，而不是换坐标重试。',
      inputSchema: {
        elementId: z.string().optional().describe('nyx_read_page 返回的元素 id，如 e3f2a1b'),
        selector: z.string().optional().describe('CSS 选择器（没有 elementId 时使用）'),
        index: z.number().optional().describe('多个匹配时取第几个，默认 0'),
      },
    },
    async ({ elementId, selector, index }) => (await invoke({ type: 'click', params: { elementId, selector, index } })()),
  );

  defineTool(
    server,
    'nyx_type',
    {
      title: '输入文字',
      description:
        '向输入框或可编辑区域写入文字，可选回车提交。优先用 nyx_read_page 的稳定 elementId。'
        + '注意：每次输入都会在 Nyx 桌面端弹出人工确认，用户拒绝时文字不会写进页面。',
      inputSchema: {
        elementId: z.string().optional().describe('nyx_read_page 返回的输入元素 id'),
        selector: z.string().optional().describe('CSS 选择器（没有 elementId 时使用）'),
        text: z.string().describe('要输入的文字'),
        clear: z.boolean().optional().describe('是否先清空原内容，默认 true'),
        submit: z.boolean().optional().describe('是否回车提交，默认 false'),
      },
    },
    async ({ elementId, selector, text, clear, submit }) =>
      (await invoke({ type: 'type', params: { elementId, selector, text, clear, submit } })()),
  );

  defineTool(
    server,
    'nyx_execute_js',
    {
      title: '执行 JavaScript',
      description: '在 Nyx 当前页面上下文执行 JavaScript 并返回结果',
      inputSchema: { code: z.string().describe('要执行的 JS 代码') },
    },
    async ({ code }) => (await invoke({ type: 'executeJS', params: { code } })()),
  );

  defineTool(
    server,
    'nyx_extract_text',
    {
      title: '提取正文',
      description: '提取 Nyx 当前页面的正文纯文本',
      inputSchema: {
        selector: z.string().optional().describe('可选：限定提取范围的 CSS 选择器'),
        maxLength: z.number().optional().describe('最大返回字符数，默认 20000'),
      },
    },
    async ({ selector, maxLength }) => (await invoke({ type: 'extractText', params: { selector, maxLength } })()),
  );

  defineTool(
    server,
    'nyx_state',
    {
      title: '浏览器状态',
      description: '读取 Nyx 当前模式、标签列表与活动标签',
      inputSchema: {},
    },
    async () => (await invoke({ type: 'state', params: {} })()),
  );

  defineTool(
    server,
    'nyx_risk_log',
    {
      title: '风控日志',
      description: '读取 Nyx 的连接审计日志（放行 / 阻断 / 异常）',
      inputSchema: {
        limit: z.number().optional().describe('返回条数，默认 100'),
        onlyBlocked: z.boolean().optional().describe('只返回被阻断或异常的连接'),
      },
    },
    async ({ limit, onlyBlocked }) => (await invoke({ type: 'riskLog', params: { limit, onlyBlocked } })()),
  );

  defineTool(
    server,
    'nyx_settings',
    {
      title: '设置（读 / 改 / 撤销 / 预设）',
      description:
        '不传 key 时返回可改设置清单（含免责、限流规则与场景预设）；传 key + value 时改一项设置；'
        + '传 undo:true 撤销上一次（可带 steps 一次撤多步）；传 preset 套用一个场景预设（一次改一组）。'
        + '每次修改都要用户在 Nyx 里点一次确认，并写进动作留痕。'
        + '预设里需要确认的键要逐项放进 accepts，少一个就整体不动。'
        + '隐私与安全相关的键（模式、出站方式、站点授权、接入模式、私密快照）不在可改范围内。'
        + '要确认才能生效的键需要再带 confirm:true。',
      inputSchema: {
        key: z.string().optional().describe('要改的键，如 theme / tabSleepMinutes；不传则只读清单'),
        value: z.union([z.string(), z.number(), z.boolean()]).optional().describe('新值'),
        confirm: z.boolean().optional().describe('对需要确认的键，必须显式传 true'),
        preset: z.string().optional().describe('场景预设的名字（见只读清单里的 presets）'),
        accepts: z.array(z.string()).optional().describe('预设里已逐项确认的键'),
        undo: z.boolean().optional().describe('撤销上一次设置修改'),
        steps: z.number().optional().describe('撤销几步（默认 1，最多 5）'),
      },
    },
    async ({ key, value, confirm, preset, accepts, undo, steps }) =>
      (await invoke({
        type: 'settings',
        params: { key, value, confirm, preset, accepts, undo, steps },
      }))(),
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[Nyx-MCP] 已启动，转发目标：${runtime.baseUrl}`);
}

main().catch((err) => {
  console.error('[Nyx-MCP] 启动失败：', err.message);
  process.exit(1);
});
