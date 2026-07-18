/**
 * BrowserClickText — 按可见文本点击元素
 *
 * 使用 XPath 查找包含指定文本的元素，自动选择最具体的匹配（最深嵌套、最短文本）。
 * 比 CSS selector 更可靠，因为不依赖 class/id 等可能变化的属性。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  text: string;
};

export const browserClickTextTool: ToolDef = {
  name: "BrowserClickText",
  description:
    "Click an element by its visible text content. " +
    "Uses XPath to find elements containing the given text, " +
    "then selects the most specific match (deepest nesting, shortest text). " +
    "More reliable than CSS selectors for dynamic websites. " +
    "Use this when CSS selectors are unreliable (e.g. hashed class names).",
  parameters: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description:
          "The visible text to match (e.g. 'Submit', 'Log in', 'Next page')",
      },
    },
    required: ["text"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { text } = args as Args;

    try {
      const result = (await hostRequest("browser/click-text", { text })) as {
        success: boolean;
        clicked?: string;
        error?: string;
      };

      if (!result.success) {
        return { success: false, output: "", error: result.error || "ClickText failed" };
      }

      return {
        success: true,
        output: `Clicked: ${result.clicked}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `ClickText failed: ${err.message}`,
      };
    }
  },
};