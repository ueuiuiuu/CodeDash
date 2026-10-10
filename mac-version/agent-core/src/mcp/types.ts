/**
 * MCP Plugin 类型定义
 *
 * MCP (Model Context Protocol) 插件系统。
 * 插件通过 stdio JSON-RPC 与 agent-core 通信，暴露工具给 LLM。
 */

/** MCP 服务器传输配置 */
export type McpServerConfig = {
  /** 插件唯一标识名 */
  name: string;
  /** 插件描述，显示在 @ 菜单中 */
  description: string;
  /** 启动命令 */
  command: string;
  /** 命令行参数 */
  args: string[];
  /** 环境变量 */
  env?: Record<string, string>;
  /** 是否自动启动 */
  autoStart?: boolean;
  /** 启用状态 */
  enabled?: boolean;
  /** 插件注入的提示词（可选，描述插件能做什么） */
  systemPrompt?: string;
};

/** MCP JSON-RPC 消息 */
export type McpJsonRpc = {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: any;
};

/** MCP 工具定义（来自 MCP 协议） */
export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: {
    type: "object";
    properties?: Record<string, any>;
    required?: string[];
  };
};

/** MCP 工具调用结果 */
export type McpToolResult = {
  content: Array<{
    type: "text" | "image" | "resource";
    text?: string;
    data?: string;
    mimeType?: string;
  }>;
  isError?: boolean;
};

/** 插件实例状态 */
export type McpPluginStatus = {
  name: string;
  running: boolean;
  toolCount: number;
  error?: string;
};
