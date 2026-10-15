/**
 * 追踪数据补建：把 agent-core 的会话记录转成 traces + observations
 *
 * 为什么需要：追踪采集是后加的能力。UDASH 里已经积累的会话（以及在这个能力上线前
 * 跑过的任务）没有任何追踪数据，于是在追踪视图里"点进去什么都没有"。用户会以为
 * 功能坏了，而实际是这些历史从来没有被采集过。
 *
 * 补建之后这些会话在追踪视图里可见（树、画布、评测都走同一套数据），
 * 代价是**信息量低于真实采集**：历史记录里没有 span 的起止时间、没有 token 用量、
 * 没有父子结构。所以这里的原则是：
 *
 *   1. **不编造数据**。没有的字段一律留 null，而不是填 0 或估算值。
 *      否则画布上会出现看起来很真实、其实是假的耗时与成本。
 *   2. **明确标记为重建**。每条记录带 `synthesized: true`，界面上要能说清楚
 *      "这是从会话记录重建的，不是实测"。混淆两者会让人对指标失去信任。
 *   3. **可重复执行**。ID 由会话与轮次确定性派生（uuid v5），重复补建只会覆盖同一批
 *      行，不会产生重复。
 */

import { uuidV5 } from "./langfuse-eval";
import type { ObservationInput, TraceInput } from "./langfuse-db";

/** 补建结果 */
export type BackfillRecords = {
  traces: Array<{ trace: TraceInput; observations: ObservationInput[] }>;
  /** 跳过的轮次（既没有用户输入也没有助手输出，没有可展示的内容） */
  skippedTurns: number;
};

/** 从会话与轮次确定性派生 ID，保证重复补建幂等 */
export function backfillTraceId(sessionId: string, turnIndex: number): string {
  return uuidV5(`backfill-trace|${sessionId}|${turnIndex}`);
}

function backfillObservationId(sessionId: string, turnIndex: number, kind: string, sub = 0): string {
  return uuidV5(`backfill-obs|${sessionId}|${turnIndex}|${kind}|${sub}`);
}

function textOf(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    // 多模态内容只取文本部分：历史记录里没有媒体文件可还原
    return content
      .map((part) =>
        part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
          ? String((part as { text: string }).text)
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * 把会话历史转成可落库的记录。
 *
 * 结构对应关系（历史里没有嵌套信息，只能到这个粒度）：
 *   一轮 turn          → 一条 trace + 一个根 AGENT 观测
 *   每条 assistant 消息 → 一个 GENERATION 观测（模型名无从得知，留 null）
 *   消息里的 tool_calls → 每个调用一个 TOOL 观测
 */
export function buildBackfillRecords(
  history: unknown,
  sessionId: string,
  workspaceRoot: string | null,
): BackfillRecords {
  const out: BackfillRecords = { traces: [], skippedTurns: 0 };
  if (!Array.isArray(history)) return out;

  history.forEach((rawTurn, turnIndex) => {
    const turn = rawTurn as { timestamp?: unknown; messages?: unknown } | null;
    const messages = Array.isArray(turn?.messages)
      ? (turn!.messages as Array<Record<string, unknown>>)
      : [];

    const userTexts = messages.filter((m) => m?.role === "user").map(textOf).filter(Boolean);
    const assistantMessages = messages.filter((m) => m?.role === "assistant");
    const firstUser = userTexts[0] ?? null;

    if (!firstUser && assistantMessages.length === 0) {
      // 例如只有工具消息的中间态，没有可展示的东西
      out.skippedTurns++;
      return;
    }

    const traceId = backfillTraceId(sessionId, turnIndex);
    const rootId = backfillObservationId(sessionId, turnIndex, "root");
    const startedAt = typeof turn?.timestamp === "number" ? turn.timestamp : Date.now();
    const rootOutput = assistantMessages.map(textOf).filter(Boolean).join("\n\n");

    const observations: ObservationInput[] = [
      {
        id: rootId,
        traceId,
        type: "AGENT",
        name: `第 ${turnIndex + 1} 轮`,
        startTime: startedAt,
        // 结束时间留空：历史里没有记录，填一个猜测值会让时间轴显示假的耗时
        endTime: null,
        input: firstUser !== null ? { text: firstUser } : null,
        output: rootOutput ? { text: rootOutput } : null,
        metadata: { synthesized: true, source: "session-history", turnIndex },
      },
    ];

    // 每条 assistant 消息一个 GENERATION 观测；它前面的最后一条 user 消息作为输入
    let lastUserText: string | null = firstUser;
    assistantMessages.forEach((msg, idx) => {
      const text = textOf(msg);
      const toolCalls = Array.isArray(msg.tool_calls)
        ? (msg.tool_calls as Array<Record<string, unknown>>)
        : [];

      if (text || toolCalls.length > 0) {
        observations.push({
          id: backfillObservationId(sessionId, turnIndex, "gen", idx),
          traceId,
          parentObservationId: rootId,
          type: "GENERATION",
          name: `回复 ${idx + 1}`,
          startTime: startedAt,
          endTime: null,
          // 模型名、token 用量、成本在历史里都没有记录 —— 一律留空，
          // 不用估算值顶替（那会让画布出现看似真实的假指标）
          model: null,
          input: lastUserText !== null ? { text: lastUserText } : null,
          output: text ? { text } : null,
          metadata: { synthesized: true, source: "session-history" },
        });
      }

      // 工具调用单独成观测，便于"哪个工具用得最多"这类统计
      toolCalls.forEach((call, callIdx) => {
        const fn = (call.function ?? {}) as { name?: unknown; arguments?: unknown };
        const name = typeof fn.name === "string" ? fn.name : "unknown";
        let parsedArgs: unknown = null;
        if (typeof fn.arguments === "string") {
          try {
            parsedArgs = JSON.parse(fn.arguments);
          } catch {
            parsedArgs = fn.arguments;
          }
        }
        observations.push({
          id: backfillObservationId(sessionId, turnIndex, `tool-${idx}`, callIdx),
          traceId,
          parentObservationId: rootId,
          type: "TOOL",
          name,
          startTime: startedAt,
          endTime: null,
          input: parsedArgs,
          output: null,
          toolCallNames: [name],
          metadata: { synthesized: true, source: "session-history" },
        });
      });

      if (text) lastUserText = lastUserText; // 保持"最近一条用户消息"语义，不把助手输出当输入
    });

    out.traces.push({
      trace: {
        id: traceId,
        sessionId,
        workspaceRoot,
        name: firstUser ? firstUser.slice(0, 80) : `第 ${turnIndex + 1} 轮`,
        timestamp: startedAt,
        input: firstUser !== null ? { text: firstUser } : null,
        output: rootOutput ? { text: rootOutput } : null,
        metadata: { synthesized: true, source: "session-history", turnIndex },
      },
      observations,
    });
  });

  return out;
}
