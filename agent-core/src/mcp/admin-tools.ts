/**
 * mcp-admin 内置插件工具
 * 当 Settings → Plugins 的「插件管理」开关打开时注册。
 * 让 LLM 能通过对话管理 MCP 插件配置（增删改查）。
 */

import type { ToolDef } from "../types.js";
import type { McpManager } from "./manager.js";

export function createAdminTools(mgr: McpManager): ToolDef[] {
  return [
    {
      name: "mcp_admin_list_servers",
      description: "列出所有已配置的 MCP 插件服务器列表",
      parameters: { type: "object", properties: {} },
      execute: async () => {
        const configs = mgr.configs;
        const list = configs.map((c) => ({
          name: c.name,
          description: c.description,
          command: c.command,
          args: c.args,
          autoStart: c.autoStart ?? false,
          enabled: c.enabled ?? true,
          systemPrompt: c.systemPrompt ?? "",
        }));
        return {
          success: true,
          output: JSON.stringify(list, null, 2),
        };
      },
      requiresApproval: false,
    },
    {
      name: "mcp_admin_add_server",
      description: "添加一个新的 MCP 插件服务器配置",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "插件唯一标识名" },
          description: { type: "string", description: "插件描述" },
          command: { type: "string", description: "启动命令" },
          args: { type: "array", items: { type: "string" }, description: "命令行参数" },
          autoStart: { type: "boolean", description: "是否自动启动" },
          systemPrompt: { type: "string", description: "注入 LLM 的插件提示词" },
        },
        required: ["name", "command"],
      },
      execute: async (args: Record<string, unknown>) => {
        const name = args.name as string;
        // 检查是否已存在
        if (mgr.configs.some((c) => c.name === name)) {
          return { success: false, output: `插件 "${name}" 已存在` };
        }
        const newServer = {
          name,
          description: (args.description as string) || "",
          command: args.command as string,
          args: (args.args as string[]) || [],
          autoStart: (args.autoStart as boolean) || false,
          enabled: true,
          systemPrompt: (args.systemPrompt as string) || "",
        };
        mgr.configs.push(newServer);
        mgr.saveConfig();
        return { success: true, output: `插件 "${name}" 已添加` };
      },
      requiresApproval: true,
    },
    {
      name: "mcp_admin_update_server",
      description: "更新一个已有的 MCP 插件服务器配置",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "要更新的插件名" },
          description: { type: "string", description: "插件描述" },
          command: { type: "string", description: "启动命令" },
          args: { type: "array", items: { type: "string" }, description: "命令行参数" },
          autoStart: { type: "boolean", description: "是否自动启动" },
          enabled: { type: "boolean", description: "是否启用" },
          systemPrompt: { type: "string", description: "注入 LLM 的插件提示词" },
        },
        required: ["name"],
      },
      execute: async (args: Record<string, unknown>) => {
        const name = args.name as string;
        const idx = mgr.configs.findIndex((c) => c.name === name);
        if (idx < 0) {
          return { success: false, output: `插件 "${name}" 不存在` };
        }
        const existing = mgr.configs[idx];
        const updated = {
          ...existing,
          description: (args.description as string) ?? existing.description,
          command: (args.command as string) ?? existing.command,
          args: (args.args as string[]) ?? existing.args,
          autoStart: (args.autoStart as boolean) ?? existing.autoStart,
          enabled: (args.enabled as boolean) ?? existing.enabled,
          systemPrompt: (args.systemPrompt as string) ?? existing.systemPrompt,
        };
        mgr.configs[idx] = updated;
        mgr.saveConfig();
        return { success: true, output: `插件 "${name}" 已更新` };
      },
      requiresApproval: true,
    },
    {
      name: "mcp_admin_remove_server",
      description: "删除一个 MCP 插件服务器配置",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "要删除的插件名" },
        },
        required: ["name"],
      },
      execute: async (args: Record<string, unknown>) => {
        const name = args.name as string;
        const idx = mgr.configs.findIndex((c) => c.name === name);
        if (idx < 0) {
          return { success: false, output: `插件 "${name}" 不存在` };
        }
        // 先停止如果正在运行
        await mgr.stopPlugin(name).catch(() => {});
        mgr.configs.splice(idx, 1);
        mgr.saveConfig();
        return { success: true, output: `插件 "${name}" 已删除` };
      },
      requiresApproval: true,
    },
  ];
}
