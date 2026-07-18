/**
 * ComputerMouseClick — 鼠标点击
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { x?: number; y?: number; button?: "left" | "right" | "middle" };

export const computerMouseClickTool: ToolDef = {
  name: "ComputerMouseClick",
  description:
    "Click the mouse at absolute screen coordinates. " +
    "If x/y are omitted, clicks at the current cursor position. " +
    "button: 'left' (default), 'right', or 'middle'.",
  parameters: {
    type: "object",
    properties: {
      x: { type: "number", description: "X pixel coordinate (optional, defaults to current position)" },
      y: { type: "number", description: "Y pixel coordinate (optional, defaults to current position)" },
      button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default: left)" },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { x, y, button } = args as Args;
    try {
      const result = await hostRequest("comp/mouseClick", { x, y, button }) as any;
      return { success: true, output: `Clicked ${button || "left"}` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};