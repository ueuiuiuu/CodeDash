/**
 * ComputerMouseScroll — 鼠标滚轮
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = { direction?: "up" | "down"; amount?: number };

export const computerMouseScrollTool: ToolDef = {
  name: "ComputerMouseScroll",
  description:
    "Scroll the mouse wheel up or down. " +
    "amount specifies the number of scroll steps (default: 3).",
  parameters: {
    type: "object",
    properties: {
      direction: { type: "string", enum: ["up", "down"], description: "Scroll direction (default: down)" },
      amount: { type: "number", description: "Number of scroll steps (default: 3)" },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { direction, amount } = args as Args;
    try {
      const result = await hostRequest("comp/mouseScroll", { direction, amount }) as any;
      return { success: true, output: `Scrolled ${result.scrolled} x${result.amount}` };
    } catch (err: any) {
      return { success: false, output: "", error: err.message };
    }
  },
};