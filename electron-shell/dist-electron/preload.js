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
