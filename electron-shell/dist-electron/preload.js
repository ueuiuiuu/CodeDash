"use strict";
const electron = require("electron");
const api = {
  /** 向 agent-core 发送 JSON-RPC 请求 */
  agentRequest: (method, params) => {
    return electron.ipcRenderer.invoke("agent:request", method, params);
  },
  /** 监听 agent-core 的通知 (如 stream events) */
  onAgentNotification: (callback) => {
    const handler = (_e, data) => {
      callback(data.method, data.params);
    };
    electron.ipcRenderer.on("agent:notification", handler);
    return () => electron.ipcRenderer.removeListener("agent:notification", handler);
  },
  /** 打开文件夹选择对话框 */
  openFolder: async () => {
    return electron.ipcRenderer.invoke("dialog:openFolder");
  },
  /** 扫描目录返回文件树 */
  scanDir: async (dirPath) => {
    return electron.ipcRenderer.invoke("dir:scan", dirPath);
  },
  /** 直接读取文件内容 */
  fileRead: async (filePath) => {
    return electron.ipcRenderer.invoke("file:read", filePath);
  },
  /** 直接写入文件内容 */
  fileWrite: async (filePath, content) => {
    return electron.ipcRenderer.invoke("file:write", filePath, content);
  },
  /** 创建空文件 */
  fileCreate: async (filePath) => {
    return electron.ipcRenderer.invoke("file:create", filePath);
  },
  /** 创建文件夹 */
  dirCreate: async (dirPath) => {
    return electron.ipcRenderer.invoke("dir:create", dirPath);
  },
  /** 删除文件或文件夹 */
  fileDelete: async (targetPath) => {
    return electron.ipcRenderer.invoke("file:delete", targetPath);
  },
  /** 重命名文件或文件夹 */
  fileRename: async (oldPath, newPath) => {
    return electron.ipcRenderer.invoke("file:rename", oldPath, newPath);
  },
  /** 在资源管理器中打开 */
  openExplorer: async (targetPath) => {
    return electron.ipcRenderer.invoke("shell:openExplorer", targetPath);
  },
  // ---- 终端 API ----
  /** 创建终端 PTY */
  terminalCreate: async (winId, cwd) => {
    return electron.ipcRenderer.invoke("terminal:create", winId, cwd);
  },
  /** 向终端写入数据 */
  terminalWrite(winId, data) {
    electron.ipcRenderer.send("terminal:write", winId, data);
  },
  /** 调整终端大小 */
  terminalResize(winId, cols, rows) {
    electron.ipcRenderer.send("terminal:resize", winId, cols, rows);
  },
  /** 销毁终端 */
  terminalKill(winId) {
    electron.ipcRenderer.send("terminal:kill", winId);
  },
  /** 打开外部终端 (Powershell 优先) */
  openTerminal: async (cwd) => {
    return electron.ipcRenderer.invoke("shell:openTerminal", cwd);
  },
  // ---- 窗口控制 ----
  windowMinimize: () => electron.ipcRenderer.send("window:minimize"),
  windowMaximize: () => electron.ipcRenderer.send("window:maximize"),
  windowClose: () => electron.ipcRenderer.send("window:close"),
  windowIsMaximized: () => electron.ipcRenderer.invoke("window:isMaximized"),
  onWindowStateChange: (callback) => {
    const handler = (_e, isMaximized) => callback(isMaximized);
    electron.ipcRenderer.on("window:state-change", handler);
    return () => electron.ipcRenderer.removeListener("window:state-change", handler);
  },
  /** 监听终端数据输出 */
  onTerminalData(callback) {
    const handler = (_e, payload) => {
      callback(payload.data);
    };
    electron.ipcRenderer.on("terminal:data", handler);
    return () => electron.ipcRenderer.removeListener("terminal:data", handler);
  },
  /** 监听终端退出 */
  onTerminalExit(callback) {
    const handler = () => callback();
    electron.ipcRenderer.on("terminal:exit", handler);
    return () => electron.ipcRenderer.removeListener("terminal:exit", handler);
  },
  // ---- 项目配置 ----
  /** 读取项目配置 (.udash/project.json) */
  projectReadConfig: async (dirPath) => {
    return electron.ipcRenderer.invoke("project:readConfig", dirPath);
  },
  /** 写入项目配置 (.udash/project.json) */
  projectWriteConfig: async (dirPath, config) => {
    return electron.ipcRenderer.invoke("project:writeConfig", dirPath, config);
  },
  /** 检查目录是否为空 */
  dirIsEmpty: async (dirPath) => {
    return electron.ipcRenderer.invoke("dir:isEmpty", dirPath);
  },
  // ---- learn 模式 (题库 / 收藏 / 文件夹) ----
  /** 初始化 learn 目录与数据库（幂等），返回根目录 */
  learnInit: () => electron.ipcRenderer.invoke("learn:init"),
  /** 读取 learn 根目录（不重复初始化） */
  learnRoot: () => electron.ipcRenderer.invoke("learn:root"),
  // 文件夹
  learnBankChildren: (parentId) => electron.ipcRenderer.invoke("learn:bank:children", parentId),
  learnBankTree: () => electron.ipcRenderer.invoke("learn:bank:tree"),
  learnBankFolder: (id) => electron.ipcRenderer.invoke("learn:bank:folder", id),
  learnBankFolderPath: (id) => electron.ipcRenderer.invoke("learn:bank:folderPath", id),
  learnBankAddFolder: (name, parentId) => electron.ipcRenderer.invoke("learn:bank:addFolder", name, parentId),
  learnBankUpdateFolder: (id, name) => electron.ipcRenderer.invoke("learn:bank:updateFolder", id, name),
  learnBankDeleteFolder: (id) => electron.ipcRenderer.invoke("learn:bank:deleteFolder", id),
  // 题目
  learnBankQuestions: (folderId) => electron.ipcRenderer.invoke("learn:bank:questions", folderId),
  learnBankQuestion: (id) => electron.ipcRenderer.invoke("learn:bank:question", id),
  learnBankAddQuestion: (data) => electron.ipcRenderer.invoke("learn:bank:addQuestion", data),
  learnBankUpdateQuestion: (id, patch) => electron.ipcRenderer.invoke("learn:bank:updateQuestion", id, patch),
  learnBankDeleteQuestion: (id) => electron.ipcRenderer.invoke("learn:bank:deleteQuestion", id),
  learnBankShuffle: (folderId) => electron.ipcRenderer.invoke("learn:bank:shuffle", folderId),
  learnBankBatchImport: (folderId, items) => electron.ipcRenderer.invoke("learn:bank:batchImport", folderId, items),
  learnBankSearch: (query, topK) => electron.ipcRenderer.invoke("learn:bank:search", query, topK),
  // 收藏
  learnBankByCollection: (level) => electron.ipcRenderer.invoke("learn:bank:byCollection", level),
  learnBankCollectionCounts: () => electron.ipcRenderer.invoke("learn:bank:collectionCounts"),
  // 练习
  learnPracticeRecord: (questionId, result, date) => electron.ipcRenderer.invoke("learn:practice:record", questionId, result, date),
  learnPracticeMark: (questionId, knows) => electron.ipcRenderer.invoke("learn:practice:mark", questionId, knows),
  learnPracticeCollect: (id) => electron.ipcRenderer.invoke("learn:practice:collect", id),
  learnPracticeUncollect: (id) => electron.ipcRenderer.invoke("learn:practice:uncollect", id),
  learnPracticeFavorite: (id) => electron.ipcRenderer.invoke("learn:practice:favorite", id),
  learnPracticeUnfavorite: (id) => electron.ipcRenderer.invoke("learn:practice:unfavorite", id),
  learnPracticeSetMastered: (id, mastered) => electron.ipcRenderer.invoke("learn:practice:setMastered", id, mastered),
  learnPracticeResetFolder: (folderId) => electron.ipcRenderer.invoke("learn:practice:resetFolder", folderId),
  // 统计
  learnStatsSummary: () => electron.ipcRenderer.invoke("learn:stats:summary"),
  learnStatsHeatmap: (days, year) => electron.ipcRenderer.invoke("learn:stats:heatmap", days, year),
  learnStatsDaily: (days) => electron.ipcRenderer.invoke("learn:stats:daily", days),
  // 提取产物
  learnArtifactGet: (id) => electron.ipcRenderer.invoke("learn:artifact:get", id),
  learnArtifactList: (limit) => electron.ipcRenderer.invoke("learn:artifact:list", limit),
  learnArtifactDelete: (id) => electron.ipcRenderer.invoke("learn:artifact:delete", id),
  /** 请求在中间区域打开一个 learn 窗口 */
  learnOpenDoc: (key, title) => electron.ipcRenderer.invoke("learn:openDoc", key, title),
  /** 监听 learn 窗口打开请求（Agent 工具或主进程触发） */
  onLearnOpenDoc: (callback) => {
    const handler = (_e, payload) => callback(payload);
    electron.ipcRenderer.on("learn:open-doc", handler);
    return () => electron.ipcRenderer.removeListener("learn:open-doc", handler);
  },
  /** 监听题库变更（Agent 经 host RPC 写库后主进程广播） */
  onLearnBankChanged: (callback) => {
    const handler = () => callback();
    electron.ipcRenderer.on("learn:bank-changed", handler);
    return () => electron.ipcRenderer.removeListener("learn:bank-changed", handler);
  },
  // ---- 便携记录（QuickRecorder 移植） ----
  /** 读取便携记录快照（正文/统计/语录/待办/热力图/配置） */
  recordLoad: () => electron.ipcRenderer.invoke("record:load"),
  /** 正文区手改后保存（先解析回结构再规范化写回） */
  recordSaveText: (text) => electron.ipcRenderer.invoke("record:saveText", text),
  /** 新增或修改一条时间块 / 内容块 */
  recordUpsertEntry: (payload) => electron.ipcRenderer.invoke("record:entry/upsert", payload),
  /** 删除一条时间块 / 内容块 */
  recordDeleteEntry: (payload) => electron.ipcRenderer.invoke("record:entry/delete", payload),
  /** 新增或修改一条待办 */
  recordUpsertTodo: (payload) => electron.ipcRenderer.invoke("record:todo/upsert", payload),
  /** 删除一条待办 */
  recordDeleteTodo: (index) => electron.ipcRenderer.invoke("record:todo/delete", { index }),
  /** 保存语录（每行一条） */
  recordSaveQuotes: (quotes) => electron.ipcRenderer.invoke("record:quotes/save", quotes),
  /** 保存配置（四个存储路径） */
  recordSaveConfig: (patch) => electron.ipcRenderer.invoke("record:config/save", patch),
  /** 新建或切换正文文件 */
  recordPickFile: (mode) => electron.ipcRenderer.invoke("record:pickFile", mode),
  /** 单独指定某个附属文件（语录 / 待办 / 热力图） */
  recordPickAuxFile: (kind) => electron.ipcRenderer.invoke("record:pickAuxFile", kind),
  /** 一键指向 Java 版 QuickRecorder 的数据文件 */
  recordImportJava: () => electron.ipcRenderer.invoke("record:importJava"),
  /** 在系统文件管理器里定位记录文件 */
  recordRevealPath: () => electron.ipcRenderer.invoke("record:revealPath"),
  /**
   * 一键生成学习周报：把这一周的学习时长（便携记录）与做题量（题库）汇总成
   * Markdown，落到资料文件夹的 `周报/` 下。返回 ok=false 时看 reason：
   * `empty` 表示本周没有任何数据，`error` 才是真失败。
   */
  recordWeeklyReport: (weekOffset) => electron.ipcRenderer.invoke("record:weeklyReport", weekOffset ?? 0),
  /** 监听便携记录变更（自己写的或 Agent 写的都会广播） */
  onRecordChanged: (callback) => {
    const handler = () => callback();
    electron.ipcRenderer.on("learn:record-changed", handler);
    return () => electron.ipcRenderer.removeListener("learn:record-changed", handler);
  },
  // ---- ask_user 交互式提问 ----
  /** 监听 Agent 的交互式提问（ask_user 工具）→ 在聊天区渲染选择卡片 */
  onAgentAsk: (callback) => {
    const handler = (_e, payload) => callback(payload);
    electron.ipcRenderer.on("agent:ask", handler);
    return () => electron.ipcRenderer.removeListener("agent:ask", handler);
  },
  /** 提交卡片作答；返回 false 表示这次提问已超时/失效 */
  agentAskAnswer: (requestId, answers) => electron.ipcRenderer.invoke("agent:ask-answer", requestId, answers),
  /** 监听提问被关闭（超时 / 窗口销毁 / 已在别处作答） */
  onAgentAskResolved: (callback) => {
    const handler = (_e, payload) => callback(payload);
    electron.ipcRenderer.on("agent:ask-resolved", handler);
    return () => electron.ipcRenderer.removeListener("agent:ask-resolved", handler);
  },
  // ---- 浏览器新标签页 ----
  /** 监听主进程拦截到的新窗口请求 → 在渲染进程中转为浏览器新标签 */
  onBrowserOpenTab: (callback) => {
    const handler = (_e, url) => callback(url);
    electron.ipcRenderer.on("browser:open-tab", handler);
    return () => electron.ipcRenderer.removeListener("browser:open-tab", handler);
  },
  /** 隐藏 BrowserView（保留页面状态） */
  browserHide: () => electron.ipcRenderer.invoke("browser:hide"),
  /** 监听 BrowserView 可见性变化 */
  onBrowserStateChange: (callback) => {
    const handler = (_e, state) => callback(state);
    electron.ipcRenderer.on("browser:state", handler);
    return () => electron.ipcRenderer.removeListener("browser:state", handler);
  },
  /** 系统桌面通知（通过 Electron 主进程 Notification 模块） */
  notificationShow: (title, body) => electron.ipcRenderer.invoke("notification:show", title, body),
  /** Vosk STT — 检查模型是否可用 */
  sttCheckModel: () => electron.ipcRenderer.invoke("stt:checkModel"),
  /** Vosk STT — 识别 PCM 音频（base64 编码的 Int16 PCM, 16kHz mono） */
  sttRecognize: (pcmBase64) => electron.ipcRenderer.invoke("stt:recognize", pcmBase64),
  /** Vosk STT — 设置模型目录（持久化到 userData） */
  sttSetModelPath: (dirPath) => electron.ipcRenderer.invoke("stt:setModelPath", dirPath),
  /** Vosk STT — 打开文件夹选择对话框，返回选中的路径 */
  sttOpenModelFolder: () => electron.ipcRenderer.invoke("stt:openModelFolder"),
  /** Vosk STT — 启动流式会话（持续监听） */
  sttStartStreaming: () => electron.ipcRenderer.invoke("stt:startStreaming"),
  /** Vosk STT — 发送 16kHz Int16 PCM chunk（base64）到流式 worker */
  sttSendAudio: (pcmBase64) => electron.ipcRenderer.invoke("stt:sendAudio", pcmBase64),
  /** Vosk STT — 停止流式会话 */
  sttStopStreaming: () => electron.ipcRenderer.invoke("stt:stopStreaming"),
  /** Vosk STT — 监听识别结果（partial/final/error/closed） */
  onSttResult: (callback) => {
    const listener = (_event, result) => callback(result);
    electron.ipcRenderer.on("stt:result", listener);
    return () => electron.ipcRenderer.removeListener("stt:result", listener);
  },
  // ─── Git API ──────────────────────────────────────────
  /** 打开 Git 仓库，返回初始状态 */
  gitOpen: (repoPath) => electron.ipcRenderer.invoke("git:open", repoPath),
  /** 关闭 Git 仓库 */
  gitClose: () => electron.ipcRenderer.invoke("git:close"),
  /** 刷新 Git 状态 */
  gitRefresh: () => electron.ipcRenderer.invoke("git:refresh"),
  /** 获取文件 diff */
  gitDiff: (filePath, staged) => electron.ipcRenderer.invoke("git:diff", filePath, staged),
  /** 获取文件 vs HEAD diff */
  gitDiffVsHead: (filePath) => electron.ipcRenderer.invoke("git:diff-vs-head", filePath),
  /** 暂存文件 */
  gitStageFile: (filePath) => electron.ipcRenderer.invoke("git:stage-file", filePath),
  /** 暂存全部 */
  gitStageAll: () => electron.ipcRenderer.invoke("git:stage-all"),
  /** 取消暂存文件 */
  gitUnstageFile: (filePath) => electron.ipcRenderer.invoke("git:unstage-file", filePath),
  /** 取消全部暂存 */
  gitUnstageAll: () => electron.ipcRenderer.invoke("git:unstage-all"),
  /** 丢弃工作区变更 */
  gitDiscardFile: (filePath) => electron.ipcRenderer.invoke("git:discard-file", filePath),
  /** 提交 */
  gitCommit: (message) => electron.ipcRenderer.invoke("git:commit", message),
  /** 获取分支列表 */
  gitBranches: () => electron.ipcRenderer.invoke("git:branches"),
  /** 切换分支 */
  gitSwitchBranch: (name) => electron.ipcRenderer.invoke("git:switch-branch", name),
  /** 创建分支 */
  gitCreateBranch: (name) => electron.ipcRenderer.invoke("git:create-branch", name),
  /** 获取提交日志 */
  gitLog: (maxCount) => electron.ipcRenderer.invoke("git:log", maxCount),
  /** Push */
  gitPush: () => electron.ipcRenderer.invoke("git:push"),
  /** Pull */
  gitPull: () => electron.ipcRenderer.invoke("git:pull"),
  /** Fetch */
  gitFetch: () => electron.ipcRenderer.invoke("git:fetch"),
  /** 获取提交 graph 数据 */
  gitGraph: (maxCount) => electron.ipcRenderer.invoke("git:graph", maxCount),
  /** 合并分支 */
  gitMerge: (branchName) => electron.ipcRenderer.invoke("git:merge", branchName),
  /** 执行原始 git 命令 */
  gitRaw: (args) => electron.ipcRenderer.invoke("git:raw", args),
  /** 获取 commit 详情 */
  gitCommitDetail: (commitHash) => electron.ipcRenderer.invoke("git:commit-detail", commitHash),
  /** 获取 commit diff */
  gitCommitDiff: (commitHash) => electron.ipcRenderer.invoke("git:commit-diff", commitHash),
  /** 监听 Git 状态推送更新 */
  onGitStatusUpdated: (callback) => {
    const handler = (_e, info) => callback(info);
    electron.ipcRenderer.on("git:status-updated", handler);
    return () => electron.ipcRenderer.removeListener("git:status-updated", handler);
  }
};
electron.contextBridge.exposeInMainWorld("udash", api);
