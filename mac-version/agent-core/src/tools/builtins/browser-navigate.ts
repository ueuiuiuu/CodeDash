/**
 * BrowserNavigate — 导航到指定 URL
 *
 * 使用 Electron BrowserView 加载网页，等待渲染完成后返回页面标题。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

type Args = {
  url: string;
};

export const browserNavigateTool: ToolDef = {
  name: "BrowserNavigate",
  description:
    "Navigate the built-in browser to a URL. " +
    "Returns the page title and final URL after page load. " +
    "Use this before BrowserSnapshot to browse any website. " +
    "Supports http:// and https:// URLs.",
  parameters: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "The URL to navigate to (e.g. https://example.com)",
      },
    },
    required: ["url"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { url } = args as Args;

    try {
      new URL(url.startsWith("http") ? url : "https://" + url);
    } catch {
      return { success: false, output: "", error: `Invalid URL: ${url}` };
    }

    try {
      const result = (await hostRequest("browser/navigate", { url })) as {
        success: boolean;
        title: string;
        url: string;
      };

      return {
        success: true,
        output: `Page loaded: "${result.title}"\nURL: ${result.url}`,
      };
    } catch (err: any) {
      return {
        success: false,
        output: "",
        error: `Navigation failed: ${err.message}`,
      };
    }
  },
};