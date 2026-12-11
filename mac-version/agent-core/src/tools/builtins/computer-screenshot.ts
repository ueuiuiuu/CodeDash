/**
 * ComputerScreenshot — 截取整个屏幕
 *
 * Computer Use 入口工具。必须先调用此工具获取屏幕状态，
 * 然后视觉模型从截图中识别目标元素的像素坐标，
 * 再传递给 ComputerMouseMove/ComputerMouseClick 等工具。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";
import { config } from "../../config.js";

type Args = Record<string, never>;

export const computerScreenshotTool: ToolDef = {
  name: "ComputerScreenshot",
  description:
    "Capture a full-screen screenshot (base64 PNG). " +
    "This is the PRIMARY entry tool for Computer Use — always run this first " +
    "to see what's on screen. Returns the image and screen dimensions. " +
    "After receiving the screenshot, visually identify target elements by their pixel position " +
    "and use the coords parameter in ComputerMouseClick/ComputerMouseMove etc.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
  },
  requiresApproval: false,
  execute: async () => {
    // 检查当前模型是否支持视觉多模态
    if (!config.llm.supportsVision) {
      const currentModel = config.llm.model;
      return {
        success: false,
        output: "",
        error:
          `ComputerScreenshot 失败：当前模型 "${currentModel}" 不支持视觉多模态输入，` +
          `大模型无法感知屏幕截图。请切换到支持 vision 的模型 ` +
          `(如 gpt-4o / claude-3.5-sonnet / gemini-2.0-flash / qwen-vl 等)，` +
          `或设置环境变量 UDASH_LLM_VISION=true 强制启用。`,
      };
    }

    try {
      const result = (await hostRequest("comp/screenshot", {})) as {
        success: boolean;
        image?: string;
        format?: string;
        size?: number;
        screen?: { width: number; height: number };
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Screenshot failed" };
      }

      return {
        success: true,
        output: `Screenshot: ${result.format}, ~${result.size} bytes, screen: ${result.screen?.width}x${result.screen?.height}`,
        image: result.image,
        imageFormat: result.format,
      };
    } catch (err: any) {
      return { success: false, output: "", error: `Screenshot failed: ${err.message}` };
    }
  },
};