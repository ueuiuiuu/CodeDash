/**
 * BrowserType — 向输入框输入文本
 *
 * 通过 CSS selector 定位 input/textarea/contenteditable 元素，
 * 清空现有值后填入新文本，触发 input/change 事件以通知框架（React/Vue 等）。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  selector?: string;
  text: string;
  ref?: number;
  coords?: { x: number; y: number };
};

export const browserTypeTool: ToolDef = {
  name: "BrowserType",
  description:
    "Type text into an input field, textarea, or contenteditable element. " +
    "Clears existing value first, then inputs the new text. " +
    "Fires input/change events for framework compatibility (React, Vue, etc.). " +
    "Provide ONE of: coords (pixel position from screenshot), ref (element reference from BrowserSnapshot), " +
    "or selector (CSS selector). Priority: coords > ref > selector.",
  parameters: {
    type: "object",
    properties: {
      coords: {
        type: "object",
        description:
          "Pixel coordinates { x, y } of the input element. Use when a visual model provides coordinates from a screenshot.",
      },
      ref: {
        type: "number",
        description:
          "Element reference number from BrowserSnapshot (the eN number in the structured output).",
      },
      text: {
        type: "string",
        description: "The text to type into the element",
      },
    },
    required: ["text"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { selector, text, ref, coords } = args as Args;

    try {
      const result = (await hostRequest("browser/type", { selector, text, ref, coords })) as {
        success: boolean;
        typed?: string;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Type failed" };
      }

      return {
        success: true,
        output: `Typed into ${result.typed}: "${text.slice(0, 200)}"`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Type failed: ${err.message}`,
      };
    }
  },
};