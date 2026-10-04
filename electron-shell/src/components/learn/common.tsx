/**
 * learn 视图的公共小工具
 */

import { useEffect, useState } from "react";
import { learnStore } from "../../store/learn";
import type { LearnQuestion } from "../../store/learn-types";

/** 订阅题库变更版本号，用于让视图在数据写入后自动刷新 */
export function useBankRevision(): number {
  const [rev, setRev] = useState(learnStore.bankRevision);
  useEffect(() => learnStore.subscribe(() => setRev(learnStore.bankRevision)), []);
  return rev;
}

export type QuestionTone = "mastered" | "pinned" | "level1" | "level2" | "none";

/** 题目状态 → 颜色语义。掌握优先于收藏级别。 */
export function questionTone(q: Pick<LearnQuestion, "mastered" | "collection_level">): QuestionTone {
  if (q.mastered) return "mastered";
  if (q.collection_level === 3) return "pinned";
  if (q.collection_level === 2) return "level2";
  if (q.collection_level === 1) return "level1";
  return "none";
}

export const TONE_LABEL: Record<QuestionTone, string> = {
  mastered: "已掌握",
  pinned: "置顶收藏",
  level2: "二级收藏",
  level1: "一级收藏",
  none: "未标记",
};

/** 一行的键值展示（统计卡片等） */
export function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="learn-stat-card">
      <div className="learn-stat-value">{value}</div>
      <div className="learn-stat-label">{label}</div>
    </div>
  );
}

/** 空状态占位 */
export function EmptyHint({ text, hint }: { text: string; hint?: string }) {
  return (
    <div className="learn-empty">
      <div>{text}</div>
      {hint && <div className="learn-empty-hint">{hint}</div>}
    </div>
  );
}
