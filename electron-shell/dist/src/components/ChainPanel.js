import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useRef, useEffect, useCallback } from "react";
import { agent } from "../store/agent";
let _taskCounter = 0;
export default function ChainPanel({ currentSessionId, onStartChain, chainState, executing }) {
    const [draftTasks, setDraftTasks] = useState([
        { id: `task-${++_taskCounter}`, name: "", description: "", supplement: "" },
    ]);
    const [globalSupplement, setGlobalSupplement] = useState("");
    const [collapsed, setCollapsed] = useState(false);
    const listRef = useRef(null);
    // AI 生成状态
    const [generatingTasks, setGeneratingTasks] = useState(new Set());
    const [showBulkGenerate, setShowBulkGenerate] = useState(false);
    const [bulkGoal, setBulkGoal] = useState("");
    const [bulkGenerating, setBulkGenerating] = useState(false);
    // 从磁盘恢复 chain 状态
    useEffect(() => {
        if (chainState && chainState.tasks.length > 0) {
            setDraftTasks(chainState.tasks.map((t) => ({
                id: t.id,
                name: t.name,
                description: t.description,
                supplement: t.supplement ?? "",
            })));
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
    const deleteTask = useCallback((id) => {
        if (draftTasks.length <= 1)
            return;
        setDraftTasks((prev) => prev.filter((t) => t.id !== id));
    }, [draftTasks.length]);
    // 更新字段
    const updateTask = useCallback((id, field, value) => {
        setDraftTasks((prev) => prev.map((t) => (t.id === id ? { ...t, [field]: value } : t)));
    }, []);
    // ---- AI: 为单个任务点生成描述 ----
    const generateDesc = useCallback(async (taskId) => {
        const task = draftTasks.find((t) => t.id === taskId);
        if (!task || !task.name.trim() || !currentSessionId)
            return;
        setGeneratingTasks((prev) => new Set([...prev, taskId]));
        let resultText = "";
        try {
            await agent.chat(`为以下任务生成一段简洁的任务描述，直接输出描述文本，不要额外解释:\n\n任务名: ${task.name}`, (state) => {
                if (state.done) {
                    resultText = state.blocks
                        .filter((b) => b.type === "text")
                        .map((b) => b.content ?? "")
                        .join("\n");
                }
            }, currentSessionId, "agent");
        }
        catch (e) {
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
    }, [currentSessionId, draftTasks, updateTask]);
    // ---- AI: 从目标描述批量生成任务列表 ----
    const handleBulkGenerate = useCallback(async () => {
        if (!bulkGoal.trim() || !currentSessionId)
            return;
        setBulkGenerating(true);
        let resultText = "";
        try {
            await agent.chat(`将以下目标拆解为任务列表，按以下格式输出（每个任务之间用 --- 分隔）:\n` +
                `TASK: <任务名>\nDESC: <任务描述>\n---\n` +
                `不要输出其他内容。\n\n目标: ${bulkGoal}`, (state) => {
                if (state.done) {
                    resultText = state.blocks
                        .filter((b) => b.type === "text")
                        .map((b) => b.content ?? "")
                        .join("\n");
                }
            }, currentSessionId, "agent");
        }
        catch (e) {
            console.error("bulkGenerate failed:", e);
            setBulkGenerating(false);
            return;
        }
        // 解析 AI 输出
        const parsed = [];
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
        if (valid.length === 0)
            return;
        onStartChain(valid.map((t) => ({
            name: t.name.trim(),
            description: t.description.trim(),
            supplement: globalSupplement.trim() || t.supplement.trim() || undefined,
        })));
    }, [draftTasks, globalSupplement, onStartChain]);
    // 渲染单个任务点的状态指示
    const getTaskStatusIcon = (task) => {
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
        return (_jsx("div", { className: "chain-panel chain-panel-collapsed", children: _jsxs("div", { className: "chain-collapse-bar", children: [_jsx("span", { className: "chain-collapse-title", children: "Chain (\u5DF2\u6536\u8D77)" }), _jsx("span", { className: "chain-collapse-summary", children: executing
                            ? chainState
                                ? `执行中 ${chainState.currentIndex + 1}/${chainState.tasks.length}`
                                : "执行中..."
                            : `${validTaskCount} 个任务` }), _jsx("button", { className: "chain-collapse-toggle", onClick: () => setCollapsed(false), title: "\u5C55\u5F00 Chain \u9762\u677F", children: "\u25B2" })] }) }));
    }
    const hasTitleNeedsDesc = draftTasks.some((t) => t.name.trim() && !t.description.trim());
    return (_jsxs("div", { className: "chain-panel", children: [_jsxs("div", { className: "chain-panel-header", children: [_jsx("span", { className: "chain-panel-title", children: "Chain" }), _jsxs("span", { className: "chain-panel-summary", children: [validTaskCount, " \u4E2A\u4EFB\u52A1", executing ? " · 执行中" : ""] }), !executing && (_jsx("button", { className: "chain-ai-bulk-btn", onClick: () => setShowBulkGenerate((v) => !v), title: "AI \u62C6\u89E3\u4EFB\u52A1", children: "\uD83E\uDD16 AI \u62C6\u89E3" })), _jsx("button", { className: "chain-collapse-toggle", onClick: () => setCollapsed(true), title: "\u6536\u8D77 Chain \u9762\u677F", children: "\u25BC" })] }), showBulkGenerate && !executing && (_jsxs("div", { className: "chain-bulk-generate", children: [_jsx("textarea", { className: "chain-bulk-input", value: bulkGoal, onChange: (e) => setBulkGoal(e.target.value), placeholder: "\u8F93\u5165\u4F60\u7684\u76EE\u6807\u63CF\u8FF0\uFF0CAI \u5C06\u81EA\u52A8\u62C6\u89E3\u4E3A\u4EFB\u52A1\u5217\u8868...", rows: 3, disabled: bulkGenerating }), _jsxs("div", { className: "chain-bulk-actions", children: [_jsx("button", { className: "chain-btn chain-ai-submit", onClick: handleBulkGenerate, disabled: !bulkGoal.trim() || bulkGenerating, children: bulkGenerating ? "生成中..." : "生成任务" }), _jsx("button", { className: "chain-btn chain-ai-cancel", onClick: () => { setShowBulkGenerate(false); setBulkGoal(""); }, disabled: bulkGenerating, children: "\u53D6\u6D88" })] })] })), chainState && chainState.tasks.length > 0 && executing && (_jsx("div", { className: "chain-status-bar", children: chainState.tasks.map((t, i) => (_jsxs("span", { className: `chain-status-item chain-status-${t.status}`, title: t.description, children: [getTaskStatusIcon(t), " ", t.name] }, t.id))) })), _jsxs("div", { className: "chain-supplement", children: [_jsx("label", { className: "chain-label", children: "\u8865\u5145\u4FE1\u606F\uFF08\u5148\u53D1\u7ED9 LLM\uFF0C\u518D\u6267\u884C\u5404\u4EFB\u52A1\u8BA1\u5212\uFF09\uFF1A" }), _jsx("textarea", { className: "chain-supplement-input", value: globalSupplement, onChange: (e) => setGlobalSupplement(e.target.value), placeholder: "\u9879\u76EE\u7684\u901A\u7528\u80CC\u666F\u3001\u6280\u672F\u6808\u3001\u7EA6\u675F\u6761\u4EF6\u7B49...", rows: 2, disabled: executing })] }), _jsxs("div", { className: "chain-task-list", ref: listRef, children: [_jsxs("div", { className: "chain-task-list-header", children: [_jsxs("label", { className: "chain-label", children: [draftTasks.length, " \u4E2A\u4EFB\u52A1\u70B9"] }), hasTitleNeedsDesc && !executing && (_jsx("button", { className: "chain-ai-fill-all", onClick: () => {
                                    draftTasks.forEach((t) => {
                                        if (t.name.trim() && !t.description.trim()) {
                                            generateDesc(t.id);
                                        }
                                    });
                                }, title: "\u4E3A\u6240\u6709\u6709\u6807\u9898\u7684\u4EFB\u52A1\u6279\u91CF\u586B\u5145\u63CF\u8FF0", children: "\u2726 \u5168\u90E8\u586B\u5145" }))] }), draftTasks.map((task, idx) => {
                        const isGenerating = generatingTasks.has(task.id);
                        const canGenerate = task.name.trim() && !task.description.trim() && !executing && !isGenerating;
                        return (_jsxs("div", { className: "chain-task-item", children: [_jsxs("div", { className: "chain-task-header", children: [_jsx("span", { className: "chain-task-index", children: idx + 1 }), _jsx("input", { className: "chain-task-name", value: task.name, onChange: (e) => updateTask(task.id, "name", e.target.value), placeholder: "\u4EFB\u52A1\u70B9\u540D\uFF08\u77ED\u6807\u9898\uFF09", disabled: executing }), draftTasks.length > 1 && !executing && (_jsx("button", { className: "chain-task-delete", onClick: () => deleteTask(task.id), title: "\u5220\u9664\u6B64\u4EFB\u52A1\u70B9", children: "\u00D7" }))] }), _jsxs("div", { className: "chain-task-desc-row", children: [_jsx("textarea", { className: "chain-task-desc", value: task.description, onChange: (e) => updateTask(task.id, "description", e.target.value), placeholder: "\u4EFB\u52A1\u63CF\u8FF0\uFF08\u53D1\u7ED9 LLM \u751F\u6210\u8BA1\u5212\uFF09", rows: 2, disabled: executing || isGenerating }), canGenerate && (_jsx("button", { className: "chain-ai-gen-btn", onClick: () => generateDesc(task.id), title: "AI \u751F\u6210\u63CF\u8FF0", children: isGenerating ? "..." : "✦" }))] }), isGenerating && (_jsx("span", { className: "chain-ai-gen-hint", children: "AI \u751F\u6210\u4E2D..." })), _jsx("input", { className: "chain-task-supplement", value: task.supplement, onChange: (e) => updateTask(task.id, "supplement", e.target.value), placeholder: "\u6B64\u4EFB\u52A1\u7684\u8865\u5145\u4FE1\u606F\uFF08\u53EF\u9009\uFF0C\u4F1A\u5148\u4E8E\u4EFB\u52A1\u63CF\u8FF0\u6CE8\u5165\uFF09", disabled: executing })] }, task.id));
                    })] }), _jsxs("div", { className: "chain-actions", children: [!executing && (_jsx("button", { className: "chain-btn chain-add-btn", onClick: addTask, children: "+ \u6DFB\u52A0\u4EFB\u52A1\u70B9" })), _jsx("button", { className: "chain-btn chain-start-btn", onClick: handleStart, disabled: !canStart, children: executing ? "执行中..." : "开始链式执行" })] })] }));
}
