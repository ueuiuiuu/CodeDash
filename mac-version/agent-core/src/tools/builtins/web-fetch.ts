/**
 * WebFetch — 抓取网页内容
 *
 * 使用 Node.js 内置 fetch 获取 URL 内容，返回纯文本。
 * 限制 100KB 输出，超时 15 秒。
 */

import type { ToolDef, ToolResult } from "../../types.js";

type Args = {
  url: string;
};

export const webFetchTool: ToolDef = {
  name: "WebFetch",
  description:
    "Fetch content from a URL and return it as plain text (max ~100KB). " +
    "Use this for: reading documentation (MDN, API guides), " +
    "checking package registry info (npm, PyPI), fetching raw files from GitHub/CDN.\n" +
    "STRATEGY: Use SPECIFIC URLs — prefer raw content over rendered pages. " +
    "If URL fails: try removing query params, or using a simpler URL. " +
    "Prefer structured sources (JSON, YAML, markdown) over HTML pages.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "The URL to fetch" },
    },
    required: ["url"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { url } = args as Args;

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { success: false, output: "", error: `Invalid URL: ${url}` };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { success: false, output: "", error: `Unsupported protocol: ${parsed.protocol}` };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);

    try {
      const res = await fetch(parsed.href, {
        signal: controller.signal,
        headers: {
          "User-Agent": "CodeDash/0.1 WebFetch",
          Accept: "text/html,text/plain,*/*",
        },
      });

      if (!res.ok) {
        return { success: false, output: "", error: `HTTP ${res.status} ${res.statusText}` };
      }

      const contentType = res.headers.get("content-type") ?? "";
      const isHtml = contentType.includes("text/html");

      let text = await res.text();

      // 简单 HTML → 纯文本转换
      if (isHtml) {
        text = text
          .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
          .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&nbsp;/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }

      // 限制输出大小
      const maxLen = 100_000;
      const truncated = text.length > maxLen
        ? text.slice(0, maxLen) + `\n\n... (truncated, ${text.length - maxLen} more chars)`
        : text;

      return { success: true, output: truncated };
    } catch (err: any) {
      if (err.name === "AbortError") {
        return { success: false, output: "", error: "Request timed out (15s)" };
      }
      return { success: false, output: "", error: `Fetch failed: ${err.message}` };
    } finally {
      clearTimeout(timer);
    }
  },
};