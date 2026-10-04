/**
 * study 模式的「显示提取产物」工具
 *
 * 主进程把它写进 learn_artifacts 表，并在中间区域打开 learn://artifact/<id> 窗口。
 * 这是替代 Knowing「问题预览」面板的部分：产物有真实 id，可反复打开、可保存到题库。
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

export const showArtifactTool: ToolDef = {
  name: "show_artifact",
  description:
    "在中间区域打开一个提取产物窗口，展示你从资料里整理出来的内容。\n" +
    "format=\"markdown\"：content 是 Markdown 正文（提纲、总结、知识点梳理）。\n" +
    "format=\"questions\"：content 必须是 JSON 数组字符串，元素形如 " +
    "{\"question_text\":\"题干\",\"question_type\":\"choice\",\"options\":[{\"label\":\"A\",\"text\":\"...\"}],\"answer\":\"A\",\"explanation\":\"...\"}；" +
    "question_type 只支持 \"choice\"（有 options，选项数量按题型需要来，不必凑四个）与 \"text\"（填空/简答/提示性问题，options 留空）；" +
    "判断题写成 choice + options [{\"label\":\"A\",\"text\":\"正确\"},{\"label\":\"B\",\"text\":\"错误\"}]。" +
    "题型组合与题量应当已经用 ask_user 和用户确认过；" +
    "窗口里会出现「保存到题库」按钮，用户可一键入库。\n" +
    "调用后简要告诉用户产物已打开，不要复述全部内容。",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "产物标题，会显示为窗口标签" },
      format: { type: "string", description: "\"markdown\"（默认）或 \"questions\"" },
      content: { type: "string", description: "产物内容；questions 格式时是题目 JSON 数组字符串" },
    },
    required: ["title", "content"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const { title, format, content } = args as Record<string, any>;
    if (!content || !String(content).trim()) {
      return { success: false, output: "", error: "content is required" };
    }
    const normalizedFormat = format === "questions" ? "questions" : "markdown";

    // questions 格式做一次轻量校验，尽早发现模型给出的非法 JSON
    if (normalizedFormat === "questions") {
      const trimmed = String(content).trim();
      if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) {
        return {
          success: false,
          output: "",
          error:
            "format=\"questions\" 时 content 必须是 JSON 数组字符串。请重新整理成数组后再调用。",
        };
      }
      try {
        const parsed = JSON.parse(trimmed);
        const list = Array.isArray(parsed) ? parsed : parsed?.questions;
        if (!Array.isArray(list) || list.length === 0) {
          return {
            success: false,
            output: "",
            error: "content 解析后不是非空数组，请检查格式。",
          };
        }
      } catch (e) {
        return {
          success: false,
          output: "",
          error: `content 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`,
        };
      }
    }

    const res = (await hostRequest("learn/artifact/show", {
      title: String(title ?? "提取产物"),
      format: normalizedFormat,
      content: String(content),
    })) as any;
    return {
      success: true,
      output:
        normalizedFormat === "questions"
          ? `已在中间区域打开提取产物「${title}」（id=${res?.id}），用户可在窗口里一键保存到题库。`
          : `已在中间区域打开提取产物「${title}」（id=${res?.id}）。`,
    };
  },
};
