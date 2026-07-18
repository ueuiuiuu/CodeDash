/**
 * Glob — 按模式查找文件 (通过主进程执行)
 */

import type { ToolDef, ToolResult } from "../../types.js";
import { resolvePath, checkSkillPathAccess } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  pattern: string;
  path?: string;
};

export const globTool: ToolDef = {
  name: "Glob",
  description:
    "Find files matching a glob pattern. " +
    "Patterns not starting with '**/' are automatically prepended with '**/' for recursive searching.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match (e.g. '*.ts', '**/test/**')" },
      path: { type: "string", description: "Base directory (default: workspace root)" },
    },
    required: ["pattern"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { pattern, path: basePath } = args as Args;
    const dir = basePath ? resolvePath(basePath) : resolvePath(".");

    // 拦截对已禁用 Skill 目录的搜索
    const skillBlock = checkSkillPathAccess(dir);
    if (skillBlock) {
      return { success: false, output: "", error: skillBlock };
    }

    const result = await hostRequest("glob/search", { pattern, dir }) as any;
    return { success: true, output: result.files.join("\n") || "(no matches)" };
  },
};
