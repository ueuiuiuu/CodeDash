/**
 * learn://artifact/<id> —— 提取产物视图
 *
 * study 模式的 show_artifact 工具写入 learn_artifacts 表后，主进程会发 learn:open-doc
 * 打开这个窗口。markdown 格式只读渲染；questions 格式渲染题目列表并可一键保存到题库。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "../../i18n";
import { editorStore } from "../../store/editor";
import { learnStore } from "../../store/learn";
import { learnDocKey } from "../../store/virtual-docs";
import type { LearnArtifact, LearnFolder } from "../../store/learn-types";
import { parseArtifactQuestions } from "../../utils/learn-artifact";
import MarkdownView from "../MarkdownView";
import { useBankRevision } from "./common";

type Props = {
  artifactId: number;
};

export default function ArtifactView({ artifactId }: Props) {
  const t = useT();
  const rev = useBankRevision();

  const [artifact, setArtifact] = useState<LearnArtifact | null>(null);
  const [loading, setLoading] = useState(true);
  const [folders, setFolders] = useState<LearnFolder[]>([]);
  const [targetFolderId, setTargetFolderId] = useState<number | "new">("new");
  const [newFolderName, setNewFolderName] = useState("提取产物");
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    window.udash
      .learnArtifactGet(artifactId)
      .then((a) => {
        if (cancelled) return;
        setArtifact(a);
        if (a?.title) editorStore.setTabTitle(learnDocKey({ kind: "artifact", artifactId }), a.title);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId]);

  // 重新打开或题库变动时刷新文件夹列表（保存目标）
  useEffect(() => {
    window.udash
      .learnBankTree()
      .then((rows) => {
        const list = rows ?? [];
        setFolders(list);
        if (list.length > 0) {
          setTargetFolderId((prev) => (prev === "new" ? list[0].id : prev));
        }
      })
      .catch(() => {});
  }, [artifactId, rev]);

  const isQuestions = artifact?.format === "questions";
  const parsed = useMemo(
    () => (isQuestions ? parseArtifactQuestions(artifact?.content) : []),
    [isQuestions, artifact?.content],
  );

  const handleSaveToBank = useCallback(async () => {
    if (parsed.length === 0) return;
    setSaving(true);
    try {
      let folderId: number;
      if (targetFolderId === "new") {
        const name = newFolderName.trim() || "提取产物";
        folderId = await window.udash.learnBankAddFolder(name, null);
      } else {
        folderId = targetFolderId;
      }
      const items = parsed.map((q) => ({
        folder_id: folderId,
        question_type: q.question_type,
        question_text: q.question_text,
        options: q.options,
        answer: q.answer,
        explanation: q.explanation,
      }));
      const ids = await window.udash.learnBankBatchImport(folderId, items);
      setSavedCount(ids.length);
      learnStore.notifyBankChanged();
    } finally {
      setSaving(false);
    }
  }, [parsed, targetFolderId, newFolderName]);

  if (loading && !artifact) {
    return (
      <div className="learn-doc">
        <div className="learn-empty">载入中…</div>
      </div>
    );
  }

  if (!artifact) {
    return (
      <div className="learn-doc">
        <div className="learn-empty">提取产物不存在</div>
      </div>
    );
  }

  return (
    <div className="learn-doc">
      <div className="learn-doc-header">
        <span className="learn-doc-title">{artifact.title}</span>
        <span className="learn-toolbar-spacer" />
        <span className="learn-toolbar-hint">
          {artifact.format === "questions" ? `题目提取 · ${parsed.length} 题` : "Markdown"}
        </span>
      </div>

      {isQuestions && (
        <div className="learn-toolbar">
          <span className="learn-toolbar-hint">{t("learn.artifact.pickFolder")}</span>
          <select
            className="learn-input"
            value={targetFolderId === "new" ? "new" : String(targetFolderId)}
            onChange={(e) =>
              setTargetFolderId(e.target.value === "new" ? "new" : Number(e.target.value))
            }
          >
            <option value="new">+ 新建文件夹</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          {targetFolderId === "new" && (
            <input
              className="learn-input"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
            />
          )}
          <button
            className="learn-btn primary"
            onClick={handleSaveToBank}
            disabled={saving || parsed.length === 0}
          >
            {t("learn.artifact.saveToBank")}
          </button>
          {savedCount !== null && (
            <span className="learn-toolbar-hint">
              {t("learn.artifact.saved").replace("{n}", String(savedCount))}
            </span>
          )}
        </div>
      )}

      <div className="learn-doc-body">
        {artifact.content ? (
          isQuestions ? (
            parsed.length === 0 ? (
              <div className="learn-empty">{t("learn.artifact.empty")}</div>
            ) : (
              <div className="learn-list">
                {parsed.map((q, i) => (
                  <div key={i} className="learn-list-item artifact-question">
                    <span className="learn-list-index">{i + 1}</span>
                    <div className="learn-list-text">
                      <MarkdownView content={q.question_text} />
                      {q.options && (
                        <div className="learn-artifact-options">
                          {JSON.parse(q.options).map((o: { label: string; text: string }) => (
                            <div key={o.label} className="learn-artifact-option">
                              <span className="learn-option-label">{o.label}</span>
                              {o.text}
                            </div>
                          ))}
                        </div>
                      )}
                      {q.answer && <div className="learn-artifact-answer">答案：{q.answer}</div>}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="learn-card">
              <MarkdownView content={artifact.content} />
            </div>
          )
        ) : (
          <div className="learn-empty">{t("learn.artifact.empty")}</div>
        )}
      </div>
    </div>
  );
}
