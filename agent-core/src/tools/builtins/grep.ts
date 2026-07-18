/**
 * Grep — 代码库搜索 (通过主进程执行)
 */

import type { ToolDef, ToolResult } from "../../types.js";
import { resolvePath, checkSkillPathAccess } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  pattern: string;
  path?: string;
  include?: string;
  multiline?: boolean;
};

export const grepTool: ToolDef = {
  name: "Grep",
  description:
    "Search for patterns in the codebase. Uses ripgrep if available, falls back to Node.js search. " +
    "Supports full regex syntax. Set multiline to true for cross-line patterns.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression pattern to search for" },
      path: { type: "string", description: "File or directory to search (default: workspace root)" },
      include: { type: "string", description: "Glob pattern to filter files (e.g. '*.ts')" },
      multiline: { type: "boolean", description: "Enable multiline mode (default: false)" },
    },
    required: ["pattern"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { pattern, path: searchPath, include, multiline } = args as Args;
    const searchDir = searchPath ? resolvePath(searchPath) : resolvePath(".");

    // 拦截对已禁用 Skill 目录的搜索
    const skillBlock = checkSkillPathAccess(searchDir);
    if (skillBlock) {
      return { success: false, output: "", error: skillBlock };
    }

    const result = await hostRequest("grep/search", {
      pattern,
      searchPath: searchDir,
      include,
      multiline,
    }) as any;
    return { success: true, output: result.output };
  },
};
