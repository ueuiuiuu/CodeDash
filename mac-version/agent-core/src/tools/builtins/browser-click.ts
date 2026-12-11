/**
 * BrowserClick — 点击页面元素
 *
 * 通过 CSS selector 定位元素，滚动到可见区域后触发 click 事件。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  selector: string;
};

export const browserClickTool: ToolDef = {
  name: "BrowserClick",
  description:
    "Click an element on the current page identified by a CSS selector. " +
    "The element will be scrolled into view before clicking. " +
    "Returns the element tag and text content. " +
    "Use after BrowserSnapshot to identify interactive elements.",
  parameters: {
    type: "object",
    properties: {
      selector: {
        type: "string",
        description:
          "CSS selector for the element to click " +
          "(e.g. 'button.submit', '#login-btn', 'a[href=\"/docs\"]')",
      },
    },
    required: ["selector"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { selector } = args as Args;

    try {
      const result = (await hostRequest("browser/click", { selector })) as {
        success: boolean;
        clicked?: string;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Click failed" };
      }

      return {
        success: true,
        output: `Clicked: ${result.clicked}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Click failed: ${err.message}`,
      };
    }
  },
};