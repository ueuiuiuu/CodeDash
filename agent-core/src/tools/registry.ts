/**
 * 工具注册表
 *
 * 管理所有工具定义，生成 OpenAI function calling 格式。
 */

import type { ToolDef, JSONSchema } from "../types.js";

export class ToolRegistry {
  #tools = new Map<string, ToolDef>();

  /** 注册工具 */
  register(tool: ToolDef): void {
    if (this.#tools.has(tool.name)) {
      throw new Error(`Tool already registered: ${tool.name}`);
    }
    this.#tools.set(tool.name, tool);
  }

  /** 批量注册 */
  registerAll(tools: ToolDef[]): void {
    for (const t of tools) this.register(t);
  }

  /** 注销一个工具 */
  unregister(name: string): void {
    this.#tools.delete(name);
  }

  /** 按前缀批量注销工具 */
  unregisterByPrefix(prefix: string): void {
    for (const key of this.#tools.keys()) {
      if (key.startsWith(prefix)) this.#tools.delete(key);
    }
  }

  /** 按名获取工具 */
  get(name: string): ToolDef | undefined {
    return this.#tools.get(name);
  }

  /** 获取所有工具 */
  getAll(): ToolDef[] {
    return [...this.#tools.values()];
  }

  /** 生成 OpenAI function definitions 格式 */
  toOpenAIFormat(): Array<{
    type: "function";
    function: { name: string; description: string; parameters: JSONSchema };
  }> {
    return this.getAll().map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
}