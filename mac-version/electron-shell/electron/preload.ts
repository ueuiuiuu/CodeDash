/**
 * Preload 脚本 — 暴露安全的 IPC API 给渲染进程
 */

import { contextBridge, ipcRenderer } from "electron";

const api = {
  /** 向 agent-core 发送 JSON-RPC 请求 */
  agentRequest: (method: string, params?: unknown): Promise<unknown> => {
    return ipcRenderer.invoke("agent:request", method, params);
  },

  /** 监听 agent-core 的通知 (如 stream events) */
  onAgentNotification: (
    callback: (method: string, params: unknown) => void,
  ): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: { method: string; params: unknown }) => {
      callback(data.method, data.params);
    };
    ipcRenderer.on("agent:notification", handler);
    return () => ipcRenderer.removeListener("agent:notification", handler);
  },

  /** 打开文件夹选择对话框 */
  openFolder: async (): Promise<string | null> => {
    return ipcRenderer.invoke("dialog:openFolder");
  },

  /** 扫描目录返回文件树 */
  scanDir: async (dirPath: string): Promise<any[]> => {
    return ipcRenderer.invoke("dir:scan", dirPath);
  },

  /** 直接读取文件内容 */
  fileRead: async (filePath: string): Promise<{ content?: string; error?: string }> => {
    return ipcRenderer.invoke("file:read", filePath);
  },

  /** 直接写入文件内容 */
  fileWrite: async (filePath: string, content: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("file:write", filePath, content);
  },

  /** 创建空文件 */
  fileCreate: async (filePath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("file:create", filePath);
  },

  /** 创建文件夹 */
  dirCreate: async (dirPath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("dir:create", dirPath);
  },

  /** 删除文件或文件夹 */
  fileDelete: async (targetPath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("file:delete", targetPath);
  },

  /** 重命名文件或文件夹 */
  fileRename: async (oldPath: string, newPath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("file:rename", oldPath, newPath);
  },

  /** 在资源管理器中打开 */
  openExplorer: async (targetPath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("shell:openExplorer", targetPath);
  },

  // ---- 终端 API ----

  /** 创建终端 PTY */
  terminalCreate: async (winId: string, cwd: string): Promise<boolean> => {
    return ipcRenderer.invoke("terminal:create", winId, cwd);
  },

  /** 向终端写入数据 */
  terminalWrite(winId: string, data: string): void {
    ipcRenderer.send("terminal:write", winId, data);
  },

  /** 调整终端大小 */
  terminalResize(winId: string, cols: number, rows: number): void {
    ipcRenderer.send("terminal:resize", winId, cols, rows);
  },

  /** 销毁终端 */
  terminalKill(winId: string): void {
    ipcRenderer.send("terminal:kill", winId);
  },

  /** 打开外部终端 (Powershell 优先) */
  openTerminal: async (cwd: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke("shell:openTerminal", cwd);
  },

  // ---- 窗口控制 ----

  windowMinimize: () => ipcRenderer.send("window:minimize"),
  windowMaximize: () => ipcRenderer.send("window:maximize"),
  windowClose: () => ipcRenderer.send("window:close"),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke("window:isMaximized"),
  onWindowStateChange: (callback: (isMaximized: boolean) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, isMaximized: boolean) => callback(isMaximized);
    ipcRenderer.on("window:state-change", handler);
    return () => ipcRenderer.removeListener("window:state-change", handler);
  },

  /** 监听终端数据输出 */
  onTerminalData(callback: (data: string) => void): () => void {
    const handler = (_e: Electron.IpcRendererEvent, payload: { winId: string; data: string }) => {
      callback(payload.data);
    };
    ipcRenderer.on("terminal:data", handler);
    return () => ipcRenderer.removeListener("terminal:data", handler);
  },

  /** 监听终端退出 */
  onTerminalExit(callback: () => void): () => void {
    const handler = () => callback();
    ipcRenderer.on("terminal:exit", handler);
    return () => ipcRenderer.removeListener("terminal:exit", handler);
  },

  // ---- 项目配置 ----

  /** 读取项目配置 (.udash/project.json) */
  projectReadConfig: async (dirPath: string) => {
    return ipcRenderer.invoke("project:readConfig", dirPath);
  },

  /** 写入项目配置 (.udash/project.json) */
  projectWriteConfig: async (dirPath: string, config: { type: string; metadata?: Record<string, unknown> }) => {
    return ipcRenderer.invoke("project:writeConfig", dirPath, config);
  },

  /** 检查目录是否为空 */
  dirIsEmpty: async (dirPath: string): Promise<boolean> => {
    return ipcRenderer.invoke("dir:isEmpty", dirPath);
  },

  // ---- learn 模式 (题库 / 收藏 / 文件夹) ----

  /** 初始化 learn 目录与数据库（幂等），返回根目录 */
  learnInit: (): Promise<{ root: string; filesDir: string }> => ipcRenderer.invoke("learn:init"),

  /** 读取 learn 根目录（不重复初始化） */
  learnRoot: (): Promise<{ root: string; filesDir: string }> => ipcRenderer.invoke("learn:root"),

  // 文件夹
  learnBankChildren: (parentId: number | null): Promise<unknown> =>
    ipcRenderer.invoke("learn:bank:children", parentId),
  learnBankTree: (): Promise<unknown> => ipcRenderer.invoke("learn:bank:tree"),
  learnBankFolder: (id: number): Promise<unknown> => ipcRenderer.invoke("learn:bank:folder", id),
  learnBankFolderPath: (id: number): Promise<unknown> => ipcRenderer.invoke("learn:bank:folderPath", id),
  learnBankAddFolder: (name: string, parentId: number | null): Promise<number> =>
    ipcRenderer.invoke("learn:bank:addFolder", name, parentId),
  learnBankUpdateFolder: (id: number, name: string): Promise<boolean> =>
    ipcRenderer.invoke("learn:bank:updateFolder", id, name),
  learnBankDeleteFolder: (id: number): Promise<boolean> =>
    ipcRenderer.invoke("learn:bank:deleteFolder", id),

  // 题目
  learnBankQuestions: (folderId: number): Promise<unknown> =>
    ipcRenderer.invoke("learn:bank:questions", folderId),
  learnBankQuestion: (id: number): Promise<unknown> => ipcRenderer.invoke("learn:bank:question", id),
  learnBankAddQuestion: (data: Record<string, unknown>): Promise<number> =>
    ipcRenderer.invoke("learn:bank:addQuestion", data),
  learnBankUpdateQuestion: (id: number, patch: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke("learn:bank:updateQuestion", id, patch),
  learnBankDeleteQuestion: (id: number): Promise<boolean> =>
    ipcRenderer.invoke("learn:bank:deleteQuestion", id),
  learnBankShuffle: (folderId: number): Promise<number> =>
    ipcRenderer.invoke("learn:bank:shuffle", folderId),
  learnBankBatchImport: (folderId: number, items: Record<string, unknown>[]): Promise<number[]> =>
    ipcRenderer.invoke("learn:bank:batchImport", folderId, items),
  learnBankSearch: (query: string, topK?: number): Promise<unknown> =>
    ipcRenderer.invoke("learn:bank:search", query, topK),

  // 收藏
  learnBankByCollection: (level: number): Promise<unknown> =>
    ipcRenderer.invoke("learn:bank:byCollection", level),
  learnBankCollectionCounts: (): Promise<Record<string, number>> =>
    ipcRenderer.invoke("learn:bank:collectionCounts"),

  // 练习
  learnPracticeRecord: (questionId: number, result: "correct" | "wrong", date?: string): Promise<boolean> =>
    ipcRenderer.invoke("learn:practice:record", questionId, result, date),
  learnPracticeMark: (questionId: number, knows: boolean): Promise<{ collection_level: number; mastered: number }> =>
    ipcRenderer.invoke("learn:practice:mark", questionId, knows),
  learnPracticeCollect: (id: number): Promise<number> => ipcRenderer.invoke("learn:practice:collect", id),
  learnPracticeUncollect: (id: number): Promise<number> => ipcRenderer.invoke("learn:practice:uncollect", id),
  learnPracticeFavorite: (id: number): Promise<number> => ipcRenderer.invoke("learn:practice:favorite", id),
  learnPracticeUnfavorite: (id: number): Promise<number> => ipcRenderer.invoke("learn:practice:unfavorite", id),
  learnPracticeSetMastered: (id: number, mastered: boolean): Promise<boolean> =>
    ipcRenderer.invoke("learn:practice:setMastered", id, mastered),
  learnPracticeResetFolder: (folderId: number): Promise<number> =>
    ipcRenderer.invoke("learn:practice:resetFolder", folderId),

  // 统计
  learnStatsSummary: (): Promise<unknown> => ipcRenderer.invoke("learn:stats:summary"),
  learnStatsHeatmap: (days?: number, year?: number): Promise<Record<string, number>> =>
    ipcRenderer.invoke("learn:stats:heatmap", days, year),
  learnStatsDaily: (days?: number): Promise<unknown> => ipcRenderer.invoke("learn:stats:daily", days),

  // 提取产物
  learnArtifactGet: (id: number): Promise<unknown> => ipcRenderer.invoke("learn:artifact:get", id),
  learnArtifactList: (limit?: number): Promise<unknown> => ipcRenderer.invoke("learn:artifact:list", limit),
  learnArtifactDelete: (id: number): Promise<boolean> => ipcRenderer.invoke("learn:artifact:delete", id),

  /** 请求在中间区域打开一个 learn 窗口 */
  learnOpenDoc: (key: string, title: string): Promise<boolean> =>
    ipcRenderer.invoke("learn:openDoc", key, title),

  /** 监听 learn 窗口打开请求（Agent 工具或主进程触发） */
  onLearnOpenDoc: (callback: (payload: { key: string; title: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { key: string; title: string }) => callback(payload);
    ipcRenderer.on("learn:open-doc", handler);
    return () => ipcRenderer.removeListener("learn:open-doc", handler);
  },

  /** 监听题库变更（Agent 经 host RPC 写库后主进程广播） */
  onLearnBankChanged: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on("learn:bank-changed", handler);
    return () => ipcRenderer.removeListener("learn:bank-changed", handler);
  },

  // ---- 便携记录（QuickRecorder 移植） ----

  /** 读取便携记录快照（正文/统计/语录/待办/热力图/配置） */
  recordLoad: (): Promise<unknown> => ipcRenderer.invoke("record:load"),

  /** 正文区手改后保存（先解析回结构再规范化写回） */
  recordSaveText: (text: string): Promise<unknown> => ipcRenderer.invoke("record:saveText", text),

  /** 新增或修改一条时间块 / 内容块 */
  recordUpsertEntry: (payload: unknown): Promise<unknown> => ipcRenderer.invoke("record:entry/upsert", payload),

  /** 删除一条时间块 / 内容块 */
  recordDeleteEntry: (payload: unknown): Promise<unknown> => ipcRenderer.invoke("record:entry/delete", payload),

  /** 新增或修改一条待办 */
  recordUpsertTodo: (payload: unknown): Promise<unknown> => ipcRenderer.invoke("record:todo/upsert", payload),

  /** 删除一条待办 */
  recordDeleteTodo: (index: number): Promise<unknown> => ipcRenderer.invoke("record:todo/delete", { index }),

  /** 保存语录（每行一条） */
  recordSaveQuotes: (quotes: string[]): Promise<unknown> => ipcRenderer.invoke("record:quotes/save", quotes),

  /** 保存配置（四个存储路径） */
  recordSaveConfig: (patch: unknown): Promise<unknown> => ipcRenderer.invoke("record:config/save", patch),

  /** 新建或切换正文文件 */
  recordPickFile: (mode: "new" | "open"): Promise<{ ok: boolean; path?: string }> =>
    ipcRenderer.invoke("record:pickFile", mode),

  /** 单独指定某个附属文件（语录 / 待办 / 热力图） */
  recordPickAuxFile: (kind: "quotes" | "todo" | "heatmap"): Promise<{ ok: boolean; path?: string }> =>
    ipcRenderer.invoke("record:pickAuxFile", kind),

  /** 一键指向 Java 版 QuickRecorder 的数据文件 */
  recordImportJava: (): Promise<{
    ok: boolean;
    path?: string;
    linked?: { quotes: string | null; todos: string | null; heatmap: string | null };
  }> => ipcRenderer.invoke("record:importJava"),

  /** 在系统文件管理器里定位记录文件 */
  recordRevealPath: (): Promise<boolean> => ipcRenderer.invoke("record:revealPath"),

  /**
   * 一键生成学习周报：把这一周的学习时长（便携记录）与做题量（题库）汇总成
   * Markdown，落到资料文件夹的 `周报/` 下。返回 ok=false 时看 reason：
   * `empty` 表示本周没有任何数据，`error` 才是真失败。
   */
  recordWeeklyReport: (weekOffset?: number): Promise<{
    ok: boolean;
    path?: string;
    markdown?: string;
    start?: string;
    end?: string;
    minutes?: number;
    practice?: number;
    reason?: "empty" | "error";
    message?: string;
  }> => ipcRenderer.invoke("record:weeklyReport", weekOffset ?? 0),

  /** 监听便携记录变更（自己写的或 Agent 写的都会广播） */
  onRecordChanged: (callback: () => void): (() => void) => {
    const handler = () => callback();
    ipcRenderer.on("learn:record-changed", handler);
    return () => ipcRenderer.removeListener("learn:record-changed", handler);
  },

  // ---- ask_user 交互式提问 ----

  /** 监听 Agent 的交互式提问（ask_user 工具）→ 在聊天区渲染选择卡片 */
  onAgentAsk: (
    callback: (payload: {
      requestId: string;
      title: string;
      questions: Array<{
        id: string;
        header: string;
        question: string;
        type: "single" | "multi" | "text";
        options: Array<{ id: string; label: string; description?: string }>;
        allowOther: boolean;
        placeholder: string;
      }>;
    }) => void,
  ): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: any) => callback(payload);
    ipcRenderer.on("agent:ask", handler);
    return () => ipcRenderer.removeListener("agent:ask", handler);
  },

  /** 提交卡片作答；返回 false 表示这次提问已超时/失效 */
  agentAskAnswer: (
    requestId: string,
    answers: Array<{ id: string; selected?: string[]; text?: string }>,
  ): Promise<boolean> => ipcRenderer.invoke("agent:ask-answer", requestId, answers),

  /** 监听提问被关闭（超时 / 窗口销毁 / 已在别处作答） */
  onAgentAskResolved: (
    callback: (payload: { requestId: string; answered: boolean; reason?: string }) => void,
  ): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: any) => callback(payload);
    ipcRenderer.on("agent:ask-resolved", handler);
    return () => ipcRenderer.removeListener("agent:ask-resolved", handler);
  },

  // ---- 浏览器新标签页 ----

  /** 监听主进程拦截到的新窗口请求 → 在渲染进程中转为浏览器新标签 */
  onBrowserOpenTab: (callback: (url: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, url: string) => callback(url);
    ipcRenderer.on("browser:open-tab", handler);
    return () => ipcRenderer.removeListener("browser:open-tab", handler);
  },

  /** 隐藏 BrowserView（保留页面状态） */
  browserHide: (): Promise<void> => ipcRenderer.invoke("browser:hide"),

  /** 监听 BrowserView 可见性变化 */
  onBrowserStateChange: (callback: (state: { visible: boolean; url?: string; title?: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, state: any) => callback(state);
    ipcRenderer.on("browser:state", handler);
    return () => ipcRenderer.removeListener("browser:state", handler);
  },

  /** 系统桌面通知（通过 Electron 主进程 Notification 模块） */
  notificationShow: (title: string, body: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("notification:show", title, body),

  /** Vosk STT — 检查模型是否可用 */
  sttCheckModel: (): Promise<{ available: boolean; modelPath?: string | null }> =>
    ipcRenderer.invoke("stt:checkModel"),

  /** Vosk STT — 识别 PCM 音频（base64 编码的 Int16 PCM, 16kHz mono） */
  sttRecognize: (pcmBase64: string): Promise<{ success: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke("stt:recognize", pcmBase64),

  /** Vosk STT — 设置模型目录（持久化到 userData） */
  sttSetModelPath: (dirPath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("stt:setModelPath", dirPath),

  /** Vosk STT — 打开文件夹选择对话框，返回选中的路径 */
  sttOpenModelFolder: (): Promise<string | null> =>
    ipcRenderer.invoke("stt:openModelFolder"),
  /** Vosk STT — 启动流式会话（持续监听） */
  sttStartStreaming: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("stt:startStreaming"),
  /** Vosk STT — 发送 16kHz Int16 PCM chunk（base64）到流式 worker */
  sttSendAudio: (pcmBase64: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke("stt:sendAudio", pcmBase64),
  /** Vosk STT — 停止流式会话 */
  sttStopStreaming: (): Promise<{ success: boolean }> =>
    ipcRenderer.invoke("stt:stopStreaming"),
  /** Vosk STT — 监听识别结果（partial/final/error/closed） */
  onSttResult: (callback: (result: { type: string; text?: string; error?: string }) => void) => {
    const listener = (_event: any, result: any) => callback(result);
    ipcRenderer.on("stt:result", listener);
    return () => ipcRenderer.removeListener("stt:result", listener);
  },

  // ─── Git API ──────────────────────────────────────────

  /** 打开 Git 仓库，返回初始状态 */
  gitOpen: (repoPath: string): Promise<unknown> =>
    ipcRenderer.invoke("git:open", repoPath),

  /** 关闭 Git 仓库 */
  gitClose: (): Promise<void> =>
    ipcRenderer.invoke("git:close"),

  /** 刷新 Git 状态 */
  gitRefresh: (): Promise<unknown> =>
    ipcRenderer.invoke("git:refresh"),

  /** 获取文件 diff */
  gitDiff: (filePath: string, staged: boolean): Promise<unknown> =>
    ipcRenderer.invoke("git:diff", filePath, staged),

  /** 获取文件 vs HEAD diff */
  gitDiffVsHead: (filePath: string): Promise<string> =>
    ipcRenderer.invoke("git:diff-vs-head", filePath),

  /** 暂存文件 */
  gitStageFile: (filePath: string): Promise<void> =>
    ipcRenderer.invoke("git:stage-file", filePath),

  /** 暂存全部 */
  gitStageAll: (): Promise<void> =>
    ipcRenderer.invoke("git:stage-all"),

  /** 取消暂存文件 */
  gitUnstageFile: (filePath: string): Promise<void> =>
    ipcRenderer.invoke("git:unstage-file", filePath),

  /** 取消全部暂存 */
  gitUnstageAll: (): Promise<void> =>
    ipcRenderer.invoke("git:unstage-all"),

  /** 丢弃工作区变更 */
  gitDiscardFile: (filePath: string): Promise<void> =>
    ipcRenderer.invoke("git:discard-file", filePath),

  /** 提交 */
  gitCommit: (message: string): Promise<void> =>
    ipcRenderer.invoke("git:commit", message),

  /** 获取分支列表 */
  gitBranches: (): Promise<unknown> =>
    ipcRenderer.invoke("git:branches"),

  /** 切换分支 */
  gitSwitchBranch: (name: string): Promise<void> =>
    ipcRenderer.invoke("git:switch-branch", name),

  /** 创建分支 */
  gitCreateBranch: (name: string): Promise<void> =>
    ipcRenderer.invoke("git:create-branch", name),

  /** 获取提交日志 */
  gitLog: (maxCount: number): Promise<unknown> =>
    ipcRenderer.invoke("git:log", maxCount),

  /** Push */
  gitPush: (): Promise<void> =>
    ipcRenderer.invoke("git:push"),

  /** Pull */
  gitPull: (): Promise<void> =>
    ipcRenderer.invoke("git:pull"),

  /** Fetch */
  gitFetch: (): Promise<void> =>
    ipcRenderer.invoke("git:fetch"),

  /** 获取提交 graph 数据 */
  gitGraph: (maxCount: number): Promise<unknown[]> =>
    ipcRenderer.invoke("git:graph", maxCount),

  /** 合并分支 */
  gitMerge: (branchName: string): Promise<{ summary: string }> =>
    ipcRenderer.invoke("git:merge", branchName),

  /** 执行原始 git 命令 */
  gitRaw: (args: string[]): Promise<{ stdout: string; stderr: string }> =>
    ipcRenderer.invoke("git:raw", args),

  /** 获取 commit 详情 */
  gitCommitDetail: (commitHash: string): Promise<any> =>
    ipcRenderer.invoke("git:commit-detail", commitHash),

  /** 获取 commit diff */
  gitCommitDiff: (commitHash: string): Promise<string> =>
    ipcRenderer.invoke("git:commit-diff", commitHash),

  /** 监听 Git 状态推送更新 */
  onGitStatusUpdated: (callback: (info: unknown) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, info: unknown) => callback(info);
    ipcRenderer.on("git:status-updated", handler);
    return () => ipcRenderer.removeListener("git:status-updated", handler);
  },
};

contextBridge.exposeInMainWorld("udash", api);