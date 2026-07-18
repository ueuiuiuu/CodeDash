/**
 * BrowserScreenshot — 截取当前页面
 *
 * 捕获 BrowserView 中当前页面的完整截图，返回 base64 PNG。
 * 适用于视觉模型路径：截图 → 视觉模型识别元素坐标 → 用坐标执行操作。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = Record<string, never>;

export const browserScreenshotTool: ToolDef = {
  name: "BrowserScreenshot",
  description:
    "Capture a screenshot (base64 PNG) of the current page. " +
    "This is a FALLBACK tool — use ONLY when BrowserSnapshot returns empty content, " +
    "or when the page uses canvas/WebGL/Shadow DOM that text-based snapshot cannot capture. " +
    "High token cost. After receiving the screenshot, visually identify the target element's pixel position, " +
    "then use the coords parameter (e.g. {x: 150, y: 200}) in BrowserClick/BrowserHover/BrowserType.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
  requiresApproval: false,
  execute: async () => {
    try {
      const result = (await hostRequest("browser/screenshot", {})) as {
        success: boolean;
        image?: string;
        format?: string;
        size?: number;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Screenshot failed" };
      }

      return {
        success: true,
        output: `Screenshot captured: ${result.format}, ~${result.size} bytes`,
        image: result.image,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Screenshot failed: ${err.message}`,
      };
    }
  },
};