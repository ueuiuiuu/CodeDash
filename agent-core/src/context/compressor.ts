/**
 * 摘要压缩工具
 *
 * 将多个 turn 或任务合并为简洁的摘要文本。
 */

import type { Turn, Task, Message } from "../types.js";

/** 将一批 turn 的消息内容拼接为纯文本 */
export function turnsToText(turns: Turn[]): string {
  const lines: string[] = [];
  for (const turn of turns) {
    lines.push(`--- Turn ${turn.id} ---`);
    for (const msg of turn.messages) {
      lines.push(`[${msg.role}] ${msg.content.slice(0, 500)}`);
    }
  }
  return lines.join("\n");
}

/** 生成任务摘要提示词 (发给 LLM)。要求保留关键实体词以确保 BM25 大中文字搜索可命中。 */
export function buildTaskSummaryPrompt(turns: Turn[]): string {
  const text = turnsToText(turns);
  return [
    "以下是一个 AI 编程助手的多轮交互记录。请判断这些 turn 是否构成了一个完整的编程任务。",
    "如果是，请输出摘要（任务目标、关键决策、涉及的文件、是否完成）。",
    "如果不是完整任务，请说明原因。",
    "",
    "【重要】摘要必须保留原文中出现的具体实体词：地名、路径、人名、API 名称、业务术语、具体数据值等。不得用泛化词替代（如不能将具体地址写成\"某个路径\"，不能将特定错误码写成\"某个错误\"）。这些实体词将被用于 BM25 关键词检索，丢失会导致后续召回失败。",
    "",
    "交互记录:",
    text,
    "",
    "请用以下 JSON 格式输出:",
    '{ "isTask": true/false, "summary": "（保留关键实体词的摘要）", "keyDecisions": [...], "keyFiles": [...], "completed": true/false }',
  ].join("\n");
}

/** 生成压缩后的 system message (含 taskId 引用供 expand_turn 工具使用) */
export function buildCompressedContext(task: Task): string {
  return [
    `[历史任务摘要 #${task.taskId}] ${task.summary}`,
    task.keyFiles.length > 0 ? `涉及文件: ${task.keyFiles.join(", ")}` : "",
    task.keyDecisions.length > 0 ? `关键决策: ${task.keyDecisions.join("; ")}` : "",
    `完成状态: ${task.completionSignal}`,
    `提示: 当用户询问此任务的具体内容、原话或细节时，必须调用 expand_turn(taskId="${task.taskId}") 获取完整原文后再回答。`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** 生成 recall 入口提示 (含 taskId 引用) */
export function buildRecallHint(task: Task): string {
  return [
    `（此前的"${task.summary.slice(0, 80)}"任务详情已归档。`,
    `如果需要该任务的详细上下文，调用 expand_turn(taskId="${task.taskId}") 获取原文。`,
    `摘要: ${task.summary}）`,
  ].join("\n");
}

// ============================================================
// 四级兜底级联：压缩提示词构建
// ============================================================

/** 构建 Cold 摘要二次压缩提示词（异步模式级联第 1-2 级） */
export function buildColdCondensePrompt(task: Task, ratio: number): string {
  const targetLen = Math.max(20, Math.floor(task.summary.length * ratio));
  return [
    "请将以下任务摘要极度压缩，只保留最关键的实体词和文件名。",
    `目标长度：约 ${targetLen} 个字符（原文 ${task.summary.length} 字符）。`,
    "保留：taskId、涉及的关键文件路径、核心 API 名称、重要决策结论。",
    "丢弃：过程性描述、修饰性语言、完成状态。",
    "",
    `原文: ${task.summary}`,
    `文件: ${task.keyFiles.join(", ")}`,
    `决策: ${task.keyDecisions.join("; ")}`,
    "",
    "请直接输出压缩后的 JSON: {\"taskId\": \"...\", \"summary\": \"...\", \"files\": [...], \"decisions\": [...]}",
  ].join("\n");
}

/** 构建 Warm 摘要压缩提示词（异步模式级联第 3 级） */
export function buildWarmCondensePrompt(task: Task, ratio: number): string {
  const text = buildCompressedContext(task);
  const targetLen = Math.max(50, Math.floor(text.length * ratio));
  return [
    "请将以下历史任务上下文极度压缩。",
    `目标长度：约 ${targetLen} 个字符（原文 ${text.length} 字符）。`,
    "只保留：任务目标一句话、关键文件列表、最重要的 1-2 个决策。",
    "丢弃：完成状态、expand_turn 提示、次要决策。",
    "",
    `原文: ${text}`,
    "",
    "请直接输出压缩后的字符串（非 JSON，纯文本），长度不得超过目标。",
  ].join("\n");
}

/**
 * 构建全文压缩提示词（异步模式级联第 4 级 / 同步模式阻塞压缩）
 *
 * previousSummary 是同步模式第二轮之后才会用到的：那时更早的历史已经被上一段摘要
 * 覆盖、不再以原文出现在上下文里，所以要把旧摘要一并交给模型合并，否则新摘要会把
 * 更早的信息整段丢掉。传了它，压缩的输入就只包含"旧摘要 + 上一段摘要之后的新对话"，
 * 输入规模不会随会话长度无限增长。
 */
export function buildFullCondensePrompt(
  turns: Turn[],
  ratio: number,
  preserveLast: number,
  previousSummary?: string,
): string {
  const toCompress = turns.slice(0, -preserveLast);
  const text = turnsToText(toCompress);
  const targetLen = Math.max(
    200,
    Math.floor((text.length + (previousSummary?.length ?? 0)) * ratio),
  );
  return [
    "你是一个对话上下文压缩器。请将以下 AI 编程助手的多轮对话历史压缩为高度凝练的摘要。",
    ...(previousSummary
      ? [
          "",
          "**已有的旧摘要**（覆盖比下面更早的对话）：",
          previousSummary,
          "",
          "注意：旧摘要里的信息必须合并进新摘要，不要因为它在「更早」就丢掉。",
        ]
      : []),
    "",
    "压缩规则：",
    `1. 目标长度约 ${targetLen} 字符（原文约 ${text.length} 字符，压缩到 ${Math.round(ratio * 100)}%）。`,
    "2. 必须保留：每个子任务的目标、涉及的文件路径、用户明确要求的细节。",
    "3. 可以丢弃：工具的中间输出、调试信息、试探性对话。",
    "4. 使用简洁的分点格式，每点不超过一行。",
    "5. 保留原文中的具体实体词（路径、API 名称、数值、人名等）。",
    "",
    "对话历史：",
    text,
    "",
    "请直接输出压缩后的摘要（纯文本，不要 JSON 包装）。",
  ].join("\n");
}