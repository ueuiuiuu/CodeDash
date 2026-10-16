/**
 * 只读的对话转录视图
 *
 * 用途：在一个会话集里点开某个会话，看它**到底聊了什么** —— 用户每一轮发了什么、
 * Agent 回了什么、用了哪些工具，以及自动推进时裁判的判定与它写的下一条指令。
 *
 * 为什么是只读的：这里看的是"已经跑完的一次会话"，不是聊天入口。
 * 要接着聊就去 UDash 的会话里打开它；要看每一步的原始输入输出就点「在追踪中查看」。
 *
 * 为什么按"轮"渲染而不是把消息拉平：一次会话的轮次边界是**有意义的**
 * （前 N 轮是数据集里写好的输入，之后是自动推进生成的），拉平之后就看不出来了。
 * 轮次数据来自 agent-core 的 `session/history`（它同时返回 turns 与扁平 messages，
 * 这里用 turns）。
 */

import { useMemo } from "react";

import type { RunProgressEntry } from "../../store/langfuse-types";
import { Badge, EmptyState, cn, formatDuration } from "../ui-kit";
import MarkdownView from "../../components/MarkdownView";

export type RawMessage = {
  role?: string;
  content?: unknown;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> | null;
  tool_call_id?: string;
};

export type RawTurn = { id?: string; timestamp?: number; messages?: RawMessage[] };

/** 消息内容可能是纯文本，也可能是多模态分块数组；只取文本部分 */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        const part = p as { type?: string; text?: string } | null;
        return part?.type === "text" ? (part.text ?? "") : "";
      })
      .join("\n");
  }
  return content === null || content === undefined ? "" : JSON.stringify(content, null, 2);
}

/** 一行工具调用：名字 + 参数摘要 */
function ToolCallRow({ name, args }: { name: string; args?: string }) {
  const summary = useMemo(() => {
    const s = String(args ?? "").replace(/\s+/g, " ").trim();
    if (!s || s === "{}") return "";
    return s.length > 90 ? s.slice(0, 90) + "…" : s;
  }, [args]);
  return (
    <div className="flex items-baseline gap-2 rounded border border-border/70 bg-card/60 px-2 py-1 text-[11px]">
      <span className="shrink-0 text-muted-foreground">🔧</span>
      <span className="shrink-0 font-medium text-foreground">{name || "工具"}</span>
      {summary ? <span className="truncate text-muted-foreground">{summary}</span> : null}
    </div>
  );
}

function ToolResultRow({ text }: { text: string }) {
  const short = text.trim().length > 240 ? text.trim().slice(0, 240) + "…" : text.trim();
  return (
    <details className="rounded border border-border/60 bg-muted/30 px-2 py-1 text-[11px]">
      <summary className="cursor-pointer text-muted-foreground">
        工具返回（{text.length} 字符）
      </summary>
      <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words text-[11px] text-foreground-secondary">
        {short}
      </pre>
    </details>
  );
}

export default function Transcript({
  turns,
  progress,
}: {
  turns: RawTurn[];
  /** 与轮次一一对应的推进记录（导入的会话没有这个） */
  progress: RunProgressEntry[];
}) {
  if (turns.length === 0) {
    return (
      <EmptyState
        title="这个会话没有对话内容"
        description="它可能还没执行过，或者会话记录已经被清理。执行完一轮后再来看。"
      />
    );
  }

  // 推进记录按"轮号"索引，而不是按数组下标：
  // 同一轮可能产生两条记录（一条记消息与产出、一条记裁判判定），
  // 用下标去对轮次会错位。
  const entryByTurn = new Map<number, { preset?: boolean; elapsedMs?: number }>();
  const judgeByTurn = new Map<number, RunProgressEntry["judge"]>();
  for (const p of progress) {
    if (typeof p.turn !== "number") continue;
    if (p.message !== undefined) entryByTurn.set(p.turn, p);
    if (p.judge) judgeByTurn.set(p.turn, p.judge);
  }

  return (
    <div className="flex flex-col gap-5">
      {turns.map((turn, turnIndex) => {
        const messages = Array.isArray(turn?.messages) ? turn.messages : [];
        const turnNo = turnIndex + 1;
        // 这一轮的输入是数据集里写好的，还是自动推进时裁判写的？
        // 老记录里没有 preset 字段，那就只说"第 N 轮"，不瞎猜。
        const entry = entryByTurn.get(turnNo);
        const fromPreset = entry?.preset;
        const judge = judgeByTurn.get(turnNo);

        // tool_call_id → 工具名，用来给"工具返回"标上是谁的返回
        const nameByCallId = new Map<string, string>();
        for (const m of messages) {
          for (const tc of m.tool_calls ?? []) {
            if (tc?.id) nameByCallId.set(tc.id, tc.function?.name ?? "");
          }
        }

        return (
          <div key={turn.id ?? turnIndex} className="flex flex-col gap-2">
            {/* 轮次标记：把"谁发的"说清楚 */}
            <div className="flex items-center gap-2">
              <Badge tone={fromPreset === false ? "info" : "neutral"}>
                第 {turnIndex + 1} 轮
                {fromPreset === false ? " · 自动推进" : fromPreset === true ? " · 你写的输入" : ""}
              </Badge>
              {entry?.elapsedMs ? (
                <span className="text-[11px] text-muted-foreground">{formatDuration(entry.elapsedMs)}</span>
              ) : null}
            </div>

            {messages.map((m, mi) => {
              if (m?.role === "system") return null;

              if (m?.role === "user") {
                const text = contentText(m.content);
                if (!text.trim()) return null;
                return (
                  <div key={mi} className="flex justify-end">
                    <div className="max-w-[80%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-[13px] leading-relaxed text-primary-foreground">
                      {text}
                    </div>
                  </div>
                );
              }

              if (m?.role === "tool") {
                const name = m.tool_call_id ? nameByCallId.get(m.tool_call_id) : undefined;
                return (
                  <div key={mi} className="flex flex-col gap-1">
                    {name ? <ToolCallRow name={name} args="" /> : null}
                    <ToolResultRow text={contentText(m.content)} />
                  </div>
                );
              }

              if (m?.role === "assistant") {
                const text = contentText(m.content);
                const calls = m.tool_calls ?? [];
                if (!text.trim() && calls.length === 0) return null;
                return (
                  <div key={mi} className="flex flex-col gap-1.5">
                    {calls.length > 0 ? (
                      <details className="flex flex-col gap-1">
                        <summary className="cursor-pointer text-[11px] text-muted-foreground">
                          调用了 {calls.length} 个工具
                        </summary>
                        <div className="mt-1 flex flex-col gap-1">
                          {calls.map((tc, ci) => (
                            <ToolCallRow
                              key={tc.id ?? ci}
                              name={tc.function?.name ?? ""}
                              args={tc.function?.arguments}
                            />
                          ))}
                        </div>
                      </details>
                    ) : null}
                    {text.trim() ? (
                      <div
                        className={cn(
                          "rounded-lg border border-border bg-card/60 px-3 py-2",
                          "text-[13px] leading-relaxed text-foreground",
                          "[&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6",
                        )}
                      >
                        <MarkdownView content={text} />
                      </div>
                    ) : null}
                  </div>
                );
              }

              return null;
            })}

            {/* 裁判的判定：不在对话里（它不进会话），但对"为什么继续/为什么停"最有用 */}
            {judge ? (
              <div
                className={cn(
                  "rounded-md border px-3 py-2 text-[11px]",
                  judge.done
                    ? "border-border bg-light-green/20"
                    : judge.error
                      ? "border-destructive/40 bg-destructive/10"
                      : "border-border bg-muted/40",
                )}
              >
                <Badge tone={judge.done ? "success" : judge.error ? "danger" : "warning"}>
                  {judge.done ? "裁判：目标已达成" : judge.error ? "裁判调用失败" : "裁判：继续"}
                </Badge>
                {judge.reason ? <span className="ml-2 text-muted-foreground">{judge.reason}</span> : null}
                {judge.nextMessage ? (
                  <div className="mt-1 text-muted-foreground">
                    它写的下一条指令会在下一轮发出去：{judge.nextMessage.slice(0, 200)}
                  </div>
                ) : null}
                {judge.error ? <div className="mt-1 text-destructive">{judge.error}</div> : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
