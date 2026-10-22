/**
 * 联网工具（DeepSeek 网页搜索 / 网页抓取）
 *
 * 两个工具都打 DeepSeek 的 /v1/tools/* 接口，和对话模型共用同一把 API Key
 * （同一个 host、同一个 key），所以不需要用户再单独配置。
 *
 * 几个刻意的决定：
 *
 * 1. **开关判定放在执行前**（config.web.enabled）。工具面在 main-agent 的
 *    selectToolFace 里已经会按开关整体下架，这里再判一次是兜底：万一有调用方
 *    绕过工具面直接执行，也不该真的发出网络请求。
 *
 * 2. **输出压成给模型读的文本**，不是原样返回 JSON。搜索接口每条结果带
 *    rerank_score / authority / site_icon 等一堆字段，全塞给模型既费 token
 *    又干扰判断；这里只留标题、URL、来源、时间和摘要。
 *
 * 3. **不强制审批**（requiresApproval: false）。这两个工具是纯读操作、没有副作用，
 *    而"每搜一次都要点确认"会让联网能力几乎不可用；用户要收紧时把设置里的
 *    联网开关关掉即可。
 */

import type { ToolDef, ToolResult } from "../../types.js";
import { config } from "../../config.js";
import { deepseekApiRoot } from "../../deepseek/api-base.js";

/** 工具名集中定义：模式白名单与开关过滤都引用这里，避免改一处漏一处 */
export const WEB_TOOL_NAMES = ["web_search", "web_read_page"] as const;

/** 判断一个工具名是否属于联网工具（用于按开关整体下架） */
export function isWebToolName(name: string): boolean {
  return (WEB_TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * 拼出工具接口地址。
 *
 * 默认从 llm.baseUrl 推导：DeepSeek 的 OpenAI 兼容端点是 https://api.deepseek.com/v1，
 * 工具端点是同一 host 下的 /v1/tools/*。所以去掉结尾的 /v1 再拼回去，
 * 用户换了代理地址（或填了不带 /v1 的裸域名）也能对上。
 * 显式配了 config.web.baseUrl 时以它为准。
 */
export function buildWebToolUrl(
  kind: "search" | "fetch",
  baseUrl: string = config.web.baseUrl || config.llm.baseUrl,
): string {
  return `${deepseekApiRoot(baseUrl)}/v1/tools/${kind}`;
}

/** 搜索接口返回的单条结果（只声明用得到的字段） */
export type WebSearchResult = {
  rerank_score?: number;
  title?: string;
  url?: string;
  snippet?: string;
  summary?: string;
  content?: string;
  site_name?: string | null;
  date?: string | null;
  authority?: number;
};

/**
 * 把搜索结果压成模型可读的清单。
 *
 * 优先用 summary（600~800 字，专为模型阅读准备），没有才退回 snippet
 * （100~200 字，给人看的短摘要）。两者都没有就留空而不是编造。
 */
export function formatSearchResults(
  query: string,
  payload: { results?: WebSearchResult[] } | null | undefined,
): string {
  const results = Array.isArray(payload?.results) ? payload!.results : [];
  if (results.length === 0) {
    return (
      `没有搜到与「${query}」相关的结果。\n` +
      `建议：换更通用的关键词、去掉过于具体的限定，或者直接用 web_read_page 打开已知网址。`
    );
  }
  const blocks = results.map((r, i) => {
    const meta = [r.site_name, r.date ? String(r.date).slice(0, 10) : null]
      .filter(Boolean)
      .join(" · ");
    const body = String(r.summary || r.snippet || "")
      .replace(/\s+/g, " ")
      .trim();
    const head = `${i + 1}. ${r.title?.trim() || "(无标题)"}${meta ? `（${meta}）` : ""}`;
    const lines = [head, `   ${r.url ?? ""}`];
    if (body) lines.push(`   ${body}`);
    if (r.content) {
      // need_content=true 时接口会带正文，这里也一并给出（已在上游截断过长度）
      lines.push(`   正文片段：${r.content.replace(/\s+/g, " ").trim()}`);
    }
    return lines.join("\n");
  });
  return (
    `「${query}」的搜索结果（${results.length} 条，按相关性排序）：\n\n` +
    blocks.join("\n\n") +
    `\n\n提示：要读某一篇的完整正文，用 web_read_page 打开它的 URL。`
  );
}

/** 统一的 POST JSON：带上超时、错误码与解析失败的可读报错 */
async function postJson(path: "search" | "fetch", body: unknown): Promise<unknown> {
  if (!config.web.enabled) {
    throw new Error("联网工具已在设置中关闭（设置 → Agent → 联网工具）");
  }
  const apiKey = config.llm.apiKey;
  if (!apiKey) {
    throw new Error("未配置 DeepSeek API Key，联网工具不可用");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.web.timeoutMs);
  try {
    const res = await fetch(buildWebToolUrl(path), {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      // 把接口返回的正文一起带出来：限流、额度不足、参数错误都靠它区分
      const text = await res.text().catch(() => "");
      throw new Error(`接口返回 HTTP ${res.status}${text ? `：${text.slice(0, 300)}` : ""}`);
    }

    try {
      return await res.json();
    } catch {
      throw new Error("接口返回的不是合法 JSON");
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`请求超时（${Math.round(config.web.timeoutMs / 1000)}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const MAX_PAGE_CHARS = 60_000;
/**
 * 搜索结果的正文片段上限。
 *
 * 比整页上限小得多：need_content 一次最多带 10 条，按整页上限截会直接塞满上下文。
 * 想要某篇的完整正文，本来就该用 web_read_page 单独打开它。
 */
const MAX_SEARCH_CONTENT_CHARS = 3_000;

export const webSearchTool: ToolDef = {
  name: "web_search",
  description:
    "联网搜索网页，返回结构化结果（标题、URL、站点、发布时间、摘要）。\n" +
    "用于：查最新资料、确认某个 API/库的用法、核对事实、找官方文档入口。\n" +
    "支持 site:、-site:、引号等搜索语法。一次最多返回 50 条，默认 10 条。\n" +
    "摘要通常够判断相关性；要读全文就用 web_read_page 打开结果里的 URL。\n" +
    "注意：结果只是参考资料，引用时请说明来源，不要把摘要当成确定事实。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "搜索词，1~128 字符；支持 site:、-site:、引号等语法",
      },
      count: {
        type: "integer",
        description: "返回条数，1~50，默认 10。需要更多候选时调大",
      },
      oriQuestion: {
        type: "string",
        description:
          "触发这次搜索的用户原始问题（1~128 字符）。填上能让搜索更好地理解意图，通常就填用户那句话",
      },
      needContent: {
        type: "boolean",
        description:
          "是否一并返回网页正文（默认 false）。只有确定要通读结果时才开，正文很占 token",
      },
    },
    required: ["query"],
  },
  requiresApproval: false,
  execute: async (args): Promise<ToolResult> => {
    const { query, count, oriQuestion, needContent } = args as {
      query?: string;
      count?: number;
      oriQuestion?: string;
      needContent?: boolean;
    };
    const q = String(query ?? "").trim();
    if (!q) return { success: false, output: "", error: "query 必填" };
    // 接口对长度是硬限制（<=128），先截断避免整次调用因参数非法失败
    const safeQuery = q.slice(0, 128);
    const safeCount = Math.min(50, Math.max(1, Number(count) || config.web.defaultCount));

    try {
      const payload = (await postJson("search", {
        query: safeQuery,
        count: safeCount,
        ori_question: oriQuestion ? String(oriQuestion).slice(0, 128) : null,
        localization: "",
        need_content: needContent === true,
      })) as { results?: WebSearchResult[] };

      // need_content 的正文可能很长，逐条截断免得撑爆上下文
      const results = (payload?.results ?? []).map((r) => ({
        ...r,
        content: r.content ? r.content.slice(0, MAX_SEARCH_CONTENT_CHARS) : "",
      }));
      return { success: true, output: formatSearchResults(safeQuery, { results }) };
    } catch (err) {
      return {
        success: false,
        output: "",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
};

export const webReadPageTool: ToolDef = {
  name: "web_read_page",
  description:
    "抓取指定网页，返回页面标题与 Markdown 格式的正文。\n" +
    "与 WebFetch 的区别：这个走 DeepSeek 的抓取服务，能处理 JavaScript 渲染的页面，" +
    "输出也是干净的 Markdown（保留标题、列表、代码块）；WebFetch 只是直接 HTTP 拉取，" +
    "对动态页面常常拿不到内容，但不需要联网额度。\n" +
    "用法：先用 web_search 拿到 URL，或用户直接给了网址。\n" +
    "正文过长会被截断并标注，需要更多内容时优先找更具体的页面而不是反复重试。",
  parameters: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "要抓取的网页地址，必须是含 host 的 http/https URL",
      },
    },
    required: ["url"],
  },
  requiresApproval: false,
  execute: async (args): Promise<ToolResult> => {
    const { url } = args as { url?: string };
    const raw = String(url ?? "").trim();
    if (!raw) return { success: false, output: "", error: "url 必填" };

    // 先本地校验，避免把明显不合法的地址发出去浪费一次调用
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return { success: false, output: "", error: `不是合法的 URL：${raw}` };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { success: false, output: "", error: `只支持 http/https：${parsed.protocol}` };
    }

    try {
      const payload = (await postJson("fetch", { url: parsed.href })) as {
        title?: string;
        content?: string;
      };
      const title = (payload?.title ?? "").trim();
      const content = String(payload?.content ?? "");
      if (!content.trim()) {
        return { success: true, output: `# ${title || parsed.href}\n\n（页面没有可读正文，可能是空页或被拦截）` };
      }
      const truncated =
        content.length > MAX_PAGE_CHARS
          ? content.slice(0, MAX_PAGE_CHARS) +
            `\n\n…（正文已截断，原始长度约 ${content.length} 字符）`
          : content;
      return { success: true, output: `# ${title || parsed.href}\n\n来源：${parsed.href}\n\n${truncated}` };
    } catch (err) {
      return {
        success: false,
        output: "",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
};
