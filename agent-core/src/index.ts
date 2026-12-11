/**
 * UDash Agent Core 入口
 *
 * 启动 JSON-RPC 2.0 stdio server，串联所有模块：
 *   MainAgent → LlmClient + ToolSystem + ContextManager + IndexerAgent
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { JsonRpcServer } from "./ipc/jsonrpc.js";
import { config, loadConfig, saveConfig, saveLlmConfig, ensureAdminPlugin } from "./config.js";
import { initHostBridge } from "./ipc/host-bridge.js";
import { MainAgent, type StreamSender } from "./orchestrator/main-agent.js";
import { readFileTool } from "./tools/builtins/read-file.js";
import { editFileTool } from "./tools/builtins/edit-file.js";
import { editLineTool } from "./tools/builtins/edit-line.js";
import { grepTool } from "./tools/builtins/grep.js";
import { globTool } from "./tools/builtins/glob.js";
import { createFileTool } from "./tools/builtins/write-file.js";
import { bashTool } from "./tools/builtins/bash.js";
import { webFetchTool } from "./tools/builtins/web-fetch.js";
import { webSearchTool, webReadPageTool } from "./tools/builtins/web-tools.js";
import { findSkillDoc, parseSkillFrontmatter } from "./skills/skill-doc.js";
import {
  uploadImageFile,
  listFiles as listDeepseekFiles,
  getFile as getDeepseekFile,
  deleteFile as deleteDeepseekFile,
} from "./files/deepseek-files.js";
import { browserNavigateTool } from "./tools/builtins/browser-navigate.js";
import { browserSnapshotTool } from "./tools/builtins/browser-snapshot.js";
import { browserClickTool } from "./tools/builtins/browser-click.js";
import { browserTypeTool } from "./tools/builtins/browser-type.js";
import { browserScrollTool } from "./tools/builtins/browser-scroll.js";
import { browserHideTool } from "./tools/builtins/browser-hide.js";
import { browserWaitTool } from "./tools/builtins/browser-wait.js";
import { browserPressKeyTool } from "./tools/builtins/browser-press-key.js";
import { browserClickTextTool } from "./tools/builtins/browser-click-text.js";
import { browserHoverTool } from "./tools/builtins/browser-hover.js";
import { browserScreenshotTool } from "./tools/builtins/browser-screenshot.js";
import { browserUploadTool } from "./tools/builtins/browser-upload.js";
import { computerScreenshotTool } from "./tools/builtins/computer-screenshot.js";
import { computerMouseMoveTool } from "./tools/builtins/computer-mouse-move.js";
import { computerMouseClickTool } from "./tools/builtins/computer-mouse-click.js";
import { computerMouseDoubleClickTool } from "./tools/builtins/computer-mouse-double-click.js";
import { computerMouseDragTool } from "./tools/builtins/computer-mouse-drag.js";
import { computerMouseScrollTool } from "./tools/builtins/computer-mouse-scroll.js";
import { computerKeyboardTypeTool } from "./tools/builtins/computer-keyboard-type.js";
import { computerKeyboardPressTool } from "./tools/builtins/computer-keyboard-press.js";
import { computerWaitTool } from "./tools/builtins/computer-wait.js";
import { computerGetScreenSizeTool } from "./tools/builtins/computer-get-screen-size.js";
import { subagentExploreTool } from "./tools/builtins/subagent-explore.js";
import {
  bankSearchTool,
  bankGetQuestionTool,
  bankListFoldersTool,
} from "./tools/builtins/learn-bank-read.js";
import {
  bankAddFolderTool,
  bankAddQuestionTool,
  bankUpdateQuestionTool,
  bankDeleteQuestionTool,
  saveExplanationTool,
} from "./tools/builtins/learn-bank-write.js";
import { showArtifactTool } from "./tools/builtins/learn-artifact.js";
import {
  recordReadTool,
  recordWriteEntryTool,
  recordDeleteEntryTool,
  recordWriteTodoTool,
} from "./tools/builtins/record-write.js";
import { askUserTool } from "./tools/builtins/ask-user.js";
import { langfuseTools } from "./tools/builtins/langfuse-tools.js";
import { getPlanPath, readPlanFile, parsePlanFile, isPlanContent, savePlanFile } from "./plan/plan-file.js";
import { loadTodos } from "./plan/todo-manager.js";
import { loadChain, saveChain, addTasks, deleteTask, advance, currentTask, hasPending, chainSummary, clearChain } from "./plan/chain-manager.js";
import {
  listTasks,
  saveTask,
  deleteTask as deleteAutomationTask,
  toggleTask,
  createTask,
  startScheduler,
  stopScheduler,
  isSchedulerRunning,
  setOnTaskDue,
} from "./automation/store.js";
import type { AutomationTask } from "./automation/types.js";
import type { Schedule, ChainTaskDraft } from "./automation/types.js";
import { loadMeta, deleteIndex } from "./code-search/model-lock.js";
import type { PlanFile } from "./plan/types.js";
import type { ProjectType } from "./types.js";
import { McpManager } from "./mcp/index.js";

// --- 启动时加载持久化配置 ---
loadConfig();

// --- 创建核心 ---
const server = new JsonRpcServer();
const agent = new MainAgent();

// MCP 插件管理
const mcpManager = new McpManager(agent.getRegistry());
mcpManager.loadConfig(config.mcp.servers);
// 设置持久化回调
mcpManager.onSaveConfig = () => saveConfig();

// 注册内置工具
agent.registerTools([
  readFileTool,
  editFileTool,
  editLineTool,
  grepTool,
  globTool,
  createFileTool,
  bashTool,
  webFetchTool,
  // 联网工具（DeepSeek /v1/tools/*）：全局注册，开关关闭时由 selectToolFace 整体下架
  webSearchTool,
  webReadPageTool,
  browserNavigateTool,
  browserSnapshotTool,
  browserClickTool,
  browserTypeTool,
  browserScrollTool,
  browserHideTool,
  browserWaitTool,
  browserPressKeyTool,
  browserClickTextTool,
  browserHoverTool,
  browserScreenshotTool,
  browserUploadTool,
  computerScreenshotTool,
  computerMouseMoveTool,
  computerMouseClickTool,
  computerMouseDoubleClickTool,
  computerMouseDragTool,
  computerMouseScrollTool,
  computerKeyboardTypeTool,
  computerKeyboardPressTool,
  computerWaitTool,
  computerGetScreenSizeTool,
  subagentExploreTool,

  // study 模式题库工具：全局注册，但只在 mode === "study" 时暴露给模型
  // （过滤在 main-agent 的 STUDY_TOOLS，见 #buildSystemPrompt 与 runTurn 两处）
  bankSearchTool,
  bankGetQuestionTool,
  bankListFoldersTool,
  bankAddFolderTool,
  bankAddQuestionTool,
  bankUpdateQuestionTool,
  bankDeleteQuestionTool,
  saveExplanationTool,
  showArtifactTool,
  // 便携记录（QuickRecorder 移植）：同样是 study 模式专属
  recordReadTool,
  recordWriteEntryTool,
  recordDeleteEntryTool,
  recordWriteTodoTool,
  // 交互式提问（选择卡片）：所有模式通用，study 模式下用于出题前确认题型/题量/要求
  askUserTool,

  // Langfuse 助手工具：全局注册，但只在 mode === "langfuse" 时暴露给模型
  // （过滤在 main-agent 的 LANGFUSE_TOOLS，见 #buildSystemPrompt 与 runTurn 两处）
  ...langfuseTools,
]);

let workspaceRoot = process.cwd();

// 全局流通知发送器（用于队列状态等无活跃 turn 时的推送）
// 必须在 initCodeIndexer 之前设置，确保索引进度能推送到前端
const notifyStream: StreamSender = (event) => {
  server.notify("agent/stream", event);
};
agent.setNotificationSender(notifyStream);

// CodeSearch 索引延迟到 workspace/change 时启动（避免用 process.cwd() 错误索引）

// ============================================================
// 请求方法 (Qt → Agent)
// ============================================================

// health
server.on("health", async () => ({ status: "ok", version: "0.2.0" }));

// config/get
server.on("config/get", async () => config);

// ============================================================
// MCP 插件 RPC
// ============================================================

// mcp/list — 返回 @ 菜单可用插件列表
server.on("mcp/list", async () => {
  return { plugins: mcpManager.getPluginInfo() };
});

// mcp/plugins — 返回插件完整信息（含 enable 状态）
server.on("mcp/plugins", async () => {
  return { plugins: config.mcp.servers };
});

// mcp/config/set — 保存 MCP 插件配置
server.on("mcp/config/set", async (params) => {
  const p = params as { servers: any[] } | null;
  if (!p?.servers) return { error: "servers required" };
  config.mcp.servers = p.servers as typeof config.mcp.servers;
  // 补回内置插件：mcp-admin 可以禁用但不能被删掉
  ensureAdminPlugin();
  mcpManager.loadConfig(config.mcp.servers);
  saveConfig(); // 持久化到磁盘
  return { success: true, plugins: config.mcp.servers };
});

// mcp/status — 返回插件运行状态
server.on("mcp/status", async () => {
  return { statuses: mcpManager.getStatuses() };
});

// mcp/start — 启动指定插件并注册工具
server.on("mcp/start", async (params) => {
  const p = params as { name: string } | null;
  if (!p?.name) return { error: "name is required" };
  try {
    const result = await mcpManager.startPlugin(p.name);
    return { success: true, tools: result.tools, systemPrompt: result.systemPrompt };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
});

// mcp/stop — 停止指定插件
server.on("mcp/stop", async (params) => {
  const p = params as { name: string } | null;
  if (!p?.name) return { error: "name is required" };
  await mcpManager.stopPlugin(p.name);
  return { success: true };
});

// mcp/running — 获取当前正在运行的插件列表
server.on("mcp/running", async () => {
  return { plugins: mcpManager.getRunningPlugins() };
});

// mcp/timeout/set — 设置空闲超时（毫秒）, 0 = 永不过期
server.on("mcp/timeout/set", async (params) => {
  const p = params as { timeoutMs: number } | null;
  if (p?.timeoutMs !== undefined) {
    mcpManager.setTimeoutMs(p.timeoutMs);
  }
  return { timeoutMs: mcpManager.getTimeoutMs() };
});

// mcp/timeout/get — 获取当前空闲超时
server.on("mcp/timeout/get", async () => {
  return { timeoutMs: mcpManager.getTimeoutMs() };
});

// mcp/admin/enabled — 获取插件管理状态（检查配置中的 enabled 字段）
server.on("mcp/admin/enabled", async () => {
  const cfg = config.mcp.servers.find((s) => s.name === "mcp-admin");
  return { enabled: cfg?.enabled !== false };
});

// session/create — 创建新会话
server.on("session/create", async (params) => {
  const p = params as {
    workspaceRoot?: string;
    compressionMode?: "async" | "sync" | "manual";
    /** chat=用户对话（默认），eval=评测跑批创建的会话 */
    origin?: "chat" | "eval";
  } | null;
  const session = agent.createNewSession(p?.workspaceRoot, p?.compressionMode, p?.origin);
  return {
    sessionId: session.id,
    state: session.state,
    workspaceRoot: session.workspaceRoot,
    compressionMode: session.compressionMode,
    origin: session.origin,
    createdAt: session.createdAt,
  };
});

// session/list — 列出会话，可选按 workspaceRoot 过滤
server.on("session/list", async (params) => {
  const p = params as { workspaceRoot?: string; includeEval?: boolean } | null;
  let sessions = agent.listSessions();
  if (p?.workspaceRoot) {
    sessions = sessions.filter((s) => s.workspaceRoot === p.workspaceRoot);
  }
  /**
   * 默认只列用户自己的对话。
   *
   * 评测跑批创建的会话（origin=eval）是"某次跑批的产物"，不属于用户的会话历史；
   * 和用户自己的对话混在同一个列表里，用户既分不清哪条是自己聊的，也没法对
   * "我的会话"做整体操作。它们应当到 Langfuse 控制台的追踪 / 会话集里看。
   * 确实需要全部时显式传 includeEval: true。
   */
  if (p?.includeEval !== true) {
    sessions = sessions.filter((s) => s.origin !== "eval");
  }
  return { sessions };
});

// session/switch — 切换会话
server.on("session/switch", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const ok = await agent.switchSession(p.sessionId);
  return { switched: ok };
});

// session/delete — 删除会话
server.on("session/delete", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const ok = agent.deleteSession(p.sessionId);
  return { deleted: ok };
});

// session/active — 查询指定 session 是否正在处理 turn
server.on("session/active", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { active: agent.isActive };
  return { active: agent.isSessionActive(p.sessionId) };
});

// session/history — 获取会话历史消息
server.on("session/history", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const result = agent.getSessionHistory(p.sessionId);
  // turns 是原始轮次（一轮一条 trace 的重建要用），history 是扁平消息（渲染层回放用）
  return { history: result.history, turns: result.turns, ctxTokens: result.ctxTokens };
});

// session/fork — Fork 会话到指定 turn，创建新分支
server.on("session/fork", async (params) => {
  const p = params as { sessionId: string; cutoffTurnIndex: number } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  if (typeof p.cutoffTurnIndex !== "number" || p.cutoffTurnIndex < 0) {
    return { error: "cutoffTurnIndex must be a non-negative number" };
  }
  const newSession = agent.forkSession(p.sessionId, p.cutoffTurnIndex);
  if (!newSession) return { error: "fork failed" };
  return {
    sessionId: newSession.id,
    state: newSession.state,
    workspaceRoot: newSession.workspaceRoot,
    compressionMode: newSession.compressionMode,
    createdAt: newSession.createdAt,
  };
});

// session/copy — 完整复制会话（所有 turns）
server.on("session/copy", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const newSession = agent.copySession(p.sessionId);
  if (!newSession) return { error: "copy failed" };
  return {
    sessionId: newSession.id,
    state: newSession.state,
    workspaceRoot: newSession.workspaceRoot,
    compressionMode: newSession.compressionMode,
    createdAt: newSession.createdAt,
  };
});

// session/title — 生成或设置会话标题
server.on("session/title", async (params) => {
  const p = params as { sessionId: string; title?: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  try {
    if (p.title !== undefined) {
      // 直接设置标题（不调用 LLM）
      agent.setSessionTitle(p.sessionId, p.title);
      return { title: p.title };
    }
    // LLM 自动生成标题
    const title = await agent.generateSessionTitle(p.sessionId);
    return { title };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

// agent/chat — 核心入口
server.on("agent/chat", async (params) => {
  const p = params as {
    message: string;
    sessionId?: string;
    workspaceRoot?: string;
    mode?: "agent" | "plan" | "study" | "langfuse";
    allowedTools?: string[];
    /** 这一次调用专用的提示词覆盖（Langfuse 控制台激活的版本），不写全局配置 */
    promptOverrides?: Record<string, string>;
    /**
     * 随消息一起发送的图片（已上传到 Files API）。
     * fileId 必需；filename 仅用于追踪展示，不会发给模型。
     */
    images?: Array<{ fileId?: string; filename?: string }>;
  } | null;
  // 允许"只发图片不写字"：此时 message 为空串，但 images 有内容
  const hasImages = Array.isArray(p?.images) && p!.images!.some((img) => String(img?.fileId ?? "").trim());
  if (!p?.message && !hasImages) {
    return { error: "message is required" };
  }

  if (p.workspaceRoot) {
    workspaceRoot = p.workspaceRoot;
    config.tools.workspaceRoot = p.workspaceRoot;
  }

  const sid = p.sessionId ?? "default";
  const send: StreamSender = (event) => {
    server.notify("agent/stream", { ...event, _sid: sid });
  };

  // 启动 autoStart 插件
  for (const cfg of mcpManager.configs) {
    if (cfg.autoStart && cfg.enabled !== false) {
      try {
        await mcpManager.startPlugin(cfg.name);
      } catch { /* silently skip */ }
    }
  }

  // 解析 @mentions，启动对应 MCP 插件
  const mentionedPlugins: string[] = [];
  let processedMessage = p.message ?? "";
  const mentionRegex = /@([\w-]+)/g;
  let match;
  while ((match = mentionRegex.exec(processedMessage)) !== null) {
    const pluginName = match[1];
    if (mcpManager.getPluginNames().includes(pluginName) && !mentionedPlugins.includes(pluginName)) {
      mentionedPlugins.push(pluginName);
    }
  }

  // 启动被 @ 的插件
  const activePluginPrompts: string[] = [];
  for (const name of mentionedPlugins) {
    try {
      const result = await mcpManager.startPlugin(name);
      if (result.systemPrompt) activePluginPrompts.push(result.systemPrompt);
      // 通知前端插件已启动（带 _sid 才能路由到对应会话）
      server.notify("agent/stream", { type: "mcp_started", plugin: name, tools: result.tools, _sid: sid });
    } catch (e: any) {
      server.notify("agent/stream", {
        type: "error",
        message: `Failed to start MCP plugin "${name}": ${e.message}`,
        _sid: sid,
      });
    }
  }

  // 如果有启动的插件，将插件描述注入 systemPrompt
  let systemPrompt: string | undefined;
  if (activePluginPrompts.length > 0) {
    systemPrompt = `\n## 已激活的 MCP 插件\n以下 MCP 插件已通过 @mention 激活，它们的工具可供你使用：\n${activePluginPrompts.map((p) => `- ${p}`).join("\n")}\n`;
  }

  try {
    // 使用带队列语义的 chat()：若当前有活跃 turn 则自动入队等待
    const turn = await agent.chat(
      processedMessage,
      send,
      p.sessionId,
      workspaceRoot,
      systemPrompt,
      p.mode,    // mode: "agent" | "plan" | "study"
      p.allowedTools, // RBAC tool filter
      p.promptOverrides, // 调用方专用的提示词覆盖（Langfuse 控制台激活的版本）
      // 只有带 fileId 的才算数：渲染层可能在还没上传完时就把占位项放进来了
      (p.images ?? [])
        .map((img) => ({ fileId: String(img?.fileId ?? ""), filename: img?.filename }))
        .filter((img) => img.fileId.length > 0),
    );

    return {
      turnId: turn.id,
      messageCount: turn.messages.length,
      timestamp: turn.timestamp,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    send({ type: "error", message: msg });
    return { error: msg };
  }
});

// chat/steer — 向当前活跃 turn 注入额外输入
server.on("chat/steer", async (params) => {
  const p = params as { input: string } | null;
  if (!p?.input) return { error: "input is required" };
  agent.steer(p.input);
  return { steered: true };
});

// chat/cancel — 取消队列中的一条消息
server.on("chat/cancel", async (params) => {
  const p = params as { id: string } | null;
  if (!p?.id) return { error: "id is required" };
  const ok = agent.cancelQueuedMessage(p.id);
  return { cancelled: ok };
});

// chat/queue — 获取当前排队列表
server.on("chat/queue", async () => {
  const items = agent.getQueuedMessages();
  return { items };
});

// chat/active — 查询是否正在处理 turn（可选指定 sessionId）
server.on("chat/active", async (params) => {
  const p = params as { sessionId?: string } | null;
  if (p?.sessionId) {
    return { active: agent.isSessionActive(p.sessionId) };
  }
  return { active: agent.isActive };
});

// tool/approve — 批准工具
server.on("tool/approve", async (_params) => {
  const pending = agent.pendingApprovals;
  if (pending.length > 0) {
    const p = pending.shift()!;
    p.approve();
    // 如果队列还有下一个等待项，推送下一个审批通知
    if (pending.length > 0) {
      const next = pending[0];
      server.notify("agent/stream", {
        type: "approval_needed",
        toolName: next.toolName,
        toolId: next.toolId,
        arguments: next.args,
      });
    }
    return { approved: true, tool: p.toolName };
  }
  return { error: "no pending approvals" };
});

// tool/reject — 拒绝工具
server.on("tool/reject", async (_params) => {
  const pending = agent.pendingApprovals;
  if (pending.length > 0) {
    const p = pending.shift()!;
    p.reject();
    // 如果队列还有下一个等待项，推送下一个审批通知
    if (pending.length > 0) {
      const next = pending[0];
      server.notify("agent/stream", {
        type: "approval_needed",
        toolName: next.toolName,
        toolId: next.toolId,
        arguments: next.args,
      });
    }
    return { approved: false, tool: p.toolName };
  }
  return { error: "no pending approvals" };
});

// config/set — 运行时更新配置
server.on("config/set", async (params) => {
  const p = params as {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    permissionMode?: "ask" | "yolo";
    maxToolLoops?: number;
    subAgentMaxLoops?: number;
    subAgentWarnAtPercent?: number;
    subAgentForceAtOffset?: number;
    embeddingEnabled?: boolean;
    embeddingUrl?: string;
    embeddingKey?: string;
    embeddingModel?: string;
    localEmbeddingEnabled?: boolean;
    codeSearchEnabled?: boolean;
    llmTaskDetectionEnabled?: boolean;
    llmTaskDetectionAssistantChars?: number;
    hotWindowTurns?: number;
    warmWindowTurns?: number;
    maxTokens?: number;
    targetTokens?: number;
    skillsEnabled?: boolean;
    skillsFolderPath?: string;
    skillItems?: Array<{
      folderName: string;
      name: string;
      desc: string;
      when: string;
      /** 主文档文件名（Skill.md / SKILL.md …） */
      docName?: string;
      scope: "off" | "project" | "global";
      workspaceRoot?: string;
    }>;
    rulesEnabled?: boolean;
    ruleItems?: Array<{
      name: string;
      content: string;
      scope: "off" | "project" | "global";
      workspaceRoot?: string;
    }>;
    promptOverrides?: Record<string, { customValue: string | null }>;
    /** 联网工具开关 */
    webEnabled?: boolean;
    /** 思考强度（DeepSeek 思考模式）：off / low / high / max */
    reasoningEffort?: "off" | "low" | "high" | "max";
    /** 单次回复的最大输出 token（注意与 maxTokens=上下文窗口 区分） */
    llmMaxTokens?: number;
    debugShowModal?: boolean;
    debugWriteToFile?: boolean;
    debugOutputDir?: string;
  } | null;
  if (!p) return { error: "params required" };
  if (p.baseUrl !== undefined) config.llm.baseUrl = p.baseUrl;
  if (p.apiKey !== undefined) config.llm.apiKey = p.apiKey;
  if (p.model !== undefined) config.llm.model = p.model;
  // 模型凭据落盘：命令行版（以及重启后的 agent-core）都靠它拿到与桌面端一致的配置
  if (p.baseUrl !== undefined || p.apiKey !== undefined || p.model !== undefined) {
    saveLlmConfig();
  }
  if (p.permissionMode) config.tools.permissionMode = p.permissionMode;
  if (p.maxToolLoops !== undefined) config.tools.maxToolLoops = p.maxToolLoops;
  if (p.subAgentMaxLoops !== undefined) config.tools.subAgentMaxLoops = p.subAgentMaxLoops;
  if (p.subAgentWarnAtPercent !== undefined) config.tools.subAgentWarnAtPercent = p.subAgentWarnAtPercent;
  if (p.subAgentForceAtOffset !== undefined) config.tools.subAgentForceAtOffset = p.subAgentForceAtOffset;
  if (p.embeddingEnabled !== undefined) config.embedding.enabled = p.embeddingEnabled;
  if (p.embeddingUrl !== undefined) config.embedding.baseUrl = p.embeddingUrl;
  if (p.embeddingKey !== undefined) config.embedding.apiKey = p.embeddingKey;
  if (p.embeddingModel !== undefined) config.embedding.model = p.embeddingModel;
  if (p.localEmbeddingEnabled !== undefined) config.localEmbedding.enabled = p.localEmbeddingEnabled;
  if (p.codeSearchEnabled !== undefined) config.codeSearch.enabled = p.codeSearchEnabled;
  if (p.llmTaskDetectionEnabled !== undefined) config.llmTaskDetection.enabled = p.llmTaskDetectionEnabled;
  if (p.llmTaskDetectionAssistantChars !== undefined) config.llmTaskDetection.assistantChars = p.llmTaskDetectionAssistantChars;
  if (p.hotWindowTurns !== undefined) config.context.hotWindowTurns = p.hotWindowTurns;
  if (p.warmWindowTurns !== undefined) config.context.warmWindowTurns = p.warmWindowTurns;
  if (p.maxTokens !== undefined) config.context.maxTokens = p.maxTokens;
  if (p.targetTokens !== undefined) config.context.targetTokens = p.targetTokens;
  if (p.skillsEnabled !== undefined) config.skills.enabled = p.skillsEnabled;
  if (p.skillsFolderPath !== undefined) config.skills.folderPath = p.skillsFolderPath;
  if (p.skillItems !== undefined) config.skills.items = p.skillItems;
  if (p.rulesEnabled !== undefined) config.rules.enabled = p.rulesEnabled;
  if (p.ruleItems !== undefined) config.rules.items = p.ruleItems;
  if (p.promptOverrides !== undefined) config.promptOverrides = p.promptOverrides;
  if (p.webEnabled !== undefined) config.web.enabled = p.webEnabled;
  if (p.reasoningEffort !== undefined) config.llm.reasoningEffort = p.reasoningEffort;
  if (p.llmMaxTokens !== undefined && Number(p.llmMaxTokens) > 0) {
    config.llm.maxTokens = Math.floor(Number(p.llmMaxTokens));
  }
  if (p.debugShowModal !== undefined) config.debug.showModal = p.debugShowModal;
  if (p.debugWriteToFile !== undefined) config.debug.writeToFile = p.debugWriteToFile;
  if (p.debugOutputDir !== undefined) config.debug.outputDir = p.debugOutputDir;
  // 持久化到磁盘
  saveConfig();

  // 当 embedding 或 codeSearch 配置变更时，触发 CodeSearch 索引重建
  if (
    p.codeSearchEnabled !== undefined ||
    p.embeddingEnabled !== undefined ||
    p.localEmbeddingEnabled !== undefined
  ) {
    agent.initCodeIndexer(workspaceRoot);
  }

  return {
    baseUrl: config.llm.baseUrl,
    model: config.llm.model,
    permissionMode: config.tools.permissionMode,
    maxToolLoops: config.tools.maxToolLoops,
    subAgentMaxLoops: config.tools.subAgentMaxLoops,
    subAgentWarnAtPercent: config.tools.subAgentWarnAtPercent,
    subAgentForceAtOffset: config.tools.subAgentForceAtOffset,
    apiKeyConfigured: config.llm.apiKey.length > 0,
    embeddingEnabled: config.embedding.enabled,
    localEmbeddingEnabled: config.localEmbedding.enabled,
    webEnabled: config.web.enabled,
    reasoningEffort: config.llm.reasoningEffort,
    llmMaxTokens: config.llm.maxTokens,
  };
});

// skills/scan — 扫描 Skills 文件夹，解析 Skill.md 中的 YAML frontmatter
server.on("skills/scan", async (params) => {
  const p = params as { folderPath: string } | null;
  if (!p?.folderPath) return { error: "folderPath required" };

  const folderPath = p.folderPath;
  try {
    const stat = fs.statSync(folderPath);
    if (!stat.isDirectory()) return { error: "path is not a directory" };
  } catch {
    return { error: "folder not found or not accessible" };
  }

  const results: Array<{
    folderName: string;
    name: string;
    desc: string;
    when: string;
    /** 主文档的真实文件名（Skill.md / SKILL.md …），注入给模型的路径要用它 */
    docName: string;
  }> = [];

  try {
    const entries = fs.readdirSync(folderPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(folderPath, entry.name);
      // 按小写比较，兼容标准技能库的全大写 SKILL.md
      const skillMdPath = findSkillDoc(skillDir);
      if (!skillMdPath) continue;
      try {
        const content = fs.readFileSync(skillMdPath, "utf-8");
        const parsed = parseSkillFrontmatter(content);
        if (parsed) {
          results.push({
            folderName: entry.name,
            name: parsed.name ?? entry.name,
            desc: parsed.desc ?? "",
            when: parsed.when ?? "",
            docName: path.basename(skillMdPath),
          });
        }
      } catch {
        // 读不出来就跳过这一个，不影响同目录下其它技能
      }
    }
  } catch {
    return { error: "failed to read directory" };
  }

  return { skills: results };
});

// skill 主文档的定位与 frontmatter 解析见 ./skills/skill-doc.ts（可单测）


// ============================================================
// Files API — 图片上传（DeepSeek /files）
// ============================================================

/**
 * files/upload — 上传本地图片，返回每张图的 file_id。
 *
 * 按输入顺序逐张处理并逐张回报：一批图里某一张格式不对时，其余几张仍应成功，
 * 结果数组与入参一一对应（失败项带 error），UI 不必靠文件名反查。
 */
server.on("files/upload", async (params) => {
  const p = params as { paths?: string[] } | null;
  const paths = (Array.isArray(p?.paths) ? p.paths : []).map(String).filter(Boolean);
  if (paths.length === 0) return { error: "paths required" };

  const results: Array<{
    path: string;
    file?: { id: string; filename: string; bytes: number; createdAt: number; purpose: string };
    error?: string;
  }> = [];
  for (const one of paths) {
    try {
      results.push({ path: one, file: await uploadImageFile(one) });
    } catch (e) {
      results.push({ path: one, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { results };
});

/** files/list — 列出已上传的图片（默认最近优先） */
server.on("files/list", async (params) => {
  const p = params as { limit?: number; order?: "asc" | "desc"; after?: string } | null;
  try {
    return await listDeepseekFiles(p ?? {});
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

/** files/get — 查询单个文件信息 */
server.on("files/get", async (params) => {
  const p = params as { fileId?: string } | null;
  const fileId = String(p?.fileId ?? "").trim();
  if (!fileId) return { error: "fileId required" };
  try {
    return { file: await getDeepseekFile(fileId) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
});

/** files/delete — 删除已上传的文件（清理没用上的附件） */
server.on("files/delete", async (params) => {
  const p = params as { fileId?: string } | null;
  const fileId = String(p?.fileId ?? "").trim();
  if (!fileId) return { error: "fileId required" };
  const deleted = await deleteDeepseekFile(fileId);
  return { deleted };
});

// permission/set — 切换权限模式
server.on("permission/set", async (params) => {
  const p = params as { mode: "ask" | "yolo" } | null;
  if (!p?.mode) return { error: "mode is required" };
  config.tools.permissionMode = p.mode;
  return { mode: p.mode };
});

// chat/abort — 中止当前 LLM 请求
server.on("chat/abort", async () => {
  agent.abortCurrentTurn();
  return { aborted: true };
});

// ============================================================
// 通知方法 (Qt → Agent, 不回复) → 已改为请求 (Qt 需要此功能)
// ============================================================

// file/revert — undo 文件变更（回退到编辑前的原始内容）
server.on("file/revert", async (params) => {
  const p = params as { file_path: string; original_content: string } | null;
  if (!p?.file_path) return { error: "file_path required" };
  try {
    const { hostRequest } = await import("./ipc/host-bridge.js");
    const result = await hostRequest("file/write", { path: p.file_path, content: p.original_content }) as any;
    if (result.error) throw new Error(result.error);
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

// workspace/change — 同步工作目录给 agent-core
server.on("workspace/change", async (params) => {
  const p = params as { root?: string; projectType?: ProjectType } | null;
  if (p?.root) {
    workspaceRoot = p.root;
    config.tools.workspaceRoot = p.root;
    // 项目目录变更时触发 CodeSearch 索引（幂等，不会重复初始化）
    // projectType 由渲染层显式传入：learn 的工作目录是资料子目录，
    // 那里没有 .udash/project.json，不传就会退化成按代码项目扫描
    agent.initCodeIndexer(p.root, p.projectType);
  }
  server.notify("agent/status", { workspace: workspaceRoot });
  return { workspace: workspaceRoot };
});

// plan/status — 查询 session 的 plan 文件状态
server.on("plan/status", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const plan = readPlanFile(p.sessionId);
  return {
    exists: plan !== null,
    plan,
    path: getPlanPath(p.sessionId),
  };
});

// chain/add — 添加任务到链队列
server.on("chain/add", async (params) => {
  const p = params as {
    sessionId: string;
    tasks: Array<{ name: string; description: string; supplement?: string }>;
  } | null;
  if (!p?.sessionId || !p?.tasks || !Array.isArray(p.tasks)) {
    return { error: "sessionId and tasks[] required" };
  }
  if (p.tasks.length === 0) return { error: "tasks array is empty" };
  const state = addTasks(p.sessionId, p.tasks);
  return { chain: state };
});

// chain/delete — 删除链队列中的指定任务
server.on("chain/delete", async (params) => {
  const p = params as { sessionId: string; taskId: string } | null;
  if (!p?.sessionId || !p?.taskId) return { error: "sessionId and taskId required" };
  const state = deleteTask(p.sessionId, p.taskId);
  return { chain: state };
});

// chain/status — 查询链队列状态
server.on("chain/status", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const state = loadChain(p.sessionId);
  return { chain: state };
});

// chain/clear — 清空链队列
server.on("chain/clear", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  clearChain(p.sessionId);
  return { cleared: true };
});

// chain/advance — 推进链队列到下一个任务
server.on("chain/advance", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const nextTask = advance(p.sessionId);
  const chain = loadChain(p.sessionId);
  if (nextTask) {
    // 通知前端 chain_next
    server.notify("agent/stream", {
      type: "chain_next",
      task: nextTask,
      index: chain.currentIndex,
      total: chain.tasks.length,
    });
    return { task: nextTask, chain };
  }
  // 无更多任务，通知前端 chain_done
  server.notify("agent/stream", {
    type: "chain_done",
    allCompleted: true,
  });
  return { task: null, chain };
});

// todo/status — 查询 session 的 todo 列表
server.on("todo/status", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const todos = loadTodos(p.sessionId);
  return { todos };
});

// plan/execute — 启动计划执行 (在 Agent 模式下发送执行提示)
// 若存在 chain 任务队列，执行完成后自动推进到下一个任务
server.on("plan/execute", async (params) => {
  const p = params as { sessionId: string } | null;
  if (!p?.sessionId) return { error: "sessionId required" };
  const planPath = getPlanPath(p.sessionId);

  const send: StreamSender = (event) => {
    server.notify("agent/stream", event);
  };

  // 执行当前 plan
  try {
    const { buildPlanExecutionPrompt } = await import("./plan/plan-prompt.js");
    const execMessage = buildPlanExecutionPrompt(planPath);
    const turn = await agent.chat(
      execMessage,
      send,
      p.sessionId,
      workspaceRoot,
      undefined,
      "agent" as const,
    );

    // 执行完成后，循环处理 chain 队列中的所有后续任务
    while (hasPending(p.sessionId)) {
      const nextTask = advance(p.sessionId);
      if (!nextTask) break;

      // 通知前端：进入下一个任务
      const chain = loadChain(p.sessionId);
      send({
        type: "chain_next" as any,
        task: nextTask,
        index: chain.currentIndex,
        total: chain.tasks.length,
      } as any);

      // 阶段 1：Plan 模式 — 生成计划
      // 补充信息先于任务描述注入
      const supplementPart = nextTask.supplement
        ? `[补充信息]\n${nextTask.supplement}\n\n`
        : "";
      const planMessage =
        supplementPart +
        `上一个任务已完成，chain 队列自动推进。\n\n` +
        `当前任务: ${nextTask.name}\n` +
        `${nextTask.description}\n\n` +
        `请先探索项目结构，然后生成执行计划。`;
      await agent.chat(planMessage, send, p.sessionId, workspaceRoot, undefined, "plan" as const);

      // 阶段 2：Agent 模式 — 执行刚生成的 plan
      const planPath2 = getPlanPath(p.sessionId);
      const execMessage2 = buildPlanExecutionPrompt(planPath2);
      await agent.chat(execMessage2, send, p.sessionId, workspaceRoot, undefined, "agent" as const);
    }

    // 所有链任务执行完毕，通知前端
    send({ type: "chain_done" as any, allCompleted: true } as any);

    return { turnId: turn.id, planPath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    send({ type: "error", message: msg });
    return { error: msg };
  }
});

// code-index/status — 查询指定项目的索引状态
server.on("code-index/status", async (params) => {
  const p = params as { projectPath: string } | null;
  if (!p?.projectPath) return { error: "projectPath required" };

  const meta = loadMeta(p.projectPath);
  const isCurrent = agent.codeIndexWorkspace === p.projectPath;

  // 将模型对象格式化为可读字符串
  const modelLabels = (meta?.models ?? []).map(
    (m) => `${m.source === "local" ? "本地" : "远程"}:${m.name} (${m.dimension}d)`,
  );

  // chunkCount: 当前项目取内存计数，非当前项目从磁盘 vectors.json 读取
  let chunkCount = 0;
  if (isCurrent) {
    chunkCount = agent.codeIndexChunkCount;
  } else if (meta) {
    try {
      const { vecStorePath } = await import("./code-search/model-lock.js");
      const raw = fs.readFileSync(vecStorePath(p.projectPath), "utf-8");
      const data = JSON.parse(raw);
      chunkCount = Object.keys(data.chunks ?? {}).length;
    } catch {
      chunkCount = meta.fileHashes ? Object.keys(meta.fileHashes).length : 0;
    }
  }

  return {
    exists: meta !== null,
    models: modelLabels,
    lastIndexed: meta?.lastFullIndex ?? null,
    chunkCount,
    indexing: isCurrent && agent.codeIndexBuilding,
  };
});

// code-index/rebuild — 强制重建当前项目索引
server.on("code-index/rebuild", async () => {
  agent.rebuildCodeIndex();
  return { ok: true };
});

// code-index/update — 增量更新当前项目索引
server.on("code-index/update", async () => {
  agent.updateCodeIndex();
  return { ok: true };
});

// code-index/delete — 删除指定项目的索引文件
server.on("code-index/delete", async (params) => {
  const p = params as { projectPath?: string } | null;
  if (!p?.projectPath) return { error: "projectPath required" };

  // 如果删除的是当前项目，先关闭索引器
  if (p.projectPath === agent.codeIndexWorkspace) {
    agent.shutdownCodeIndexer();
  }

  deleteIndex(p.projectPath);
  return { ok: true };
});

// ============ Automation handlers ============

// automation/list
server.on("automation/list", async (params) => {
  const p = params as { projectPath: string } | null;
  if (!p?.projectPath) return { error: "projectPath required" };
  const tasks = await listTasks(p.projectPath);
  return { tasks };
});

// automation/save
server.on("automation/save", async (params) => {
  const p = params as {
    projectPath: string;
    task: {
      id?: string;
      name: string;
      schedule: Schedule;
      chainTasks: ChainTaskDraft[];
      enabled?: boolean;
      sessionMode?: "new" | "bind";
      sessionId?: string;
      sessionTitle?: string;
      compressionMode?: "async" | "sync" | "manual";
    };
  } | null;
  if (!p?.projectPath || !p?.task) return { error: "projectPath and task required" };

  let task: AutomationTask;
  if (p.task.id) {
    // 编辑已有任务：保留原有的 lastRun/nextRun
    const existing = (await listTasks(p.projectPath)).find((t) => t.id === p.task.id);
    task = {
      ...p.task,
      id: p.task.id,
      enabled: p.task.enabled ?? true,
      projectPath: p.projectPath,
      lastRun: existing?.lastRun ?? null,
      nextRun: existing?.nextRun ?? null,
    } as AutomationTask;
  } else {
    task = createTask(p.projectPath, p.task.name, p.task.schedule, p.task.chainTasks);
    // 附加 sessionMode 等可选字段
    if (p.task.sessionMode) task.sessionMode = p.task.sessionMode;
    if (p.task.sessionId) task.sessionId = p.task.sessionId;
    if (p.task.sessionTitle) task.sessionTitle = p.task.sessionTitle;
    if (p.task.compressionMode) task.compressionMode = p.task.compressionMode;
  }

  const tasks = await saveTask(p.projectPath, task);
  return { tasks };
});

// automation/delete
server.on("automation/delete", async (params) => {
  const p = params as { projectPath: string; taskId: string } | null;
  if (!p?.projectPath || !p?.taskId) return { error: "projectPath and taskId required" };
  const tasks = await deleteAutomationTask(p.projectPath, p.taskId);
  return { tasks };
});

// automation/toggle
server.on("automation/toggle", async (params) => {
  const p = params as {
    projectPath: string;
    taskId: string;
    enabled: boolean;
  } | null;
  if (!p?.projectPath || !p?.taskId) return { error: "projectPath, taskId, enabled required" };
  const tasks = await toggleTask(p.projectPath, p.taskId, p.enabled ?? true);
  return { tasks };
});

// automation/start — 启动调度器
server.on("automation/start", async (params) => {
  // 写日志文件确认 handler 被调用
  fs.appendFileSync("./debug-automation.log", `[${new Date().toISOString()}] automation/start called, params=${JSON.stringify(params)}\n`);
  const p = params as { projectPath: string; checkIntervalSec?: number } | null;
  if (!p?.projectPath) {
    fs.appendFileSync("./debug-automation.log", `[${new Date().toISOString()}] FAILED: projectPath empty\n`);
    return { error: "projectPath required" };
  }
  fs.appendFileSync("./debug-automation.log", `[${new Date().toISOString()}] starting scheduler for: ${p.projectPath}, interval=${p.checkIntervalSec ?? 30}s\n`);

  setOnTaskDue(async (task) => {
    fs.appendFileSync("./debug-automation.log", `[automation] onTaskDue triggered: "${task.name}" (${task.id})\n`);
    let sessionId = "";
    try {
      // bind 模式：使用指定会话；否则新建会话
      const compressionMode = task.compressionMode || "async";
      if (task.sessionMode === "bind" && task.sessionId) {
        sessionId = task.sessionId;
        fs.appendFileSync("./debug-automation.log", `[automation] binding to existing session: ${sessionId}\n`);
      } else {
        fs.appendFileSync("./debug-automation.log", `[automation] creating session for project: ${p.projectPath}\n`);
        const session = agent.createNewSession(p.projectPath, compressionMode);
        sessionId = session.id;
        fs.appendFileSync("./debug-automation.log", `[automation] session created: ${sessionId}\n`);
        agent.setSessionTitle(sessionId, task.sessionTitle || task.name);
      }

      if (task.chainTasks && task.chainTasks.length > 0) {
        fs.appendFileSync("./debug-automation.log", `[automation] adding ${task.chainTasks.length} chain tasks\n`);
        // 先清理旧链队列，确保干净状态
        clearChain(sessionId);
        addTasks(sessionId, task.chainTasks.map(ct => ({
          name: ct.name,
          description: ct.description,
          supplement: ct.supplement,
        })));
      }

      // 通知前端：任务开始执行，附带 sessionId 以便前端自动跳转
      server.notify("agent/stream", {
        type: "automation_started",
        taskId: task.id,
        taskName: task.name,
        sessionId: sessionId,
        workspaceRoot: p.projectPath,
      });

      const send: StreamSender = (event) => {
        server.notify("agent/stream", event);
      };

      // 动态导入 buildPlanExecutionPrompt（仅一次，后续从缓存取）
      const { buildPlanExecutionPrompt } = await import("./plan/plan-prompt.js");

      // 获取链队列中的第一个任务（addTasks 已将首个标记为 in_progress）
      const chainAfterAdd = loadChain(sessionId);
      let curTask = chainAfterAdd.tasks.find(t => t.status === "in_progress" || t.status === "pending") ?? null;

      // 若无链任务，则至少执行一次自动化任务描述
      if (!curTask) {
        fs.appendFileSync("./debug-automation.log", `[automation] no chain tasks, executing automation task only\n`);
        const planMsg = `请为任务 "${task.name}" 制定执行计划。`;
        await agent.chat(planMsg, send, sessionId, p.projectPath, undefined, "plan");

        const planPath = getPlanPath(sessionId);
        const execMsg = buildPlanExecutionPrompt(planPath);
        await agent.chat(execMsg, send, sessionId, p.projectPath, undefined, "agent");
      }

      // 循环执行链队列中的所有任务
      let taskIndex = 0;
      while (curTask) {
        taskIndex++;
        fs.appendFileSync("./debug-automation.log", `[automation] executing chain task ${taskIndex}: "${curTask.name}"\n`);

        // 通知前端当前链任务
        const chain = loadChain(sessionId);
        const curIdx = chain.tasks.findIndex(t => t.id === curTask!.id);
        send({
          type: "chain_next" as any,
          task: curTask,
          index: curIdx >= 0 ? curIdx : chain.currentIndex,
          total: chain.tasks.length,
        } as any);

        // 阶段 1：Plan 模式 — 生成执行计划
        const supplementPart = curTask.supplement
          ? `[补充信息]\n${curTask.supplement}\n\n`
          : "";
        const planMsg =
          supplementPart +
          `自动化链式任务推进。\n\n` +
          `当前任务: ${curTask.name}\n` +
          `${curTask.description}\n\n` +
          `请先探索项目结构，然后生成执行计划。`;
        fs.appendFileSync("./debug-automation.log", `[automation] chat (plan) starting for: "${curTask.name}"\n`);
        await agent.chat(planMsg, send, sessionId, p.projectPath, undefined, "plan");

        // 阶段 2：Agent 模式 — 执行刚生成的计划
        const planPath = getPlanPath(sessionId);
        const execMsg = buildPlanExecutionPrompt(planPath);
        fs.appendFileSync("./debug-automation.log", `[automation] chat (agent) starting for: "${curTask.name}"\n`);
        await agent.chat(execMsg, send, sessionId, p.projectPath, undefined, "agent");

        fs.appendFileSync("./debug-automation.log", `[automation] chain task ${taskIndex} completed: "${curTask.name}"\n`);

        // 推进到下一个链任务
        if (hasPending(sessionId)) {
          curTask = advance(sessionId);
          if (curTask) {
            send({ type: "chain_continue" as any, allCompleted: false } as any);
          }
        } else {
          curTask = null;
        }
      }

      // 所有链任务执行完毕
      send({ type: "chain_done" as any, allCompleted: true } as any);
      clearChain(sessionId);  // 清理链队列，消除左侧蓝点

      // 通知前端：任务执行完成
      fs.appendFileSync("./debug-automation.log", `[automation] all tasks completed for "${task.name}"\n`);
      server.notify("agent/stream", {
        type: "automation_completed",
        taskId: task.id,
        taskName: task.name,
        sessionId: sessionId,
        action: "completed",
      });
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      fs.appendFileSync("./debug-automation.log", `[automation] FAILED for "${task.name}": ${errMsg}\n`);
      // 清理链队列，避免左侧蓝点残留
      try { clearChain(sessionId); } catch {}
      server.notify("agent/stream", {
        type: "automation_failed",
        taskId: task.id,
        taskName: task.name,
        error: errMsg,
      });
    }
  });

  startScheduler(p.projectPath, p.checkIntervalSec);
  return { running: true };
});

// automation/stop — 停止调度器
server.on("automation/stop", async () => {
  stopScheduler();
  return { running: false };
});

// automation/status — 查询调度器状态
server.on("automation/status", async () => {
  return { running: isSchedulerRunning() };
});

// --- 启动 ---

server.start();

// 进程退出时清理 CodeIndexer 定时器与 MCP 子进程。
// 这里只能跑同步代码 —— exit 事件里 await 的东西来不及执行。
process.on("exit", () => {
  agent.shutdownCodeIndexer();
  mcpManager.stopAllSync();
});

// 全局未捕获异常兜底 — 防止进程因 EPIPE / 未捕获异常闪退
process.on("uncaughtException", (err) => {
  process.stderr.write(`[agent-core] FATAL uncaughtException: ${err.stack ?? err.message}\n`);
  // 尝试最后一次通知主进程
  try {
    const msg = JSON.stringify({
      jsonrpc: "2.0",
      method: "agent/stream",
      params: { type: "fatal", message: `Agent 发生内部错误: ${err.message}` },
    });
    process.stdout.write(msg + "\n");
  } catch {
    // 连通知都发不出，放弃
  }
  // 给主进程留一点时间接收通知，再退出
  setTimeout(() => process.exit(1), 500);
});

process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  process.stderr.write(`[agent-core] FATAL unhandledRejection: ${msg}\n`);
  // 不要直接 exit — 让 uncaughtException 统一处理
  // 抛出为 uncaughtException 以触发统一兜底逻辑
  throw reason instanceof Error ? reason : new Error(msg);
});

// 初始化 host bridge，让工具可以反向调用主进程
initHostBridge((method, params) => server.sendRequest(method, params));