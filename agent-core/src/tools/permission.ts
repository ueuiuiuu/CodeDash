/**
 * 权限管理器 — Ask/Yolo 模式
 *
 * Ask 模式: 每个需要批准的工具执行前通知 Qt，等待用户决定
 * Yolo 模式: 所有工具直接执行
 */

import type { ToolDef } from "../types.js";

export type PermissionMode = "ask" | "yolo";

export class PermissionManager {
  #mode: PermissionMode;
  #yoloAllowlist = new Set<string>();

  constructor(mode: PermissionMode) {
    this.#mode = mode;
  }

  get mode(): PermissionMode {
    return this.#mode;
  }

  setMode(mode: PermissionMode): void {
    this.#mode = mode;
  }

  /** 添加 Yolo 白名单 (工具名) */
  addYoloAllowlist(toolName: string): void {
    this.#yoloAllowlist.add(toolName);
  }

  /** 检查工具是否需要用户批准 */
  needsApproval(tool: ToolDef): boolean {
    if (this.#mode === "yolo") return false;
    if (this.#yoloAllowlist.has(tool.name)) return false;
    return tool.requiresApproval;
  }
}