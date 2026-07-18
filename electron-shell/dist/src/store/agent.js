/**
 * Agent IPC 通信层
 *
 * 封装 window.udash API，提供类型安全的 agent-core 调用。
 * 管理流式事件的状态，按时间顺序累积 blocks。
 * 队列与 steer 由 agent-core 后端统一处理。
 */
let _queuedItems = [];
let _active = false;
let _workspaceRoot = "";
let _queueListeners = new Set();
let _activeListeners = new Set();
let _steerAppliedListeners = new Set();
let _indexingListeners = new Set();
let _codeIndexingListeners = new Set();
let _planGeneratedListeners = new Set();
let _planUpdateListeners = new Set();
let _todoUpdateListeners = new Set();
let _contextUsageListeners = new Set();
let _fileChangedListeners = new Set();
let _chainNextListeners = new Set();
let _chainDoneListeners = new Set();
let _chainContinueListeners = new Set();
let _notificationListeners = new Map();
function notifyQueueChange() {
    for (const cb of _queueListeners)
        cb([..._queuedItems]);
}
function notifyActiveChange() {
    for (const cb of _activeListeners)
        cb(_active);
}
// ---- 全局监听器 ----
let _listenerCleanup = null;
/** FIFO 回调队列：仅队首回调处理流事件，避免排队消息交叉干扰 */
let _streamCallbacks = [];
let _activeChatId = null;
function ensureGlobalListener() {
    if (_listenerCleanup)
        return;
    _listenerCleanup = window.udash.onAgentNotification((method, params) => {
        if (method === "agent/stream") {
            const event = params;
            // 处理队列状态通知
            if (event.type === "queue_status") {
                _queuedItems = event.items ?? [];
                _active = event.active ?? false;
                notifyQueueChange();
                notifyActiveChange();
                return;
            }
            // 处理 steer 应用通知
            if (event.type === "steer_applied") {
                for (const cb of _steerAppliedListeners) {
                    cb(event.content ?? "");
                }
                return;
            }
            // 处理索引进度通知（异步，不进入流回调）
            if (event.type === "indexing_status") {
                for (const cb of _indexingListeners) {
                    cb(event.phase ?? "");
                }
                return;
            }
            // 处理 CodeSearch 索引进度通知
            if (event.type === "code_indexing_status") {
                const ev = event;
                for (const cb of _codeIndexingListeners) {
                    cb({ phase: ev.phase ?? "", percent: ev.percent ?? 0, currentFile: ev.currentFile, model: ev.model });
                }
                return;
            }
            // 处理 Plan 生成通知
            if (event.type === "plan_generated") {
                for (const cb of _planGeneratedListeners) {
                    cb(event);
                }
                return;
            }
            // 处理 Plan 步骤更新通知
            if (event.type === "plan_step_update" || event.type === "plan_complete") {
                for (const cb of _planUpdateListeners) {
                    cb(event);
                }
                return;
            }
            // 处理 Todo 列表更新通知
            if (event.type === "todo_update") {
                const todos = (event.todos ?? []);
                for (const cb of _todoUpdateListeners) {
                    cb(todos);
                }
                return;
            }
            // 处理 Chain 事件通知
            if (event.type === "chain_next") {
                const task = event.task;
                const idx = event.index ?? 0;
                const total = event.total ?? 0;
                for (const cb of _chainNextListeners) {
                    cb({ task, index: idx, total });
                }
                return;
            }
            if (event.type === "chain_done") {
                for (const cb of _chainDoneListeners)
                    cb();
                return;
            }
            if (event.type === "chain_continue") {
                for (const cb of _chainContinueListeners)
                    cb();
                return;
            }
            // 处理自动化事件 (automation_started / automation_completed / automation_failed)
            if (event.type === "automation_started" ||
                event.type === "automation_completed" ||
                event.type === "automation_failed") {
                const listeners = _notificationListeners.get("automation/task-due");
                if (listeners) {
                    for (const cb of listeners)
                        cb(event);
                }
                return;
            }
            // 处理 token 占比通知
            if (event.type === "context_usage") {
                const ev = event;
                for (const cb of _contextUsageListeners) {
                    cb({ currentTokens: ev.currentTokens ?? 0, maxTokens: ev.maxTokens ?? 128000 });
                }
                return;
            }
            // 仅分发给队首回调（FIFO），避免排队消息交叉干扰
            if (_streamCallbacks.length > 0) {
                _streamCallbacks[0](event);
            }
        }
        // 非 stream 通知：分发给注册的监听器
        const listeners = _notificationListeners.get(method);
        if (listeners) {
            for (const cb of listeners)
                cb(params);
        }
    });
}
function _randomId() {
    return Math.random().toString(36).slice(2, 10);
}
// ---- 内部：单次 chat 的流式处理 ----
async function _chatInternal(message, onEvent, sessionId, mode) {
    const id = _randomId();
    // 记录到本地队列追踪（用于 UI 展示）
    _queuedItems.push({ id, message });
    notifyQueueChange();
    const state = {
        status: "thinking",
        blocks: [],
        done: false,
        error: null,
    };
    // 跨轮次标记：planning 事件后，下一段 thinking 应创建新 block
    let needNewThinkingBlock = false;
    const lastBlock = (type) => {
        for (let i = state.blocks.length - 1; i >= 0; i--) {
            if (state.blocks[i].type === type)
                return state.blocks[i];
        }
        return null;
    };
    ensureGlobalListener();
    const cb = (event) => {
        switch (event.type) {
            case "thinking_start":
                break;
            case "thinking_delta": {
                const prev = needNewThinkingBlock ? null : lastBlock("thinking");
                if (prev && prev.type === "thinking") {
                    prev.content += event.content ?? "";
                }
                else {
                    state.blocks.push({ type: "thinking", content: event.content ?? "" });
                }
                needNewThinkingBlock = false;
                state.status = "thinking";
                break;
            }
            case "thinking_end":
                break;
            case "recalling":
                state.status = "recalling";
                break;
            case "context_ready":
                state.status = "thinking";
                break;
            case "text_delta": {
                const content = event.content ?? "";
                if (!content)
                    break;
                const prev = lastBlock("text");
                if (prev && prev.type === "text") {
                    prev.content += content;
                }
                else {
                    state.blocks.push({ type: "text", content });
                }
                break;
            }
            case "tool_call": {
                const call = event.call;
                if (!call)
                    break;
                const existing = state.blocks.find((b) => b.type === "tool" && b.call.id === call.id);
                if (existing) {
                    existing.call.arguments =
                        call.function?.arguments ?? existing.call.arguments;
                    existing.call.name = call.function?.name ?? existing.call.name;
                    if (existing.call.status === "pending")
                        existing.call.status = "running";
                }
                else {
                    state.blocks.push({
                        type: "tool",
                        call: {
                            id: call.id,
                            name: call.function?.name ?? "",
                            arguments: call.function?.arguments ?? "",
                            status: "pending",
                        },
                    });
                }
                break;
            }
            case "tool_executing":
                state.status = "executing";
                break;
            case "tool_result": {
                state.pendingApproval = undefined;
                const block = state.blocks.find((b) => b.type === "tool" && b.call.id === event.callId);
                if (block) {
                    block.call.status = event.result?.error ? "error" : "completed";
                    block.call.result = event.result
                        ? {
                            success: event.result.success,
                            output: event.result.output,
                            error: event.result.error,
                            diff: event.result.diff,
                        }
                        : { success: false, output: "", error: "no result" };
                }
                // 通知文件变更（agent 编辑/写入文件后自动在编辑器中打开）
                if (event.result?.diff?.file_path && !event.result?.error) {
                    for (const cb of _fileChangedListeners) {
                        cb(event.result.diff.file_path);
                    }
                }
                break;
            }
            case "planning":
                state.status = "planning";
                needNewThinkingBlock = true;
                break;
            case "approval_needed":
                state.status = "awaiting_approval";
                state.pendingApproval = {
                    toolName: event.toolName ?? "unknown",
                    toolId: event.toolId ?? "",
                    arguments: event.arguments ?? "{}",
                };
                break;
            case "done":
                state.done = true;
                // 先调 onEvent（让 sending 重置），再清理队列
                if (_activeChatId === id) {
                    onEvent(structuredClone(state));
                    _activeChatId = null;
                }
                _streamCallbacks = _streamCallbacks.filter((c) => c !== cb);
                break;
            case "error":
                state.error = event.message ?? "Unknown error";
                state.done = true;
                if (_activeChatId === id) {
                    onEvent(structuredClone(state));
                    _activeChatId = null;
                }
                _streamCallbacks = _streamCallbacks.filter((c) => c !== cb);
                break;
        }
        // 仅当这是活跃消息时，才推送 UI 更新
        if (_activeChatId === id) {
            onEvent(structuredClone(state));
        }
    };
    _activeChatId = id;
    _streamCallbacks.push(cb);
    try {
        const result = (await agent.request("agent/chat", {
            message,
            sessionId: sessionId ?? "default",
            workspaceRoot: _workspaceRoot || undefined,
            mode: mode ?? "agent",
        }));
        if (result && typeof result.error === "string" && !state.done) {
            state.error = result.error;
            state.done = true;
            _streamCallbacks = _streamCallbacks.filter((c) => c !== cb);
            onEvent(structuredClone(state));
        }
    }
    catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!state.done) {
            state.error = msg;
            state.done = true;
            _streamCallbacks = _streamCallbacks.filter((c) => c !== cb);
            onEvent(structuredClone(state));
        }
    }
    finally {
        // 从本地追踪中移除
        _queuedItems = _queuedItems.filter((q) => q.id !== id);
        notifyQueueChange();
    }
}
export const agent = {
    /** 发送 JSON-RPC 请求 */
    async request(method, params) {
        return window.udash.agentRequest(method, params);
    },
    /** 启动流式监听 */
    listenStream(callback) {
        ensureGlobalListener();
        _streamCallbacks.push(callback);
        return () => {
            _streamCallbacks = _streamCallbacks.filter((c) => c !== callback);
            if (_streamCallbacks.length === 0 && _listenerCleanup) {
                _listenerCleanup();
                _listenerCleanup = null;
            }
        };
    },
    /**
     * 发送聊天消息。
     * 后端 agent/chat 自动处理排队：若当前有活跃 turn 则入队等待，否则立即执行。
     */
    async chat(message, onEvent, sessionId, mode) {
        await _chatInternal(message, onEvent, sessionId, mode);
    },
    /**
     * Steer：向当前正在运行的 turn 注入额外输入。
     * 注入内容将在下一轮 tool loop 中作为 user message 追加。
     */
    async steer(input) {
        await agent.request("chat/steer", { input });
    },
    /** 设置工作目录 */
    setWorkspace(root) {
        _workspaceRoot = root;
        this.request("workspace/change", { root }).catch(() => { });
    },
    /** 获取当前工作目录 */
    getWorkspace() {
        return _workspaceRoot;
    },
    /** 是否正在活跃（处理 turn 中） */
    get isActive() {
        return _active;
    },
    /** 获取当前排队列表 */
    get queue() {
        return [..._queuedItems];
    },
    /** 取消队列中指定 id 的消息 */
    async cancelQueuedMessage(id) {
        await agent.request("chat/cancel", { id });
    },
    /** 停止当前请求 + 清空队列 */
    async stopChat() {
        _activeChatId = null;
        await agent.request("chat/abort");
    },
    /** 监听队列变化 */
    onQueueChange(callback) {
        _queueListeners.add(callback);
        return () => _queueListeners.delete(callback);
    },
    /** 监听活跃状态变化 */
    onActiveChange(callback) {
        _activeListeners.add(callback);
        return () => _activeListeners.delete(callback);
    },
    /** 监听 steer 已应用事件 */
    onSteerApplied(callback) {
        _steerAppliedListeners.add(callback);
        return () => _steerAppliedListeners.delete(callback);
    },
    /** 监听索引进度变化（异步后台任务） */
    onIndexingChange(callback) {
        _indexingListeners.add(callback);
        return () => _indexingListeners.delete(callback);
    },
    /** 监听 CodeSearch 索引进度变化 */
    onCodeIndexingChange(callback) {
        ensureGlobalListener();
        _codeIndexingListeners.add(callback);
        return () => _codeIndexingListeners.delete(callback);
    },
    /** 查询指定项目的 CodeSearch 索引状态 */
    async codeIndexStatus(projectPath) {
        return this.request("code-index/status", { projectPath });
    },
    /** 强制重建当前工作区的 CodeSearch 索引 */
    async rebuildCodeIndex() {
        return this.request("code-index/rebuild");
    },
    /** 增量更新当前工作区的 CodeSearch 索引 */
    async updateCodeIndex() {
        return this.request("code-index/update");
    },
    /** 删除指定项目的 CodeSearch 索引文件 */
    async deleteCodeIndex(projectPath) {
        return this.request("code-index/delete", { projectPath });
    },
    /** 健康检查 */
    async health() {
        return this.request("health");
    },
    /** 获取配置 */
    async getConfig() {
        return this.request("config/get");
    },
    // ==========================================================
    // 会话管理
    // ==========================================================
    async createSession(workspaceRoot, compressionMode) {
        return this.request("session/create", { workspaceRoot, compressionMode });
    },
    async listSessions(workspaceRoot) {
        return this.request("session/list", { workspaceRoot });
    },
    async switchSession(sessionId) {
        return this.request("session/switch", { sessionId });
    },
    async deleteSession(sessionId) {
        return this.request("session/delete", { sessionId });
    },
    /** 获取会话历史消息 */
    async getSessionHistory(sessionId) {
        const result = (await this.request("session/history", { sessionId }));
        return result.history ?? [];
    },
    /** 为会话生成标题（LLM 总结或首条消息截断） */
    async generateSessionTitle(sessionId) {
        const result = (await this.request("session/title", { sessionId }));
        return result.title ?? "";
    },
    // ==========================================================
    // 工具审批
    // ==========================================================
    async approveTool() {
        await this.request("tool/approve");
    },
    async rejectTool() {
        await this.request("tool/reject");
    },
    // ==========================================================
    // 文件操作
    // ==========================================================
    /** Undo 文件变更：回退到编辑前的原始内容 */
    async revertFile(filePath, originalContent) {
        await this.request("file/revert", { file_path: filePath, original_content: originalContent });
    },
    // ==========================================================
    // Plan 操作
    // ==========================================================
    /** 查询 Plan 状态 */
    async planStatus(sessionId) {
        return this.request("plan/status", { sessionId });
    },
    /** 查询 Todo 列表状态 */
    async todoStatus(sessionId) {
        return this.request("todo/status", { sessionId });
    },
    /** 执行计划 */
    async executePlan(sessionId) {
        return this.request("plan/execute", { sessionId });
    },
    /** 监听 Plan 生成事件 */
    onPlanGenerated(callback) {
        _planGeneratedListeners.add(callback);
        return () => _planGeneratedListeners.delete(callback);
    },
    /** 监听 Plan 步骤更新事件 */
    onPlanUpdate(callback) {
        _planUpdateListeners.add(callback);
        return () => _planUpdateListeners.delete(callback);
    },
    /** 监听 Todo 列表更新事件 (todo_update) */
    onTodoUpdate(callback) {
        _todoUpdateListeners.add(callback);
        return () => _todoUpdateListeners.delete(callback);
    },
    /** 监听 token 占比事件 (context_usage) */
    onContextUsage(callback) {
        _contextUsageListeners.add(callback);
        return () => _contextUsageListeners.delete(callback);
    },
    /** 监听 agent 文件变更（EditFile/WriteFile 完成后自动打开文件） */
    onFileChanged(callback) {
        _fileChangedListeners.add(callback);
        return () => _fileChangedListeners.delete(callback);
    },
    // ==========================================================
    // Chain 操作
    // ==========================================================
    /** 添加任务到链队列 */
    async chainAdd(sessionId, tasks) {
        return this.request("chain/add", { sessionId, tasks });
    },
    /** 删除链队列中的任务 */
    async chainDelete(sessionId, taskId) {
        return this.request("chain/delete", { sessionId, taskId });
    },
    /** 查询链队列状态 */
    async chainStatus(sessionId) {
        return this.request("chain/status", { sessionId });
    },
    /** 清空链队列 */
    async chainClear(sessionId) {
        return this.request("chain/clear", { sessionId });
    },
    /** 推进链队列到下一个任务 */
    async chainAdvance(sessionId) {
        return this.request("chain/advance", { sessionId });
    },
    /** 监听链队列推进事件 (chain_next) */
    onChainNext(callback) {
        _chainNextListeners.add(callback);
        return () => _chainNextListeners.delete(callback);
    },
    /** 监听链队列完成事件 (chain_done) */
    onChainDone(callback) {
        _chainDoneListeners.add(callback);
        return () => _chainDoneListeners.delete(callback);
    },
    /** 监听链队列继续事件 (chain_continue — 还有更多任务) */
    onChainContinue(callback) {
        _chainContinueListeners.add(callback);
        return () => _chainContinueListeners.delete(callback);
    },
    /** 监听任意后端通知（如 automation/task-due） */
    onNotification(method, callback) {
        ensureGlobalListener();
        let set = _notificationListeners.get(method);
        if (!set) {
            set = new Set();
            _notificationListeners.set(method, set);
        }
        set.add(callback);
        return () => {
            set?.delete(callback);
            if (set?.size === 0)
                _notificationListeners.delete(method);
        };
    },
};
const MODELS_KEY = "udash_models";
const ACTIVE_MODEL_KEY = "udash_active_model";
/** 获取保存的所有模型列表 */
export function getModels() {
    try {
        const raw = localStorage.getItem(MODELS_KEY);
        return raw ? JSON.parse(raw) : [];
    }
    catch {
        return [];
    }
}
/** 保存模型列表 */
export function saveModels(models) {
    localStorage.setItem(MODELS_KEY, JSON.stringify(models));
}
/** 获取当前激活的模型名 */
export function getActiveModel() {
    return localStorage.getItem(ACTIVE_MODEL_KEY);
}
/** 设置当前激活的模型名 */
export function setActiveModel(name) {
    localStorage.setItem(ACTIVE_MODEL_KEY, name);
}
/** 应用指定模型配置到后端 */
export async function applyModelConfig(model) {
    await agent.request("config/set", {
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.name,
    });
}
