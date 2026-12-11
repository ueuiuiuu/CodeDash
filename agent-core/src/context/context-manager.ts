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
  | {
      type: "full";
      turns: Turn[];
      ratio: number;
      preserveLast: number;
      /** 同步模式：上一段摘要（合并进新摘要，避免丢掉更早的历史） */
      previousSummary?: string;
    };

/** 压缩执行回调（由 MainAgent 注入） */
export type CompressionExecutor = {
  /** 压缩 Cold 摘要到给定比例，返回 taskId → 新摘要 的映射 */
  compressCold: (tasks: Task[], ratio: number) => Promise<Map<string, string>>;
  /** 压缩 Warm 摘要到给定比例 */
  compressWarm: (tasks: Task[], ratio: number) => Promise<Map<string, string>>;
  /** 全文压缩，保留最后 N 个 turn，返回摘要文本 */
  compressFull: (
    turns: Turn[],
    ratio: number,
    preserveLast: number,
    previousSummary?: string,
  ) => Promise<string>;
};

/** 同步模式的压缩摘要：覆盖 turns 前 coveredTurns 轮 */
export type CtxSummary = { text: string; coveredTurns: number };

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
   * @param ctxSummary 同步模式的压缩摘要：用它替代 turns 里前面 coveredTurns 轮的原文
   */
  buildMessages(
    recentTurns: Turn[],
    allTurns: Turn[],
    recallResults: RankedMemory[],
    systemPrompt?: string,
    ctxSummary?: CtxSummary,
  ): CtxBuildResult {
    const messages: Message[] = [];

    // 1. System prompt
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    // 1.5 同步模式的压缩摘要。
    // 放在 system prompt 之后、轮次之前，是为了让 [system][摘要][未被压缩的轮次]
    // 成为一个稳定前缀：压缩之后就一路命中缓存，直到下一次越过阈值把摘要换掉为止。
    const covered = ctxSummary?.coveredTurns ?? 0;
    if (ctxSummary && covered > 0) {
      messages.push({
        role: "system",
        content:
          `[上下文压缩摘要] 以下是对更早对话的压缩总结（覆盖前 ${covered} 轮）：\n` +
          `${ctxSummary.text}\n\n` +
          `（更早的原文已不在上下文中。如果这段摘要不足以回答用户，请直接说明需要补充什么，不要凭印象编造。）`,
      });
    }

    let totalTokens = estimateMessageTokens(messages);

    // [缓存优化] 消息注入移至 variable context 之前。
    // DeepSeek 的缓存前缀从 messages[0] 开始计算。
    // 系统提示词 + 对话 turns 相对稳定（turns 从 session 加载不会变），
    // 把 recall/timeline/layered 这些每次可能变化的内容
    // 放到对话之后，使缓存前缀最大化。
    //
    // async 模式: [system] [turns(稳定)] [variable context]
    // sync  模式: [system] [摘要] [未被压缩的 turns]   (无 variable context)
    // manual 模式: [system] [turns(截断)]             (无 variable context)

    // 2. 消息注入 (稳定部分 — 前置以利用缓存)
    const turnsToInject = (
      this.#compressionMode === "async" ? recentTurns : allTurns
    ).slice(covered);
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

    // 2.5 暖窗口 turn 级压缩摘要（async 模式）
    // 热窗口外的 turn 以 [对话摘要 #turnId] 形式注入，包含 turn_id 供 expand_turn 使用。
    // 当暖窗口累计超过 warmWindowTurns 时，最旧的摘要被批量合并为一条
    // [对话摘要 #id1,#id2,...]（保持 turn_id 可展开），防止 warm 层无限制增长。
    if (this.#compressionMode === "async") {
      const warmStart = Math.max(0, allTurns.length - config.context.hotWindowTurns - config.context.warmWindowTurns);
      const warmEnd = allTurns.length - config.context.hotWindowTurns;
      const warmEntries: Array<{ id: string; content: string }> = [];
      for (let i = warmStart; i < warmEnd; i++) {
        const turn = allTurns[i];
        if (turn.compressedContent) {
          warmEntries.push({ id: turn.id.slice(0, 8), content: turn.compressedContent });
        }
      }
      if (warmEntries.length > 0) {
        const maxWarm = config.context.warmWindowTurns;
        if (warmEntries.length > maxWarm) {
          // 溢出：批量压缩最旧的，保留最新的 maxWarm 条单独
          const batchCount = warmEntries.length - maxWarm;
          const toBatch = warmEntries.slice(0, batchCount);
          const kept = warmEntries.slice(batchCount);
          if (toBatch.length > 0) {
            const batchIds = toBatch.map(e => e.id).join(",");
            const batchText = toBatch.map(e => e.content).join(" | ");
            messages.push({
              role: "system",
              content: `[对话摘要 #${batchIds}] ${batchText.slice(0, 800)}`,
            });
          }
          for (const entry of kept) {
            messages.push({
              role: "system",
              content: `[对话摘要 #${entry.id}] ${entry.content}`,
            });
          }
        } else {
          // 未溢出：所有 warm 逐条注入
          for (const entry of warmEntries) {
            messages.push({
              role: "system",
              content: `[对话摘要 #${entry.id}] ${entry.content}`,
            });
          }
        }
        totalTokens = estimateMessageTokens(messages);
      }
    }

    // 3. Variable context (变化部分 — 后置，不干扰缓存前缀)
    if (this.#compressionMode === "async") {
      // 3a. Recall 注入
      if (recallResults.length > 0) {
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
        totalTokens = estimateMessageTokens(messages);
      }

      // 3b. 对话时间线
      const timeline = this.#buildTimeline(allTurns);
      if (timeline) {
        messages.push({ role: "system", content: timeline });
        totalTokens = estimateMessageTokens(messages);
      }

      // 3c. 分层上下文
      const ctx = this.#buildLayeredContext(recentTurns, allTurns);
      const ctxMsg = ctx.filter(Boolean).join("\n\n");
      if (ctxMsg) {
        messages.push({ role: "system", content: ctxMsg });
        totalTokens = estimateMessageTokens(messages);
      }
    }
    // sync 模式：没有分层上下文，所有 turn 直接全量注入
    // manual 窗口模式：没有分层上下文，只用热窗口 + token 截断

    // 4. 级联压缩检测（手动模式不做任何压缩）
    let compressionTask: CompressionTask | undefined;
    if (this.#compressionMode !== "manual" && !this.#compressing) {
      compressionTask = this.#detectCascade(
        totalTokens,
        recentTurns,
        allTurns,
      );
    }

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

    // 同步模式：只做全文压缩。
    //
    // 为什么跳过 cold / warm 两级：那两级改的是 TaskLayer 里的任务摘要，而同步模式
    // 根本不注入任务摘要（见 buildMessages 步骤 2.5 与 3 都只对 async 生效），
    // 压了也不会让消息变短 —— 唯一能真正减小上下文的，是把轮次原文换成一段摘要。
    //
    // 阈值用 syncHotThreshold 而不是级联的 cascadeWarn：后者是给"分层注入"调的
    // （摘要本来就已经很省），同步模式是原文全量拼接，压一次的成本和收益都更大，
    // 所以留了更高的触发线。
    if (this.#compressionMode === "sync") {
      if (allTurns.length <= cmp.preserveLastTurns) return undefined;
      // 保留的那几轮自己就顶到阈值了（比如一轮里塞了几十万字符的工具输出）：
      // 这时候再怎么压前面的历史也没用 —— 摘要在保留轮次之外，仍然会超。
      // 直接放弃本次压缩，免得每一轮都白跑一次 LLM。
      const tailTokens = allTurns
        .slice(-cmp.preserveLastTurns)
        .reduce((n, t) => n + estimateMessageTokens(t.messages), 0);
      if (tailTokens >= maxTokens * cmp.syncHotThreshold) return undefined;

      return pct >= cmp.syncHotThreshold
        ? {
            type: "full",
            turns: allTurns,
            ratio: cmp.fullFallbackRatio,
            preserveLast: cmp.preserveLastTurns,
          }
        : undefined;
    }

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
        return this.#executor.compressFull(
          task.turns,
          task.ratio,
          task.preserveLast,
          task.previousSummary,
        );
      }
    } finally {
      this.#compressing = false;
    }
  }
}