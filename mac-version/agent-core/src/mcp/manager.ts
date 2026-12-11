/**
 * MCP Manager — 管理多个 MCP 插件的生命周期，向 ToolRegistry 注册工具
 * 支持空闲超时自动停止、内置插件（mcp-admin）
 */

import { McpClient } from "./client.js";
import type { McpServerConfig, McpPluginStatus } from "./types.js";
import type { ToolDef } from "../types.js";
import type { ToolRegistry } from "../tools/registry.js";
import { createAdminTools } from "./admin-tools.js";

/** 默认超时：15 分钟无调用自动停止 */
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

export class McpManager {
  private clients = new Map<string, McpClient>();
  private registry: ToolRegistry;
  /** 持久化回调，由 index.ts 设置 */
  onSaveConfig?: () => void;

  /** 所有插件配置（含未启用的） */
  configs: McpServerConfig[] = [];

  /** 上次活动时间戳 (name → Date.now()) */
  private lastActivity = new Map<string, number>();
  /** 超时定时器 (name → timer handle) */
  private timeoutTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** 内置插件运行状态（无需子进程的插件，如 mcp-admin） */
  private builtinRunning = new Set<string>();
  /** 内置插件的工具数量 */
  private builtinToolCount = new Map<string, number>();
  /** 内置插件的工具名列表 */
  private builtinToolNames = new Map<string, string[]>();

  /** 空闲超时毫秒数，0 = 永不过期 */
  private _timeoutMs = DEFAULT_TIMEOUT_MS;

  constructor(registry: ToolRegistry) {
    this.registry = registry;
  }

  /** 设置空闲超时（毫秒），0 = 永不过期 */
  setTimeoutMs(ms: number): void {
    this._timeoutMs = ms;
  }

  /** 获取当前空闲超时（毫秒） */
  getTimeoutMs(): number {
    return this._timeoutMs;
  }

  /** 更新插件活动时间戳，重置超时计时 */
  updateActivity(name: string): void {
    const isRunning = this.clients.get(name)?.running || this.builtinRunning.has(name);
    if (!isRunning) return;
    this.lastActivity.set(name, Date.now());
    this.cancelTimeout(name);
    if (this._timeoutMs > 0) {
      this.startTimeout(name);
    }
  }

  /** 启动超时计时 */
  private startTimeout(name: string): void {
    this.cancelTimeout(name);
    const timer = setTimeout(async () => {
      const isRunning = this.clients.get(name)?.running || this.builtinRunning.has(name);
      if (!isRunning) return;
      const last = this.lastActivity.get(name) ?? 0;
      const elapsed = Date.now() - last;
      // 如果当前 elapsed 超过超时阈值，则停止
      if (elapsed >= this._timeoutMs) {
        console.log(`[MCP] Plugin "${name}" timed out after ${this._timeoutMs}ms idle`);
        await this.stopPlugin(name);
      }
    }, this._timeoutMs + 1000); // 多给 1s 余量
    this.timeoutTimers.set(name, timer);
  }

  /** 取消超时计时 */
  private cancelTimeout(name: string): void {
    const timer = this.timeoutTimers.get(name);
    if (timer) {
      clearTimeout(timer);
      this.timeoutTimers.delete(name);
    }
  }

  /** 加载配置 */
  loadConfig(configs: McpServerConfig[]): void {
    this.configs = configs;
  }

  /** 获取插件列表（含状态） */
  getStatuses(): McpPluginStatus[] {
    const statuses: McpPluginStatus[] = [];
    for (const cfg of this.configs) {
      const client = this.clients.get(cfg.name);
      const isBuiltinRunning = this.builtinRunning.has(cfg.name);
      statuses.push({
        name: cfg.name,
        running: client?.running ?? isBuiltinRunning,
        toolCount: client?.tools.length ?? (isBuiltinRunning ? (this.builtinToolCount.get(cfg.name) ?? 0) : 0),
        error: undefined,
      });
    }
    return statuses;
  }

  /** 获取正在运行的插件（含工具信息） */
  getRunningPlugins(): Array<{ name: string; description: string; toolCount: number; uptime: number }> {
    const result: Array<{ name: string; description: string; toolCount: number; uptime: number }> = [];
    for (const cfg of this.configs) {
      const client = this.clients.get(cfg.name);
      const isBuiltinRunning = this.builtinRunning.has(cfg.name);
      if (client?.running || isBuiltinRunning) {
        result.push({
          name: cfg.name,
          description: cfg.description,
          toolCount: client?.tools.length ?? (this.builtinToolCount.get(cfg.name) ?? 0),
          uptime: this.lastActivity.get(cfg.name) ?? Date.now(),
        });
      }
    }
    return result;
  }

  /** 获取已配置的插件名列表（供 @ 菜单使用） */
  getPluginNames(): string[] {
    return this.configs.filter((c) => c.enabled !== false).map((c) => c.name);
  }

  /** 获取插件信息（供 @ 菜单显示） */
  getPluginInfo(): Array<{ name: string; description: string }> {
    return this.configs
      .filter((c) => c.enabled !== false)
      .map((c) => ({ name: c.name, description: c.description }));
  }

  /** 启动指定插件并注册其工具 */
  async startPlugin(name: string): Promise<{ tools: string[]; systemPrompt?: string }> {
    const cfg = this.configs.find((c) => c.name === name);
    if (!cfg) throw new Error(`Plugin "${name}" not found`);

    // 已运行（内置或外部）则更新活动时间并返回
    const existingClient = this.clients.get(name);
    if (existingClient?.running) {
      this.updateActivity(name);
      return {
        tools: existingClient.tools.map((t) => t.name),
        systemPrompt: cfg.systemPrompt,
      };
    }
    if (this.builtinRunning.has(name)) {
      this.updateActivity(name);
      return {
        tools: this.builtinToolNames.get(name) ?? [],
        systemPrompt: cfg.systemPrompt,
      };
    }

    // 内置插件（没有 command，如 mcp-admin）
    if (!cfg.command) {
      if (name === "mcp-admin") {
        const tools = createAdminTools(this);
        this.registry.registerAll(tools);
        this.builtinRunning.add(name);
        this.builtinToolCount.set(name, tools.length);
        this.builtinToolNames.set(name, tools.map((t) => t.name));
        const now = Date.now();
        this.lastActivity.set(name, now);
        if (this._timeoutMs > 0) {
          this.startTimeout(name);
        }
        return {
          tools: tools.map((t) => t.name),
          systemPrompt: cfg.systemPrompt,
        };
      }
      throw new Error(`Plugin "${name}" has no command and is not a known builtin`);
    }

    const client = new McpClient(cfg);
    await client.start();
    const tools = await client.listTools();
    this.clients.set(name, client);

    // 为每个 MCP 工具创建 ToolDef 包装器并注册
    const manager = this; // capture for closure
    const toolDefs: ToolDef[] = tools.map((tool) => ({
      name: `mcp_${name}_${tool.name}`,
      description: `[MCP ${name}] ${tool.description || tool.name}`,
      parameters: (tool.inputSchema as any) || { type: "object", properties: {} },
      execute: async (args, _options) => {
        // 每次工具调用更新活动时间
        manager.updateActivity(name);
        try {
          const result = await client.callTool(tool.name, args);
          const text = result.content
            ?.filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n");
          return { success: !result.isError, output: text || JSON.stringify(result) };
        } catch (e: any) {
          return { success: false, output: e.message || String(e) };
        }
      },
      requiresApproval: false,
    }));

    this.registry.registerAll(toolDefs);

    // 初始化活动时间并启动超时
    const now = Date.now();
    this.lastActivity.set(name, now);
    if (this._timeoutMs > 0) {
      this.startTimeout(name);
    }

    return {
      tools: tools.map((t) => `mcp_${name}_${t.name}`),
      systemPrompt: cfg.systemPrompt,
    };
  }

  /** 停止指定插件并注销其工具 */
  async stopPlugin(name: string): Promise<void> {
    // 内置插件
    if (this.builtinRunning.has(name)) {
      this.cancelTimeout(name);
      this.lastActivity.delete(name);
      this.builtinRunning.delete(name);
      this.builtinToolCount.delete(name);
      this.builtinToolNames.delete(name);
      this.registry.unregisterByPrefix(`mcp_${name}_`);
      return;
    }

    const client = this.clients.get(name);
    if (!client) return;

    this.cancelTimeout(name);
    this.lastActivity.delete(name);

    // 注销该插件注册的所有工具
    this.registry.unregisterByPrefix(`mcp_${name}_`);

    await client.stop();
    this.clients.delete(name);
  }

  /** 停止所有插件 */
  async stopAll(): Promise<void> {
    // 停止内置插件（复制后迭代，避免修改正在遍历的 Set）
    for (const name of [...this.builtinRunning]) {
      await this.stopPlugin(name);
    }
    // 停止外部插件
    for (const [name] of [...this.clients]) {
      await this.stopPlugin(name);
    }
  }

  /** 持久化当前配置 */
  saveConfig(): void {
    this.onSaveConfig?.();
  }

  /** 获取插件注入的系统提示词 */
  getSystemPrompts(activePlugins: string[]): string {
    const parts: string[] = [];
    for (const name of activePlugins) {
      const cfg = this.configs.find((c) => c.name === name);
      if (cfg?.systemPrompt) {
        parts.push(`[${name}]: ${cfg.systemPrompt}`);
      }
    }
    return parts.length > 0 ? `\n## 已启用的 MCP 插件\n${parts.join("\n")}\n` : "";
  }
}
