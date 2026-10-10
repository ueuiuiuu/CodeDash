/**
 * ComputerMouseDoubleClick — 鼠标双击
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { x?: number; y?: number };

export const computerMouseDoubleClickTool: ToolDef = {
  name: "ComputerMouseDoubleClick",
  description:
    "Double-click the left mouse button at absolute screen coordinates. " +
    "If x/y are omitted, double-clicks at the current cursor position.",
  parameters: {
    type: "object",
    properties: {
      x: { type: "number", description: "X pixel coordinate (optional)" },
      y: { type: "number", description: "Y pixel coordinate (optional)" },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { x, y } = args as Args;
    try {
      await hostRequest("comp/mouseDoubleClick", { x, y });
      return { success: true, output: "Double clicked" };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};