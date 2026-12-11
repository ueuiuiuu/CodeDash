/**
 * SSE 流解析器
 *
 * 解析 OpenAI 兼容的 chat completions SSE 流，
 * 提取 <thinking> 标签、文本 delta、tool_calls 增量，
 * 并通过回调 emit 类型化 StreamEvent。
 */

import type { StreamEvent, ToolCall } from "../types.js";

export type StreamCallback = (event: StreamEvent) => void;

export class SseParser {
  #onEvent: StreamCallback;
  #buffer = "";
  #currentText = "";
  #currentThinking = "";
  #insideThinking = false;
  #toolCalls = new Map<number, ToolCallAccum>();
  #finishedChunks = new Set<string>();
  #done = false;
  /**
   * 流里的 token 用量。
   *
   * 只有在请求体显式带 `stream_options: { include_usage: true }` 时服务端才会发，
   * 且通常是**最后一个 chunk**，形态是 `{ choices: [], usage: {...} }` ——
   * 注意 choices 是空数组，所以必须在取 choices[0] 之前的代码路径里处理，
   * 否则会被 `if (!choice) return` 直接丢掉。
   */
  #usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null = null;

  constructor(onEvent: StreamCallback) {
    this.#onEvent = onEvent;
  }

  /** 本次流拿到的用量；服务端未返回时为 null */
  get usage() {
    return this.#usage;
  }

  /** 接收原始 SSE chunks，逐行解析 */
  feed(chunk: string): void {
    if (this.#done) return;
    this.#buffer += chunk;

    // SSE 标准格式: "data: ..." 行为单位，空行表示事件结束
    const lines = this.#buffer.split("\n");
    this.#buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === "data: [DONE]") {
        if (trimmed === "data: [DONE]") {
          this.#flushText();
          this.#finishToolCalls();
          this.#onEvent({ type: "done" });
          this.#done = true;
        }
        continue;
      }

      if (!trimmed.startsWith("data: ")) continue;
      const json = trimmed.slice(6);
      try {
        const parsed = JSON.parse(json);
        this.#processDelta(parsed);
      } catch {
        // 忽略解析失败的行
      }
    }
  }

  // --- private ---

  #processDelta(parsed: any): void {
    // 用量可能出现在 choices 为空的收尾 chunk 上，所以要在取 choices[0] 之前处理
    if (parsed?.usage) {
      this.#usage = {
        promptTokens: Number(parsed.usage.prompt_tokens ?? 0),
        completionTokens: Number(parsed.usage.completion_tokens ?? 0),
        totalTokens: Number(parsed.usage.total_tokens ?? 0),
      };
    }

    const choice = parsed.choices?.[0];
    if (!choice) return;

    const delta = choice.delta;
    if (!delta) return;

    // 原生 reasoning 内容 (DeepSeek-R1、o1 等模型的思考过程)
    if (delta.reasoning_content) {
      this.#onEvent({ type: "thinking_delta", content: delta.reasoning_content });
    }

    // 文本内容 (包含可能的 <thinking> 标签作为回退方案)
    if (delta.content) {
      this.#processText(delta.content);
    }

    // tool_calls 增量
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        this.#processToolCallDelta(tc);
      }
    }
  }

  #processText(text: string): void {
    this.#currentText += text;

    // 检测 <thinking> 标签边界
    while (true) {
      if (this.#insideThinking) {
        const endIdx = this.#currentText.indexOf("</thinking>");
        if (endIdx === -1) {
          // 还在 thinking 内部, 等待闭合标签
          this.#currentThinking += this.#currentText;
          this.#currentText = "";
          this.#onEvent({ type: "thinking_delta", content: this.#currentThinking.slice(-text.length) });
          break;
        }
        // 找到闭合标签
        const before = this.#currentText.slice(0, endIdx);
        const after = this.#currentText.slice(endIdx + "</thinking>".length);
        this.#currentThinking += before;
        this.#onEvent({ type: "thinking_delta", content: before }); // 最后一段
        this.#onEvent({ type: "thinking_end" });
        this.#insideThinking = false;
        this.#currentThinking = "";
        this.#currentText = after;
        // 继续处理 after 中可能的后续 <thinking>
        continue;
      } else {
        const startIdx = this.#currentText.indexOf("<thinking>");
        if (startIdx === -1) {
          // 普通文本, 直接发送
          this.#onEvent({ type: "text_delta", content: this.#currentText });
          this.#currentText = "";
          break;
        }
        // 找到开始标签
        const before = this.#currentText.slice(0, startIdx);
        if (before) {
          this.#onEvent({ type: "text_delta", content: before });
        }
        this.#onEvent({ type: "thinking_start" });
        this.#insideThinking = true;
        this.#currentText = this.#currentText.slice(startIdx + "<thinking>".length);
        // 继续循环检查是否同一批就有 </thinking>
      }
    }
  }

  #processToolCallDelta(tcDelta: any): void {
    const idx = tcDelta.index ?? 0;
    let accum = this.#toolCalls.get(idx);
    if (!accum) {
      accum = { id: "", name: "", arguments: "", emittedId: "" };
      this.#toolCalls.set(idx, accum);
    }

    if (tcDelta.id) accum.id = tcDelta.id;
    // 锁定首次发射 ID，后续增量始终用同一个 ID
    if (!accum.emittedId) {
      accum.emittedId = tcDelta.id || `pending_${idx}`;
    }
    if (tcDelta.function?.name) accum.name = tcDelta.function.name;
    if (tcDelta.function?.arguments) {
      accum.arguments += tcDelta.function.arguments;
    }

    // 增量发射：使用稳定 ID，保证下游 dedup 正确
    this.#onEvent({
      type: "tool_call",
      call: {
        id: accum.emittedId,
        type: "function",
        function: { name: accum.name, arguments: accum.arguments },
      },
    });
  }

  #flushText(): void {
    if (this.#insideThinking && this.#currentThinking) {
      if (this.#currentText) {
        this.#onEvent({ type: "thinking_delta", content: this.#currentText });
      }
      this.#onEvent({ type: "thinking_end" });
    } else if (!this.#insideThinking && this.#currentText) {
      this.#onEvent({ type: "text_delta", content: this.#currentText });
    }
    this.#currentText = "";
    this.#currentThinking = "";
  }

  #finishToolCalls(): void {
    for (const [, accum] of this.#toolCalls) {
      if (this.#finishedChunks.has(accum.emittedId)) continue;
      this.#finishedChunks.add(accum.emittedId);

      this.#onEvent({
        type: "tool_call",
        call: {
          id: accum.emittedId,
          type: "function",
          function: { name: accum.name, arguments: accum.arguments },
        },
      });
    }
  }

  reset(): void {
    this.#buffer = "";
    this.#currentText = "";
    this.#currentThinking = "";
    this.#insideThinking = false;
    this.#toolCalls.clear();
    this.#finishedChunks.clear();
    this.#done = false;
  }
}

interface ToolCallAccum {
  id: string;
  name: string;
  arguments: string;
  /** 首次发射时锁定的稳定 ID，后续增量始终用此 ID，保证 dedup 正确 */
  emittedId: string;
}