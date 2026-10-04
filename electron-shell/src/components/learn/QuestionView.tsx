/**
 * learn://question/<id> —— 单题视图
 *
 * 提供：题干与选项展示、显示/隐藏答案与解析、会了/不会、收藏与置顶、
 * 编辑与删除，以及「问AI」按钮（把结构化请求投递给右侧会话）。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "../../i18n";
import { editorStore } from "../../store/editor";
import { buildAskPayload, learnStore, questionDisplayLabel } from "../../store/learn";
import { learnDocKey, openLearnDoc, replaceLearnDoc } from "../../store/virtual-docs";
import { parseOptions, type LearnQuestion } from "../../store/learn-types";
import MarkdownView from "../MarkdownView";
import { questionTone, TONE_LABEL, useBankRevision } from "./common";

type Props = {
  questionId: number;
};

type FormState = {
  question_type: "text" | "choice";
  question_text: string;
  optionsText: string;
  answer: string;
  explanation: string;
};

function autoLabel(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

function toForm(q: LearnQuestion): FormState {
  return {
    question_type: q.question_type === "choice" ? "choice" : "text",
    question_text: q.question_text ?? "",
    optionsText: parseOptions(q.options)
      .map((o) => o.text)
      .join("\n"),
    answer: q.answer ?? "",
    explanation: q.explanation ?? "",
  };
}

export default function QuestionView({ questionId }: Props) {
  const t = useT();
  const rev = useBankRevision();

  const [question, setQuestion] = useState<LearnQuestion | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAnswer, setShowAnswer] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  /** 同文件夹内的题目 id 序列，用于「上一题 / 下一题」 */
  const [siblings, setSiblings] = useState<number[]>([]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const q = await window.udash.learnBankQuestion(questionId);
      setQuestion(q);
    } finally {
      setLoading(false);
    }
  }, [questionId]);

  useEffect(() => {
    reload();
  }, [reload, rev]);

  // 拉取同文件夹的题目顺序（刷题时按这个顺序前后翻）
  useEffect(() => {
    let cancelled = false;
    const folderId = question?.folder_id;
    if (folderId == null) {
      setSiblings([]);
      return;
    }
    window.udash
      .learnBankQuestions(folderId)
      .then((list) => {
        if (!cancelled) setSiblings((list ?? []).map((q) => q.id));
      })
      .catch(() => {
        if (!cancelled) setSiblings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [question?.folder_id, rev]);

  // 标签标题与当前题目保持一致（换题后标签也跟着变）
  useEffect(() => {
    if (question) {
      editorStore.setTabTitle(learnDocKey({ kind: "question", questionId: question.id }), `题目 #${question.id}`);
    }
  }, [question]);

  useEffect(() => {
    setEditing(false);
    setShowAnswer(false);
    setForm(null);
  }, [questionId]);

  const pos = siblings.indexOf(questionId);
  const prevId = pos > 0 ? siblings[pos - 1] : null;
  const nextId = pos >= 0 && pos < siblings.length - 1 ? siblings[pos + 1] : null;

  /** 在当前窗口内换题（标签位置不变，不是新开一个标签） */
  const gotoQuestion = useCallback(
    (id: number | null) => {
      if (id == null) return;
      replaceLearnDoc(
        learnDocKey({ kind: "question", questionId }),
        { kind: "question", questionId: id },
        `题目 #${id}`,
      );
    },
    [questionId],
  );

  const options = useMemo(() => parseOptions(question?.options ?? null), [question?.options]);

  const handleMark = useCallback(
    async (knows: boolean) => {
      if (!question) return;
      setBusy(true);
      try {
        await window.udash.learnPracticeRecord(question.id, knows ? "correct" : "wrong");
        await window.udash.learnPracticeMark(question.id, knows);
        setShowAnswer(true);
        learnStore.notifyBankChanged();
      } finally {
        setBusy(false);
      }
    },
    [question],
  );

  const handleToggleCollect = useCallback(async () => {
    if (!question) return;
    if (question.collection_level === 1) await window.udash.learnPracticeUncollect(question.id);
    else await window.udash.learnPracticeCollect(question.id);
    learnStore.notifyBankChanged();
  }, [question]);

  const handleToggleFavorite = useCallback(async () => {
    if (!question) return;
    if (question.collection_level === 3) await window.udash.learnPracticeUnfavorite(question.id);
    else await window.udash.learnPracticeFavorite(question.id);
    learnStore.notifyBankChanged();
  }, [question]);

  const handleToggleMastered = useCallback(async () => {
    if (!question) return;
    await window.udash.learnPracticeSetMastered(question.id, !question.mastered);
    learnStore.notifyBankChanged();
  }, [question]);

  const handleDelete = useCallback(async () => {
    if (!question) return;
    if (!window.confirm(t("learn.confirmDeleteQuestion"))) return;
    await window.udash.learnBankDeleteQuestion(question.id);
    editorStore.closeFile(learnDocKey({ kind: "question", questionId: question.id }));
    learnStore.notifyBankChanged();
  }, [question, t]);

  const startEdit = useCallback(() => {
    if (!question) return;
    setForm(toForm(question));
    setEditing(true);
  }, [question]);

  const handleSave = useCallback(async () => {
    if (!question || !form) return;
    setBusy(true);
    try {
      const rawLines = form.optionsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const isChoice = form.question_type === "choice" && rawLines.length > 0;
      const opts = isChoice
        ? JSON.stringify(rawLines.map((text, i) => ({ label: autoLabel(i), text })))
        : null;
      await window.udash.learnBankUpdateQuestion(question.id, {
        question_type: isChoice ? "choice" : "text",
        question_text: form.question_text,
        options: opts,
        answer: form.answer.trim() || null,
        explanation: form.explanation.trim() || null,
      });
      setEditing(false);
      learnStore.notifyBankChanged();
    } finally {
      setBusy(false);
    }
  }, [question, form]);

  /** 把这道题结构化投递给右侧会话（study 模式） */
  const handleAskAi = useCallback(() => {
    if (!question) return;
    const payload = buildAskPayload({
      action: "explain_question",
      questionId: question.id,
      folderId: question.folder_id,
      question_type: question.question_type,
      question_text: question.question_text,
      options: parseOptions(question.options),
      answer: question.answer,
      explanation: question.explanation,
      request:
        "请讲解这道题：为什么正确答案成立、其他选项分别错在哪里。" +
        "如果现有解析有错误或缺失，请指出并给出更清楚的解析。",
    });
    learnStore.askAi({
      displayText: questionDisplayLabel(question),
      payload,
      questionId: question.id,
    });
  }, [question]);

  if (loading && !question) {
    return (
      <div className="learn-doc">
        <div className="learn-empty">载入中…</div>
      </div>
    );
  }

  if (!question) {
    return (
      <div className="learn-doc">
        <div className="learn-empty">题目不存在（可能已被删除）</div>
      </div>
    );
  }

  const tone = questionTone(question);

  return (
    <div className="learn-doc">
      {/* 头部 */}
      <div className="learn-doc-header">
        <span className="learn-doc-title">题目 #{question.id}</span>
        <button
          className="learn-crumb"
          onClick={() =>
            openLearnDoc({ kind: "bank", folderId: question.folder_id }, "题库文件夹")
          }
        >
          所在文件夹
        </button>
        <span className={`learn-tone-badge tone-${tone}`}>{TONE_LABEL[tone]}</span>
        <span className="learn-toolbar-spacer" />
        {question.times_correct > 0 || question.times_wrong > 0 ? (
          <span className="learn-toolbar-hint">
            对 {question.times_correct} · 错 {question.times_wrong}
          </span>
        ) : null}
        {/* 同一窗口内换题：不新开标签，直接替换当前题目 */}
        <span className="learn-qnav">
          <button
            className="learn-btn"
            disabled={prevId == null}
            title={t("learn.question.prev")}
            onClick={() => gotoQuestion(prevId)}
          >
            ← {t("learn.question.prev")}
          </button>
          <span className="learn-qnav-pos">
            {pos >= 0 ? pos + 1 : "?"} / {siblings.length || 1}
          </span>
          <button
            className="learn-btn"
            disabled={nextId == null}
            title={t("learn.question.next")}
            onClick={() => gotoQuestion(nextId)}
          >
            {t("learn.question.next")} →
          </button>
        </span>
      </div>

      {/* 工具栏 */}
      <div className="learn-toolbar">
        <button className="learn-btn ask-ai" onClick={handleAskAi}>
          {t("learn.question.askAi")}
        </button>
        <button className="learn-btn" onClick={() => setShowAnswer((v) => !v)}>
          {showAnswer ? t("learn.question.hideAnswer") : t("learn.question.showAnswer")}
        </button>
        <button className="learn-btn know" onClick={() => handleMark(true)} disabled={busy}>
          {t("learn.question.know")}
        </button>
        <button className="learn-btn dontknow" onClick={() => handleMark(false)} disabled={busy}>
          {t("learn.question.dontKnow")}
        </button>
        <button
          className={`learn-btn ${question.collection_level === 1 ? "active" : ""}`}
          onClick={handleToggleCollect}
        >
          {t("learn.question.collect")}
        </button>
        <button
          className={`learn-btn ${question.collection_level === 3 ? "active" : ""}`}
          onClick={handleToggleFavorite}
        >
          {t("learn.question.favorite")}
        </button>
        <button
          className={`learn-btn ${question.mastered ? "active" : ""}`}
          onClick={handleToggleMastered}
        >
          已掌握
        </button>
        <span className="learn-toolbar-spacer" />
        <button className="learn-btn" onClick={startEdit}>
          {t("learn.question.edit")}
        </button>
        <button className="learn-btn danger" onClick={handleDelete}>
          {t("learn.question.delete")}
        </button>
      </div>

      <div className="learn-doc-body">
        {editing && form ? (
          <div className="learn-editor">
            <div className="learn-field">
              <label className="learn-field-label">题型</label>
              <select
                className="learn-input"
                value={form.question_type}
                onChange={(e) =>
                  setForm({ ...form, question_type: e.target.value as "text" | "choice" })
                }
              >
                <option value="text">填空 / 简答</option>
                <option value="choice">选择题</option>
              </select>
            </div>
            <div className="learn-field">
              <label className="learn-field-label">题干</label>
              <textarea
                className="learn-textarea"
                rows={4}
                value={form.question_text}
                onChange={(e) => setForm({ ...form, question_text: e.target.value })}
              />
            </div>
            <div className="learn-field">
              <label className="learn-field-label">选项</label>
              <textarea
                className="learn-textarea"
                rows={4}
                value={form.optionsText}
                placeholder={t("learn.question.editHint")}
                onChange={(e) => setForm({ ...form, optionsText: e.target.value })}
              />
            </div>
            <div className="learn-field">
              <label className="learn-field-label">答案</label>
              <input
                className="learn-input"
                value={form.answer}
                onChange={(e) => setForm({ ...form, answer: e.target.value })}
              />
            </div>
            <div className="learn-field">
              <label className="learn-field-label">{t("learn.question.explanation")}</label>
              <textarea
                className="learn-textarea"
                rows={6}
                value={form.explanation}
                onChange={(e) => setForm({ ...form, explanation: e.target.value })}
              />
            </div>
            <div className="learn-inline-actions">
              <button className="learn-btn primary" onClick={handleSave} disabled={busy}>
                保存
              </button>
              <button className="learn-btn" onClick={() => setEditing(false)}>
                取消
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="learn-card">
              <div className="learn-question-text">
                <MarkdownView content={question.question_text} />
              </div>
            </div>

            {options.length > 0 && (
              <div className="learn-options">
                {options.map((opt) => {
                  const isCorrect =
                    showAnswer && !!question.answer && opt.label.toUpperCase() === question.answer.trim().toUpperCase();
                  return (
                    <div key={opt.label} className={`learn-option ${isCorrect ? "correct" : ""}`}>
                      <span className="learn-option-label">{opt.label}</span>
                      <span className="learn-option-text">{opt.text}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {showAnswer && (
              <div className="learn-answer-block">
                <div className="learn-answer-line">
                  <span className="learn-field-label">答案</span>
                  <span className="learn-answer-text">{question.answer || "（未填写）"}</span>
                </div>
                <div className="learn-explanation">
                  <div className="learn-field-label">{t("learn.question.explanation")}</div>
                  {question.explanation ? (
                    <MarkdownView content={question.explanation} />
                  ) : (
                    <div className="learn-empty-hint">
                      还没有解析 —— 点「问AI」让 AI 讲一遍，再让它写回解析
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
