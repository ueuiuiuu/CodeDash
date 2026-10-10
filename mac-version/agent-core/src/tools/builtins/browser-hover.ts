/**
 * BrowserHover — 模拟鼠标悬停
 *
 * 在指定元素上触发 mouseenter/mouseover 事件。
 * 用于展开下拉菜单、显示 tooltip、触发 hover 样式等场景。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  selector?: string;
  text?: string;
  ref?: number;
  coords?: { x: number; y: number };
};

export const browserHoverTool: ToolDef = {
  name: "BrowserHover",
  description:
    "Hover the mouse over an element. Triggers mouseenter and mouseover events. " +
    "Use this to expand dropdown menus, show tooltips, or reveal hover-only content. " +
    "Provide ONE of: coords (pixel position from screenshot), ref (element reference from BrowserSnapshot), " +
    "text (search by visible text), or selector (CSS selector). Priority: coords > ref > text > selector.",
  parameters: {
    type: "object",
    properties: {
      coords: {
        type: "object",
        description:
          "Pixel coordinates { x, y } to hover at. Use when a visual model provides coordinates from a screenshot.",
      },
      ref: {
        type: "number",
        description:
          "Element reference number from BrowserSnapshot (the eN number in the structured output).",
      },
      text: {
        type: "string",
        description:
          "Visible text content of the element to hover over (e.g. 'Settings', 'More options').",
      },
      selector: {
        type: "string",
        description:
          "CSS selector for the element to hover over (e.g. '.dropdown-toggle', '#menu-item').",
      },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { selector, text, ref, coords } = args as Args;

    try {
      const result = (await hostRequest("browser/hover", { selector, text, ref, coords })) as {
        success: boolean;
        hovered?: string;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Hover failed" };
      }

      return {
        success: true,
        output: `Hovered: ${result.hovered}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Hover failed: ${err.message}`,
      };
    }
  },
};