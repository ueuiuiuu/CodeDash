/**
 * learn://bank/<folderId> —— 题库文件夹视图
 *
 * folderId 为 0 时表示题库根：只展示顶层文件夹，不展示题目。
 * 布局：面包屑 + 工具栏 + 子文件夹卡片 + 题号网格（按掌握/收藏状态着色）。
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "../../i18n";
import { editorStore } from "../../store/editor";
import { learnStore } from "../../store/learn";
import { openLearnDoc, learnDocKey } from "../../store/virtual-docs";
import type { LearnFolder, LearnQuestion } from "../../store/learn-types";
import { EmptyHint, questionTone, TONE_LABEL, useBankRevision } from "./common";

type Props = {
  folderId: number;
};

export default function BankView({ folderId }: Props) {
  const t = useT();
  const rev = useBankRevision();
  const isRoot = folderId === 0;

  const [folder, setFolder] = useState<LearnFolder | null>(null);
  const [crumbs, setCrumbs] = useState<Array<{ id: number; name: string }>>([]);
  const [children, setChildren] = useState<LearnFolder[]>([]);
  const [questions, setQuestions] = useState<LearnQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; value: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const kids = (await window.udash.learnBankChildren(isRoot ? null : folderId)) as LearnFolder[];
      setChildren(kids ?? []);
      if (isRoot) {
        setFolder(null);
        setCrumbs([]);
        setQuestions([]);
      } else {
        const [f, path, qs] = await Promise.all([
          window.udash.learnBankFolder(folderId),
          window.udash.learnBankFolderPath(folderId),
          window.udash.learnBankQuestions(folderId),
        ]);
        setFolder(f);
        setCrumbs(path ?? []);
        setQuestions(qs ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [folderId, isRoot]);

  useEffect(() => {
    reload();
  }, [reload, rev]);

  // 标签标题跟随真实文件夹名
  useEffect(() => {
    if (folder) editorStore.setTabTitle(learnDocKey({ kind: "bank", folderId }), folder.name);
  }, [folder, folderId]);

  const openFolder = useCallback((id: number, name: string) => {
    openLearnDoc({ kind: "bank", folderId: id }, name);
  }, []);

  const handleCreateFolder = useCallback(async () => {
    const name = (newFolderName ?? "").trim();
    if (!name) {
      setNewFolderName(null);
      return;
    }
    await window.udash.learnBankAddFolder(name, isRoot ? null : folderId);
    setNewFolderName(null);
    learnStore.notifyBankChanged();
  }, [newFolderName, folderId, isRoot]);

  const handleRenameFolder = useCallback(async () => {
    if (!renaming) return;
    const name = renaming.value.trim();
    if (!name) {
      setRenaming(null);
      return;
    }
    await window.udash.learnBankUpdateFolder(renaming.id, name);
    setRenaming(null);
    learnStore.notifyBankChanged();
  }, [renaming]);

  const handleDeleteFolder = useCallback(
    async (id: number) => {
      if (!window.confirm(t("learn.confirmDeleteFolder"))) return;
      await window.udash.learnBankDeleteFolder(id);
      // 该文件夹的标签页已失效，直接关掉
      editorStore.closeFile(learnDocKey({ kind: "bank", folderId: id }));
      learnStore.notifyBankChanged();
    },
    [t],
  );

  const handleShuffle = useCallback(async () => {
    if (isRoot) return;
    setBusy(true);
    try {
      await window.udash.learnBankShuffle(folderId);
      learnStore.notifyBankChanged();
    } finally {
      setBusy(false);
    }
  }, [folderId, isRoot]);

  const handleResetMastered = useCallback(async () => {
    if (isRoot) return;
    setBusy(true);
    try {
      await window.udash.learnPracticeResetFolder(folderId);
      learnStore.notifyBankChanged();
    } finally {
      setBusy(false);
    }
  }, [folderId, isRoot]);

  const handleAddQuestion = useCallback(async () => {
    if (isRoot) return;
    const id = await window.udash.learnBankAddQuestion({
      folder_id: folderId,
      question_type: "text",
      question_text: "新题目",
    });
    learnStore.notifyBankChanged();
    if (id) openLearnDoc({ kind: "question", questionId: Number(id) }, `题目 #${id}`);
  }, [folderId, isRoot]);

  const handleImport = useCallback(async () => {
    if (isRoot) return;
    const items = importText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ folder_id: folderId, question_type: "text", question_text: line }));
    if (items.length === 0) {
      setImportOpen(false);
      return;
    }
    setBusy(true);
    try {
      await window.udash.learnBankBatchImport(folderId, items);
      setImportText("");
      setImportOpen(false);
      learnStore.notifyBankChanged();
    } finally {
      setBusy(false);
    }
  }, [importText, folderId, isRoot]);

  const toneSummary = useMemo(() => {
    const out: Record<string, number> = {};
    for (const q of questions) {
      const tone = questionTone(q);
      out[tone] = (out[tone] ?? 0) + 1;
    }
    return out;
  }, [questions]);

  return (
    <div className="learn-doc">
      {/* 面包屑 */}
      <div className="learn-crumbs">
        <button
          className="learn-crumb"
          onClick={() => openLearnDoc({ kind: "bank", folderId: 0 }, t("learn.nav.bank"))}
        >
          {t("learn.nav.bank")}
        </button>
        {crumbs.map((c) => (
          <span key={c.id} className="learn-crumb-sep">
            /
            <button className="learn-crumb" onClick={() => openFolder(c.id, c.name)}>
              {c.name}
            </button>
          </span>
        ))}
      </div>

      {/* 工具栏 */}
      <div className="learn-toolbar">
        <button className="learn-btn" onClick={() => setNewFolderName("")}>
          + {t("learn.nav.newFolder")}
        </button>
        {!isRoot && (
          <>
            <button className="learn-btn primary" onClick={handleAddQuestion}>
              + {t("learn.nav.newQuestion")}
            </button>
            <button className="learn-btn" onClick={() => setImportOpen(true)}>
              批量导入
            </button>
            <button className="learn-btn" onClick={handleShuffle} disabled={busy}>
              打乱顺序
            </button>
            <button className="learn-btn" onClick={handleResetMastered} disabled={busy}>
              重置掌握状态
            </button>
          </>
        )}
        <span className="learn-toolbar-spacer" />
        {!isRoot && questions.length > 0 && (
          <span className="learn-toolbar-hint">
            共 {questions.length} 题
            {Object.entries(toneSummary)
              .filter(([tone]) => tone !== "none")
              .map(([tone, n]) => ` · ${TONE_LABEL[tone as keyof typeof TONE_LABEL]} ${n}`)
              .join("")}
          </span>
        )}
      </div>

      {/* 新建文件夹输入 */}
      {newFolderName !== null && (
        <div className="learn-inline-form">
          <input
            autoFocus
            className="learn-input"
            value={newFolderName}
            placeholder="文件夹名称"
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateFolder();
              if (e.key === "Escape") setNewFolderName(null);
            }}
          />
          <button className="learn-btn primary" onClick={handleCreateFolder}>
            确定
          </button>
          <button className="learn-btn" onClick={() => setNewFolderName(null)}>
            取消
          </button>
        </div>
      )}

      {/* 批量导入 */}
      {importOpen && (
        <div className="learn-inline-form column">
          <div className="learn-form-hint">每行一道题（题干），导入后可在题目里补选项与答案</div>
          <textarea
            autoFocus
            className="learn-textarea"
            rows={6}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={"第一道题的题干\n第二道题的题干\n..."}
          />
          <div className="learn-inline-actions">
            <button className="learn-btn primary" onClick={handleImport} disabled={busy}>
              导入
            </button>
            <button className="learn-btn" onClick={() => setImportOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}

      <div className="learn-doc-body">
        {/* 子文件夹 */}
        {children.length > 0 && (
          <div className="learn-section">
            <div className="learn-section-title">{t("learn.bank.subfolders")}</div>
            <div className="learn-folder-grid">
              {children.map((child) => (
                <div
                  key={child.id}
                  className="learn-folder-card"
                  onClick={() => openFolder(child.id, child.name)}
                >
                  {renaming && renaming.id === child.id ? (
                    <input
                      autoFocus
                      className="learn-input"
                      value={renaming.value}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenaming({ id: child.id, value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleRenameFolder();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      onBlur={handleRenameFolder}
                    />
                  ) : (
                    <>
                      <span className="learn-folder-name">📁 {child.name}</span>
                      <span className="learn-folder-meta">
                        {child.question_count} 题
                        {child.child_count > 0 ? ` · ${child.child_count} 个子夹` : ""}
                      </span>
                      <span className="learn-folder-actions">
                        <button
                          className="learn-icon-btn"
                          title="重命名"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenaming({ id: child.id, value: child.name });
                          }}
                        >
                          ✎
                        </button>
                        <button
                          className="learn-icon-btn"
                          title="删除"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteFolder(child.id);
                          }}
                        >
                          🗑
                        </button>
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 题号网格 */}
        {!isRoot && (
          <div className="learn-section">
            {loading ? (
              <div className="learn-empty">载入中…</div>
            ) : questions.length === 0 ? (
              <EmptyHint text={t("learn.bank.empty")} hint={t("learn.bank.emptyHint")} />
            ) : (
              <div className="learn-question-grid">
                {questions.map((q, idx) => {
                  const tone = questionTone(q);
                  return (
                    <button
                      key={q.id}
                      className={`learn-qcell tone-${tone}`}
                      title={`第 ${idx + 1} 题 · ${TONE_LABEL[tone]}${
                        q.question_text ? `\n${q.question_text.slice(0, 120)}` : ""
                      }`}
                      onClick={() =>
                        openLearnDoc({ kind: "question", questionId: q.id }, `题目 #${q.id}`)
                      }
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {isRoot && children.length === 0 && !loading && (
          <EmptyHint
            text="题库还是空的"
            hint="先「新建文件夹」建立题库目录，或让右侧 AI 把资料提取成题目并保存进来"
          />
        )}
      </div>
    </div>
  );
}
