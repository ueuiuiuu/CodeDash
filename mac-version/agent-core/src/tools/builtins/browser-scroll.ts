/**
 * BrowserScroll — 滚动当前页面
 *
 * 向上或向下滚动指定像素量（默认 500px）。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  direction?: "up" | "down";
  amount?: number;
};

export const browserScrollTool: ToolDef = {
  name: "BrowserScroll",
  description:
    "Scroll the current browser page up or down. " +
    "Default direction is 'down' and default amount is 500 pixels. " +
    "Use this when page content extends beyond the visible area.",
  parameters: {
    type: "object",
    properties: {
      direction: {
        type: "string",
        enum: ["up", "down"],
        description: "Scroll direction (default: 'down')",
      },
      amount: {
        type: "number",
        description: "Pixels to scroll (default: 500)",
      },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { direction, amount } = args as Args;

    try {
      const result = (await hostRequest("browser/scroll", {
        direction: direction || "down",
        amount: amount || 500,
      })) as {
        success: boolean;
        scrolled: string;
        pixels: number;
      };

      return {
        success: true,
        output: `Scrolled ${result.scrolled} by ${result.pixels}px`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Scroll failed: ${err.message}`,
      };
    }
  },
};