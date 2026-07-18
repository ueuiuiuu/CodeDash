import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useRef, useEffect, useCallback, useMemo, Fragment } from "react";
import { agent, getModels, getActiveModel, setActiveModel, applyModelConfig, } from "../store/agent";
import MarkdownView from "./MarkdownView";
import FileChangeBar from "./FileChangeBar";
import { hasPlanStructure } from "./PlanMessageCard";
import ExploredSection from "./ExploredSection";
import PlanTodos from "./PlanTodos";
import ChainPanel from "./ChainPanel";
import PreviewPanel from "./PreviewPanel";
import { editorStore } from "../store/editor";
// ---- 工具名称 → 中文短标签 ----
const TOOL_LABELS = {
    Bash: "执行命令",
    ReadFile: "读取文件",
    EditFile: "编辑文件",
    WriteFile: "写入文件",
    Glob: "搜索文件",
    Grep: "搜索内容",
    WebFetch: "抓取网页",
};
function toolLabel(name) {
    return TOOL_LABELS[name] ?? name;
}
/** 从 tool arguments 中提取一句话描述 */
function toolSummary(name, args) {
    try {
        const p = JSON.parse(args);
        if (p.description)
            return p.description;
        if (p.command)
            return `$ ${p.command}`;
        if (p.file_path)
            return p.file_path;
        if (p.path)
            return p.path;
        if (p.pattern)
            return `"${p.pattern}"`;
        if (p.glob_pattern)
            return `"${p.glob_pattern}"`;
    }
    catch {
        /* ignore */
    }
    return "";
}
// ---- 子组件：Diff 展示 (EditFile 结果) ----
function DiffView({ diff }) {
    const { file_path, line_start, old_lines, new_lines } = diff;
    const rows = [];
    let oi = 0;
    let ni = 0;
    let ln = line_start;
    while (oi < old_lines.length || ni < new_lines.length) {
        const ol = old_lines[oi];
        const nl = new_lines[ni];
        if (ol !== undefined && nl !== undefined && ol === nl) {
            rows.push({ kind: "context", num: ln, text: ol });
            oi++;
            ni++;
            ln++;
        }
        else {
            if (ol !== undefined && (nl === undefined || ol !== nl)) {
                rows.push({ kind: "removed", num: ln, text: ol });
                oi++;
                ln++;
            }
            if (nl !== undefined && (ol === undefined || ol !== nl)) {
                rows.push({ kind: "added", num: null, text: nl });
                ni++;
            }
        }
    }
    return (_jsxs("div", { className: "diff-block", children: [_jsxs("div", { className: "diff-header", children: [file_path, " ", _jsxs("span", { className: "diff-range", children: ["L", line_start] })] }), _jsx("div", { className: "diff-lines", children: rows.map((r, i) => (_jsxs("div", { className: `diff-line ${r.kind}`, children: [_jsx("span", { className: "diff-num", children: r.kind === "removed" ? r.num : r.kind === "context" ? r.num : "" }), _jsx("span", { className: "diff-prefix", children: r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " " }), _jsx("span", { className: "diff-text", children: r.text })] }, i))) })] }));
}
// ---- 子组件：工具行（Cursor 风格）+ diff ----
function ToolCallLine({ tc }) {
    const [open, setOpen] = useState(false);
    const done = tc.status === "completed" || tc.status === "error";
    const icon = tc.status === "completed"
        ? "✓"
        : tc.status === "error"
            ? "✗"
            : tc.status === "running"
                ? "⟳"
                : "○";
    const summary = toolSummary(tc.name, tc.arguments);
    const hasDiff = tc.result?.diff != null;
    return (_jsxs("div", { className: `tl-line ${tc.status}`, children: [_jsxs("div", { className: "tl-header", onClick: () => done && setOpen(!open), children: [_jsx("span", { className: "tl-icon", children: icon }), _jsx("span", { className: "tl-name", children: toolLabel(tc.name) }), summary && _jsx("span", { className: "tl-arg", children: summary }), done && _jsx("span", { className: "tl-toggle", children: open ? "▾" : "▸" })] }), open && (_jsx("div", { className: "tl-result", onClick: (e) => e.stopPropagation(), children: hasDiff ? (_jsx(DiffView, { diff: tc.result.diff })) : ((tc.result?.output || tc.result?.error || "").slice(0, 500)) }))] }));
}
// ---- 子组件：Thought（可折叠推理） ----
function ThoughtBlock({ content }) {
    const [open, setOpen] = useState(false);
    const preview = content.slice(0, 150).replace(/\n/g, " ");
    return (_jsxs("div", { className: "thought-block", children: [_jsxs("div", { className: "thought-header", onClick: () => setOpen(!open), children: [_jsx("span", { className: "thought-toggle", children: open ? "▼" : "▶" }), _jsx("span", { className: "thought-label", children: "Thought" }), _jsx("span", { className: "thought-preview", title: content.slice(0, 500), children: preview })] }), open && _jsx("div", { className: "thought-body", children: content })] }));
}
// ---- 子组件：流式状态指示器 ----
function StreamIndicator({ state }) {
    if (state.done || state.error)
        return null;
    // 工具执行中 / 规划中始终显示指示器，即使已有文本输出
    const isActivePhase = state.status === "executing" || state.status === "planning";
    const hasText = state.blocks.some((b) => b.type === "text" && b.content);
    if (hasText && !isActivePhase)
        return null;
    let hint;
    if (state.status === "recalling")
        hint = "正在检索记忆...";
    else if (state.status === "awaiting_approval")
        hint = "Awaiting approval...";
    else if (state.status === "executing")
        hint = "Executing...";
    else if (state.status === "planning")
        hint = "Planning next moves...";
    else
        hint = "Thinking...";
    return (_jsxs("div", { className: "stream-hint", children: [_jsx("span", { className: "dot-pulse" }), _jsx("span", { className: "hint-text", children: hint })] }));
}
// ---- 子组件：审批卡片 ----
function ApprovalCard({ pending, onApprove, onReject, approving, }) {
    return (_jsxs("div", { className: "approval-card", children: [_jsxs("div", { className: "approval-header", children: [_jsx("span", { className: "approval-icon", children: "\u26A0" }), _jsx("span", { children: "\u6279\u51C6\u5DE5\u5177\u6267\u884C" })] }), _jsx("div", { className: "approval-tool-name", children: toolLabel(pending.toolName) }), _jsx("div", { className: "approval-args", children: toolSummary(pending.toolName, pending.arguments) }), _jsxs("div", { className: "approval-actions", children: [_jsx("button", { className: "approval-btn approve", onClick: onApprove, disabled: approving, children: approving ? "..." : "批准" }), _jsx("button", { className: "approval-btn reject", onClick: onReject, disabled: approving, children: "\u62D2\u7EDD" })] })] }));
}
export default function ChatPanel({ currentSessionId, onRefreshTree, onOpenDiff, pendingInput, onClearPending, pendingFullMessage, onClearFullMessage, pendingAutoSend, onClearAutoSend }) {
    const [messages, setMessages] = useState([]);
    const [input, setInput] = useState("");
    const [sending, setSending] = useState(false);
    const [isActive, setIsActive] = useState(false);
    const [queuedItems, setQueuedItems] = useState([]);
    const [currentStream, setCurrentStream] = useState(null);
    const [approving, setApproving] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [chooseMode, setChooseMode] = useState(false);
    const [indexingPhase, setIndexingPhase] = useState("");
    const [agentMode, setAgentMode] = useState("agent");
    // 记录实际用于执行 plan 的模式，区分用户手动切换 vs 内部执行
    const executingPlanRef = useRef(false);
    // 流输出节流 ref，降低 chain 执行时的消息渲染频率
    const _streamThrottleRef = useRef(0);
    const [modeMenuOpen, setModeMenuOpen] = useState(false);
    const [fileChanges, setFileChanges] = useState([]);
    const [todos, setTodos] = useState([]);
    const [expandedUserMsgs, setExpandedUserMsgs] = useState(new Set());
    const [planData, setPlanData] = useState(null);
    const [executingPlan, setExecutingPlan] = useState(false);
    const [chainState, setChainState] = useState(null);
    const [executingChain, setExecutingChain] = useState(false);
    const [activeTab, setActiveTab] = useState("chat");
    const [copyMenuAsstIdx, setCopyMenuAsstIdx] = useState(null);
    const [models, setModels] = useState([]);
    const [activeModel, setActiveModelState] = useState("");
    const [modelMenuOpen, setModelMenuOpen] = useState(false);
    const [ctxUsage, setCtxUsage] = useState(null);
    const todoAnchorIdx = useRef(-1);
    const planMsgIndexRef = useRef(-1);
    const chatEndRef = useRef(null);
    const bottomModeRef = useRef(null);
    const modelDropdownRef = useRef(null);
    const onRefreshTreeRef = useRef(onRefreshTree);
    const messagesRef = useRef(messages);
    const agentModeRef = useRef(agentMode);
    useEffect(() => { messagesRef.current = messages; });
    useEffect(() => { agentModeRef.current = agentMode; }, [agentMode]);
    useEffect(() => {
        onRefreshTreeRef.current = onRefreshTree;
    });
    // 初始化模型列表
    useEffect(() => {
        const m = getModels();
        setModels(m);
        const active = getActiveModel();
        const selectedModel = active
            ? m.find((mc) => mc.name === active)
            : m.length > 0 ? m[0] : null;
        if (selectedModel) {
            setActiveModelState(selectedModel.name);
            if (active !== selectedModel.name)
                setActiveModel(selectedModel.name);
            // 启动时立即推送模型配置到后端，确保 agent-core 使用正确的 API 地址和 Key
            applyModelConfig(selectedModel).catch(() => { });
        }
    }, []);
    // 监听队列和活跃状态
    useEffect(() => {
        const u1 = agent.onQueueChange(setQueuedItems);
        const u2 = agent.onActiveChange(setIsActive);
        return () => { u1(); u2(); };
    }, []);
    // 监听索引进度
    useEffect(() => {
        const u3 = agent.onIndexingChange((phase) => {
            setIndexingPhase(phase);
            if (phase === "done") {
                // done 后延迟 1 秒清除，避免闪烁
                setTimeout(() => setIndexingPhase(""), 1000);
            }
        });
        return u3;
    }, []);
    // 监听 Plan 生成、步骤更新、Todo 更新（只注册一次，通过 messagesRef 访问最新 messages）
    useEffect(() => {
        const u4 = agent.onPlanGenerated((event) => {
            if (event.plan) {
                const msgs = messagesRef.current;
                planMsgIndexRef.current = msgs.length - 2;
                todoAnchorIdx.current = msgs.length - 2;
                setPlanData({ title: event.plan.title, status: event.plan.status });
                // 从 Plan 步骤自动初始化 todos
                const steps = event.plan.steps;
                if (steps && steps.length > 0) {
                    setTodos(steps.map((s, i) => ({
                        id: `step-${i + 1}`,
                        content: s.description ?? s.content ?? `Step ${i + 1}`,
                        status: s.status === "done" ? "completed" : "pending",
                        dependencies: s.deps ?? s.dependencies,
                    })));
                }
            }
        });
        const u5 = agent.onPlanUpdate((event) => {
            // 非 Plan / Chain 模式且非执行中 → 忽略旧 plan 更新
            if (agentModeRef.current !== "plan" && agentModeRef.current !== "chain" && !executingPlanRef.current)
                return;
            if (event.plan) {
                setPlanData({ title: event.plan.title, status: event.plan.status });
                // 同步更新 todos（当 plan.md 被 EditFile 更新时触发）
                // 注意：仅当 todo 尚未有更细粒度的状态时才覆盖
                const steps = event.plan.steps;
                if (steps && steps.length > 0) {
                    setTodos((prevTodos) => {
                        const prevMap = new Map(prevTodos.map((t) => [t.id, t]));
                        return steps.map((s, i) => {
                            const id = `step-${i + 1}`;
                            const prev = prevMap.get(id);
                            const newStatus = s.status === "done" ? "completed" : "pending";
                            // 保留更细粒度的 in_progress 状态，不让 plan_step 的 pending 覆盖
                            const actualStatus = prev?.status === "in_progress" && newStatus === "pending"
                                ? "in_progress"
                                : newStatus;
                            return {
                                id,
                                content: s.description ?? s.content ?? `Step ${i + 1}`,
                                status: actualStatus,
                                dependencies: s.deps ?? s.dependencies,
                            };
                        });
                    });
                }
            }
        });
        const u6 = agent.onTodoUpdate((updatedTodos) => {
            // 非 Plan / Chain 模式且非执行中 → 忽略 todo 更新
            if (agentModeRef.current !== "plan" && agentModeRef.current !== "chain" && !executingPlanRef.current)
                return;
            setTodos(updatedTodos);
            // 记录 todos 应锚定到当前最后一个 user 消息位置
            if (updatedTodos.length > 0 && todoAnchorIdx.current < 0) {
                const msgs = messagesRef.current;
                for (let i = msgs.length - 1; i >= 0; i--) {
                    if (msgs[i].role === "user") {
                        todoAnchorIdx.current = i;
                        break;
                    }
                }
            }
        });
        const u7 = agent.onContextUsage((usage) => {
            setCtxUsage(usage);
        });
        const u8 = agent.onChainNext((evt) => {
            setChainState((prev) => {
                if (!prev)
                    return prev;
                const updated = {
                    ...prev,
                    tasks: prev.tasks.map((t) => t.id === evt.task.id
                        ? { ...t, status: "in_progress", name: evt.task.name, description: evt.task.description }
                        : t),
                    currentIndex: evt.index,
                };
                return updated;
            });
        });
        const u9 = agent.onChainDone(() => {
            setExecutingChain(false);
            setChainState((prev) => {
                if (!prev)
                    return prev;
                return {
                    ...prev,
                    tasks: prev.tasks.map((t) => t.status === "in_progress" ? { ...t, status: "completed" } : t),
                };
            });
        });
        const u10 = agent.onChainContinue(() => {
            // 链队列还有更多任务，保持 executingChain 为 true
        });
        return () => { u4(); u5(); u6(); u7(); u8(); u9(); u10(); };
    }, []);
    useEffect(() => {
        setMessages([]);
        setCurrentStream(null);
        setSending(false);
        setApproving(false);
        setTodos([]);
        setPlanData(null);
        setExpandedUserMsgs(new Set());
        todoAnchorIdx.current = -1;
        planMsgIndexRef.current = -1;
        // 加载会话历史
        if (currentSessionId) {
            loadHistory(currentSessionId);
        }
    }, [currentSessionId]);
    // 接收来自编辑器选区的 "Add to Chat" 内容（追加模式）
    useEffect(() => {
        if (pendingInput != null && pendingInput !== "") {
            setInput((prev) => (prev ? prev + "\n" + pendingInput : pendingInput));
            onClearPending?.();
        }
    }, [pendingInput]);
    // 存储完整消息（追加模式，用户看到精简版，发送时替换为完整版）
    const fullMessageRef = useRef(null);
    useEffect(() => {
        if (pendingFullMessage != null && pendingFullMessage !== "") {
            fullMessageRef.current = fullMessageRef.current
                ? fullMessageRef.current + "\n\n" + pendingFullMessage
                : pendingFullMessage;
            onClearFullMessage?.();
        }
    }, [pendingFullMessage]);
    // 用户手动清空输入框时，同步清空完整消息
    useEffect(() => {
        if (input === "" && fullMessageRef.current) {
            fullMessageRef.current = null;
        }
    }, [input]);
    async function loadHistory(sessionId) {
        try {
            const history = await agent.getSessionHistory(sessionId);
            if (!history || history.length === 0)
                return;
            const msgs = [];
            for (const item of history) {
                if (item.role === "user") {
                    msgs.push({ role: "user", blocks: [{ type: "text", content: item.content }] });
                }
                else if (item.role === "assistant") {
                    const blocks = [];
                    if (item.content) {
                        blocks.push({ type: "text", content: item.content });
                    }
                    if (item.tool_calls) {
                        for (const tc of item.tool_calls) {
                            blocks.push({
                                type: "tool",
                                call: {
                                    id: tc.id,
                                    name: tc.function?.name ?? "",
                                    arguments: tc.function?.arguments ?? "",
                                    status: "completed",
                                },
                            });
                        }
                    }
                    // 合并到上一个 assistant 消息（tool loop 产生多个连续 assistant）
                    const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
                    if (last && last.role === "assistant") {
                        last.blocks.push(...blocks);
                    }
                    else {
                        msgs.push({ role: "assistant", blocks });
                    }
                }
            }
            if (msgs.length > 0) {
                setMessages(msgs);
            }
            // 从磁盘恢复 todos
            try {
                const todoStatus = await agent.todoStatus(sessionId);
                if (todoStatus?.todos && todoStatus.todos.length > 0) {
                    setTodos(todoStatus.todos);
                }
            }
            catch {
                // todos 恢复失败不影响
            }
        }
        catch {
            // 历史加载失败不影响
        }
    }
    const handleApprove = useCallback(async () => {
        setApproving(true);
        try {
            await agent.approveTool();
        }
        catch (e) {
            console.error("approve failed", e);
        }
        finally {
            setApproving(false);
        }
    }, []);
    const handleReject = useCallback(async () => {
        setApproving(true);
        try {
            await agent.rejectTool();
        }
        catch (e) {
            console.error("reject failed", e);
        }
        finally {
            setApproving(false);
        }
    }, []);
    useEffect(() => {
        chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, currentStream]);
    const handleSend = useCallback(async (forcedMsg) => {
        // 如果有 fullMessage，用完整版替换 input 内容
        let actualMsg = forcedMsg ?? input;
        const fullOverride = fullMessageRef.current;
        if (!forcedMsg && fullOverride) {
            actualMsg = fullOverride;
            fullMessageRef.current = null;
            onClearFullMessage?.();
        }
        const userMsg = actualMsg.trim();
        if (!userMsg)
            return;
        if (stopping)
            return;
        setInput("");
        setSending(true);
        // 立即显示 Thinking... 指示器，不等首事件到达
        setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });
        // 捕获当前消息的 assistant 索引（user 在 messages.length，assistant 在 messages.length+1）
        const asstIdx = messages.length + 1;
        // 首次提问标记（在添加消息前记录）
        const wasFirstMsg = messages.length === 0;
        setMessages((prev) => [...prev, { role: "user", blocks: [{ type: "text", content: userMsg }] }]);
        setMessages((prev) => [...prev, { role: "assistant", blocks: [] }]);
        try {
            await agent.chat(userMsg, (state) => {
                setCurrentStream(state);
                setMessages((prev) => {
                    const updated = [...prev];
                    if (asstIdx >= 0 && asstIdx < updated.length) {
                        const target = updated[asstIdx];
                        if (state.error) {
                            target.role = "error";
                            target.blocks = [{ type: "text", content: state.error }];
                        }
                        else {
                            target.blocks = state.blocks.map((b) => {
                                if (b.type === "tool") {
                                    return { ...b, call: { ...b.call } };
                                }
                                return { ...b };
                            });
                        }
                    }
                    return updated;
                });
                if (state.done) {
                    setCurrentStream(null);
                    setSending(false);
                    onRefreshTreeRef.current?.();
                }
            }, currentSessionId, agentMode);
            // 首次提问后直接用提问内容作为会话标题（截断）
            if (wasFirstMsg && currentSessionId) {
                const truncated = userMsg.length > 50 ? userMsg.slice(0, 50) + "..." : userMsg;
                agent.request("session/title", { sessionId: currentSessionId, title: truncated }).catch(() => { });
            }
        }
        catch (e) {
            const errorMsg = e instanceof Error ? e.message : String(e);
            setMessages((prev) => [
                ...prev,
                { role: "error", blocks: [{ type: "text", content: errorMsg }] },
            ]);
            setCurrentStream(null);
            setSending(false);
        }
    }, [input, stopping, currentSessionId, agentMode]);
    // 自动发送消息（Editor 的 "Edit" → Agent）
    const handleSendRef = useRef(handleSend);
    handleSendRef.current = handleSend;
    useEffect(() => {
        if (pendingAutoSend != null && pendingAutoSend !== "") {
            handleSendRef.current(pendingAutoSend);
            onClearAutoSend?.();
        }
    }, [pendingAutoSend]);
    const handleStop = useCallback(async () => {
        setStopping(true);
        try {
            await agent.stopChat();
        }
        catch {
            // ignore
        }
        finally {
            setStopping(false);
            setSending(false);
            setCurrentStream(null);
        }
    }, []);
    const handleCancelQueued = useCallback((id) => {
        agent.cancelQueuedMessage(id);
    }, []);
    const handleQueue = useCallback(async () => {
        setChooseMode(false);
        handleSend();
    }, [handleSend]);
    const handleSteer = useCallback(async () => {
        const msg = input.trim();
        if (!msg)
            return;
        setInput("");
        setChooseMode(false);
        await agent.steer(msg);
    }, [input]);
    // Chain 模式：启动链式执行
    const executeChainTask = useCallback(async (taskIndex, tasks) => {
        if (!currentSessionId)
            return;
        const task = tasks[taskIndex];
        const planPath = await (async () => {
            try {
                const status = (await agent.request("plan/status", { sessionId: currentSessionId }));
                return status?.path ?? "";
            }
            catch {
                return "";
            }
        })();
        const execMsg = planPath
            ? `请按计划文件执行。计划文件路径: \`${planPath}\`\n\n执行规则:\n1. 使用 ReadFile 读取计划文件，了解每个步骤的状态\n2. 逐个步骤执行，每完成一步立即用 EditFile 更新计划文件中对应步骤的状态\n3. 优先执行 deps 已全部满足的步骤\n4. 步骤失败则标记为 - [!] 并继续\n5. 禁止输出进度叙述文字，直接执行即可\n6. 全部完成后输出简短总结`
            : `请执行当前计划中的任务。`;
        setMessages((prev) => [
            ...prev,
            { role: "user", hidden: true, blocks: [{ type: "text", content: execMsg }] },
        ]);
        setMessages((prev) => [...prev, { role: "assistant", blocks: [] }]);
        setSending(true);
        setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });
        try {
            await agent.chat(execMsg, (state) => {
                // 节流：非 done 状态下，30ms 内只更新一次（≈33fps），减少频闪
                const now = Date.now();
                if (!state.done && now - _streamThrottleRef.current < 30)
                    return;
                _streamThrottleRef.current = now;
                setCurrentStream(state);
                setMessages((prev) => {
                    const updated = [...prev];
                    // 动态索引：始终更新最后一条 assistant 消息（与普通聊天一致）
                    const asstIdx = updated.length - 1;
                    if (asstIdx >= 0 && updated[asstIdx].role === "assistant") {
                        const target = updated[asstIdx];
                        if (state.error) {
                            target.role = "error";
                            target.blocks = [{ type: "text", content: state.error }];
                        }
                        else {
                            target.blocks = state.blocks;
                        }
                    }
                    return updated;
                });
                if (state.done) {
                    setCurrentStream(null);
                    setSending(false);
                    onRefreshTree?.();
                }
            }, currentSessionId, "agent");
            // 更新 chain 状态：当前任务完成
            setChainState((prev) => {
                if (!prev)
                    return prev;
                return {
                    ...prev,
                    tasks: prev.tasks.map((t, i) => i === taskIndex ? { ...t, status: "completed" } : t),
                };
            });
        }
        catch (e) {
            console.error("chain task execution failed:", e);
            setCurrentStream(null);
            setSending(false);
        }
    }, [currentSessionId, onRefreshTree]);
    const handleStartChain = useCallback(async (tasks) => {
        if (!currentSessionId || tasks.length === 0)
            return;
        setExecutingChain(true);
        // 清空 chat 消息栈
        setMessages([]);
        setCurrentStream(null);
        // 读取 Yolo 模式
        let isYolo = false;
        try {
            const raw = localStorage.getItem("udash_settings");
            if (raw) {
                const saved = JSON.parse(raw);
                isYolo = saved.permissionMode === "yolo";
            }
        }
        catch { }
        // 1. 添加任务到后端链队列
        const res = await agent.chainAdd(currentSessionId, tasks);
        if (res?.chain) {
            setChainState(res.chain);
        }
        // 2. 取第一个任务
        const first = tasks[0];
        const supplementPart = first.supplement
            ? `[补充信息]\n${first.supplement}\n\n`
            : "";
        const planMessage = supplementPart +
            `请为以下任务制定执行计划:\n\n` +
            `任务名: ${first.name}\n` +
            `${first.description}\n\n` +
            `注意: 这是链式队列中的第 1/${tasks.length} 个任务。完成后等待系统自动推进。`;
        // 3. 显示用户消息
        const userMsg = `[Chain] ${first.name}: ${first.description}`;
        setMessages((prev) => [
            ...prev,
            { role: "user", blocks: [{ type: "text", content: userMsg }] },
        ]);
        setMessages((prev) => [
            ...prev,
            { role: "assistant", blocks: [] },
        ]);
        setSending(true);
        setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });
        // 4. Plan 模式生成计划
        try {
            await agent.chat(planMessage, (state) => {
                setCurrentStream(state);
                setMessages((prev) => {
                    const updated = [...prev];
                    const asstIdx = updated.length - 1;
                    if (asstIdx >= 0) {
                        const target = updated[asstIdx];
                        if (state.error) {
                            target.role = "error";
                            target.blocks = [{ type: "text", content: state.error }];
                        }
                        else {
                            target.blocks = state.blocks;
                        }
                    }
                    return updated;
                });
                if (state.done) {
                    setCurrentStream(null);
                    onRefreshTree?.();
                }
            }, currentSessionId, "plan");
            // 5. Yolo 模式下自动执行所有任务；非 Yolo 则等待用户手动点击
            if (isYolo) {
                // 执行第一个任务
                await executeChainTask(0, tasks);
                // 同步后端链队列：标记第一个任务完成，推进到下一个
                try {
                    await agent.chainAdvance(currentSessionId);
                }
                catch { }
                // 依次为剩余任务生成计划并执行
                for (let i = 1; i < tasks.length; i++) {
                    const task = tasks[i];
                    const supp = task.supplement
                        ? `[补充信息]\n${task.supplement}\n\n`
                        : "";
                    const planMsg = supp +
                        `上一个任务已完成，chain 队列自动推进。\n\n` +
                        `请为以下任务制定执行计划:\n\n` +
                        `任务名: ${task.name}\n` +
                        `${task.description}\n\n` +
                        `注意: 这是链式队列中的第 ${i + 1}/${tasks.length} 个任务。`;
                    const chainUserMsg = `[Chain] ${task.name}: ${task.description}`;
                    setMessages((prev) => [
                        ...prev,
                        { role: "user", blocks: [{ type: "text", content: chainUserMsg }] },
                    ]);
                    setMessages((prev) => [
                        ...prev,
                        { role: "assistant", blocks: [] },
                    ]);
                    setSending(true);
                    setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });
                    await agent.chat(planMsg, (state) => {
                        setCurrentStream(state);
                        setMessages((prev) => {
                            const updated = [...prev];
                            const asstIdx = updated.length - 1;
                            if (asstIdx >= 0) {
                                const target = updated[asstIdx];
                                if (state.error) {
                                    target.role = "error";
                                    target.blocks = [{ type: "text", content: state.error }];
                                }
                                else {
                                    target.blocks = state.blocks;
                                }
                            }
                            return updated;
                        });
                        if (state.done) {
                            setCurrentStream(null);
                            onRefreshTree?.();
                        }
                    }, currentSessionId, "plan");
                    // 更新 chain 状态：当前任务进行中
                    setChainState((prev) => {
                        if (!prev)
                            return prev;
                        return {
                            ...prev,
                            currentIndex: i,
                            tasks: prev.tasks.map((t, idx) => idx === i ? { ...t, status: "in_progress" } : t),
                        };
                    });
                    await executeChainTask(i, tasks);
                    // 同步后端链队列：标记当前任务完成，推进到下一个
                    try {
                        await agent.chainAdvance(currentSessionId);
                    }
                    catch { }
                }
                // 全部完成
                setChainState((prev) => {
                    if (!prev)
                        return prev;
                    return {
                        ...prev,
                        tasks: prev.tasks.map((t) => t.status === "in_progress" ? { ...t, status: "completed" } : t),
                    };
                });
            }
            // Yolo 模式：全部完成后清理后端链队列
            if (isYolo) {
                try {
                    await agent.chainClear(currentSessionId);
                }
                catch { }
            }
        }
        catch (e) {
            const errorMsg = e instanceof Error ? e.message : String(e);
            setMessages((prev) => [
                ...prev,
                { role: "error", blocks: [{ type: "text", content: errorMsg }] },
            ]);
        }
        finally {
            setSending(false);
            setCurrentStream(null);
            setExecutingChain(false);
        }
    }, [currentSessionId, onRefreshTree, executeChainTask]);
    // 切换 Agent 模式时清除旧的 Plan 状态
    const handleModeChange = useCallback((mode) => {
        setAgentMode(mode);
        setModeMenuOpen(false);
        // 用户手动切换模式时，清理上次的 Plan 状态
        setPlanData(null);
        setTodos([]);
        todoAnchorIdx.current = -1;
        planMsgIndexRef.current = -1;
        executingPlanRef.current = false;
        // 切换到 chain 时，从磁盘加载 chain 状态
        if (mode === "chain" && currentSessionId) {
            agent.chainStatus(currentSessionId).then((res) => {
                if (res?.chain)
                    setChainState(res.chain);
            }).catch(() => { });
        }
    }, [currentSessionId]);
    useEffect(() => {
        if (!modeMenuOpen)
            return;
        const handler = (e) => {
            if (bottomModeRef.current && !bottomModeRef.current.contains(e.target)) {
                setModeMenuOpen(false);
            }
        };
        // 用 mousedown 而非 click，避免与 React 事件竞态
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [modeMenuOpen]);
    // 点击外部关闭 model 下拉
    useEffect(() => {
        if (!modelMenuOpen)
            return;
        const handler = (e) => {
            if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target)) {
                setModelMenuOpen(false);
            }
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [modelMenuOpen]);
    const handleKeyDown = (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (isActive && input.trim() && !chooseMode) {
                setChooseMode(true);
            }
            else {
                handleSend();
            }
        }
        if (e.key === "Escape" && chooseMode) {
            setChooseMode(false);
        }
    };
    const handleUndoFile = useCallback((item) => {
        setFileChanges((prev) => prev.map((f) => (f.id === item.id ? { ...f, accepted: false } : f)));
    }, []);
    const handleAcceptFile = useCallback((item) => {
        setFileChanges((prev) => prev.map((f) => (f.id === item.id ? { ...f, accepted: true } : f)));
    }, []);
    const handleKeepAll = useCallback(() => {
        setFileChanges([]);
    }, []);
    const handleOpenPlanFile = useCallback(async () => {
        if (!currentSessionId)
            return;
        try {
            const status = await agent.request("plan/status", { sessionId: currentSessionId });
            const planPath = status?.path;
            if (planPath) {
                const result = await window.udash.fileRead(planPath);
                if (result.content !== undefined) {
                    editorStore.openFile(planPath, result.content);
                }
            }
        }
        catch {
            // 打开失败忽略
        }
    }, [currentSessionId]);
    const handleExecutePlan = useCallback(async () => {
        if (!currentSessionId || executingPlan || sending)
            return;
        setExecutingPlan(true);
        executingPlanRef.current = true;
        // 获取计划文件路径
        let planPath = "";
        try {
            const status = await agent.request("plan/status", { sessionId: currentSessionId });
            planPath = status?.path ?? "";
        }
        catch {
            planPath = "";
        }
        // 将 plan 状态更新为 executing
        if (planData) {
            setPlanData({ ...planData, status: "executing" });
        }
        // 构造执行消息
        const execMsg = planPath
            ? `请按计划文件执行。计划文件路径: \`${planPath}\`\n\n执行规则：\n1. 使用 ReadFile 读取计划文件，了解每个步骤的状态\n2. 逐个步骤执行，每完成一步立即用 EditFile 更新计划文件中对应步骤的状态\n3. 优先执行 deps 已全部满足的步骤\n4. 步骤失败则标记为 - [!] 并继续\n5. 禁止输出进度叙述文字，直接执行即可\n6. 全部完成后输出简短总结`
            : `请执行当前计划中的任务。`;
        const execAsstIdx = messages.length + 1;
        setMessages((prev) => [...prev, { role: "user", hidden: true, blocks: [{ type: "text", content: execMsg }] }]);
        setMessages((prev) => [...prev, { role: "assistant", blocks: [] }]);
        setSending(true);
        setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });
        try {
            await agent.chat(execMsg, (state) => {
                setCurrentStream(state);
                setMessages((prev) => {
                    const updated = [...prev];
                    if (execAsstIdx >= 0 && execAsstIdx < updated.length) {
                        const target = updated[execAsstIdx];
                        if (state.error) {
                            target.role = "error";
                            target.blocks = [{ type: "text", content: state.error }];
                        }
                        else {
                            target.blocks = state.blocks.map((b) => {
                                if (b.type === "tool")
                                    return { ...b, call: { ...b.call } };
                                return { ...b };
                            });
                        }
                    }
                    return updated;
                });
                if (state.done) {
                    setCurrentStream(null);
                    setSending(false);
                    setExecutingPlan(false);
                    executingPlanRef.current = false;
                    onRefreshTreeRef.current?.();
                    // 从后端刷新 plan 状态（防止 plan_step_update 未送达时 planData 一直 stuck 在 executing）
                    if (currentSessionId) {
                        agent.planStatus(currentSessionId).then((res) => {
                            if (res?.plan && res.exists) {
                                setPlanData({ title: res.plan.title, status: res.plan.status });
                            }
                            else {
                                // 计划文件不再存在，清除 plan 状态
                                setPlanData(null);
                            }
                        }).catch(() => { });
                    }
                    // 推进后端链队列
                    (async () => {
                        try {
                            const adv = await agent.chainAdvance(currentSessionId);
                            if (adv?.task) {
                                setChainState(adv.chain);
                                // 还有更多链任务，通知前端
                                if (adv.chain.tasks.some(t => t.status === "in_progress" || t.status === "pending")) {
                                    setExecutingChain(true);
                                }
                            }
                            else if (adv?.chain) {
                                setChainState(adv.chain);
                                // 链任务全部完成
                                setExecutingChain(false);
                                try {
                                    await agent.chainClear(currentSessionId);
                                }
                                catch { }
                            }
                        }
                        catch { }
                    })();
                }
            }, currentSessionId, "agent");
        }
        catch (e) {
            console.error("execute plan failed:", e);
            setCurrentStream(null);
            setSending(false);
            setExecutingPlan(false);
            executingPlanRef.current = false;
            // 执行出错时也尝试刷新 plan 状态
            if (currentSessionId) {
                agent.planStatus(currentSessionId).then((res) => {
                    if (res?.plan && res.exists) {
                        setPlanData({ title: res.plan.title, status: res.plan.status });
                    }
                }).catch(() => { });
            }
        }
    }, [currentSessionId, executingPlan, sending, planData, planMsgIndexRef]);
    const isLastAssistant = (i) => i === messages.length - 1 &&
        currentStream &&
        !currentStream.done &&
        !currentStream.error;
    /** 按 type 渲染单个 block */
    const renderBlock = (block, idx, streaming) => {
        switch (block.type) {
            case "thinking":
                return block.content ? (_jsx(ThoughtBlock, { content: block.content }, idx)) : null;
            case "text":
                return block.content ? (streaming ? (_jsx("pre", { className: "md-raw", children: block.content }, idx)) : (_jsx(MarkdownView, { content: block.content }, idx))) : null;
            case "tool":
                return _jsx(ToolCallLine, { tc: block.call }, idx);
            default:
                return null;
        }
    };
    /**
     * 将 messages[] 预压为 renderItems，以 user+assistant QA pair 为单位。
     * 这使得 sticky 容器可以包含 user 问题 + Plan 卡片。
     */
    const renderItems = useMemo(() => {
        const items = [];
        for (let i = 0; i < messages.length; i++) {
            const msg = messages[i];
            if (msg.role === "user") {
                const nextIdx = i + 1;
                const hasAssistant = nextIdx < messages.length && messages[nextIdx].role === "assistant";
                items.push({ type: "qa", userIdx: i, assistantIdx: hasAssistant ? nextIdx : undefined });
                if (hasAssistant)
                    i++; // 跳过已归组的 assistant
            }
            else if (msg.role === "error") {
                items.push({ type: "error", idx: i });
            }
            // 孤立的 assistant（无前导 user）忽略，不应出现
        }
        return items;
    }, [messages]);
    const canSend = input.trim().length > 0 && !stopping;
    return (_jsxs("div", { className: "panel", style: { display: "flex", flexDirection: "column", overflow: "clip" }, children: [_jsxs("div", { className: "panel-header panel-header-tabs", children: [_jsx("button", { className: `panel-tab ${activeTab === "chat" ? "active" : ""}`, onClick: () => setActiveTab("chat"), children: "Chat" }), _jsx("button", { className: `panel-tab ${activeTab === "preview" ? "active" : ""}`, onClick: () => setActiveTab("preview"), children: "Preview" })] }), activeTab === "preview" ? (_jsx(PreviewPanel, {})) : (_jsxs(_Fragment, { children: [_jsxs("div", { className: "chat-messages", children: [renderItems.map((item) => {
                                if (item.type === "error") {
                                    const msg = messages[item.idx];
                                    return (_jsx("div", { className: "chat-msg error", children: _jsx("div", { className: "msg-bubble error-bubble", children: msg.blocks[0]?.type === "text" ? msg.blocks[0].content : "Error" }) }, `err-${item.idx}`));
                                }
                                // type === "qa"
                                const userMsg = messages[item.userIdx];
                                const assistantMsg = item.assistantIdx != null ? messages[item.assistantIdx] : null;
                                const exploredBlocks = assistantMsg?.blocks.filter((b) => b.type === "thinking" || b.type === "tool") ?? [];
                                const answerBlocks = assistantMsg?.blocks.filter((b) => b.type === "text") ?? [];
                                const combinedText = answerBlocks
                                    .map((b) => (b.type === "text" ? b.content : ""))
                                    .join("\n");
                                const isPlan = hasPlanStructure(combinedText);
                                const streaming = item.assistantIdx != null &&
                                    item.assistantIdx === messages.length - 1 &&
                                    currentStream != null &&
                                    !currentStream.done &&
                                    !currentStream.error;
                                // [Ans]：非流式（历史加载）始终显示；流式时 Plan 模式下隐藏计划文本
                                const showAns = !streaming || (agentMode !== "plan" && !isPlan && answerBlocks.length > 0);
                                return (_jsxs(Fragment, { children: [!userMsg.hidden && (_jsxs("div", { className: "sticky-section", children: [_jsx("div", { className: "chat-msg user", children: _jsx("div", { className: `msg-bubble user-msg-collapsible${expandedUserMsgs.has(item.userIdx) ? ' expanded' : ''}`, onClick: () => {
                                                            setExpandedUserMsgs((prev) => {
                                                                const next = new Set(prev);
                                                                if (next.has(item.userIdx))
                                                                    next.delete(item.userIdx);
                                                                else
                                                                    next.add(item.userIdx);
                                                                return next;
                                                            });
                                                        }, title: expandedUserMsgs.has(item.userIdx) ? "点击收折" : "点击展开", children: _jsx("span", { className: "user-msg-text", children: userMsg.blocks[0]?.type === "text"
                                                                ? userMsg.blocks[0].content
                                                                : "" }) }) }), planData && item.userIdx === planMsgIndexRef.current && (_jsxs("div", { className: "plan-bar", children: [_jsxs("div", { className: "plan-bar-left", onClick: handleOpenPlanFile, title: "\u70B9\u51FB\u5728\u7F16\u8F91\u5668\u4E2D\u6253\u5F00\u8BA1\u5212\u6587\u4EF6", children: [_jsxs("span", { className: "plan-bar-title", children: ["\uD83D\uDCCB ", planData.title] }), _jsx("span", { className: `plan-bar-dot ${planData.status}` })] }), _jsxs("div", { className: "plan-bar-right", children: [planData.status === "draft" && (_jsx("button", { className: "plan-execute-btn", onClick: (e) => { e.stopPropagation(); handleExecutePlan(); }, disabled: executingPlan, children: executingPlan ? "执行中..." : "▶ 执行计划" })), planData.status === "completed" && (_jsx("span", { className: "plan-done-label", children: "\u5DF2\u7ECF\u6267\u884C" })), planData.status === "failed" && (_jsx("span", { className: "plan-done-label failed", children: "\u6267\u884C\u5931\u8D25" })), planData.status === "executing" && (_jsx("span", { className: "plan-done-label executing", children: "\u6267\u884C\u4E2D..." }))] })] })), item.userIdx === todoAnchorIdx.current && todos.length > 0 && (_jsx(PlanTodos, { todos: todos }))] })), assistantMsg && (_jsxs("div", { className: "chat-msg assistant", children: [_jsxs("div", { className: "msg-body", children: [exploredBlocks.length > 0 && (_jsx(ExploredSection, { blocks: exploredBlocks, streaming: streaming, onOpenDiff: onOpenDiff })), showAns && (_jsx("div", { className: "answer-section", children: answerBlocks.map((b, j) => {
                                                                if (b.type !== "text" || !b.content)
                                                                    return null;
                                                                return streaming ? (_jsx("pre", { className: "md-raw", children: b.content }, j)) : (_jsx(MarkdownView, { content: b.content }, j));
                                                            }) })), streaming && currentStream && (_jsx(StreamIndicator, { state: currentStream })), streaming &&
                                                            currentStream?.status === "awaiting_approval" &&
                                                            currentStream?.pendingApproval && (_jsx(ApprovalCard, { pending: currentStream.pendingApproval, onApprove: handleApprove, onReject: handleReject, approving: approving }))] }), !streaming && answerBlocks.length > 0 && (_jsxs("div", { className: "asst-actions", children: [_jsx("span", { className: "asst-actions-dot", onClick: (e) => {
                                                                e.stopPropagation();
                                                                setCopyMenuAsstIdx(copyMenuAsstIdx === item.assistantIdx ? null : item.assistantIdx);
                                                            }, title: "\u66F4\u591A\u64CD\u4F5C", children: "\u00B7\u00B7\u00B7" }), copyMenuAsstIdx === item.assistantIdx && (_jsx("div", { className: "asst-actions-popup", children: _jsx("button", { onClick: () => {
                                                                    const text = answerBlocks.map(b => b.type === "text" ? b.content : "").join("\n");
                                                                    navigator.clipboard.writeText(text).catch(() => { });
                                                                    setCopyMenuAsstIdx(null);
                                                                }, children: "[copy]" }) }))] }))] }))] }, item.userIdx));
                            }), _jsx("div", { ref: chatEndRef })] }), queuedItems.length > 0 && (_jsx("div", { className: "queue-area", children: queuedItems.map((item) => (_jsxs("div", { className: "queue-item", children: [_jsx("span", { className: "queue-label", children: "\u6392\u961F\u4E2D..." }), _jsx("span", { className: "queue-text", title: item.message, children: item.message.length > 40 ? item.message.slice(0, 40) + "..." : item.message }), _jsx("button", { className: "queue-cancel", onClick: () => handleCancelQueued(item.id), title: "\u53D6\u6D88\u6B64\u6D88\u606F", children: "\u00D7" })] }, item.id))) })), indexingPhase && indexingPhase !== "done" && (_jsxs("div", { className: "indexing-hint", children: [_jsx("span", { className: "dot-pulse" }), _jsxs("span", { className: "hint-text", children: [indexingPhase === "boundary_check" && "正在分析任务边界...", indexingPhase === "llm_detect" && "LLM 正在确认任务边界...", indexingPhase === "summarizing" && "正在生成任务摘要...", indexingPhase === "embedding" && "正在生成语义向量..."] })] })), _jsx(FileChangeBar, { items: fileChanges, onUndo: handleUndoFile, onAccept: handleAcceptFile, onKeepAll: handleKeepAll, onOpenDiff: (diff) => onOpenDiff?.(diff) }), _jsxs("div", { className: `chat-input-wrapper${messages.length === 0 && agentMode !== "chain" ? ' centered' : ''}`, children: [messages.length === 0 && agentMode !== "chain" && (_jsx("div", { style: {
                                    textAlign: "center",
                                    paddingBottom: 20,
                                    fontSize: 22,
                                    fontWeight: 700,
                                    color: "var(--fg-dim)",
                                    letterSpacing: 2,
                                    userSelect: "none",
                                }, children: "CodeDash" })), agentMode === "chain" ? (_jsx(ChainPanel, { currentSessionId: currentSessionId, onStartChain: handleStartChain, chainState: chainState, executing: executingChain })) : (_jsx("div", { className: "chat-input-area", children: _jsx("textarea", { className: "chat-input", value: input, onChange: (e) => setInput(e.target.value), onKeyDown: handleKeyDown, placeholder: isActive ? "输入补充提示词，Enter 选择排队/注入 ..." : "输入消息，Enter 发送...", rows: 3 }) })), _jsxs("div", { className: "chat-input-footer", children: [_jsxs("div", { className: "mode-select", ref: bottomModeRef, children: [_jsxs("button", { className: "mode-select-toggle", onClick: () => setModeMenuOpen(!modeMenuOpen), children: [_jsx("span", { children: agentMode === "agent" ? "Agent" : agentMode === "plan" ? "Plan" : "Chain" }), _jsx("span", { className: "mode-select-arrow", children: modeMenuOpen ? "▼" : "▲" })] }), modeMenuOpen && (_jsxs("div", { className: "mode-select-menu", children: [_jsx("button", { className: `mode-select-item ${agentMode === "agent" ? "active" : ""}`, onClick: () => handleModeChange("agent"), children: "Agent" }), _jsx("button", { className: `mode-select-item ${agentMode === "plan" ? "active" : ""}`, onClick: () => handleModeChange("plan"), children: "Plan" }), _jsx("button", { className: `mode-select-item ${agentMode === "chain" ? "active" : ""}`, onClick: () => handleModeChange("chain"), children: "Chain" })] }))] }), _jsxs("div", { className: "model-dropdown", ref: modelDropdownRef, children: [_jsxs("button", { className: "model-dropdown-toggle", onClick: () => setModelMenuOpen(!modelMenuOpen), title: (() => {
                                                    const m = models.find(m => m.name === activeModel);
                                                    return m ? `${m.baseUrl}` : "";
                                                })(), children: [_jsx("span", { className: "model-dropdown-label", children: activeModel || "model" }), _jsx("span", { className: "mode-dropdown-arrow", children: "\u25BC" })] }), modelMenuOpen && models.length > 0 && (_jsx("div", { className: "model-dropdown-menu", children: models.map((m) => (_jsx("button", { className: `model-dropdown-item ${m.name === activeModel ? "active" : ""}`, onClick: async () => {
                                                        setActiveModelState(m.name);
                                                        setActiveModel(m.name);
                                                        setModelMenuOpen(false);
                                                        try {
                                                            await applyModelConfig(m);
                                                        }
                                                        catch { }
                                                    }, children: m.name }, m.name))) })), modelMenuOpen && models.length === 0 && (_jsx("div", { className: "model-dropdown-menu", children: _jsx("span", { className: "model-dropdown-empty", children: "\u8BF7\u5728 Settings > Models \u4E2D\u6DFB\u52A0" }) }))] }), _jsx("div", { className: "ctx-ring-wrapper", title: ctxUsage ? `${Math.round(ctxUsage.currentTokens / 1000)}k / ${Math.round(ctxUsage.maxTokens / 1000)}k context used` : "", children: _jsxs("svg", { className: "ctx-ring", viewBox: "0 0 36 36", width: "22", height: "22", children: [_jsx("path", { className: "ctx-ring-bg", d: "M18 2.0845\n                  a 15.9155 15.9155 0 0 1 0 31.831\n                  a 15.9155 15.9155 0 0 1 0 -31.831" }), ctxUsage && (_jsx("path", { className: "ctx-ring-fill", strokeDasharray: `${(ctxUsage.currentTokens / ctxUsage.maxTokens) * 100}, 100`, d: "M18 2.0845\n                    a 15.9155 15.9155 0 0 1 0 31.831\n                    a 15.9155 15.9155 0 0 1 0 -31.831" }))] }) }), _jsx("div", { className: "chat-input-actions", children: chooseMode ? (_jsxs(_Fragment, { children: [_jsx("button", { className: "chat-send compact icon-btn", onClick: handleQueue, title: "\u6392\u961F", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", children: [_jsx("line", { x1: "4", y1: "6", x2: "20", y2: "6" }), _jsx("line", { x1: "4", y1: "12", x2: "20", y2: "12" }), _jsx("line", { x1: "4", y1: "18", x2: "14", y2: "18" })] }) }), _jsx("button", { className: "chat-send compact steer-btn icon-btn", onClick: handleSteer, title: "\u6CE8\u5165", children: _jsx("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: _jsx("path", { d: "M12 3v12M8 11l4 4 4-4M4 21h16" }) }) }), _jsx("button", { className: "chat-send compact cancel-btn icon-btn", onClick: () => setChooseMode(false), title: "\u53D6\u6D88", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", children: [_jsx("line", { x1: "6", y1: "6", x2: "18", y2: "18" }), _jsx("line", { x1: "18", y1: "6", x2: "6", y2: "18" })] }) })] })) : (isActive && sending) ? (input.trim() ? (_jsx("button", { className: "chat-send compact icon-btn", onClick: () => setChooseMode(true), title: "\u53D1\u9001", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: [_jsx("line", { x1: "12", y1: "19", x2: "12", y2: "5" }), _jsx("polyline", { points: "5 12 12 5 19 12" })] }) })) : (_jsx("button", { className: "chat-send compact stop-btn icon-btn", onClick: handleStop, disabled: stopping, title: "\u505C\u6B62", children: stopping ? "..." : _jsx("svg", { width: "12", height: "12", viewBox: "0 0 24 24", fill: "currentColor", children: _jsx("rect", { x: "3", y: "3", width: "18", height: "18", rx: "3" }) }) }))) : (_jsx("button", { className: "chat-send compact icon-btn", onClick: () => handleSend(), disabled: !canSend, title: "\u53D1\u9001", children: _jsxs("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: [_jsx("line", { x1: "12", y1: "19", x2: "12", y2: "5" }), _jsx("polyline", { points: "5 12 12 5 19 12" })] }) })) })] })] })] }))] }));
}
