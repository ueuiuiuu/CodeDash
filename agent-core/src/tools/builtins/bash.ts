/**
 * Bash — 执行 Shell 命令 (通过主进程执行)
 */

import type { ToolDef, ToolResult } from "../../types.js";
import { config, resolvePath } from "../../config.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  command: string;
  description?: string;
  working_directory?: string;
};

export const bashTool: ToolDef = {
  name: "Bash",
  description:
    "Execute a shell command. Use with caution. Commands exceeding timeout will be killed.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute" },
      description: { type: "string", description: "Short description of what the command does" },
      working_directory: { type: "string", description: "Working directory (default: workspace)" },
    },
    required: ["command"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { command, working_directory } = args as Args;
    const cwd = working_directory ? resolvePath(working_directory) : config.tools.workspaceRoot;
    const timeout = config.tools.bashTimeoutMs;

    const result = await hostRequest("bash/exec", { command, cwd, timeout }) as any;
    const output = result.stdout + (result.stderr ? `\n[stderr]\n${result.stderr}` : "");
    return {
      success: result.exitCode === 0,
      output: output || "(no output)",
      error: result.exitCode !== 0 ? `Exit code: ${result.exitCode}` : undefined,
    };
  },
};
