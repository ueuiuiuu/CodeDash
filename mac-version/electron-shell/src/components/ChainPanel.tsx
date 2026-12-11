import { useT } from "../i18n";
import { useState, useRef, useEffect, useCallback } from "react";
import { agent, type ChainTask, type ChainState } from "../store/agent";

type Props = {
  currentSessionId?: string;
  /** 启动链队列时回调 — ChatPanel 接管执行 */
  onStartChain: (tasks: Array<{ name: string; description: string; supplement?: string }>) => void;
  /** 当前链队列状态 — 用于展示执行进度 */
  chainState: ChainState | null;
  /** 是否正在执行中 */
  executing: boolean;
};

type DraftTask = {
  id: string;
  name: string;
  description: string;
  supplement: string;
};

let _taskCounter = 0;

export default function ChainPanel({ currentSessionId, onStartChain, chainState, executing }: Props) {
  const t = useT();
  const [draftTasks, setDraftTasks] = useState<DraftTask[]>([
    { id: `task-${++_taskCounter}`, name: "", description: "", supplement: "" },
  ]);
  const [globalSupplement, setGlobalSupplement] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // AI 生成状态
  const [generatingTasks, setGeneratingTasks] = useState<Set<string>>(new Set());
  const [showBulkGenerate, setShowBulkGenerate] = useState(false);
  const [bulkGoal, setBulkGoal] = useState("");
  const [bulkGenerating, setBulkGenerating] = useState(false);

  // 从磁盘恢复 chain 状态
  useEffect(() => {
    if (chainState && chainState.tasks.length > 0) {
      setDraftTasks(
        chainState.tasks.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          supplement: t.supplement ?? "",
        })),
      );
    }
  }, [currentSessionId]);

  // 添加任务点
  const addTask = useCallback(() => {
    setDraftTasks((prev) => [
      ...prev,
      { id: `task-${++_taskCounter}`, name: "", description: "", supplement: "" },
    ]);
  }, []);

  // 删除任务点
  const deleteTask = useCallback(
    (id: string) => {
      if (draftTasks.length <= 1) return;
      setDraftTasks((prev) => prev.filter((t) => t.id !== id));
    },
    [draftTasks.length],
  );

  // 更新字段
  const updateTask = useCallback((id: string, field: keyof DraftTask, value: string) => {
    setDraftTasks((prev) =>
      prev.map((t) => (t.id === id ? { ...t, [field]: value } : t)),
    );
  }, []);

  // ---- AI: 为单个任务点生成描述 ----
  const generateDesc = useCallback(
    async (taskId: string) => {
      const task = draftTasks.find((t) => t.id === taskId);
      if (!task || !task.name.trim() || !currentSessionId) return;

      setGeneratingTasks((prev) => new Set([...prev, taskId]));

      let resultText = "";
      try {
        await agent.chat(
          `为以下任务生成一段简洁的任务描述，直接输出描述文本，不要额外解释:\n\n任务名: ${task.name}`,
          (state) => {
            if (state.done) {
              resultText = state.blocks
                .filter((b) => b.type === "text")
                .map((b) => (b as any).content ?? "")
                .join("\n");
            }
          },
          currentSessionId,
          "agent" as const,
        );
      } catch (e) {
        console.error("generateDesc failed:", e);
      }

      const cleaned = resultText.trim();
      if (cleaned) {
        updateTask(taskId, "description", cleaned);
      }

      setGeneratingTasks((prev) => {
        const next = new Set(prev);
        next.delete(taskId);
        return next;
      });
    },
    [currentSessionId, draftTasks, updateTask],
  );

  // ---- AI: 从目标描述批量生成任务列表 ----
  const handleBulkGenerate = useCallback(async () => {
    if (!bulkGoal.trim() || !currentSessionId) return;

    setBulkGenerating(true);

    let resultText = "";
    try {
      await agent.chat(
        `将以下目标拆解为任务列表，按以下格式输出（每个任务之间用 --- 分隔）:\n` +
          `TASK: <任务名>\nDESC: <任务描述>\n---\n` +
          `不要输出其他内容。\n\n目标: ${bulkGoal}`,
        (state) => {
          if (state.done) {
            resultText = state.blocks
              .filter((b) => b.type === "text")
              .map((b) => (b as any).content ?? "")
              .join("\n");
          }
        },
        currentSessionId,
        "agent" as const,
      );
    } catch (e) {
      console.error("bulkGenerate failed:", e);
      setBulkGenerating(false);
      return;
    }

    // 解析 AI 输出
    const parsed: DraftTask[] = [];
    const blocks = resultText.split(/---\r?\n?/);
    for (const block of blocks) {
      const taskMatch = block.match(/TASK:\s*(.+)/i);
      const descMatch = block.match(/DESC:\s*([\s\S]+)/i);
      if (taskMatch && taskMatch[1].trim()) {
        parsed.push({
          id: `task-${++_taskCounter}`,
          name: taskMatch[1].trim(),
          description: descMatch?.[1]?.trim() ?? "",
          supplement: "",
        });
      }
    }

    if (parsed.length > 0) {
      setDraftTasks(parsed);
    }

    setBulkGenerating(false);
    setShowBulkGenerate(false);
    setBulkGoal("");
  }, [bulkGoal, currentSessionId]);

  // 启动链队列
  const handleStart = useCallback(() => {
    const valid = draftTasks.filter((t) => t.name.trim() && t.description.trim());
    if (valid.length === 0) return;
    onStartChain(
      valid.map((t) => ({
        name: t.name.trim(),
        description: t.description.trim(),
        supplement: globalSupplement.trim() || t.supplement.trim() || undefined,
      })),
    );
  }, [draftTasks, globalSupplement, onStartChain]);

  // 渲染单个任务点的状态指示
  const getTaskStatusIcon = (task: ChainTask) => {
    switch (task.status) {
      case "completed": return "✓";
      case "in_progress": return "▶";
      case "failed": return "✗";
      default: return "○";
    }
  };

  const canStart = draftTasks.some((t) => t.name.trim() && t.description.trim()) && !executing;
  const validTaskCount = draftTasks.filter((t) => t.name.trim() && t.description.trim()).length;

  // 折叠状态：只显示顶部栏
  if (collapsed) {
    return (
      <div className="chain-panel chain-panel-collapsed">
        <div className="chain-collapse-bar">
          <span className="chain-collapse-title">{t("chain.collapsed")}</span>
          <span className="chain-collapse-summary">
            {executing
              ? chainState
                ? `执行中 ${chainState.currentIndex + 1}/${chainState.tasks.length}`
                : t("chain.executing")
              : `${validTaskCount} 个任务`}
          </span>
          <button
            className="chain-collapse-toggle"
            onClick={() => setCollapsed(false)}
            title={t("chain.expand")}
          >
            ▲
          </button>
        </div>
      </div>
    );
  }

  const hasTitleNeedsDesc = draftTasks.some(
    (t) => t.name.trim() && !t.description.trim(),
  );

  return (
    <div className="chain-panel">
      {/* 标题栏 */}
      <div className="chain-panel-header">
        <span className="chain-panel-title">Chain</span>
        <span className="chain-panel-summary">
          {validTaskCount} 个任务{executing ? " · 执行中" : ""}
        </span>
        {!executing && (
          <button
            className="chain-ai-bulk-btn"
            onClick={() => setShowBulkGenerate((v) => !v)}
            title={t("chain.aiSplit")}
          >
            🤖 AI 拆解
          </button>
        )}
        <button
          className="chain-collapse-toggle"
          onClick={() => setCollapsed(true)}
          title={t("chain.collapse")}
        >
          ▼
        </button>
      </div>

      {/* 批量生成表单 */}
      {showBulkGenerate && !executing && (
        <div className="chain-bulk-generate">
          <textarea
            className="chain-bulk-input"
            value={bulkGoal}
            onChange={(e) => setBulkGoal(e.target.value)}
            placeholder={t("chain.placeholder")}
            rows={3}
            disabled={bulkGenerating}
          />
          <div className="chain-bulk-actions">
            <button
              className="chain-btn chain-ai-submit"
              onClick={handleBulkGenerate}
              disabled={!bulkGoal.trim() || bulkGenerating}
            >
              {bulkGenerating ? "生成中..." : "生成任务"}
            </button>
            <button
              className="chain-btn chain-ai-cancel"
              onClick={() => { setShowBulkGenerate(false); setBulkGoal(""); }}
              disabled={bulkGenerating}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 已有链状态展示 */}
      {chainState && chainState.tasks.length > 0 && executing && (
        <div className="chain-status-bar">
          {chainState.tasks.map((t, i) => (
            <span
              key={t.id}
              className={`chain-status-item chain-status-${t.status}`}
              title={t.description}
            >
              {getTaskStatusIcon(t)} {t.name}
            </span>
          ))}
        </div>
      )}

      {/* 全局补充信息 */}
      <div className="chain-supplement">
        <label className="chain-label">{t("chain.supplementInfo")}</label>
        <textarea
          className="chain-supplement-input"
          value={globalSupplement}
          onChange={(e) => setGlobalSupplement(e.target.value)}
          placeholder="项目的通用背景、技术栈、约束条件等..."
          rows={2}
          disabled={executing}
        />
      </div>

      {/* 任务点列表 */}
      <div className="chain-task-list" ref={listRef}>
        <div className="chain-task-list-header">
          <label className="chain-label">{t("chain.taskPoints", { n: draftTasks.length })}</label>
          {hasTitleNeedsDesc && !executing && (
            <button
              className="chain-ai-fill-all"
              onClick={() => {
                draftTasks.forEach((t) => {
                  if (t.name.trim() && !t.description.trim()) {
                    generateDesc(t.id);
                  }
                });
              }}
              title="为所有有标题的任务批量填充描述"
            >
              ✦ 全部填充
            </button>
          )}
        </div>
        {draftTasks.map((task, idx) => {
          const isGenerating = generatingTasks.has(task.id);
          const canGenerate = task.name.trim() && !task.description.trim() && !executing && !isGenerating;

          return (
            <div key={task.id} className="chain-task-item">
              <div className="chain-task-header">
                <span className="chain-task-index">{idx + 1}</span>
                <input
                  className="chain-task-name"
                  value={task.name}
                  onChange={(e) => updateTask(task.id, "name", e.target.value)}
                  placeholder="任务点名（短标题）"
                  disabled={executing}
                />
                {draftTasks.length > 1 && !executing && (
                  <button
                    className="chain-task-delete"
                    onClick={() => deleteTask(task.id)}
                    title="删除此任务点"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="chain-task-desc-row">
                <textarea
                  className="chain-task-desc"
                  value={task.description}
                  onChange={(e) => updateTask(task.id, "description", e.target.value)}
                  placeholder="任务描述（发给 LLM 生成计划）"
                  rows={2}
                  disabled={executing || isGenerating}
                />
                {canGenerate && (
                  <button
                    className="chain-ai-gen-btn"
                    onClick={() => generateDesc(task.id)}
                    title="AI 生成描述"
                  >
                    {isGenerating ? "..." : "✦"}
                  </button>
                )}
              </div>
              {isGenerating && (
                <span className="chain-ai-gen-hint">{t("chain.aiGenerating")}</span>
              )}
              <input
                className="chain-task-supplement"
                value={task.supplement}
                onChange={(e) => updateTask(task.id, "supplement", e.target.value)}
                placeholder="此任务的补充信息（可选，会先于任务描述注入）"
                disabled={executing}
              />
            </div>
          );
        })}
      </div>

      {/* 操作按钮 */}
      <div className="chain-actions">
        {!executing && (
          <button className="chain-btn chain-add-btn" onClick={addTask}>
            + 添加任务点
          </button>
        )}
        <button
          className="chain-btn chain-start-btn"
          onClick={handleStart}
          disabled={!canStart}
        >
          {executing ? t("chain.executing") : t("chain.start")}
        </button>
      </div>
    </div>
  );
}