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
    "Search for patterns in the codebase using regular expressions. " +
    "This is your PRIMARY tool for finding relevant code before making changes.\n" +
    "FEATURES: Full regex syntax. multiline=true for cross-line patterns. " +
    "-A/-B/-C for context lines. path to restrict search. include to filter by file extension.\n" +
    "STRATEGY: Start BROAD (no path) then narrow down. " +
    "For function definitions: search 'function foo' or 'def foo'. " +
    "If too many results: add context or restrict by extension. " +
    "Uses ripgrep when available, falls back to Node.js search.",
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
