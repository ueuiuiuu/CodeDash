/**
 * LLM 客户端 — OpenAI 兼容 HTTP + SSE streaming
 *
 * 支持:
 *   - chat completions (流式 / 非流式)
 *   - tool calling (function calling)
 *   - 自定义 baseUrl + apiKey
 *   - SSE 流解析 (调用 streaming.ts)
 */

import type { Message, ToolDef } from "../types.js";
import { config as appConfig } from "../config.js";
import { SseParser, type StreamCallback } from "./streaming.js";

export type LlmConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  temperature: number;
};

export class LlmClient {
  /** 用户显式传入的覆盖值，未设置的字段回退到全局 appConfig */
  readonly #overrides: Partial<LlmConfig>;
  #abortController: AbortController | null = null;

  constructor(cfg?: Partial<LlmConfig>) {
    this.#overrides = cfg ?? {};
  }

  /** 动态合并：优先用构造时传入的覆盖值，否则实时读取 appConfig */
  get #effectiveCfg(): LlmConfig {
    return {
      baseUrl: this.#overrides.baseUrl ?? appConfig.llm.baseUrl,
      apiKey: this.#overrides.apiKey ?? appConfig.llm.apiKey,
      model: this.#overrides.model ?? appConfig.llm.model,
      maxTokens: this.#overrides.maxTokens ?? appConfig.llm.maxTokens,
      temperature: this.#overrides.temperature ?? appConfig.llm.temperature,
    };
  }

  // ==========================================================
  // 流式调用 — 通过回调 emit 解析后的事件
  // ==========================================================

  async chatStream(
    messages: Message[],
    tools?: ToolDef[],
    onEvent?: StreamCallback,
  ): Promise<Message> {
    this.#abortController = new AbortController();
    const parser = new SseParser((event) => {
      onEvent?.(event);
    });

    const body = this.buildRequestBody(messages, tools, true);
    const url = this.#effectiveUrl();
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: this.#headers(),
        body: JSON.stringify(body),
        signal: this.#abortController.signal,
      });
    } catch (fetchErr) {
      const reason = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      const keyStatus = this.#effectiveCfg.apiKey
        ? "已配置 (长度 " + this.#effectiveCfg.apiKey.length + ")"
        : "未配置";
      throw new Error(
        `无法连接 LLM API\n` +
        `  URL: ${url}\n` +
        `  API Key: ${keyStatus}\n` +
        `  原始错误: ${reason}\n` +
        (this.#effectiveCfg.apiKey
          ? `  请检查: 1) 网络是否可访问该地址 2) Base URL 是否正确`
          : `  请检查: 1) 是否已在 Settings > Models 中配置 API Key 2) Base URL 是否正确`),
      );
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      const keyPreview = this.#effectiveCfg.apiKey
        ? this.#effectiveCfg.apiKey.slice(0, 8) + "..."
        : "(empty)";
      throw new Error(
        `LLM API 返回错误 ${response.status}\n` +
        `  URL: ${url}\n` +
        `  Key: ${keyPreview}\n` +
        `  响应: ${errText.slice(0, 300)}`,
      );
    }

    if (!response.body) {
      throw new Error("LLM API: no response body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // 按行分割，保留未完成的行
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          parser.feed(line + "\n");
        }
      }
      // 处理最后剩余数据
      if (buffer) parser.feed(buffer);
    } finally {
      reader.releaseLock();
    }

    // 从 parser 内部状态重建最终的 assistant message
    return this.#buildResponseMessage(parser);
  }

  // ==========================================================
  // 非流式调用 (用于 IndexerAgent 等不需要流式的场景)
  // ==========================================================

  async chat(messages: Message[], tools?: ToolDef[]): Promise<Message> {
    this.#abortController = new AbortController();

    const body = this.buildRequestBody(messages, tools, false);
    const url = this.#effectiveUrl();
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: this.#headers(),
        body: JSON.stringify(body),
        signal: this.#abortController.signal,
      });
    } catch (fetchErr) {
      const reason = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      const keyStatus = this.#effectiveCfg.apiKey
        ? "已配置 (长度 " + this.#effectiveCfg.apiKey.length + ")"
        : "未配置";
      throw new Error(
        `无法连接 LLM API\n` +
        `  URL: ${url}\n` +
        `  API Key: ${keyStatus}\n` +
        `  原始错误: ${reason}\n` +
        (this.#effectiveCfg.apiKey
          ? `  请检查: 1) 网络是否可访问该地址 2) Base URL 是否正确`
          : `  请检查: 1) 是否已在 Settings > Models 中配置 API Key 2) Base URL 是否正确`),
      );
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      const keyPreview = this.#effectiveCfg.apiKey
        ? this.#effectiveCfg.apiKey.slice(0, 8) + "..."
        : "(empty)";
      throw new Error(
        `LLM API 返回错误 ${response.status}\n` +
        `  URL: ${url}\n` +
        `  Key: ${keyPreview}\n` +
        `  响应: ${errText.slice(0, 300)}`,
      );
    }

    const json: any = await response.json();
    const choice = json.choices?.[0];
    if (!choice) throw new Error("LLM API: empty response");

    const msg = choice.message;
    return {
      role: "assistant",
      content: msg.content ?? "",
      tool_calls: msg.tool_calls?.map((tc: any) => ({
        id: tc.id,
        type: "function" as const,
        function: { name: tc.function.name, arguments: tc.function.arguments },
      })),
    };
  }

  /** 取消正在进行的请求 */
  abort(): void {
    this.#abortController?.abort();
    this.#abortController = null;
  }

  // --- private ---

  #effectiveUrl(): string {
    return `${this.#effectiveCfg.baseUrl}/chat/completions`;
  }

  /** 构建请求头 */
  #headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "UDash/0.1.0",
      Authorization: `Bearer ${this.#effectiveCfg.apiKey}`,
    };
    return headers;
  }

  /** 公开构建请求体 — debug 输出直接使用此方法，确保与实际发出去的请求完全一致 */
  buildRequestBody(messages: Message[], tools?: ToolDef[], stream?: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.#effectiveCfg.model,
      max_tokens: this.#effectiveCfg.maxTokens,
      temperature: this.#effectiveCfg.temperature,
      stream: stream ?? false,
      // [缓存优化] tools 放在 messages 前面，使 DeepSeek 缓存前缀包含稳定的工具定义
      tools: tools?.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      })),
      messages: messages.map((m) => {
        const out: Record<string, unknown> = { role: m.role, content: m.content };
        if (m.reasoning_content) out.reasoning_content = m.reasoning_content;
        if (m.tool_calls) {
          out.tool_calls = m.tool_calls.map((tc) => ({
            id: tc.id,
            type: tc.type,
            function: {
              name: tc.function.name,
              arguments: tc.function.arguments,
            },
          }));
        }
        if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
        return out;
      }),
    };

    if (tools && tools.length === 0) {
      delete body.tools;
    }

    return body;
  }

  /**
   * 从 SseParser 内部状态重建 assistant message。
   * 注：由于 parser 不持久存储完整内容，这里用一个 workaround —
   * 直接返回占位消息，实际内容由调用方从 onEvent 收集。
   *
   * 实际使用: main-agent.ts 在 stream 期间收集 text/tool_calls，
   * 然后自己构建 Message，不依赖这里的重建。
   */
  #buildResponseMessage(_parser: SseParser): Message {
    return {
      role: "assistant",
      content: "",
      tool_calls: [],
    };
  }
}