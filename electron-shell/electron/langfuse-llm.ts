/**
 * 主进程侧的 LLM 调用器（供评测引擎使用）
 *
 * 为什么自己写而不是复用 agent-core 的 LlmClient：
 *   - 评测跑在 Electron 主进程（它持有 SQLite 句柄，也离面板最近），
 *     调 agent-core 需要为此新增一整套跨进程接口，为一个"发一条消息取一段 JSON"
 *     的需求不值得。
 *   - 评测不需要工具调用、多轮循环、上下文压缩，这些正是 LlmClient 的主要复杂度。
 * 所以这里只用 fetch 直连 OpenAI 兼容的 /chat/completions，约 100 行。
 *
 * 与 agent-core 的 LlmClient 保持一致的协议假设：OpenAI 兼容（Bearer 鉴权 +
 * messages 数组 + choices[0].message.content），这样用户已经配好的第三方网关能直接用。
 */

export type LlmConnection = {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 额外的请求体字段，如 temperature / top_p */
  params?: Record<string, unknown>;
};

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type LlmCallResult = {
  /** 模型返回的原始文本内容 */
  text: string;
  /** 从文本里解析出的 JSON（若要求结构化输出） */
  json?: unknown;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  latencyMs: number;
  /** 实际请求的 URL 与模型，便于排查"配错了地址"这类问题 */
  requestUrl: string;
};

export type LlmCallError = {
  message: string;
  status?: number;
  /** 服务端返回的原始内容片段，排错时比"请求失败"有用得多 */
  body?: string;
};

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith(path) ? base : base + path;
}

/**
 * 发一条聊天请求。
 *
 * 结构化输出策略（按可靠性从高到低尝试，不做多轮重试）：
 *   1. 带 `response_format: { type: "json_schema" }` 请求 —— 支持它的服务端会
 *      强制模型输出符合 schema 的 JSON。
 *   2. 若服务端报 400（不支持该字段），退回到"提示词里要求 JSON + 正则抠 JSON"。
 *
 * 之所以不在第一次失败后无限重试：评测是批量跑的，让一次失败快速落定为
 * "这条评测失败"比卡住整批更有用。
 */
export async function chatCompletion(
  conn: LlmConnection,
  messages: ChatMessage[],
  opts: {
    /** 要求模型返回符合此 JSON Schema 的对象 */
    jsonSchema?: { name: string; schema: Record<string, unknown>; description?: string };
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  } = {},
): Promise<LlmCallResult> {
  const url = joinUrl(conn.baseUrl, "/chat/completions");
  const startedAt = Date.now();

  const baseBody: Record<string, unknown> = {
    model: conn.model,
    messages,
    temperature: opts.temperature ?? conn.params?.temperature ?? 0,
    ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    ...(conn.params ?? {}),
  };

  const bodyWithSchema: Record<string, unknown> = opts.jsonSchema
    ? {
        ...baseBody,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: opts.jsonSchema.name,
            schema: opts.jsonSchema.schema,
            ...(opts.jsonSchema.description
              ? { description: opts.jsonSchema.description }
              : {}),
          },
        },
      }
    : baseBody;

  const send = async (body: Record<string, unknown>) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${conn.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    const raw = await res.text();
    return { res, raw };
  };

  let first = await send(bodyWithSchema);

  // 服务端不支持 response_format 时退回不带 schema 的请求
  if (!first.res.ok && opts.jsonSchema && first.res.status === 400) {
    first = await send(baseBody);
  }

  if (!first.res.ok) {
    const err: LlmCallError = {
      message: `LLM 请求失败 (HTTP ${first.res.status})`,
      status: first.res.status,
      body: first.raw.slice(0, 800),
    };
    throw Object.assign(new Error(err.message), err);
  }

  let payload: any;
  try {
    payload = JSON.parse(first.raw);
  } catch {
    throw new Error(`LLM 返回的不是 JSON 响应体：${first.raw.slice(0, 300)}`);
  }

  const text: string = payload?.choices?.[0]?.message?.content ?? "";
  if (!text) {
    // 有些服务端把内容放在 reasoning_content，或把错误放在 message 里
    const alt = payload?.choices?.[0]?.message?.reasoning_content;
    if (alt) {
      throw new Error(
        "模型只返回了 reasoning_content，没有正文内容。若是思考型模型，请确认它支持结构化输出，或换用非思考模型做裁判。",
      );
    }
    throw new Error("LLM 返回内容为空");
  }

  const usage = payload?.usage
    ? {
        promptTokens: payload.usage.prompt_tokens,
        completionTokens: payload.usage.completion_tokens,
        totalTokens: payload.usage.total_tokens,
      }
    : undefined;

  const result: LlmCallResult = {
    text,
    usage,
    latencyMs: Date.now() - startedAt,
    requestUrl: url,
  };

  if (opts.jsonSchema) {
    result.json = extractJson(text);
    if (result.json === undefined) {
      throw new Error(`模型返回的内容里找不到 JSON：${text.slice(0, 300)}`);
    }
  }

  return result;
}

/**
 * 从模型输出里抠出 JSON。
 *
 * 即便请求里带了 response_format，也不保证所有服务端都严格遵循（第三方网关
 * 常常直接忽略该字段）。常见形态有三种，按可靠性依次尝试：
 *   1. 整体就是 JSON
 *   2. 被 ```json ... ``` 包起来
 *   3. 混杂在说明文字里的第一个平衡的 { ... } 或 [ ... ]
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();

  const tryParse = (s: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(s) };
    } catch {
      return { ok: false };
    }
  };

  const direct = tryParse(trimmed);
  if (direct.ok) return direct.value;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) {
    const inner = tryParse(fenced[1].trim());
    if (inner.ok) return inner.value;
  }

  // 扫描出第一个配平的括号块（要考虑字符串里的括号）
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = trimmed.indexOf(open);
    if (start < 0) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          const candidate = tryParse(trimmed.slice(start, i + 1));
          if (candidate.ok) return candidate.value;
          break;
        }
      }
    }
  }

  return undefined;
}

/** 用更宽松的提示词再要一次 JSON（不带 response_format 的服务端更适用） */
export function withJsonInstruction(messages: ChatMessage[], schemaHint: string): ChatMessage[] {
  const instruction =
    `严格只输出一个 JSON 对象，不要有任何解释文字或 Markdown 代码块标记。\n` +
    `JSON 的字段与类型必须符合下面的约束：\n${schemaHint}`;
  const first = messages[0];
  if (first?.role === "system") {
    return [{ ...first, content: `${first.content}\n\n${instruction}` }, ...messages.slice(1)];
  }
  return [{ role: "system", content: instruction }, ...messages];
}
