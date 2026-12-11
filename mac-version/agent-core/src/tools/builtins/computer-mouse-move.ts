/**
 * ComputerMouseMove — 移动鼠标到绝对坐标
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { x: number; y: number };

export const computerMouseMoveTool: ToolDef = {
  name: "ComputerMouseMove",
  description:
    "Move the mouse cursor to absolute screen coordinates (x, y). " +
    "Coordinates are in pixels relative to the primary display top-left corner. " +
    "Use after ComputerScreenshot to position the cursor on a target element.",
  parameters: {
    type: "object",
    properties: {
      x: { type: "number", description: "X pixel coordinate on screen" },
      y: { type: "number", description: "Y pixel coordinate on screen" },
    },
    required: ["x", "y"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { x, y } = args as Args;
    try {
      const result = await hostRequest("comp/mouseMove", { x, y }) as any;
      return { success: true, output: `Moved to (${x}, ${y})` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};