/**
 * learn 模式的领域类型（渲染进程侧）
 *
 * 与 electron/learn-db.ts 的行结构保持一致。
 */

export type LearnFolder = {
  id: number;
  name: string;
  parent_id: number | null;
  folder_type: string;
  created_at: string | null;
  question_count: number;
  child_count: number;
};

export type LearnQuestion = {
  id: number;
  folder_id: number;
  question_type: "choice" | "text" | string;
  question_text: string;
  order_index: number;
  /** JSON 字符串：[{ label, text }] */
  options: string | null;
  answer: string | null;
  explanation: string | null;
  created_at: string | null;
  updated_at: string | null;
  collection_level: number;
  mastered: number;
  times_correct: number;
  times_wrong: number;
  last_practiced_at: string | null;
};

export type LearnQuestionOption = { label: string; text: string };

/** 安全解析 options 字段 */
export function parseOptions(raw: string | null): LearnQuestionOption[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((o) => o && typeof o === "object")
      .map((o: any) => ({ label: String(o.label ?? ""), text: String(o.text ?? "") }));
  } catch {
    return [];
  }
}

export type LearnStatsSummary = {
  total_questions: number;
  total_practiced: number;
  today_count: number;
  mastered_count: number;
  collection_count: number;
};

export type LearnArtifact = {
  id: number;
  title: string;
  format: "markdown" | "questions" | string;
  content: string | null;
  created_at: string | null;
};

/** 收藏等级语义（与 Knowing 一致） */
export const COLLECTION_LEVELS = [
  { level: 3, key: "pinned", label: "置顶收藏" },
  { level: 1, key: "level1", label: "一级收藏" },
  { level: 2, key: "level2", label: "二级收藏" },
] as const;

export const COLLECTION_LEVEL_LABEL: Record<number, string> = {
  0: "未收藏",
  1: "一级收藏",
  2: "二级收藏",
  3: "置顶收藏",
};
