/**
 * BrowserSnapshot — 获取当前页面内容
 *
 * 默认返回结构化格式（语义元素树，含 BUTTON/TEXTBOX/LINK 等角色标注），
 * 可选纯文本模式（format: "text"）。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  format?: "structured" | "text";
};

export const browserSnapshotTool: ToolDef = {
  name: "BrowserSnapshot",
  description:
    "Capture the current page content as a structured element tree. " +
    "This is the PRIMARY tool to use after BrowserNavigate — always run this first. " +
    "Each interactive element is shown with a role label (BUTTON, TEXTBOX, LINK, SELECT, etc.) " +
    "and an element reference like [e3] with pixel coordinates like (150,200). " +
    "Pass the ref number (e.g. 3) to BrowserClick/BrowserHover/BrowserType for reliable interaction. " +
    "Only fall back to BrowserScreenshot if this returns empty or elements are not found.",
  parameters: {
    type: "object",
    properties: {
      format: {
        type: "string",
        enum: ["structured", "text"],
        description: "Output format: 'structured' (default) for semantic tree, 'text' for plain text",
      },
    },
    required: [],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { format } = (args || {}) as Args;

    try {
      const result = (await hostRequest("browser/snapshot", { format: format || "structured" })) as {
        success: boolean;
        title: string;
        url: string;
        text: string;
        format: string;
      };

      const header = `Title: ${result.title}\nURL: ${result.url}\n\n`;
      const truncated = result.text.length > 50000
        ? result.text.slice(0, 50000) + `\n... (truncated)`
        : result.text;

      return {
        success: true,
        output: header + truncated,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Snapshot failed: ${err.message}`,
      };
    }
  },
};