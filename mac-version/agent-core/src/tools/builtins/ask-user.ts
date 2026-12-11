/**
 * ask_user — 向用户提问并等待作答（选择卡片）
 *
 * 与其它工具的区别：这个工具会**阻塞**当前 turn，直到用户在聊天区的卡片上点选/填写并提交。
 * 走的是 host RPC（ui/ask）：agent-core 发请求 → 主进程把卡片推给渲染进程 → 用户作答 →
 * 主进程 resolve → 这里拿到答案，作为 tool result 交回模型。
 *
 * 设计要点：
 *   - 每题支持 single（单选）/ multi（多选）/ text（自由文本），以及 single/multi 上的「其他」补充
 *   - 答案回传给模型时同时给「人类可读摘要」和「原始 JSON」，便于模型稳定解析
 *   - 用户跳过 / 超时不属于工具错误（success 仍为 true），只在 output 里说明，
 *     避免模型把「用户没答」当成调用失败而反复重试
 */

import type { ToolDef } from "../../types.js";
import { hostRequest } from "../../ipc/host-bridge.js";

const MAX_QUESTIONS = 6;
const MAX_OPTIONS = 12;

type NormalizedOption = { id: string; label: string; description?: string };
type NormalizedQuestion = {
  id: string;
  header: string;
  question: string;
  type: "single" | "multi" | "text";
  options: NormalizedOption[];
  allowOther: boolean;
  placeholder: string;
};

type AskAnswer = { id: string; selected?: string[]; text?: string };
type AskResponse = {
  answered?: boolean;
  answers?: AskAnswer[];
  reason?: string;
};

function asText(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return "";
}

/** 默认选项标签：0→A, 1→B ... 超过 26 个退回数字 */
function autoLabel(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/** 把 LLM 给的 questions 归一化成卡片能渲染的结构；出错时返回 error 文案 */
function normalizeQuestions(
  raw: unknown,
): { questions: NormalizedQuestion[] } | { error: string } {
  let list: unknown = raw;

  // 容错：有的模型会把数组塞进 JSON 字符串，或者只给一个对象
  if (typeof list === "string") {
    const trimmed = list.trim();
    if (!trimmed) return { error: "questions 不能为空" };
    try {
      list = JSON.parse(trimmed);
    } catch (e) {
      return {
        error: `questions 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
  if (list && typeof list === "object" && !Array.isArray(list)) list = [list];
  if (!Array.isArray(list) || list.length === 0) {
    return { error: "questions 必须是非空数组" };
  }
  if (list.length > MAX_QUESTIONS) {
    return { error: `一次最多问 ${MAX_QUESTIONS} 个问题（当前 ${list.length} 个），请合并或拆成多次调用` };
  }

  const questions: NormalizedQuestion[] = [];
  const usedIds = new Set<string>();

  list.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const q = item as Record<string, unknown>;

    const question = asText(q.question) || asText(q.prompt) || asText(q.text);
    const header = asText(q.header) || asText(q.label) || asText(q.title);
    if (!question && !header) return;

    let id = asText(q.id) || asText(q.name) || `q${i + 1}`;
    while (usedIds.has(id)) id = `${id}_`;
    usedIds.add(id);

    // 选项
    const options: NormalizedOption[] = [];
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    for (const o of rawOptions.slice(0, MAX_OPTIONS)) {
      if (o == null) continue;
      if (typeof o === "string") {
        const label = o.trim();
        if (!label) continue;
        options.push({ id: autoLabel(options.length), label });
        continue;
      }
      if (typeof o === "object") {
        const oo = o as Record<string, unknown>;
        const label = asText(oo.label) || asText(oo.text) || asText(oo.title);
        if (!label) continue;
        const optId = asText(oo.id) || autoLabel(options.length);
        const description = asText(oo.description) || asText(oo.desc);
        options.push(description ? { id: optId, label, description } : { id: optId, label });
      }
    }

    const rawType = asText(q.type) || asText(q.questionType) || asText(q.mode);
    let type: NormalizedQuestion["type"];
    if (rawType === "multi" || rawType === "multiple" || rawType === "checkbox") type = "multi";
    else if (rawType === "text" || rawType === "input" || rawType === "free") type = "text";
    else if (rawType === "single" || rawType === "radio") type = "single";
    else type = options.length > 0 ? "single" : "text";

    // 没有选项却声明成 single/multi → 退化成自由文本，否则用户无从点选
    if (type !== "text" && options.length === 0) type = "text";

    const allowOther = q.allowOther === undefined && q.allow_other === undefined
      ? true
      : Boolean(q.allowOther ?? q.allow_other);

    questions.push({
      id,
      header: header || `问题 ${i + 1}`,
      question: question || header,
      type,
      options,
      // 自由文本本身就能补充，不需要额外的「其他」输入框
      allowOther: type === "text" ? false : allowOther,
      placeholder: asText(q.placeholder) || (type === "text" ? "输入你的回答…" : "其他补充（可选）"),
    });
  });

  if (questions.length === 0) {
    return { error: "questions 里没有可用的题目（每题至少要有 question 字段）" };
  }
  return { questions };
}

/** 把答案渲染成模型易读的摘要 */
function formatAnswers(raw: AskAnswer[], questions: NormalizedQuestion[]): string {
  const lines = questions.map((q) => {
    const a = raw.find((x) => x && x.id === q.id);
    const parts: string[] = [];

    const selected = Array.isArray(a?.selected) ? a!.selected! : [];
    if (selected.length > 0) {
      const labels = selected.map((sid) => {
        const opt = q.options.find((o) => o.id === sid);
        return opt ? `${opt.label}[${sid}]` : String(sid);
      });
      parts.push(labels.join("、"));
    }
    const extra = asText(a?.text);
    if (extra) parts.push(q.type === "text" ? extra : `其他：${extra}`);

    return `- ${q.header}（${q.question}）→ ${parts.length > 0 ? parts.join("；") : "（未作答）"}`;
  });
  return lines.join("\n");
}

export const askUserTool: ToolDef = {
  name: "ask_user",
  description:
    "向用户提问，并在聊天区弹出一张选择卡片，等用户作答后再继续（会阻塞当前回合）。\n" +
    "适用场景：关键信息无法从上下文/资料里推断，且猜错会导致返工 —— 例如出题前确认题型组合、题量、抽取范围与要求。\n" +
    "不适用：能从资料或历史对话里自己查到的东西；也不要用来做「是否继续」之类的确认（那种用文字说明即可）。\n" +
    "questions 每项：{id, header, question, type, options, allowOther, placeholder}\n" +
    "  - type: \"single\" 单选 / \"multi\" 多选 / \"text\" 自由文本（默认按有无 options 自动判断）\n" +
    "  - options: [{id, label, description}]，id 缺省时自动编号 A/B/C；建议给出 2-4 个选项\n" +
    "  - allowOther: 是否允许「其他」自由输入（单选/多选默认 true）\n" +
    "一次最多 6 个问题；返回值是用户的选择（含选项标签与 id），据此继续下一步。",
  parameters: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "卡片标题，例如「出题设置」「整理方式」",
      },
      questions: {
        type: "array",
        description: "1-6 个问题，会渲染在同一张卡片里，用户一次提交",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "问题标识，回传答案时用它对应，例如 types / count" },
            header: { type: "string", description: "短标签，≤8 字，显示在卡片行首" },
            question: { type: "string", description: "问题正文" },
            type: { type: "string", description: "\"single\" | \"multi\" | \"text\"" },
            options: {
              type: "array",
              description: "选项列表；type=text 时留空",
              items: {
                type: "object",
                properties: {
                  id: { type: "string", description: "选项标识，缺省自动编号 A/B/C" },
                  label: { type: "string", description: "选项文字" },
                  description: { type: "string", description: "选项补充说明（可选）" },
                },
                required: ["label"],
              },
            },
            allowOther: { type: "boolean", description: "是否允许「其他」自由输入" },
            placeholder: { type: "string", description: "输入框提示文字" },
          },
          required: ["question"],
        },
      },
    },
    required: ["questions"],
  },
  requiresApproval: false,
  execute: async (args) => {
    const normalized = normalizeQuestions(args.questions);
    if ("error" in normalized) {
      return { success: false, output: "", error: `ask_user: ${normalized.error}` };
    }
    const { questions } = normalized;
    const title = asText(args.title) || "需要你确认";

    let res: AskResponse;
    try {
      res = (await hostRequest("ui/ask", { title, questions })) as AskResponse;
    } catch (e) {
      return {
        success: true,
        output: `提问卡片未能送达用户（${e instanceof Error ? e.message : String(e)}）。请不要重复提问，按最合理的默认方式继续，并在回答里说明你的假设。`,
      };
    }

    const answers = Array.isArray(res?.answers) ? res.answers : [];
    const answered = res?.answered === true && answers.length > 0;

    if (!answered) {
      const reason =
        res?.reason === "timeout"
          ? "用户在时限内没有作答"
          : res?.reason === "no_window"
            ? "聊天窗口当前不可用"
            : "用户跳过了这次提问";
      return {
        success: true,
        output:
          `${reason}。请不要再重复提问，按最合理的默认方式继续，并在回答开头用一句话说明你采用的默认假设。`,
      };
    }

    return {
      success: true,
      output:
        `用户对「${title}」的作答：\n` +
        `${formatAnswers(answers, questions)}\n\n` +
        `原始答案(JSON)：${JSON.stringify(answers)}`,
    };
  },
};
