/**
 * study 模式的题库只读工具
 *
 * 这些工具只在 study 模式下暴露（见 main-agent.ts 的 STUDY_TOOLS）。
 * execute 全部走 host RPC 回 Electron 主进程，由主进程操作 SQLite —— agent-core
 * 本身不直接碰磁盘/数据库，与现有设计一致。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

function formatQuestion(q: any): string {
  const lines: string[] = [];
  lines.push(`#${q.id} [${q.question_type === "choice" ? "选择题" : "简答"}] (folder_id=${q.folder_id})`);
  lines.push(q.question_text ?? "");
  if (q.options) {
    try {
      const opts = JSON.parse(q.options);
      if (Array.isArray(opts)) {
        for (const o of opts) lines.push(`  ${o.label}. ${o.text}`);
      }
    } catch {
      lines.push(`  选项: ${q.options}`);
    }
  }
  if (q.answer) lines.push(`答案: ${q.answer}`);
  if (q.explanation) lines.push(`解析: ${q.explanation}`);
  const flags: string[] = [];
  if (q.mastered) flags.push("已掌握");
  if (q.collection_level) flags.push(`收藏级别=${q.collection_level}`);
  if (q.times_correct || q.times_wrong) flags.push(`对${q.times_correct ?? 0}/错${q.times_wrong ?? 0}`);
  if (flags.length) lines.push(`状态: ${flags.join(" ")}`);
  return lines.join("\n");
}

export const bankSearchTool: ToolDef = {
  name: "bank_search",
  description:
    "在用户的题库里做关键词检索，返回最相关的题目（含题干、选项、答案、解析、掌握与收藏状态）。\n" +
    "用途：回答与用户已收藏/练习的题目相关的问题，或按主题找题。中文按 2-gram 匹配。\n" +
    "题库很大时先用它缩小范围，再用 bank_get_question 取单题完整内容。",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "检索关键词（中文或英文）" },
      topK: { type: "integer", description: "返回条数，默认 20" },
    },
    required: ["query"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { query, topK } = args as { query?: string; topK?: number };
    if (!query || !query.trim()) {
      return { success: false, output: "", error: "query is required" };
    }
    const res = (await hostRequest("learn/bank/search", { query, topK })) as any;
    const questions: any[] = res?.questions ?? [];
    if (questions.length === 0) {
      return { success: true, output: `没有匹配「${query}」的题目。` };
    }
    return {
      success: true,
      output: `匹配到 ${questions.length} 道题：\n\n${questions.map(formatQuestion).join("\n\n")}`,
    };
  },
};

export const bankGetQuestionTool: ToolDef = {
  name: "bank_get_question",
  description:
    "按题目 id 读取题库里的单道题完整内容（题干、选项、答案、解析、掌握与收藏状态）。\n" +
    "在用户「问AI」某道题、或你准备讲解/改写某道题的解析时使用。",
  parameters: {
    type: "object",
    properties: {
      questionId: { type: "integer", description: "题目 id（整数）" },
    },
    required: ["questionId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { questionId } = args as { questionId?: number };
    const id = Number(questionId);
    if (!Number.isFinite(id)) {
      return { success: false, output: "", error: "questionId must be an integer" };
    }
    try {
      const res = (await hostRequest("learn/bank/get", { id })) as any;
      return { success: true, output: formatQuestion(res?.question) };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

export const bankListFoldersTool: ToolDef = {
  name: "bank_list_folders",
  description:
    "列出题库的完整文件夹结构（id、名称、父文件夹、题目数、子夹数）。\n" +
    "在需要决定把新题目放进哪个文件夹、或向用户汇报题库结构时使用。",
  parameters: {
    type: "object",
    properties: {},
  },
  requiresApproval: false,
  execute: async () => {
    const res = (await hostRequest("learn/bank/folders")) as any;
    const folders: any[] = res?.folders ?? [];
    if (folders.length === 0) {
      return { success: true, output: "题库里还没有任何文件夹。可以用 bank_add_folder 创建。" };
    }
    const lines = folders.map(
      (f) =>
        `- id=${f.id} 「${f.name}」 parent=${f.parent_id ?? "null"} 题目数=${f.question_count ?? 0} 子夹=${f.child_count ?? 0}`,
    );
    return { success: true, output: `题库共 ${folders.length} 个文件夹：\n${lines.join("\n")}` };
  },
};
