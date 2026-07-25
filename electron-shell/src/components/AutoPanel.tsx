import { useT } from "../i18n";
import { useState, useEffect, useCallback } from "react";
import { agent } from "../store/agent";

// ============ 类型（与 agent-core 一致） ============

type ScheduleMode = "once" | "daily" | "weekly" | "interval";

type Schedule = {
  mode: ScheduleMode;
  datetime?: string;
  times?: string[];
  days?: Array<{ dayOfWeek: number; time: string }>;
  minutes?: number;
};

type ChainTaskDraft = {
  name: string;
  description: string;
  supplement?: string;
};

type AutomationTask = {
  id: string;
  name: string;
  schedule: Schedule;
  chainTasks: ChainTaskDraft[];
  enabled: boolean;
  projectPath: string;
  lastRun: string | null;
  nextRun: string | null;
  lastStatus?: "success" | "failed";
  sessionMode?: "new" | "bind";
  sessionId?: string;
  sessionTitle?: string;
  compressionMode?: "async" | "sync" | "manual";
};

// ============ Props ============

type Props = {
  workspaceRoot: string;
  currentSessionId?: string;
  onClose?: () => void;
};

// ============ 辅助函数 ============

function scheduleLabel(s: Schedule): string {
  const days = ["日", "一", "二", "三", "四", "五", "六"];
  switch (s.mode) {
    case "once":
      return `单次 — ${s.datetime ? new Date(s.datetime).toLocaleString() : "未设置"}`;
    case "daily":
      return `每天 ${(s.times ?? ["00:00"]).join("、")}`;
    case "weekly": {
      const parts = (s.days ?? []).map(
        (d) => `周${days[d.dayOfWeek]} ${d.time}`,
      );
      return parts.length > 0 ? parts.join("、") : "未设置";
    }
    case "interval":
      return `每 ${s.minutes ?? 30} 分钟`;
    default:
      return "未知";
  }
}

function fmtNextRun(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  const diff = d.getTime() - now.getTime();
  if (diff < 0) return "立即执行";
  if (diff < 60_000) return "< 1 分钟";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟后`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时后`;
  return d.toLocaleString();
}

// ============ 组件 ============

export default function AutoPanel({ workspaceRoot, currentSessionId, onClose }: Props) {
  const t = useT();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<AutomationTask | null>(null);
  const [schedulerRunning, setSchedulerRunning] = useState(false);

  // 表单状态
  const [formName, setFormName] = useState("");
  const [formMode, setFormMode] = useState<ScheduleMode>("daily");
  const [formDailyTimes, setFormDailyTimes] = useState<string[]>(["09:00"]);
  const [formWeeklyDays, setFormWeeklyDays] = useState<Array<{ dayOfWeek: number; time: string }>>(
    [{ dayOfWeek: 1, time: "09:00" }],
  );
  const [formIntervalMinutes, setFormIntervalMinutes] = useState(30);
  const [formDatetime, setFormDatetime] = useState("");
  const [formChainTasks, setFormChainTasks] = useState<ChainTaskDraft[]>([]);
  const [formShowChainEditor, setFormShowChainEditor] = useState(false);
  // 会话模式: new=每次新建 bind=绑定已有
  const [formSessionMode, setFormSessionMode] = useState<"new" | "bind">("new");
  const [formSessionId, setFormSessionId] = useState("");
  // 已有会话列表 (bind 模式用)
  const [availableSessions, setAvailableSessions] = useState<Array<{ id: string; title?: string }>>([]);
  // 新建会话名称 & 压缩模式
  const [formSessionTitle, setFormSessionTitle] = useState("");
  const [formCompressionMode, setFormCompressionMode] = useState<"async" | "sync" | "manual">("async");
  // 调度器检查间隔（秒）
  const [schedulerIntervalSec, setSchedulerIntervalSec] = useState(30);

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const result = (await agent.request("automation/list", {
        projectPath: workspaceRoot,
      })) as { tasks: AutomationTask[] };
      setTasks(result.tasks ?? []);
    } catch {
      setTasks([]);
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    if (workspaceRoot) loadTasks();
  }, [workspaceRoot, loadTasks]);

  // 查询调度器状态（每 10 秒刷新，与右侧面板同步）
  useEffect(() => {
    const poll = () => {
      agent
        .request("automation/status", {})
        .then((r: any) => setSchedulerRunning(r?.running ?? false))
        .catch(() => {});
    };
    poll();
    const interval = setInterval(poll, 10_000);
    return () => clearInterval(interval);
  }, []);

  const handleToggle = async (task: AutomationTask) => {
    try {
      const result = (await agent.request("automation/toggle", {
        projectPath: workspaceRoot,
        taskId: task.id,
        enabled: !task.enabled,
      })) as { tasks: AutomationTask[] };
      setTasks(result.tasks ?? []);
    } catch (e) {
      console.error("toggle failed", e);
    }
  };

  const handleDelete = async (task: AutomationTask) => {
    try {
      const result = (await agent.request("automation/delete", {
        projectPath: workspaceRoot,
        taskId: task.id,
      })) as { tasks: AutomationTask[] };
      setTasks(result.tasks ?? []);
    } catch (e) {
      console.error("delete failed", e);
    }
  };

  const startEdit = (task?: AutomationTask) => {
    // 加载已有会话列表
    agent.listSessions(workspaceRoot || undefined).then((r: any) => {
      setAvailableSessions(r?.sessions ?? []);
    }).catch(() => {});

    if (task) {
      setEditing(task);
      setFormName(task.name);
      setFormMode(task.schedule.mode);
      setFormDailyTimes((task.schedule as any).times || ["09:00"]);
      setFormWeeklyDays((task.schedule as any).days || [{ dayOfWeek: 1, time: "09:00" }]);
      setFormIntervalMinutes((task.schedule as any).minutes ?? 30);
      setFormDatetime((task.schedule as any).datetime || "");
      setFormChainTasks([...task.chainTasks]);
      setFormSessionMode(task.sessionMode || "new");
      setFormSessionId(task.sessionId || "");
      setFormSessionTitle(task.sessionTitle || "");
      setFormCompressionMode(task.compressionMode || "async");
    } else {
      // 新建：用占位对象标记 editing 非 null
      setEditing({ id: "", name: "", schedule: { mode: "daily" as const }, chainTasks: [], enabled: true, projectPath: "", lastRun: null, nextRun: null });
      setFormName("");
      setFormMode("daily");
      setFormDailyTimes(["09:00"]);
      setFormWeeklyDays([{ dayOfWeek: 1, time: "09:00" }]);
      setFormIntervalMinutes(30);
      setFormDatetime("");
      setFormChainTasks([]);
      setFormSessionMode("new");
      setFormSessionId("");
      setFormSessionTitle("");
      setFormCompressionMode("async");
    }
    setFormShowChainEditor(false);
  };

  const cancelEdit = () => {
    setEditing(null);
    setFormName("");
  };

  // 是否有 id 区分新建/编辑
  const isNew = editing !== null && !editing?.id;

  const buildSchedule = (): Schedule => {
    switch (formMode) {
      case "once":
        return { mode: "once", datetime: formDatetime };
      case "daily":
        return { mode: "daily", times: formDailyTimes };
      case "weekly":
        return { mode: "weekly", days: formWeeklyDays };
      case "interval":
        return { mode: "interval", minutes: formIntervalMinutes };
    }
  };

  const handleSave = async () => {
    if (!formName.trim()) return;
    const schedule = buildSchedule();
    try {
      const result = (await agent.request("automation/save", {
        projectPath: workspaceRoot,
        task: {
          id: editing?.id,
          name: formName.trim(),
          schedule,
          chainTasks: formChainTasks,
          enabled: editing?.enabled ?? true,
          sessionMode: formSessionMode,
          sessionId: formSessionMode === "bind" ? formSessionId : undefined,
          sessionTitle: formSessionMode === "new" ? (formSessionTitle || undefined) : undefined,
          compressionMode: formCompressionMode,
        },
      })) as { tasks: AutomationTask[] };
      setTasks(result.tasks ?? []);
      setEditing(null);
      setFormName("");
    } catch (e) {
      console.error("save failed", e);
    }
  };

  // Chain 任务草稿编辑
  const addChainDraft = () => {
    setFormChainTasks([...formChainTasks, { name: "", description: "" }]);
  };

  const updateChainDraft = (idx: number, field: keyof ChainTaskDraft, value: string) => {
    const updated = [...formChainTasks];
    updated[idx] = { ...updated[idx], [field]: value };
    setFormChainTasks(updated);
  };

  const removeChainDraft = (idx: number) => {
    setFormChainTasks(formChainTasks.filter((_, i) => i !== idx));
  };

  const handleStartScheduler = async () => {
    try {
      const result = (await agent.request("automation/start", {
        projectPath: workspaceRoot,
        checkIntervalSec: schedulerIntervalSec,
      })) as { running: boolean };
      setSchedulerRunning(result.running);
    } catch (e) {
      console.error("start scheduler failed", e);
    }
  };

  const handleStopScheduler = async () => {
    try {
      await agent.request("automation/stop", {});
      setSchedulerRunning(false);
    } catch (e) {
      console.error("stop scheduler failed", e);
    }
  };

  return (
    <div style={{
      height: "100%",
      display: "flex",
      flexDirection: "column",
      background: "var(--bg)",
    }}>
      {/* 头部 */}
      <div style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "12px 20px",
        borderBottom: "1px solid var(--border)",
        flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {onClose && (
            <button
              className="tb-btn"
              onClick={onClose}
              title="返回对话"
              style={{ fontSize: 11, padding: "3px 8px" }}
            >
              ← 返回
            </button>
          )}
          <h2 style={{ fontSize: 16, fontWeight: 600, color: "var(--fg-bright)", margin: 0 }}>
            自动化配置
          </h2>
          <span style={{
            fontSize: 10,
            padding: "2px 8px",
            borderRadius: 4,
            background: schedulerRunning ? "rgba(64, 192, 128, 0.15)" : "rgba(128,128,128,0.15)",
            color: schedulerRunning ? "#40c080" : "var(--fg-dim)",
          }}>
            {schedulerRunning ? "调度运行中" : "调度已停止"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {schedulerRunning ? (
            <button className="tb-btn" onClick={handleStopScheduler} style={{ fontSize: 11 }}>
              停止调度
            </button>
          ) : (
            <button className="tb-btn" onClick={handleStartScheduler} style={{ fontSize: 11 }}>
              启动调度
            </button>
          )}
          <button
            className="tb-btn"
            onClick={() => startEdit()}
            disabled={!!editing}
            style={{ background: "var(--accent)", color: "#fff", border: "none", fontSize: 11 }}
          >
            + 新建任务
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div style={{ flex: 1, overflow: "auto", padding: "16px 20px" }}>
        {loading ? (
          <div style={{ textAlign: "center", color: "var(--fg-dim)", fontSize: 12, padding: 40 }}>
            加载中...
          </div>
        ) : editing !== null ? null : tasks.length === 0 ? (
          <div style={{ textAlign: "center", color: "var(--fg-dim)", fontSize: 12, padding: 40 }}>
            暂无自动化任务，点击「新建任务」创建
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {tasks.map((task) => (
              <div
                key={task.id}
                style={{
                  padding: "12px 16px",
                  borderRadius: 8,
                  background: "var(--bg-light)",
                  border: "1px solid var(--border)",
                  opacity: task.enabled ? 1 : 0.5,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "var(--fg-bright)", marginBottom: 4 }}>
                      {task.name}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--fg-dim)" }}>
                      {scheduleLabel(task.schedule)}
                    </div>
                    {task.chainTasks.length > 0 && (
                      <div style={{ fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }}>
                        {task.chainTasks.length} 个链任务
                      </div>
                    )}
                    <div style={{ fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }}>
                      下次执行: {fmtNextRun(task.nextRun)}
                      {task.lastRun && (
                        <span style={{ marginLeft: 8 }}>
                          | 上次: {new Date(task.lastRun).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* 操作按钮 */}
                  <button
                    className="tb-btn"
                    onClick={() => handleToggle(task)}
                    style={{
                      fontSize: 10,
                      padding: "3px 10px",
                      background: task.enabled ? "var(--accent)" : "var(--bg-hover)",
                      color: task.enabled ? "#fff" : "var(--fg-dim)",
                      border: "none",
                    }}
                  >
                    {task.enabled ? "禁用" : "启用"}
                  </button>
                  <button
                    className="tb-btn"
                    onClick={() => startEdit(task)}
                    style={{ fontSize: 10, padding: "3px 10px" }}
                  >
                    编辑
                  </button>
                  <button
                    className="tb-btn"
                    onClick={() => handleDelete(task)}
                    style={{ fontSize: 10, padding: "3px 10px", color: "var(--error)" }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 编辑表单 */}
        {editing !== null && (
          <div style={{
            padding: "16px 20px",
            borderRadius: 8,
            background: "var(--bg-light)",
            border: "1px solid var(--accent)",
            marginTop: isNew ? undefined : 0,
          }}>
            <h3 style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-bright)", marginBottom: 12 }}>
              {isNew ? "新建任务" : "编辑任务"}
            </h3>

            {/* 任务名称 */}
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                任务名称
              </label>
              <input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：每日代码审查"
                style={{
                  width: "100%",
                  padding: "6px 10px",
                  borderRadius: 4,
                  border: "1px solid var(--border)",
                  background: "var(--bg-raised)",
                  color: "var(--fg-bright)",
                  fontSize: 12,
                  fontFamily: "inherit",
                }}
              />
            </div>

            {/* 调度模式 */}
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                执行频率
              </label>
              <select
                value={formMode}
                onChange={(e) => setFormMode(e.target.value as ScheduleMode)}
                style={{
                  width: "100%",
                  padding: "6px 10px",
                  borderRadius: 4,
                  border: "1px solid var(--border)",
                  background: "var(--bg-raised)",
                  color: "var(--fg-bright)",
                  fontSize: 12,
                  fontFamily: "inherit",
                }}
              >
                <option value="once">{t("auto.scheduleOnce")}</option>
                <option value="daily">{t("auto.scheduleDaily")}</option>
                <option value="weekly">{t("auto.scheduleWeekly")}</option>
                <option value="interval">{t("auto.scheduleInterval")}</option>
              </select>
            </div>

            {/* 时间参数 */}
            {formMode === "once" && (
              <div style={{ marginBottom: 10 }}>
                <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                  执行时间
                </label>
                <input
                  type="datetime-local"
                  value={formDatetime}
                  onChange={(e) => setFormDatetime(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "6px 10px",
                    borderRadius: 4,
                    border: "1px solid var(--border)",
                    background: "var(--bg-raised)",
                    color: "var(--fg-bright)",
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                />
              </div>
            )}

            {formMode === "daily" && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                  <label style={{ fontSize: 11, color: "var(--fg-dim)" }}>
                    每天执行时间 ({formDailyTimes.length})
                  </label>
                  <button
                    type="button"
                    onClick={() => setFormDailyTimes([...formDailyTimes, "12:00"])}
                    style={{
                      background: "none", border: "none", color: "var(--accent)", fontSize: 11,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    + 添加
                  </button>
                </div>
                {formDailyTimes.map((t, i) => (
                  <div key={i} style={{ display: "flex", gap: 6, marginBottom: 4, alignItems: "center" }}>
                    <input
                      type="time"
                      value={t}
                      onChange={(e) => {
                        const next = [...formDailyTimes];
                        next[i] = e.target.value;
                        setFormDailyTimes(next);
                      }}
                      style={{
                        flex: 1,
                        padding: "6px 10px",
                        borderRadius: 4,
                        border: "1px solid var(--border)",
                        background: "var(--bg-raised)",
                        color: "var(--fg-bright)",
                        fontSize: 12,
                        fontFamily: "inherit",
                      }}
                    />
                    {formDailyTimes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setFormDailyTimes(formDailyTimes.filter((_, j) => j !== i))}
                        style={{
                          background: "none", border: "none", color: "var(--error)", fontSize: 14,
                          cursor: "pointer", fontFamily: "inherit", lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {formMode === "weekly" && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                  <label style={{ fontSize: 11, color: "var(--fg-dim)" }}>
                    每周执行日 ({formWeeklyDays.length})
                  </label>
                  <button
                    type="button"
                    onClick={() => setFormWeeklyDays([...formWeeklyDays, { dayOfWeek: 1, time: "09:00" }])}
                    style={{
                      background: "none", border: "none", color: "var(--accent)", fontSize: 11,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    + 添加
                  </button>
                </div>
                {formWeeklyDays.map((wd, i) => (
                  <div key={i} style={{ display: "flex", gap: 6, marginBottom: 4, alignItems: "center" }}>
                    <select
                      value={wd.dayOfWeek}
                      onChange={(e) => {
                        const next = [...formWeeklyDays];
                        next[i] = { ...next[i], dayOfWeek: Number(e.target.value) };
                        setFormWeeklyDays(next);
                      }}
                      style={{
                        width: 56,
                        padding: "6px 4px",
                        borderRadius: 4,
                        border: "1px solid var(--border)",
                        background: "var(--bg-raised)",
                        color: "var(--fg-bright)",
                        fontSize: 12,
                        fontFamily: "inherit",
                      }}
                    >
                      {["日", "一", "二", "三", "四", "五", "六"].map((d, di) => (
                        <option key={di} value={di}>{d}</option>
                      ))}
                    </select>
                    <input
                      type="time"
                      value={wd.time}
                      onChange={(e) => {
                        const next = [...formWeeklyDays];
                        next[i] = { ...next[i], time: e.target.value };
                        setFormWeeklyDays(next);
                      }}
                      style={{
                        flex: 1,
                        padding: "6px 10px",
                        borderRadius: 4,
                        border: "1px solid var(--border)",
                        background: "var(--bg-raised)",
                        color: "var(--fg-bright)",
                        fontSize: 12,
                        fontFamily: "inherit",
                      }}
                    />
                    {formWeeklyDays.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setFormWeeklyDays(formWeeklyDays.filter((_, j) => j !== i))}
                        style={{
                          background: "none", border: "none", color: "var(--error)", fontSize: 14,
                          cursor: "pointer", fontFamily: "inherit", lineHeight: 1,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {formMode === "interval" && (
              <div style={{ marginBottom: 10 }}>
                <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                  间隔（分钟）
                </label>
                <input
                  type="number"
                  min={1}
                  value={formIntervalMinutes}
                  onChange={(e) => setFormIntervalMinutes(Number(e.target.value))}
                  style={{
                    width: "100%",
                    padding: "6px 10px",
                    borderRadius: 4,
                    border: "1px solid var(--border)",
                    background: "var(--bg-raised)",
                    color: "var(--fg-bright)",
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                />
              </div>
            )}

            {/* Chain 任务编辑 */}
            <div style={{ marginBottom: 10 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 6,
                }}
              >
                <label style={{ fontSize: 11, color: "var(--fg-dim)" }}>
                  链任务 ({formChainTasks.length})
                </label>
                <button
                  onClick={addChainDraft}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--accent)",
                    fontSize: 11,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  + 添加
                </button>
              </div>
              {formChainTasks.map((ct, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: "8px 10px",
                    marginBottom: 6,
                    borderRadius: 6,
                    background: "var(--bg-raised)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <input
                    value={ct.name}
                    onChange={(e) => updateChainDraft(idx, "name", e.target.value)}
                    placeholder="任务名称"
                    style={{
                      width: "100%",
                      padding: "4px 6px",
                      borderRadius: 3,
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      color: "var(--fg-bright)",
                      fontSize: 11,
                      fontFamily: "inherit",
                      marginBottom: 4,
                    }}
                  />
                  <textarea
                    value={ct.description}
                    onChange={(e) => updateChainDraft(idx, "description", e.target.value)}
                    placeholder="任务描述（发给 LLM 的提示）"
                    rows={2}
                    style={{
                      width: "100%",
                      padding: "4px 6px",
                      borderRadius: 3,
                      border: "1px solid var(--border)",
                      background: "var(--bg)",
                      color: "var(--fg-bright)",
                      fontSize: 11,
                      fontFamily: "inherit",
                      resize: "vertical",
                      marginBottom: 4,
                    }}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                    <button
                      onClick={() => removeChainDraft(idx)}
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--error)",
                        fontSize: 10,
                        cursor: "pointer",
                        fontFamily: "inherit",
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* 会话模式 */}
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                会话模式
              </label>
              <select
                value={formSessionMode}
                onChange={(e) => setFormSessionMode(e.target.value as "new" | "bind")}
                style={{
                  width: "100%",
                  padding: "6px 10px",
                  borderRadius: 4,
                  border: "1px solid var(--border)",
                  background: "var(--bg-raised)",
                  color: "var(--fg-bright)",
                  fontSize: 12,
                  fontFamily: "inherit",
                }}
              >
                <option value="new">{t("auto.newSession")}</option>
                <option value="bind">{t("auto.bindSession")}</option>
              </select>
              {formSessionMode === "bind" && (
                <select
                  value={formSessionId}
                  onChange={(e) => setFormSessionId(e.target.value)}
                  style={{
                    width: "100%",
                    marginTop: 4,
                    padding: "6px 10px",
                    borderRadius: 4,
                    border: "1px solid var(--border)",
                    background: "var(--bg-raised)",
                    color: "var(--fg-bright)",
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                >
                  <option value="">{t("auto.selectSession")}</option>
                  {availableSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              )}
              {formSessionMode === "new" && (
                <>
                  <input
                    value={formSessionTitle}
                    onChange={(e) => setFormSessionTitle(e.target.value)}
                    placeholder="会话名（留空用任务名）"
                    style={{
                      width: "100%",
                      marginTop: 4,
                      padding: "6px 10px",
                      borderRadius: 4,
                      border: "1px solid var(--border)",
                      background: "var(--bg-raised)",
                      color: "var(--fg-bright)",
                      fontSize: 12,
                      fontFamily: "inherit",
                      boxSizing: "border-box",
                    }}
                  />
                  <select
                    value={formCompressionMode}
                    onChange={(e) => setFormCompressionMode(e.target.value as "async" | "sync" | "manual")}
                    style={{
                      width: "100%",
                      marginTop: 4,
                      padding: "6px 10px",
                      borderRadius: 4,
                      border: "1px solid var(--border)",
                      background: "var(--bg-raised)",
                      color: "var(--fg-bright)",
                      fontSize: 12,
                      fontFamily: "inherit",
                    }}
                  >
                    <option value="async">{t("auto.compressionAsync")}</option>
                    <option value="sync">{t("auto.compressionSync")}</option>
                    <option value="manual">{t("auto.compressionManual")}</option>
                  </select>
                </>
              )}
            </div>

            {/* 调度器速度 */}
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }}>
                检查间隔（{schedulerIntervalSec} 秒）
              </label>
              <input
                type="range"
                min={5}
                max={120}
                value={schedulerIntervalSec}
                onChange={(e) => setSchedulerIntervalSec(Number(e.target.value))}
                style={{ width: "100%", accentColor: "var(--accent)" }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: "var(--fg-dim)" }}>
                <span>{t("auto.fast")}</span>
                <span>{t("auto.slow")}</span>
              </div>
            </div>

            {/* 按钮 */}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="tb-btn" onClick={cancelEdit} style={{ fontSize: 11 }}>
                取消
              </button>
              <button
                className="tb-btn"
                onClick={handleSave}
                style={{
                  fontSize: 11,
                  background: "var(--accent)",
                  color: "#fff",
                  border: "none",
                }}
                disabled={!formName.trim()}
              >
                保存
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}