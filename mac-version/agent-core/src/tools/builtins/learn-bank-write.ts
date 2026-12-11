/**
 * study 模式的题库写入工具
 *
 * 所有写入都经 host RPC 落回主进程的 SQLite。requiresApproval=false：
 * study 模式的用户意图本身就是「整理题库」，逐条审批会打断学习节奏；
 * 破坏性操作（bank_delete_question）也在工具描述里要求先向用户确认。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

export const bankAddFolderTool: ToolDef = {
  name: "bank_add_folder",
  description:
    "在题库里新建一个文件夹。parentId 省略或传 null 表示建在根级。返回新文件夹的 id。",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "文件夹名称" },
      parentId: { type: "integer", description: "父文件夹 id；根级传 null" },
    },
    required: ["name"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { name, parentId } = args as { name?: string; parentId?: number | null };
    if (!name || !name.trim()) {
      return { success: false, output: "", error: "name is required" };
    }
    const res = (await hostRequest("learn/bank/folder/add", {
      name: name.trim(),
      parent_id: parentId ?? null,
    })) as any;
    return { success: true, output: `已创建文件夹「${name.trim()}」，id=${res?.id}` };
  },
};

export const bankAddQuestionTool: ToolDef = {
  name: "bank_add_question",
  description:
    "往题库里新增一道题。\n" +
    "folderId 指定目标文件夹；也可以只给 folderName —— 同名文件夹不存在时会自动创建。\n" +
    "options 必须是 JSON 字符串数组，元素形如 {\"label\":\"A\",\"text\":\"选项内容\"}；简答题把 options 留空。\n" +
    "返回新题目的 id。",
  parameters: {
    type: "object",
    properties: {
      questionText: { type: "string", description: "题干" },
      questionType: { type: "string", description: "\"choice\" 或 \"text\"（默认 text）" },
      folderId: { type: "integer", description: "目标文件夹 id" },
      folderName: { type: "string", description: "目标文件夹名称（folderId 缺省时使用，不存在则自动创建）" },
      options: { type: "string", description: "选项的 JSON 数组字符串" },
      answer: { type: "string", description: "答案（选择题一般填选项字母，如 A）" },
      explanation: { type: "string", description: "解析" },
    },
    required: ["questionText"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { questionText, questionType, folderId, folderName, options, answer, explanation } =
      args as Record<string, any>;
    if (!questionText || !String(questionText).trim()) {
      return { success: false, output: "", error: "questionText is required" };
    }
    const res = (await hostRequest("learn/bank/add", {
      folder_id: folderId ?? null,
      folder_name: folderName ?? null,
      question_type: questionType ?? "text",
      question_text: String(questionText),
      options: options ?? null,
      answer: answer ?? null,
      explanation: explanation ?? null,
    })) as any;
    return {
      success: true,
      output: `已新增题目，id=${res?.id}（folder_id=${res?.folder_id}）`,
    };
  },
};

export const bankUpdateQuestionTool: ToolDef = {
  name: "bank_update_question",
  description:
    "修改题库里已有的题目。只传需要改的字段，其余保持不变。\n" +
    "options 为 JSON 数组字符串 {\"label\",\"text\"}。修改前建议先 bank_get_question 确认当前内容。",
  parameters: {
    type: "object",
    properties: {
      questionId: { type: "integer", description: "题目 id" },
      questionText: { type: "string", description: "新的题干" },
      questionType: { type: "string", description: "\"choice\" 或 \"text\"" },
      options: { type: "string", description: "新的选项 JSON 数组字符串" },
      answer: { type: "string", description: "新的答案" },
      explanation: { type: "string", description: "新的解析" },
    },
    required: ["questionId"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { questionId, questionText, questionType, options, answer, explanation } =
      args as Record<string, any>;
    const id = Number(questionId);
    if (!Number.isFinite(id)) {
      return { success: false, output: "", error: "questionId must be an integer" };
    }
    try {
      const res = (await hostRequest("learn/bank/update", {
        id,
        question_text: questionText,
        question_type: questionType,
        options,
        answer,
        explanation,
      })) as any;
      const q = res?.question;
      return {
        success: true,
        output: `已更新题目 #${id}。当前题干：${q?.question_text ?? "(未知)"}`,
      };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

export const bankDeleteQuestionTool: ToolDef = {
  name: "bank_delete_question",
  description:
    "从题库删除一道题（不可恢复）。\n" +
    "调用前必须先用 bank_get_question 读出题干并向用户口头确认，得到肯定答复后再删除。",
  parameters: {
    type: "object",
    properties: {
      questionId: { type: "integer", description: "题目 id" },
    },
    required: ["questionId"],
  },
  requiresApproval: true,
  execute: async (args) => {
    const { questionId } = args as { questionId?: number };
    const id = Number(questionId);
    if (!Number.isFinite(id)) {
      return { success: false, output: "", error: "questionId must be an integer" };
    }
    try {
      await hostRequest("learn/bank/delete", { id });
      return { success: true, output: `已删除题目 #${id}` };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};

export const saveExplanationTool: ToolDef = {
  name: "save_explanation",
  description:
    "把解析写回题库中某道题。\n" +
    "mode=\"overwrite\" 整段替换原解析；mode=\"append\" 追加到原解析末尾（用空行分隔）。\n" +
    "在用户选择「写回覆盖解析」或「写回到解析末尾」时调用；写完简要告知用户已保存。",
  parameters: {
    type: "object",
    properties: {
      questionId: { type: "integer", description: "题目 id" },
      content: { type: "string", description: "要写入的解析内容（Markdown）" },
      mode: { type: "string", description: "\"overwrite\"（默认）或 \"append\"" },
    },
    required: ["questionId", "content"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { questionId, content, mode } = args as Record<string, any>;
    const id = Number(questionId);
    if (!Number.isFinite(id)) {
      return { success: false, output: "", error: "questionId must be an integer" };
    }
    if (!content || !String(content).trim()) {
      return { success: false, output: "", error: "content is required" };
    }
    const normalizedMode = mode === "append" ? "append" : "overwrite";
    try {
      const res = (await hostRequest("learn/bank/saveExplanation", {
        id,
        content: String(content),
        mode: normalizedMode,
      })) as any;
      return {
        success: true,
        output:
          normalizedMode === "append"
            ? `已把解析追加到题目 #${id} 末尾（当前解析长度 ${(res?.explanation ?? "").length} 字符）`
            : `已用新内容覆盖题目 #${id} 的解析（当前解析长度 ${(res?.explanation ?? "").length} 字符）`,
      };
    } catch (e) {
      return { success: false, output: "", error: e instanceof Error ? e.message : String(e) };
    }
  },
};
