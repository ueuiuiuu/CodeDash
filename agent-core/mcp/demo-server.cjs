#!/usr/bin/env node
/**
 * UDash 内置示例 MCP Server
 *
 * 用途有两个：
 *   1. 作为「开箱可用」的样板插件 —— 在设置 → Plugins 里点 Start，工具数应当从 0 变成 2，
 *      然后在聊天框里用 @demo 就能让模型调到 mcp_demo_echo / mcp_demo_now。
 *   2. 作为测试夹具 —— test/mcp.test.ts 用它验证客户端真的走完了 MCP 握手。
 *
 * 刻意写成零依赖的 CommonJS：只用 node 内置模块，能被 `node demo-server.cjs` 直接拉起，
 * 不需要任何构建步骤。
 *
 * 实现的是 MCP stdio 传输里最小可用的一段：
 *   initialize  →  回 capabilities / serverInfo
 *   notifications/initialized  →  记下握手完成（无响应）
 *   tools/list  →  返回下面两个工具
 *   tools/call  →  执行 echo / now
 *
 * 这里刻意「严格」：握手没完成之前 tools/list 与 tools/call 一律返回 -32002。
 * 这样一旦客户端的 notifications/initialized 漏发，测试会立刻炸 —— 宽松的 server
 * 会让这个 bug 一直藏着，换成一个严格实现的第三方插件时才暴露。
 */

"use strict";

const readline = require("node:readline");

const PROTOCOL_VERSION = "2024-11-05";

/** 是否已收到 notifications/initialized */
let initialized = false;

const TOOLS = [
  {
    name: "echo",
    description: "原样回显传入的 text，用来确认 MCP 插件链路是通的。",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "要回显的文本" },
      },
      required: ["text"],
    },
  },
  {
    name: "now",
    description: "返回当前时间（ISO 8601 字符串）。",
    inputSchema: { type: "object", properties: {} },
  },
];

/** 往 stdout 写一条 JSON-RPC 消息（一行一条） */
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

/** 未完成握手的统一报错 */
function notInitialized(id) {
  replyError(id, -32002, "Server not initialized: 缺少 notifications/initialized 握手");
}

/** 执行工具，返回 MCP 的 CallToolResult */
function callTool(name, args) {
  if (name === "echo") {
    const text = args && typeof args.text === "string" ? args.text : "";
    return { content: [{ type: "text", text }] };
  }
  if (name === "now") {
    return { content: [{ type: "text", text: new Date().toISOString() }] };
  }
  return {
    content: [{ type: "text", text: `未知工具: ${name}` }],
    isError: true,
  };
}

function handle(msg) {
  const { id, method, params } = msg;

  // 通知（没有 id）不回复；握手完成的标记就在这里落下
  if (id === undefined || id === null) {
    if (method === "notifications/initialized") initialized = true;
    return;
  }

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "udash-mcp-demo", version: "1.0.0" },
      });
      return;

    case "ping":
      reply(id, {});
      return;

    case "tools/list":
      if (!initialized) return notInitialized(id);
      reply(id, { tools: TOOLS });
      return;

    case "tools/call": {
      if (!initialized) return notInitialized(id);
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      reply(id, callTool(name, args));
      return;
    }

    default:
      replyError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return; // 非 JSON 行直接忽略
  }
  try {
    handle(msg);
  } catch (e) {
    if (msg && msg.id !== undefined && msg.id !== null) {
      replyError(msg.id, -32603, e && e.message ? e.message : String(e));
    }
  }
});

// stdin 关闭（父进程退出）时自行收尾，避免变成孤儿
rl.on("close", () => process.exit(0));
