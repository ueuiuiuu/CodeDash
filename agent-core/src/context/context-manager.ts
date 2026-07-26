/**
 * 上下文管理器
 *
 * 负责:
 *   1. Token 估算与截断
 *   2. 构建 LLM 消息数组 (热窗口 + 温窗口摘要 + 冷窗口提示)
 *   3. 四级兜底压缩级联检测
 *   4. 同步模式（全 Hot）
 */

import type { Message, Turn, Task, RankedMemory } from "../types.js";
import { contentToStr } from "../types.js";
import { config } from "../config.js";
import { estimateMessageTokens } from "./tokenizer.js";
import {
  buildCompressedContext,
  buildRecallHint,
} from "./compressor.js";
import type { TaskLayer } from "./task-layer.js";

// ============================================================
// 类型
// ============================================================

/** 上下文构建结果 */
export type CtxBuildResult = {
  messages: Message[];
  /** 总 token 数（用于前端展示占比） */
  totalTokens: number;
  /** 异步模式：需要后台触发压缩的任务 */
  compressionTask?: CompressionTask;
};

/** 级联压缩任务 */
export type CompressionTask =
  | { type: "cold"; tasks: Task[]; ratio: number }
  | { type: "warm"; tasks: Task[]; ratio: number }
  | { type: "full"; turns: Turn[]; ratio: number; preserveLast: number };

/** 压缩执行回调（由 MainAgent 注入） */
export type CompressionExecutor = {
  /** 压缩 Cold 摘要到给定比例，返回 taskId → 新摘要 的映射 */
  compressCold: (tasks: Task[], ratio: number) => Promise<Map<string, string>>;
  /** 压缩 Warm 摘要到给定比例 */
  compressWarm: (tasks: Task[], ratio: number) => Promise<Map<string, string>>;
  /** 全文压缩，保留最后 N 个 turn，返回摘要文本 */
  compressFull: (turns: Turn[], ratio: number, preserveLast: number) => Promise<string>;
};

// ============================================================

export class ContextManager {
  #taskLayer: TaskLayer;
  #compressionMode: "async" | "sync" | "manual";
  #executor?: CompressionExecutor;

  /** 防止同一次级联重复触发 */
  #compressing = false;

  constructor(taskLayer: TaskLayer, compressionMode: "async" | "sync" | "manual" = "async") {
    this.#taskLayer = taskLayer;
    this.#compressionMode = compressionMode;
  }

  /** 设置压缩执行器（由 MainAgent 注入） */
  setCompressionExecutor(exec: CompressionExecutor): void {
    this.#executor = exec;
  }

  /** 更新压缩模式 */
  setCompressionMode(mode: "async" | "sync" | "manual"): void {
    this.#compressionMode = mode;
  }

  /**
   * 构建发给 LLM 的消息数组。
   *
   * @param recentTurns 最近 N 个完整 turn
   * @param allTurns 全部 turn (用于温/冷窗口)
   * @param recallResults 从 MemoryIndex 召回的片段 (可选)
   * @param systemPrompt 系统提示词
   */
  buildMessages(
    recentTurns: Turn[],
    allTurns: Turn[],
    recallResults: RankedMemory[],
    systemPrompt?: string,
  ): CtxBuildResult {
    const messages: Message[] = [];

    // 1. System prompt
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    // 2. Recall 注入 (仅 async 模式；sync/manual 用纯追加保证 DeepSeek 缓存命中)
    if (recallResults.length > 0 && this.#compressionMode === "async") {
      const recallText = recallResults
        .map(
          (r) =>
            `[相关历史] 任务: ${r.task?.summary ?? "未知"}\n${r.snippet}`,
        )
        .join("\n\n");
      messages.push({
        role: "system",
        content: `以下是从历史会话中检索到的相关上下文:\n${recallText}`,
      });
    }

    // 2.5 对话时间线 (仅 async 模式；sync/manual 用纯追加保证缓存命中)
    if (this.#compressionMode === "async") {
      const timeline = this.#buildTimeline(allTurns);
      if (timeline) {
        messages.push({ role: "system", content: timeline });
      }
    }

    // 3. 分层上下文 (异步模式) 或 跳过 (同步/窗口模式)
    if (this.#compressionMode === "async") {
      const ctx = this.#buildLayeredContext(recentTurns, allTurns);
      const ctxMsg = ctx.filter(Boolean).join("\n\n");
      if (ctxMsg) {
        messages.push({ role: "system", content: ctxMsg });
      }
    }
    // 同步模式：没有分层上下文，所有 turn 直接全量注入
    // 窗口模式：没有分层上下文，只用热窗口

    // 4. 消息注入
    let totalTokens = estimateMessageTokens(messages);
    // async 模式: 热窗口 + token 截断（有 recall + 压缩做后盾）
    // sync 模式: 全量注入，不做截断（保持附加式前缀，确保 DeepSeek 缓存命中）
    // manual 模式: 全量注入，token 截断
    const turnsToInject = this.#compressionMode === "async"
      ? recentTurns
      : allTurns;
    const skipTrim = this.#compressionMode === "sync";

    for (const turn of turnsToInject) {
      for (const msg of turn.messages) {
        messages.push(msg);
        totalTokens += estimateMessageTokens([msg]);

        if (!skipTrim && totalTokens > config.context.targetTokens) {
          const trimmed = this.#trimToTarget(messages, totalTokens);
          totalTokens = estimateMessageTokens(trimmed);
          messages.length = 0;
          messages.push(...trimmed);
          break;
        }
      }
      if (!skipTrim && totalTokens > config.context.targetTokens) break;
    }

    // 5. 级联压缩检测 (异步模式)
    let compressionTask: CompressionTask | undefined;
    if (this.#compressionMode === "async" && !this.#compressing) {
      compressionTask = this.#detectCascade(
        totalTokens,
        recentTurns,
        allTurns,
      );
    }

    // 窗口模式 / 同步模式：无压缩任务

    return {
      // sync 模式不截断，保持附加式前缀以命中 DeepSeek 缓存
      messages: this.#compressionMode === "sync"
        ? messages
        : this.#trimToTarget(messages, totalTokens),
      totalTokens,
      compressionTask,
    };
  }

  // --- private ---

  #detectCascade(
    totalTokens: number,
    recentTurns: Turn[],
    allTurns: Turn[],
  ): CompressionTask | undefined {
    const maxTokens = config.context.maxTokens;
    const recentIds = new Set(recentTurns.map((t) => t.id));
    const pct = totalTokens / maxTokens;
    const cmp = config.compression;

    // 收集 Cold 和 Warm 任务
    const coldTasks: Task[] = [];
    const warmTasks: Task[] = [];
    const processedTasks = new Set<string>();

    for (const turn of allTurns) {
      if (recentIds.has(turn.id)) continue;
      if (!turn.taskId || processedTasks.has(turn.taskId)) continue;
      processedTasks.add(turn.taskId);

      const task = this.#taskLayer.getTask(turn.taskId);
      if (!task) continue;

      const turnIndex = allTurns.indexOf(turn);
      const distanceFromEnd = allTurns.length - turnIndex;

      if (distanceFromEnd <= config.context.hotWindowTurns + config.context.warmWindowTurns) {
        warmTasks.push(task);
      } else {
        coldTasks.push(task);
      }
    }

    // 第 1-2 级：Cold 压缩
    if (pct >= cmp.cascadeAggressive && coldTasks.length > 0) {
      return { type: "cold", tasks: coldTasks, ratio: cmp.coldAggressiveRatio };
    }
    if (pct >= cmp.cascadeWarn && coldTasks.length > 0) {
      return { type: "cold", tasks: coldTasks, ratio: cmp.coldWarnRatio };
    }

    // 第 3 级：Warm 压缩
    if (pct >= cmp.cascadeWarn && warmTasks.length > 0) {
      return { type: "warm", tasks: warmTasks, ratio: cmp.warmFallbackRatio };
    }

    // 第 4 级：全文压缩
    if (pct >= cmp.cascadeWarn) {
      return {
        type: "full",
        turns: allTurns,
        ratio: cmp.fullFallbackRatio,
        preserveLast: cmp.preserveLastTurns,
      };
    }

    return undefined;
  }

  #buildTimeline(allTurns: Turn[]): string | null {
    const processedTasks = new Set<string>();
    const entries: Array<{
      task: Task;
      turnRangeStart: number;
      turnRangeEnd: number;
    }> = [];

    for (const turn of allTurns) {
      if (!turn.taskId || processedTasks.has(turn.taskId)) continue;
      const task = this.#taskLayer.getTask(turn.taskId);
      if (!task) continue;
      processedTasks.add(turn.taskId);
      entries.push({
        task,
        turnRangeStart: task.turnRange.start,
        turnRangeEnd: task.turnRange.end,
      });
    }

    if (entries.length === 0) return null;

    entries.sort((a, b) => a.turnRangeStart - b.turnRangeStart);

    const lines = entries.map((e, i) => {
      const range = e.turnRangeStart === e.turnRangeEnd
        ? `Turn ${e.turnRangeStart}`
        : `Turns ${e.turnRangeStart}~${e.turnRangeEnd}`;
      return `${i + 1}. 话题"${e.task.summary}"(${range})`;
    });

    return `[对话时间线]\n${lines.join("\n")}`;
  }

  #buildLayeredContext(recentTurns: Turn[], allTurns: Turn[]): string[] {
    const parts: string[] = [];
    const processedTasks = new Set<string>();
    const recentIds = new Set(recentTurns.map((t) => t.id));

    for (const turn of allTurns) {
      if (recentIds.has(turn.id)) continue;
      if (!turn.taskId) continue;
      if (processedTasks.has(turn.taskId)) continue;
      processedTasks.add(turn.taskId);

      const task = this.#taskLayer.getTask(turn.taskId);
      if (!task) continue;

      const turnIndex = allTurns.indexOf(turn);
      const distanceFromEnd = allTurns.length - turnIndex;

      if (distanceFromEnd <= config.context.hotWindowTurns + config.context.warmWindowTurns) {
        parts.push(buildCompressedContext(task));
      } else {
        parts.push(buildRecallHint(task));
      }
    }

    return parts;
  }

  #trimToTarget(messages: Message[], currentTokens: number): Message[] {
    const target = config.context.targetTokens;

    // 分离 system 与非 system 消息（system 始终保留）
    const systemMsgs: Message[] = [];
    const nonSystemMsgs: Message[] = [];
    for (const msg of messages) {
      if (msg.role === "system") {
        systemMsgs.push(msg);
      } else {
        nonSystemMsgs.push(msg);
      }
    }

    // 从尾部向前累加 token，直到超过预算 → 确定保留起始位置
    const budget = target - estimateMessageTokens(systemMsgs);
    let tailTokens = 0;
    let keepFrom = nonSystemMsgs.length; // 默认全丢弃
    for (let i = nonSystemMsgs.length - 1; i >= 0; i--) {
      const msgTokens = estimateMessageTokens([nonSystemMsgs[i]]);
      if (tailTokens + msgTokens > budget) {
        keepFrom = i + 1;
        break;
      }
      tailTokens += msgTokens;
      keepFrom = i;
    }

    // 收集头部被丢弃消息中的 tool_call id
    const droppedCallIds = new Set<string>();
    for (let i = 0; i < keepFrom; i++) {
      const msg = nonSystemMsgs[i];
      if (msg.role === "assistant" && msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          droppedCallIds.add(tc.id);
        }
      }
    }

    // 构建结果：system + 尾部保留部分（过滤孤立 tool 消息）
    const result = [...systemMsgs];
    for (let i = keepFrom; i < nonSystemMsgs.length; i++) {
      const msg = nonSystemMsgs[i];
      if (msg.role === "tool" && msg.tool_call_id && droppedCallIds.has(msg.tool_call_id)) {
        continue;
      }
      result.push(msg);
    }

    return result;
  }

  // ============================================================
  // 压缩执行（由 MainAgent 调用）
  // ============================================================

  /** 执行后台压缩——异步模式专用。更新 TaskLayer 中的摘要文本。 */
  async runBackgroundCompression(task: CompressionTask): Promise<void> {
    if (!this.#executor || this.#compressing) return;
    this.#compressing = true;
    try {
      if (task.type === "cold") {
        const compressed = await this.#executor.compressCold(task.tasks, task.ratio);
        for (const [taskId, newSummary] of compressed) {
          const t = this.#taskLayer.getTask(taskId);
          if (t) {
            (t as any).summary = newSummary;
          }
        }
      } else if (task.type === "warm") {
        const compressed = await this.#executor.compressWarm(task.tasks, task.ratio);
        for (const [taskId, newSummary] of compressed) {
          const t = this.#taskLayer.getTask(taskId);
          if (t) {
            (t as any).summary = newSummary;
          }
        }
      }
      // full 类型在异步模式中由第 4 级触发，也由 MainAgent 处理
    } finally {
      this.#compressing = false;
    }
  }

  /** 执行阻塞压缩——同步模式 / 异步模式第 4 级全文压缩 */
  async runBlockingCompression(task: CompressionTask): Promise<string | null> {
    if (!this.#executor) return null;
    try {
      if (task.type === "cold") {
        const compressed = await this.#executor.compressCold(task.tasks, task.ratio);
        for (const [taskId, newSummary] of compressed) {
          const t = this.#taskLayer.getTask(taskId);
          if (t) (t as any).summary = newSummary;
        }
        return null;
      } else if (task.type === "warm") {
        const compressed = await this.#executor.compressWarm(task.tasks, task.ratio);
        for (const [taskId, newSummary] of compressed) {
          const t = this.#taskLayer.getTask(taskId);
          if (t) (t as any).summary = newSummary;
        }
        return null;
      } else {
        return this.#executor.compressFull(task.turns, task.ratio, task.preserveLast);
      }
    } finally {
      this.#compressing = false;
    }
  }
}