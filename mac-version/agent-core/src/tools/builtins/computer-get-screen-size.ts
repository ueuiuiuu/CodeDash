/**
 * ComputerGetScreenSize — 获取屏幕尺寸
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = Record<string, never>;

export const computerGetScreenSizeTool: ToolDef = {
  name: "ComputerGetScreenSize",
  description:
    "Get the primary display dimensions and scale factor. " +
    "Useful before taking a screenshot to know the coordinate space.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
  requiresApproval: false,
  execute: async () => {
    try {
      const result = await hostRequest("comp/getScreenSize", {}) as any;
      if (!result.success) {
        return { success: false, output: "", error: result.error };
      }
      return {
        success: true,
        output: `Screen: ${result.width}x${result.height}, scale: ${result.scaleFactor}`,
      };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};