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
    "Execute a shell command in the project environment. Use this to:\n" +
    "- Run build/test/lint commands (npm test, cargo build, go test, etc.)\n" +
    "- Check file existence, permissions, or directory structure (ls, stat, test, find)\n" +
    "- Run project-specific CLI tools\n" +
    "- Install or update dependencies\n" +
    "- Start/stop development servers\n" +
    "STRATEGY: Prefer ReadFile/Grep over shell cat/grep. Always use absolute paths. " +
    "Set timeout proportionally to expected command duration. " +
    "If command fails, check: 1) syntax 2) current directory 3) dependencies 4) env vars.",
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
