/**
 * 提取产物 → 题库题目的容错解析
 *
 * study 模式的 show_artifact({ format: "questions" }) 由模型生成内容，格式不完全可控。
 * 这里按「越结构化越优先」的顺序尝试，全部失败则退化为「一题一行」。
 */

import type { LearnQuestionOption } from "../store/learn-types";

export type ParsedQuestion = {
  question_type: "choice" | "text";
  question_text: string;
  options: string | null;
  answer: string | null;
  explanation: string | null;
};

const OPTION_LINE_RE = /^([A-Za-z])[.、)．]\s*(.+)$/;
const ANSWER_LINE_RE = /^(?:答案|正确答案|答|Answer|ANSWER)\s*[:：]\s*(.+)$/;
const EXPLANATION_LINE_RE = /^(?:解析|解释|说明|Explanation|EXPLANATION)\s*[:：]\s*(.*)$/;

/** 自动编号标签：0→A, 1→B ... 超过 26 个则退回数字 */
function autoLabel(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
}

/** 把 options 字段（数组 / JSON 字符串 / 换行文本）统一成 JSON 字符串 */
function normalizeOptions(raw: unknown): string | null {
  if (raw == null) return null;

  let list: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("[")) {
      try {
        list = JSON.parse(trimmed);
      } catch {
        list = trimmed.split(/\r?\n/);
      }
    } else {
      list = trimmed.split(/\r?\n/);
    }
  }

  if (!Array.isArray(list)) return null;

  const options: LearnQuestionOption[] = [];
  list.forEach((item, i) => {
    if (item == null) return;
    const text = typeof item === "string" ? item.trim() : String((item as any).text ?? "").trim();
    if (!text) return;
    const label =
      typeof item === "object" && item !== null && (item as any).label
        ? String((item as any).label)
        : autoLabel(i);
    options.push({ label, text });
  });

  return options.length > 0 ? JSON.stringify(options) : null;
}

function normalizeObject(obj: Record<string, unknown>): ParsedQuestion | null {
  const text = pickString(obj, ["question_text", "question", "text", "title", "题目", "题干"]);
  if (!text) return null;

  let options = normalizeOptions(obj.options ?? obj.choices ?? obj.选项);
  const answer = pickString(obj, ["answer", "correct_answer", "correct", "答案"]);
  const explanation = pickString(obj, ["explanation", "analysis", "解析"]);
  const rawType = pickString(obj, ["question_type", "type", "题型"]) ?? "";
  const typeLower = rawType.toLowerCase();

  // 模型可能给出「判断/填空/提示性」这类具体题型；
  // 题库只区分 choice / text，所以这里做一次显式归并：
  //   判断题 → choice + 固定的「正确 / 错误」两项（缺选项时补上）
  //   填空/简答/提示性 → text
  const isJudge = typeLower.includes("judge") || rawType.includes("判断");
  const isTextLike =
    /fill|blank|prompt|short|qa/.test(typeLower) || /填空|简答|提示|问答/.test(rawType);

  let questionType: "choice" | "text";
  if (isJudge) {
    questionType = "choice";
    if (!options) {
      options = JSON.stringify([
        { label: "A", text: "正确" },
        { label: "B", text: "错误" },
      ]);
    }
  } else if (isTextLike && !options) {
    questionType = "text";
  } else {
    questionType =
      options !== null || typeLower.includes("choice") || rawType.includes("选择") ? "choice" : "text";
  }

  return {
    question_type: questionType,
    question_text: text,
    options,
    answer,
    explanation,
  };
}

/** 纯文本fallback：空行分段，每组第一行是题干，选项/答案/解析按前缀识别 */
function parsePlainText(content: string): ParsedQuestion[] {
  const groups: string[][] = [];
  let current: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (line.trim() === "") {
      if (current.length > 0) groups.push(current);
      current = [];
    } else {
      current.push(line.trim());
    }
  }
  if (current.length > 0) groups.push(current);

  const out: ParsedQuestion[] = [];
  for (const group of groups) {
    const questionLines: string[] = [];
    const options: LearnQuestionOption[] = [];
    let answer: string | null = null;
    let explanation: string | null = null;

    for (const line of group) {
      const answerMatch = line.match(ANSWER_LINE_RE);
      if (answerMatch) {
        answer = answerMatch[1].trim();
        continue;
      }
      const explanationMatch = line.match(EXPLANATION_LINE_RE);
      if (explanationMatch) {
        explanation = explanationMatch[1].trim();
        continue;
      }
      const optionMatch = line.match(OPTION_LINE_RE);
      if (optionMatch && questionLines.length > 0) {
        options.push({ label: optionMatch[1].toUpperCase(), text: optionMatch[2].trim() });
        continue;
      }
      questionLines.push(line.replace(/^\d+[.、)]\s*/, ""));
    }

    const text = questionLines.join(" ").trim();
    if (!text) continue;
    out.push({
      question_type: options.length > 0 ? "choice" : "text",
      question_text: text,
      options: options.length > 0 ? JSON.stringify(options) : null,
      answer,
      explanation,
    });
  }
  return out;
}

/**
 * 解析提取产物内容为题目列表。永不抛错；解析不出内容时返回空数组。
 */
export function parseArtifactQuestions(content: string | null | undefined): ParsedQuestion[] {
  const raw = (content ?? "").trim();
  if (!raw) return [];

  // 1) 直接是 JSON 数组 / 含 questions 字段的对象
  if (raw.startsWith("[") || raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      const list: unknown[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as any)?.questions)
          ? (parsed as any).questions
          : [];
      const out: ParsedQuestion[] = [];
      for (const item of list) {
        if (typeof item === "string") {
          if (item.trim()) {
            out.push({
              question_type: "text",
              question_text: item.trim(),
              options: null,
              answer: null,
              explanation: null,
            });
          }
          continue;
        }
        if (item && typeof item === "object") {
          const normalized = normalizeObject(item as Record<string, unknown>);
          if (normalized) out.push(normalized);
        }
      }
      if (out.length > 0) return out;
    } catch {
      // 落到纯文本解析
    }
  }

  // 2) 形如 ```json ... ``` 的围栏块
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    try {
      const parsed = JSON.parse(fence[1].trim());
      if (Array.isArray(parsed)) {
        const out = parsed
          .map((item) =>
            typeof item === "string"
              ? {
                  question_type: "text" as const,
                  question_text: item.trim(),
                  options: null,
                  answer: null,
                  explanation: null,
                }
              : item && typeof item === "object"
                ? normalizeObject(item as Record<string, unknown>)
                : null,
          )
          .filter((q): q is ParsedQuestion => q !== null);
        if (out.length > 0) return out;
      }
    } catch {
      // 落到纯文本解析
    }
  }

  // 3) 纯文本
  return parsePlainText(raw);
}
