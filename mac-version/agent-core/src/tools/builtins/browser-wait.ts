/**
 * BrowserWait — 等待指定元素出现
 *
 * 轮询检查 CSS selector 是否匹配到可见元素，超时则返回失败。
 * 用于 SPA 异步渲染、动态加载内容等场景。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  selector: string;
  timeout?: number;
};

export const browserWaitTool: ToolDef = {
  name: "BrowserWait",
  description:
    "Wait for an element matching a CSS selector to appear on the page. " +
    "Polls every 200ms until the element is found or timeout is reached. " +
    "Default timeout is 10 seconds, max 30 seconds. " +
    "Use this after navigation or click to wait for async content to load.",
  parameters: {
    type: "object",
    properties: {
      selector: {
        type: "string",
        description:
          "CSS selector to wait for (e.g. '.search-results', '#content-loaded')",
      },
      timeout: {
        type: "number",
        description: "Maximum wait time in milliseconds (default: 10000, max: 30000)",
      },
    },
    required: ["selector"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { selector, timeout } = args as Args;

    try {
      const result = (await hostRequest("browser/wait", { selector, timeout })) as {
        success: boolean;
        found?: string;
        waitedMs?: number;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "Wait timed out" };
      }

      return {
        success: true,
        output: `Found after ${result.waitedMs}ms: ${result.found}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Wait failed: ${err.message}`,
      };
    }
  },
};