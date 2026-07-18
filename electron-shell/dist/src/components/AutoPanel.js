import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useEffect, useCallback } from "react";
import { agent } from "../store/agent";
// ============ 辅助函数 ============
function scheduleLabel(s) {
    const days = ["日", "一", "二", "三", "四", "五", "六"];
    switch (s.mode) {
        case "once":
            return `单次 — ${s.datetime ? new Date(s.datetime).toLocaleString() : "未设置"}`;
        case "daily":
            return `每天 ${(s.times ?? ["00:00"]).join("、")}`;
        case "weekly": {
            const parts = (s.days ?? []).map((d) => `周${days[d.dayOfWeek]} ${d.time}`);
            return parts.length > 0 ? parts.join("、") : "未设置";
        }
        case "interval":
            return `每 ${s.minutes ?? 30} 分钟`;
        default:
            return "未知";
    }
}
function fmtNextRun(iso) {
    if (!iso)
        return "—";
    const d = new Date(iso);
    const now = new Date();
    const diff = d.getTime() - now.getTime();
    if (diff < 0)
        return "立即执行";
    if (diff < 60_000)
        return "< 1 分钟";
    if (diff < 3_600_000)
        return `${Math.floor(diff / 60_000)} 分钟后`;
    if (diff < 86_400_000)
        return `${Math.floor(diff / 3_600_000)} 小时后`;
    return d.toLocaleString();
}
// ============ 组件 ============
export default function AutoPanel({ workspaceRoot, currentSessionId, onClose }) {
    const [tasks, setTasks] = useState([]);
    const [loading, setLoading] = useState(false);
    const [editing, setEditing] = useState(null);
    const [schedulerRunning, setSchedulerRunning] = useState(false);
    // 表单状态
    const [formName, setFormName] = useState("");
    const [formMode, setFormMode] = useState("daily");
    const [formDailyTimes, setFormDailyTimes] = useState(["09:00"]);
    const [formWeeklyDays, setFormWeeklyDays] = useState([{ dayOfWeek: 1, time: "09:00" }]);
    const [formIntervalMinutes, setFormIntervalMinutes] = useState(30);
    const [formDatetime, setFormDatetime] = useState("");
    const [formChainTasks, setFormChainTasks] = useState([]);
    const [formShowChainEditor, setFormShowChainEditor] = useState(false);
    // 会话模式: new=每次新建 bind=绑定已有
    const [formSessionMode, setFormSessionMode] = useState("new");
    const [formSessionId, setFormSessionId] = useState("");
    // 已有会话列表 (bind 模式用)
    const [availableSessions, setAvailableSessions] = useState([]);
    // 新建会话名称 & 压缩模式
    const [formSessionTitle, setFormSessionTitle] = useState("");
    const [formCompressionMode, setFormCompressionMode] = useState("async");
    // 调度器检查间隔（秒）
    const [schedulerIntervalSec, setSchedulerIntervalSec] = useState(30);
    const loadTasks = useCallback(async () => {
        setLoading(true);
        try {
            const result = (await agent.request("automation/list", {
                projectPath: workspaceRoot,
            }));
            setTasks(result.tasks ?? []);
        }
        catch {
            setTasks([]);
        }
        finally {
            setLoading(false);
        }
    }, [workspaceRoot]);
    useEffect(() => {
        if (workspaceRoot)
            loadTasks();
    }, [workspaceRoot, loadTasks]);
    // 查询调度器状态（每 10 秒刷新，与右侧面板同步）
    useEffect(() => {
        const poll = () => {
            agent
                .request("automation/status", {})
                .then((r) => setSchedulerRunning(r?.running ?? false))
                .catch(() => { });
        };
        poll();
        const interval = setInterval(poll, 10_000);
        return () => clearInterval(interval);
    }, []);
    const handleToggle = async (task) => {
        try {
            const result = (await agent.request("automation/toggle", {
                projectPath: workspaceRoot,
                taskId: task.id,
                enabled: !task.enabled,
            }));
            setTasks(result.tasks ?? []);
        }
        catch (e) {
            console.error("toggle failed", e);
        }
    };
    const handleDelete = async (task) => {
        try {
            const result = (await agent.request("automation/delete", {
                projectPath: workspaceRoot,
                taskId: task.id,
            }));
            setTasks(result.tasks ?? []);
        }
        catch (e) {
            console.error("delete failed", e);
        }
    };
    const startEdit = (task) => {
        // 加载已有会话列表
        agent.listSessions(workspaceRoot || undefined).then((r) => {
            setAvailableSessions(r?.sessions ?? []);
        }).catch(() => { });
        if (task) {
            setEditing(task);
            setFormName(task.name);
            setFormMode(task.schedule.mode);
            setFormDailyTimes(task.schedule.times || ["09:00"]);
            setFormWeeklyDays(task.schedule.days || [{ dayOfWeek: 1, time: "09:00" }]);
            setFormIntervalMinutes(task.schedule.minutes ?? 30);
            setFormDatetime(task.schedule.datetime || "");
            setFormChainTasks([...task.chainTasks]);
            setFormSessionMode(task.sessionMode || "new");
            setFormSessionId(task.sessionId || "");
            setFormSessionTitle(task.sessionTitle || "");
            setFormCompressionMode(task.compressionMode || "async");
        }
        else {
            // 新建：用占位对象标记 editing 非 null
            setEditing({ id: "", name: "", schedule: { mode: "daily" }, chainTasks: [], enabled: true, projectPath: "", lastRun: null, nextRun: null });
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
    const buildSchedule = () => {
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
        if (!formName.trim())
            return;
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
            }));
            setTasks(result.tasks ?? []);
            setEditing(null);
            setFormName("");
        }
        catch (e) {
            console.error("save failed", e);
        }
    };
    // Chain 任务草稿编辑
    const addChainDraft = () => {
        setFormChainTasks([...formChainTasks, { name: "", description: "" }]);
    };
    const updateChainDraft = (idx, field, value) => {
        const updated = [...formChainTasks];
        updated[idx] = { ...updated[idx], [field]: value };
        setFormChainTasks(updated);
    };
    const removeChainDraft = (idx) => {
        setFormChainTasks(formChainTasks.filter((_, i) => i !== idx));
    };
    const handleStartScheduler = async () => {
        try {
            const result = (await agent.request("automation/start", {
                projectPath: workspaceRoot,
                checkIntervalSec: schedulerIntervalSec,
            }));
            setSchedulerRunning(result.running);
        }
        catch (e) {
            console.error("start scheduler failed", e);
        }
    };
    const handleStopScheduler = async () => {
        try {
            await agent.request("automation/stop", {});
            setSchedulerRunning(false);
        }
        catch (e) {
            console.error("stop scheduler failed", e);
        }
    };
    return (_jsxs("div", { style: {
            height: "100%",
            display: "flex",
            flexDirection: "column",
            background: "var(--bg)",
        }, children: [_jsxs("div", { style: {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 20px",
                    borderBottom: "1px solid var(--border)",
                    flexShrink: 0,
                }, children: [_jsxs("div", { style: { display: "flex", alignItems: "center", gap: 12 }, children: [onClose && (_jsx("button", { className: "tb-btn", onClick: onClose, title: "\u8FD4\u56DE\u5BF9\u8BDD", style: { fontSize: 11, padding: "3px 8px" }, children: "\u2190 \u8FD4\u56DE" })), _jsx("h2", { style: { fontSize: 16, fontWeight: 600, color: "var(--fg-bright)", margin: 0 }, children: "\u81EA\u52A8\u5316\u914D\u7F6E" }), _jsx("span", { style: {
                                    fontSize: 10,
                                    padding: "2px 8px",
                                    borderRadius: 4,
                                    background: schedulerRunning ? "rgba(64, 192, 128, 0.15)" : "rgba(128,128,128,0.15)",
                                    color: schedulerRunning ? "#40c080" : "var(--fg-dim)",
                                }, children: schedulerRunning ? "调度运行中" : "调度已停止" })] }), _jsxs("div", { style: { display: "flex", gap: 6 }, children: [schedulerRunning ? (_jsx("button", { className: "tb-btn", onClick: handleStopScheduler, style: { fontSize: 11 }, children: "\u505C\u6B62\u8C03\u5EA6" })) : (_jsx("button", { className: "tb-btn", onClick: handleStartScheduler, style: { fontSize: 11 }, children: "\u542F\u52A8\u8C03\u5EA6" })), _jsx("button", { className: "tb-btn", onClick: () => startEdit(), disabled: !!editing, style: { background: "var(--accent)", color: "#fff", border: "none", fontSize: 11 }, children: "+ \u65B0\u5EFA\u4EFB\u52A1" })] })] }), _jsxs("div", { style: { flex: 1, overflow: "auto", padding: "16px 20px" }, children: [loading ? (_jsx("div", { style: { textAlign: "center", color: "var(--fg-dim)", fontSize: 12, padding: 40 }, children: "\u52A0\u8F7D\u4E2D..." })) : editing !== null ? null : tasks.length === 0 ? (_jsx("div", { style: { textAlign: "center", color: "var(--fg-dim)", fontSize: 12, padding: 40 }, children: "\u6682\u65E0\u81EA\u52A8\u5316\u4EFB\u52A1\uFF0C\u70B9\u51FB\u300C\u65B0\u5EFA\u4EFB\u52A1\u300D\u521B\u5EFA" })) : (_jsx("div", { style: { display: "flex", flexDirection: "column", gap: 8 }, children: tasks.map((task) => (_jsx("div", { style: {
                                padding: "12px 16px",
                                borderRadius: 8,
                                background: "var(--bg-light)",
                                border: "1px solid var(--border)",
                                opacity: task.enabled ? 1 : 0.5,
                            }, children: _jsxs("div", { style: { display: "flex", alignItems: "center", gap: 10 }, children: [_jsxs("div", { style: { flex: 1, minWidth: 0 }, children: [_jsx("div", { style: { fontSize: 13, fontWeight: 600, color: "var(--fg-bright)", marginBottom: 4 }, children: task.name }), _jsx("div", { style: { fontSize: 11, color: "var(--fg-dim)" }, children: scheduleLabel(task.schedule) }), task.chainTasks.length > 0 && (_jsxs("div", { style: { fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }, children: [task.chainTasks.length, " \u4E2A\u94FE\u4EFB\u52A1"] })), _jsxs("div", { style: { fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }, children: ["\u4E0B\u6B21\u6267\u884C: ", fmtNextRun(task.nextRun), task.lastRun && (_jsxs("span", { style: { marginLeft: 8 }, children: ["| \u4E0A\u6B21: ", new Date(task.lastRun).toLocaleString()] }))] })] }), _jsx("button", { className: "tb-btn", onClick: () => handleToggle(task), style: {
                                            fontSize: 10,
                                            padding: "3px 10px",
                                            background: task.enabled ? "var(--accent)" : "var(--bg-hover)",
                                            color: task.enabled ? "#fff" : "var(--fg-dim)",
                                            border: "none",
                                        }, children: task.enabled ? "禁用" : "启用" }), _jsx("button", { className: "tb-btn", onClick: () => startEdit(task), style: { fontSize: 10, padding: "3px 10px" }, children: "\u7F16\u8F91" }), _jsx("button", { className: "tb-btn", onClick: () => handleDelete(task), style: { fontSize: 10, padding: "3px 10px", color: "var(--error)" }, children: "\u5220\u9664" })] }) }, task.id))) })), editing !== null && (_jsxs("div", { style: {
                            padding: "16px 20px",
                            borderRadius: 8,
                            background: "var(--bg-light)",
                            border: "1px solid var(--accent)",
                            marginTop: isNew ? undefined : 0,
                        }, children: [_jsx("h3", { style: { fontSize: 14, fontWeight: 600, color: "var(--fg-bright)", marginBottom: 12 }, children: isNew ? "新建任务" : "编辑任务" }), _jsxs("div", { style: { marginBottom: 10 }, children: [_jsx("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: "\u4EFB\u52A1\u540D\u79F0" }), _jsx("input", { value: formName, onChange: (e) => setFormName(e.target.value), placeholder: "\u4F8B\u5982\uFF1A\u6BCF\u65E5\u4EE3\u7801\u5BA1\u67E5", style: {
                                            width: "100%",
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        } })] }), _jsxs("div", { style: { marginBottom: 10 }, children: [_jsx("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: "\u6267\u884C\u9891\u7387" }), _jsxs("select", { value: formMode, onChange: (e) => setFormMode(e.target.value), style: {
                                            width: "100%",
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        }, children: [_jsx("option", { value: "once", children: "\u5355\u6B21\u6267\u884C" }), _jsx("option", { value: "daily", children: "\u6BCF\u5929" }), _jsx("option", { value: "weekly", children: "\u6BCF\u5468" }), _jsx("option", { value: "interval", children: "\u95F4\u9694\u6267\u884C" })] })] }), formMode === "once" && (_jsxs("div", { style: { marginBottom: 10 }, children: [_jsx("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: "\u6267\u884C\u65F6\u95F4" }), _jsx("input", { type: "datetime-local", value: formDatetime, onChange: (e) => setFormDatetime(e.target.value), style: {
                                            width: "100%",
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        } })] })), formMode === "daily" && (_jsxs("div", { style: { marginBottom: 10 }, children: [_jsxs("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }, children: [_jsxs("label", { style: { fontSize: 11, color: "var(--fg-dim)" }, children: ["\u6BCF\u5929\u6267\u884C\u65F6\u95F4 (", formDailyTimes.length, ")"] }), _jsx("button", { type: "button", onClick: () => setFormDailyTimes([...formDailyTimes, "12:00"]), style: {
                                                    background: "none", border: "none", color: "var(--accent)", fontSize: 11,
                                                    cursor: "pointer", fontFamily: "inherit",
                                                }, children: "+ \u6DFB\u52A0" })] }), formDailyTimes.map((t, i) => (_jsxs("div", { style: { display: "flex", gap: 6, marginBottom: 4, alignItems: "center" }, children: [_jsx("input", { type: "time", value: t, onChange: (e) => {
                                                    const next = [...formDailyTimes];
                                                    next[i] = e.target.value;
                                                    setFormDailyTimes(next);
                                                }, style: {
                                                    flex: 1,
                                                    padding: "6px 10px",
                                                    borderRadius: 4,
                                                    border: "1px solid var(--border)",
                                                    background: "var(--bg-raised)",
                                                    color: "var(--fg-bright)",
                                                    fontSize: 12,
                                                    fontFamily: "inherit",
                                                } }), formDailyTimes.length > 1 && (_jsx("button", { type: "button", onClick: () => setFormDailyTimes(formDailyTimes.filter((_, j) => j !== i)), style: {
                                                    background: "none", border: "none", color: "var(--error)", fontSize: 14,
                                                    cursor: "pointer", fontFamily: "inherit", lineHeight: 1,
                                                }, children: "\u00D7" }))] }, i)))] })), formMode === "weekly" && (_jsxs("div", { style: { marginBottom: 10 }, children: [_jsxs("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }, children: [_jsxs("label", { style: { fontSize: 11, color: "var(--fg-dim)" }, children: ["\u6BCF\u5468\u6267\u884C\u65E5 (", formWeeklyDays.length, ")"] }), _jsx("button", { type: "button", onClick: () => setFormWeeklyDays([...formWeeklyDays, { dayOfWeek: 1, time: "09:00" }]), style: {
                                                    background: "none", border: "none", color: "var(--accent)", fontSize: 11,
                                                    cursor: "pointer", fontFamily: "inherit",
                                                }, children: "+ \u6DFB\u52A0" })] }), formWeeklyDays.map((wd, i) => (_jsxs("div", { style: { display: "flex", gap: 6, marginBottom: 4, alignItems: "center" }, children: [_jsx("select", { value: wd.dayOfWeek, onChange: (e) => {
                                                    const next = [...formWeeklyDays];
                                                    next[i] = { ...next[i], dayOfWeek: Number(e.target.value) };
                                                    setFormWeeklyDays(next);
                                                }, style: {
                                                    width: 56,
                                                    padding: "6px 4px",
                                                    borderRadius: 4,
                                                    border: "1px solid var(--border)",
                                                    background: "var(--bg-raised)",
                                                    color: "var(--fg-bright)",
                                                    fontSize: 12,
                                                    fontFamily: "inherit",
                                                }, children: ["日", "一", "二", "三", "四", "五", "六"].map((d, di) => (_jsx("option", { value: di, children: d }, di))) }), _jsx("input", { type: "time", value: wd.time, onChange: (e) => {
                                                    const next = [...formWeeklyDays];
                                                    next[i] = { ...next[i], time: e.target.value };
                                                    setFormWeeklyDays(next);
                                                }, style: {
                                                    flex: 1,
                                                    padding: "6px 10px",
                                                    borderRadius: 4,
                                                    border: "1px solid var(--border)",
                                                    background: "var(--bg-raised)",
                                                    color: "var(--fg-bright)",
                                                    fontSize: 12,
                                                    fontFamily: "inherit",
                                                } }), formWeeklyDays.length > 1 && (_jsx("button", { type: "button", onClick: () => setFormWeeklyDays(formWeeklyDays.filter((_, j) => j !== i)), style: {
                                                    background: "none", border: "none", color: "var(--error)", fontSize: 14,
                                                    cursor: "pointer", fontFamily: "inherit", lineHeight: 1,
                                                }, children: "\u00D7" }))] }, i)))] })), formMode === "interval" && (_jsxs("div", { style: { marginBottom: 10 }, children: [_jsx("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: "\u95F4\u9694\uFF08\u5206\u949F\uFF09" }), _jsx("input", { type: "number", min: 1, value: formIntervalMinutes, onChange: (e) => setFormIntervalMinutes(Number(e.target.value)), style: {
                                            width: "100%",
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        } })] })), _jsxs("div", { style: { marginBottom: 10 }, children: [_jsxs("div", { style: {
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            marginBottom: 6,
                                        }, children: [_jsxs("label", { style: { fontSize: 11, color: "var(--fg-dim)" }, children: ["\u94FE\u4EFB\u52A1 (", formChainTasks.length, ")"] }), _jsx("button", { onClick: addChainDraft, style: {
                                                    background: "none",
                                                    border: "none",
                                                    color: "var(--accent)",
                                                    fontSize: 11,
                                                    cursor: "pointer",
                                                    fontFamily: "inherit",
                                                }, children: "+ \u6DFB\u52A0" })] }), formChainTasks.map((ct, idx) => (_jsxs("div", { style: {
                                            padding: "8px 10px",
                                            marginBottom: 6,
                                            borderRadius: 6,
                                            background: "var(--bg-raised)",
                                            border: "1px solid var(--border)",
                                        }, children: [_jsx("input", { value: ct.name, onChange: (e) => updateChainDraft(idx, "name", e.target.value), placeholder: "\u4EFB\u52A1\u540D\u79F0", style: {
                                                    width: "100%",
                                                    padding: "4px 6px",
                                                    borderRadius: 3,
                                                    border: "1px solid var(--border)",
                                                    background: "var(--bg)",
                                                    color: "var(--fg-bright)",
                                                    fontSize: 11,
                                                    fontFamily: "inherit",
                                                    marginBottom: 4,
                                                } }), _jsx("textarea", { value: ct.description, onChange: (e) => updateChainDraft(idx, "description", e.target.value), placeholder: "\u4EFB\u52A1\u63CF\u8FF0\uFF08\u53D1\u7ED9 LLM \u7684\u63D0\u793A\uFF09", rows: 2, style: {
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
                                                } }), _jsx("div", { style: { display: "flex", justifyContent: "flex-end", gap: 4 }, children: _jsx("button", { onClick: () => removeChainDraft(idx), style: {
                                                        background: "none",
                                                        border: "none",
                                                        color: "var(--error)",
                                                        fontSize: 10,
                                                        cursor: "pointer",
                                                        fontFamily: "inherit",
                                                    }, children: "\u5220\u9664" }) })] }, idx)))] }), _jsxs("div", { style: { marginBottom: 10 }, children: [_jsx("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: "\u4F1A\u8BDD\u6A21\u5F0F" }), _jsxs("select", { value: formSessionMode, onChange: (e) => setFormSessionMode(e.target.value), style: {
                                            width: "100%",
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        }, children: [_jsx("option", { value: "new", children: "\u6BCF\u6B21\u65B0\u5EFA\u4F1A\u8BDD" }), _jsx("option", { value: "bind", children: "\u7ED1\u5B9A\u5DF2\u6709\u4F1A\u8BDD" })] }), formSessionMode === "bind" && (_jsxs("select", { value: formSessionId, onChange: (e) => setFormSessionId(e.target.value), style: {
                                            width: "100%",
                                            marginTop: 4,
                                            padding: "6px 10px",
                                            borderRadius: 4,
                                            border: "1px solid var(--border)",
                                            background: "var(--bg-raised)",
                                            color: "var(--fg-bright)",
                                            fontSize: 12,
                                            fontFamily: "inherit",
                                        }, children: [_jsx("option", { value: "", children: "-- \u9009\u62E9\u4F1A\u8BDD --" }), availableSessions.map((s) => (_jsx("option", { value: s.id, children: s.title || s.id.slice(0, 8) }, s.id)))] })), formSessionMode === "new" && (_jsxs(_Fragment, { children: [_jsx("input", { value: formSessionTitle, onChange: (e) => setFormSessionTitle(e.target.value), placeholder: "\u4F1A\u8BDD\u540D\uFF08\u7559\u7A7A\u7528\u4EFB\u52A1\u540D\uFF09", style: {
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
                                                } }), _jsxs("select", { value: formCompressionMode, onChange: (e) => setFormCompressionMode(e.target.value), style: {
                                                    width: "100%",
                                                    marginTop: 4,
                                                    padding: "6px 10px",
                                                    borderRadius: 4,
                                                    border: "1px solid var(--border)",
                                                    background: "var(--bg-raised)",
                                                    color: "var(--fg-bright)",
                                                    fontSize: 12,
                                                    fontFamily: "inherit",
                                                }, children: [_jsx("option", { value: "async", children: "\u5F02\u6B65\u538B\u7F29" }), _jsx("option", { value: "sync", children: "\u540C\u6B65\u538B\u7F29" })] })] }))] }), _jsxs("div", { style: { marginBottom: 10 }, children: [_jsxs("label", { style: { fontSize: 11, color: "var(--fg-dim)", display: "block", marginBottom: 4 }, children: ["\u68C0\u67E5\u95F4\u9694\uFF08", schedulerIntervalSec, " \u79D2\uFF09"] }), _jsx("input", { type: "range", min: 5, max: 120, value: schedulerIntervalSec, onChange: (e) => setSchedulerIntervalSec(Number(e.target.value)), style: { width: "100%", accentColor: "var(--accent)" } }), _jsxs("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 9, color: "var(--fg-dim)" }, children: [_jsx("span", { children: "5s (\u5FEB)" }), _jsx("span", { children: "120s (\u6162)" })] })] }), _jsxs("div", { style: { display: "flex", gap: 8, justifyContent: "flex-end" }, children: [_jsx("button", { className: "tb-btn", onClick: cancelEdit, style: { fontSize: 11 }, children: "\u53D6\u6D88" }), _jsx("button", { className: "tb-btn", onClick: handleSave, style: {
                                            fontSize: 11,
                                            background: "var(--accent)",
                                            color: "#fff",
                                            border: "none",
                                        }, disabled: !formName.trim(), children: "\u4FDD\u5B58" })] })] }))] })] }));
}
