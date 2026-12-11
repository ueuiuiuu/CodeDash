/**
 * learn://collection/<level> —— 收藏视图
 *
 * level: 3 置顶收藏 / 1 一级收藏 / 2 二级收藏 / 0 未收藏
 * 沿用 Knowing 的语义：会了 → 掌握（置顶收藏下保持不变），不会 → 收藏等级 +1。
 */

import { useCallback, useEffect, useState } from "react";
import { learnStore } from "../../store/learn";
import { openLearnDoc } from "../../store/virtual-docs";
import { COLLECTION_LEVEL_LABEL, type LearnQuestion } from "../../store/learn-types";
import { EmptyHint, questionTone, useBankRevision } from "./common";

type Props = {
  level: number;
};

export default function CollectionView({ level }: Props) {
  const rev = useBankRevision();
  const [questions, setQuestions] = useState<LearnQuestion[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    window.udash
      .learnBankByCollection(level)
      .then((rows) => {
        if (!cancelled) setQuestions(rows ?? []);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [level, rev]);

  const handleMark = useCallback(async (q: LearnQuestion, knows: boolean) => {
    await window.udash.learnPracticeRecord(q.id, knows ? "correct" : "wrong");
    await window.udash.learnPracticeMark(q.id, knows);
    learnStore.notifyBankChanged();
  }, []);

  const title = COLLECTION_LEVEL_LABEL[level] ?? "收藏";

  return (
    <div className="learn-doc">
      <div className="learn-doc-header">
        <span className="learn-doc-title">{title}</span>
        <span className="learn-toolbar-spacer" />
        <span className="learn-toolbar-hint">共 {questions.length} 题</span>
      </div>

      <div className="learn-doc-body">
        {loading ? (
          <div className="learn-empty">载入中…</div>
        ) : questions.length === 0 ? (
          <EmptyHint text="这里还没有题目" hint="在题目里点「收藏」或「置顶收藏」后就会出现在这里" />
        ) : (
          <div className="learn-list">
            {questions.map((q) => {
              const tone = questionTone(q);
              return (
                <div key={q.id} className="learn-list-item">
                  <button
                    className={`learn-list-tone tone-${tone}`}
                    title={`题目 #${q.id}`}
                    onClick={() =>
                      openLearnDoc({ kind: "question", questionId: q.id }, `题目 #${q.id}`)
                    }
                  >
                    {q.id}
                  </button>
                  <button
                    className="learn-list-text"
                    onClick={() =>
                      openLearnDoc({ kind: "question", questionId: q.id }, `题目 #${q.id}`)
                    }
                  >
                    {q.question_text || "（空题干）"}
                  </button>
                  <span className="learn-list-actions">
                    <button className="learn-btn know" onClick={() => handleMark(q, true)}>
                      会了
                    </button>
                    <button className="learn-btn dontknow" onClick={() => handleMark(q, false)}>
                      不会
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
