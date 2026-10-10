/**
 * ComputerWait — 等待
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { ms?: number };

export const computerWaitTool: ToolDef = {
  name: "ComputerWait",
  description:
    "Wait for a specified duration (in milliseconds). " +
    "Use this between Computer Use actions to allow UI animations, " +
    "application startup, or content loading to complete. " +
    "Default: 1000ms. Range: 100ms to 30000ms.",
  parameters: {
    type: "object",
    properties: {
      ms: { type: "number", description: "Wait duration in milliseconds (default: 1000, max: 30000)" },
    },
    required: [],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { ms } = args as Args;
    try {
      const result = await hostRequest("comp/wait", { ms }) as any;
      return { success: true, output: `Waited ${result.waited}ms` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};