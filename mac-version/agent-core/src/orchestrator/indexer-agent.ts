/**
 * IndexerAgent — 后台异步索引器
 *
 * 职责:
 *  1. 缓冲主 Agent 完成的 turn
 *  2. 启发式检测任务边界
 *  3. 边界触发时调 LLM 确认 + 生成任务摘要
 *  4. 写入 TaskLayer 和 TurnLayer
 *
 * 异步运行，不阻塞主 Agent 循环。
 * 使用 setImmediate 将索引任务推迟到事件循环的空闲阶段。
 * 通过 onNotify 回调向前端推送索引进度。
 */

import type { Turn, Task, IndexingStatus } from "../types.js";
import { contentToStr } from "../types.js";
import { randomUUID } from "node:crypto";
import { config, isEmbeddingEnabled } from "../config.js";
import { detectTaskBoundary } from "./task-detector.js";
import { buildTaskSummaryPrompt } from "../context/compressor.js";
import type { LlmClient } from "../llm/client.js";
import type { TaskLayer } from "../context/task-layer.js";
import type { TurnLayer } from "../context/turn-layer.js";

export type IndexNotify = (status: IndexingStatus) => void;

export class IndexerAgent {
  #taskLayer: TaskLayer;
  #turnLayer: TurnLayer;
  #llmClient: LlmClient | null;
  #pending: Turn[] = [];
  #sessionId: string;
  #notify: IndexNotify | null;

  constructor(
    sessionId: string,
    taskLayer: TaskLayer,
    turnLayer: TurnLayer,
    llmClient?: LlmClient,
    notify?: IndexNotify,
  ) {
    this.#sessionId = sessionId;
    this.#taskLayer = taskLayer;
    this.#turnLayer = turnLayer;
    this.#llmClient = llmClient ?? null;
    this.#notify = notify ?? null;
  }

  /** 更新通知回调（用于 main-agent 在 setNotificationSender 时同步更新） */
  setNotify(notify: IndexNotify | null): void {
    this.#notify = notify;
  }

  /**
   * 异步索引一个 turn
   * 主 Agent 调用此方法后立即返回，不等待。
   */
  index(turn: Turn): void {
    this.#pending.push(turn);

    // 立即生成 turn 级压缩摘要（同步，不依赖 LLM）
    turn.compressedContent = this.#compressTurn(turn);

    // 使用 setImmediate 将处理推迟到当前事件循环之后
    setImmediate(() => this.#process());
  }

  async #process(): Promise<void> {
    this.#notify?.({ phase: "boundary_check" });

    const result = detectTaskBoundary(this.#pending);

    // LLM 模式：启发式未触发时，调 LLM 双重确认
    if (!result.isTask && config.llmTaskDetection.enabled && this.#pending.length >= 3 && this.#llmClient) {
      this.#notify?.({ phase: "llm_detect" });
      try {
        const llmResult = await this.#llmDetectBoundary(this.#pending);
        if (llmResult) {
          // LLM 判定有边界，覆盖启发式结果
          Object.assign(result, { isTask: true, reason: `LLM: ${llmResult}` });
        }
      } catch {
        // LLM 失败静默降级
      }
    }

    if (!result.isTask) {
      // 未触发边界，仅更新 TurnLayer
      for (const turn of this.#pending) {
        turn.indexed = true;
        this.#turnLayer.addTurn(turn);
      }
      // 生成 turn 嵌入向量（如果启用）
      if (isEmbeddingEnabled()) {
        this.#notify?.({ phase: "embedding" });
        try {
          const { getEmbedding } = await import("../llm/embedding.js");
          for (const turn of this.#pending) {
            const text = turn.messages
              .map((m) => `${m.role}: ${m.content}`)
              .join("\n")
              .slice(0, 5000);
            const emb = await getEmbedding(text);
            this.#turnLayer.setEmbedding(turn.id, emb);
          }
        } catch (err) {
          const backend = config.localEmbedding.enabled ? `local(${config.localEmbedding.model})` : config.embedding.enabled ? `remote(${config.embedding.model})` : "none";
          process.stderr.write(`[indexer-agent] turn embedding failed [backend=${backend}]: ${err}\n`);
        }
      }
      this.#notify?.({ phase: "done" });
      return;
    }

    // 触发边界 — 生成任务并清空缓冲区
    const taskTurns = [...this.#pending];
    this.#pending = [];

    // 先更新 TurnLayer
    for (const turn of taskTurns) {
      turn.indexed = true;
      this.#turnLayer.addTurn(turn);
    }

    // 尝试 LLM 确认 + 生成摘要
    if (this.#llmClient) {
      this.#notify?.({ phase: "summarizing" });
      try {
        const task = await this.#llmConfirm(taskTurns);
        if (task) {
          this.#taskLayer.addTask(task);
          // 关联 turn → task
          for (const turn of taskTurns) {
            turn.taskId = task.taskId;
          }
          // 生成 task + turn 嵌入向量（如果启用）
          if (isEmbeddingEnabled()) {
            this.#notify?.({ phase: "embedding" });
            try {
              const { getEmbedding } = await import("../llm/embedding.js");
              const taskEmb = await getEmbedding(task.summary);
              task.embedding = taskEmb;
              this.#taskLayer.setEmbedding(task.taskId, taskEmb);
              for (const turn of taskTurns) {
                const text = turn.messages
                  .map((m) => `${m.role}: ${m.content}`)
                  .join("\n")
                  .slice(0, 5000);
                const emb = await getEmbedding(text);
                this.#turnLayer.setEmbedding(turn.id, emb);
              }
            } catch (err) {
              const backend = config.localEmbedding.enabled ? `local(${config.localEmbedding.model})` : config.embedding.enabled ? `remote(${config.embedding.model})` : "none";
              process.stderr.write(
                `[indexer-agent] embedding failed [backend=${backend}]: ${err}\n`,
              );
            }
          }
        } else {
          // LLM 未确认边界，但启发式已触发 → 创建兜底 Task（保证 TaskLayer 不为空）
          const fallback = this.#createFallbackTask(taskTurns, result.reason);
          this.#taskLayer.addTask(fallback);
          for (const turn of taskTurns) {
            turn.taskId = fallback.taskId;
          }
        }
      } catch (err) {
        // LLM 调用失败, 用兜底 Task 保证索引不丢
        process.stderr.write(`[indexer-agent] LLM confirm failed: ${err}\n`);
        const fallback = this.#createFallbackTask(taskTurns, result.reason);
        this.#taskLayer.addTask(fallback);
        for (const turn of taskTurns) {
          turn.taskId = fallback.taskId;
        }
      }
    } else {
      // 无 LLM 客户端，直接用启发式创建 Task
      const fallback = this.#createFallbackTask(taskTurns, result.reason);
      this.#taskLayer.addTask(fallback);
      for (const turn of taskTurns) {
        turn.taskId = fallback.taskId;
      }
    }

    this.#notify?.({ phase: "done" });
  }

  /** LLM 判断是否到达任务边界 (启用 config.llmTaskDetection.enabled 时调用) */
  async #llmDetectBoundary(turns: Turn[]): Promise<string | null> {
    if (!this.#llmClient) return null;

    const turnText = turns.map((t, i) => {
      const userMsgs = t.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      const asstMsgs = t.messages.filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
      return `Turn ${i + 1}:\nUser: ${userMsgs}\nAssistant: ${asstMsgs.slice(0, config.llmTaskDetection.assistantChars)}`;
    }).join("\n\n");

    const prompt = [
      "以下是一个 AI 编程助手最近的对话记录。请判断这些 turn 是否已经构成了一个完整的编程任务。",
      "如果已经构成完整任务，返回 { \"isTask\": true, \"reason\": \"一句话说明为什么认为这是完整任务\" }",
      "如果明确认为任务还在进行中，返回 { \"isTask\": false }",
      "如果无法确定（信息不足、对话模糊），返回 { \"isTask\": false, \"uncertain\": true }",
      "",
      turnText,
      "",
      "请只输出 JSON:",
    ].join("\n");

    const resp = await this.#llmClient.chat([{ role: "user", content: prompt }]);
    try {
      const jsonMatch = contentToStr(resp.content).match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.isTask) return parsed.reason ?? "LLM detected boundary";
      return null;
    } catch {
      return null;
    }
  }

  async #llmConfirm(turns: Turn[]): Promise<Task | null> {
    if (!this.#llmClient) return null;

    const prompt = buildTaskSummaryPrompt(turns);
    const resp = await this.#llmClient.chat([
      { role: "user", content: prompt },
    ]);

    // 尝试解析 JSON
    let parsed: any;
    try {
      // 提取 JSON 块
      const jsonMatch = contentToStr(resp.content).match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      return null;
    }

    if (!parsed.isTask) return null;

    const task: Task = {
      taskId: randomUUID(),
      sessionId: this.#sessionId,
      turnRange: {
        start: turns[0]?.timestamp ?? 0,
        end: turns[turns.length - 1]?.timestamp ?? 0,
      },
      summary: parsed.summary ?? "",
      keyDecisions: parsed.keyDecisions ?? [],
      keyFiles: parsed.keyFiles ?? [],
      completionSignal: parsed.completed ? "completed" : "partial",
      createdAt: Date.now(),
    };

    return task;
  }

  /** 启发式边界触发但 LLM 确认失败时的兜底 Task — 保证 TaskLayer 始终有内容 */
  #createFallbackTask(turns: Turn[], reason: string): Task {
    // 取最后一条 user 消息作为摘要
    const lastUserMsg = [...turns].reverse()
      .flatMap(t => t.messages)
      .find(m => m.role === "user");
    const summary = lastUserMsg
      ? contentToStr(lastUserMsg.content).slice(0, 200)
      : "对话片段";
    return {
      taskId: randomUUID(),
      sessionId: this.#sessionId,
      turnRange: {
        start: turns[0]?.timestamp ?? 0,
        end: turns[turns.length - 1]?.timestamp ?? 0,
      },
      summary: `[${reason}] ${summary}`,
      keyDecisions: [],
      keyFiles: [],
      completionSignal: "partial",
      createdAt: Date.now(),
    };
  }

  /** 生成 turn 级压缩摘要（同步，纯文本提取，不调用 LLM） */
  #compressTurn(turn: Turn): string {
    const userMsg = turn.messages.find(m => m.role === "user");
    const asstMsg = turn.messages.find(m => m.role === "assistant");
    const userText = userMsg ? contentToStr(userMsg.content).slice(0, 160).replace(/\n/g, " ") : "";
    let asstSummary = "";
    if (asstMsg?.tool_calls && asstMsg.tool_calls.length > 0) {
      const names = asstMsg.tool_calls.map(t => t.function.name).join(", ");
      asstSummary = `[工具: ${names}]`;
    } else if (asstMsg) {
      asstSummary = contentToStr(asstMsg.content).slice(0, 80).replace(/\n/g, " ");
    }
    const fileChanges = turn.fileChanges?.length
      ? ` | 文件: ${turn.fileChanges.slice(0, 3).join(", ")}`
      : "";
    return `用户: ${userText}${asstSummary ? ` → ${asstSummary}` : ""}${fileChanges}`;
  }
}