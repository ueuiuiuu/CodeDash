/**
 * BrowserHide — 隐藏 BrowserView
 *
 * 将 BrowserView 从视图中隐藏，但保留页面状态（不会关闭页面）。
 * 再次 BrowserNavigate 时会自动重新显示。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

export const browserHideTool: ToolDef = {
  name: "BrowserHide",
  description:
    "Hide the browser view from the screen. " +
    "The page state is preserved, and the browser will reappear on the next BrowserNavigate. " +
    "Use this when you're done with browser interactions.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
  requiresApproval: false,
  execute: async (_args) => {
    try {
      await hostRequest("browser/hide", {});
      return {
        success: true,
        output: "Browser view hidden.",
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Hide failed: ${err.message}`,
      };
    }
  },
};