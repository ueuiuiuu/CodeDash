/// <reference types="vite/client" />

interface UDashAPI {
  agentRequest(method: string, params?: unknown): Promise<unknown>;
  onAgentNotification(callback: (method: string, params: unknown) => void): () => void;
  openFolder(): Promise<string | null>;
  scanDir(dirPath: string): Promise<any[]>;
  fileRead(filePath: string): Promise<{ content?: string; error?: string }>;
  fileWrite(filePath: string, content: string): Promise<{ success: boolean; error?: string }>;
  fileCreate(filePath: string): Promise<{ success: boolean; error?: string }>;
  dirCreate(dirPath: string): Promise<{ success: boolean; error?: string }>;
  fileDelete(targetPath: string): Promise<{ success: boolean; error?: string }>;
  fileRename(oldPath: string, newPath: string): Promise<{ success: boolean; error?: string }>;
  openExplorer(targetPath: string): Promise<{ success: boolean; error?: string }>;
  terminalCreate(winId: string, cwd: string): Promise<boolean>;
  terminalWrite(winId: string, data: string): void;
  terminalResize(winId: string, cols: number, rows: number): void;
  terminalKill(winId: string): void;
  onTerminalData(callback: (data: string) => void): () => void;
  onTerminalExit(callback: () => void): () => void;
  openTerminal(cwd: string): Promise<{ success: boolean; error?: string }>;
  windowMinimize(): void;
  windowMaximize(): void;
  windowClose(): void;
  windowIsMaximized(): Promise<boolean>;
  onWindowStateChange(callback: (isMaximized: boolean) => void): () => void;
  /** 读取项目配置 (.udash/project.json) */
  projectReadConfig(dirPath: string): Promise<{ type?: string; metadata?: Record<string, unknown> } | null>;
  /** 写入项目配置 (.udash/project.json) */
  projectWriteConfig(dirPath: string, config: { type: string; metadata?: Record<string, unknown>; settings?: Record<string, unknown> }): Promise<{ success: boolean; error?: string }>;
  /** 监听浏览器新开标签页请求 */
  onBrowserOpenTab(callback: (url: string) => void): () => void;
  /** 隐藏 BrowserView（保留页面状态） */
  browserHide(): Promise<void>;
  /** 监听 BrowserView 可见性变化 */
  onBrowserStateChange(callback: (state: { visible: boolean; url?: string; title?: string }) => void): () => void;
  /** 系统桌面通知（通过 Electron 主进程 Notification 模块） */
  notificationShow(title: string, body: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 检查模型是否可用 */
  sttCheckModel(): Promise<{ available: boolean; modelPath?: string | null }>;
  /** Vosk STT — 识别 PCM 音频（base64 编码的 Int16 PCM, 16kHz mono） */
  sttRecognize(pcmBase64: string): Promise<{ success: boolean; text?: string; error?: string }>;
  /** Vosk STT — 设置模型目录（持久化到 userData） */
  sttSetModelPath(dirPath: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 打开文件夹选择对话框 */
  sttOpenModelFolder(): Promise<string | null>;
  /** Vosk STT — 启动流式会话（持续监听） */
  sttStartStreaming(): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 发送 16kHz Int16 PCM chunk（base64）到流式 worker */
  sttSendAudio(pcmBase64: string): Promise<{ success: boolean; error?: string }>;
  /** Vosk STT — 停止流式会话 */
  sttStopStreaming(): Promise<{ success: boolean }>;
  /** Vosk STT — 监听识别结果，返回取消监听的函数 */
  onSttResult(callback: (result: { type: string; text?: string; error?: string }) => void): () => void;
  /** 检查目录是否为空 */
  dirIsEmpty(dirPath: string): Promise<boolean>;

  // ---- learn 模式 ----

  /** 初始化 learn 目录与数据库（幂等），返回根目录与「文件夹」段目录 */
  learnInit(): Promise<{ root: string; filesDir: string }>;
  /** 读取 learn 根目录（不重复初始化） */
  learnRoot(): Promise<{ root: string; filesDir: string }>;

  learnBankChildren(parentId: number | null): Promise<import("./store/learn-types").LearnFolder[]>;
  learnBankTree(): Promise<import("./store/learn-types").LearnFolder[]>;
  learnBankFolder(id: number): Promise<import("./store/learn-types").LearnFolder | null>;
  learnBankFolderPath(id: number): Promise<Array<{ id: number; name: string }>>;
  learnBankAddFolder(name: string, parentId: number | null): Promise<number>;
  learnBankUpdateFolder(id: number, name: string): Promise<boolean>;
  learnBankDeleteFolder(id: number): Promise<boolean>;

  learnBankQuestions(folderId: number): Promise<import("./store/learn-types").LearnQuestion[]>;
  learnBankQuestion(id: number): Promise<import("./store/learn-types").LearnQuestion | null>;
  learnBankAddQuestion(data: Record<string, unknown>): Promise<number>;
  learnBankUpdateQuestion(id: number, patch: Record<string, unknown>): Promise<import("./store/learn-types").LearnQuestion | null>;
  learnBankDeleteQuestion(id: number): Promise<boolean>;
  learnBankShuffle(folderId: number): Promise<number>;
  learnBankBatchImport(folderId: number, items: Record<string, unknown>[]): Promise<number[]>;
  learnBankSearch(query: string, topK?: number): Promise<import("./store/learn-types").LearnQuestion[]>;

  learnBankByCollection(level: number): Promise<import("./store/learn-types").LearnQuestion[]>;
  learnBankCollectionCounts(): Promise<Record<string, number>>;

  learnPracticeRecord(questionId: number, result: "correct" | "wrong", date?: string): Promise<boolean>;
  learnPracticeMark(questionId: number, knows: boolean): Promise<{ collection_level: number; mastered: number }>;
  learnPracticeCollect(id: number): Promise<number>;
  learnPracticeUncollect(id: number): Promise<number>;
  learnPracticeFavorite(id: number): Promise<number>;
  learnPracticeUnfavorite(id: number): Promise<number>;
  learnPracticeSetMastered(id: number, mastered: boolean): Promise<boolean>;
  learnPracticeResetFolder(folderId: number): Promise<number>;

  learnStatsSummary(): Promise<import("./store/learn-types").LearnStatsSummary>;
  learnStatsHeatmap(days?: number, year?: number): Promise<Record<string, number>>;
  learnStatsDaily(days?: number): Promise<Array<{ date: string; count: number }>>;

  learnArtifactGet(id: number): Promise<import("./store/learn-types").LearnArtifact | null>;
  learnArtifactList(limit?: number): Promise<import("./store/learn-types").LearnArtifact[]>;
  learnArtifactDelete(id: number): Promise<boolean>;

  /** 请求在中间区域打开一个 learn 窗口 */
  learnOpenDoc(key: string, title: string): Promise<boolean>;
  /** 监听 learn 窗口打开请求 */
  onLearnOpenDoc(callback: (payload: { key: string; title: string }) => void): () => void;
  /** 监听题库变更（Agent 经 host RPC 写库后由主进程广播） */
  onLearnBankChanged(callback: () => void): () => void;

  // ---- 便携记录（QuickRecorder 移植） ----

  /** 读取便携记录快照（正文 / 统计 / 语录 / 待办 / 热力图 / 配置） */
  recordLoad(): Promise<import("./store/record-types").RecordSnapshot>;
  /** 正文区手改后保存（先解析回结构再规范化写回） */
  recordSaveText(text: string): Promise<import("./store/record-types").RecordSnapshot>;
  /** 新增或修改一条时间块 / 内容块 */
  recordUpsertEntry(payload: import("./store/record-types").EntryUpsertPayload): Promise<import("./store/record-types").RecordSnapshot>;
  /** 删除一条时间块 / 内容块 */
  recordDeleteEntry(
    payload:
      | { kind: "time"; target: import("./store/record-types").TimeEntryTarget }
      | { kind: "content"; target: import("./store/record-types").ContentTarget },
  ): Promise<import("./store/record-types").RecordSnapshot>;
  /** 新增或修改一条待办（index 省略表示新增） */
  recordUpsertTodo(payload: { index?: number; value: import("./store/record-types").TodoItem }): Promise<import("./store/record-types").RecordSnapshot>;
  /** 删除一条待办 */
  recordDeleteTodo(index: number): Promise<import("./store/record-types").RecordSnapshot>;
  /** 保存语录（每行一条） */
  recordSaveQuotes(quotes: string[]): Promise<import("./store/record-types").RecordSnapshot>;
  /** 保存配置（四个文件的存储路径） */
  recordSaveConfig(patch: Partial<import("./store/record-types").RecordConfig>): Promise<import("./store/record-types").RecordSnapshot>;
  /** 新建或切换正文文件 */
  recordPickFile(mode: "new" | "open"): Promise<{ ok: boolean; path?: string }>;
  /** 单独指定某个附属文件（语录 / 待办 / 热力图） */
  recordPickAuxFile(kind: "quotes" | "todo" | "heatmap"): Promise<{ ok: boolean; path?: string }>;
  /** 一键指向 Java 版 QuickRecorder 的数据文件 */
  recordImportJava(): Promise<{
    ok: boolean;
    path?: string;
    linked?: { quotes: string | null; todos: string | null; heatmap: string | null };
  }>;
  /** 在系统文件管理器里定位记录文件 */
  recordRevealPath(): Promise<boolean>;
  /**
   * 一键生成学习周报：把这一周的学习时长（便携记录）与做题量（题库）汇总成
   * Markdown，落到资料文件夹的 `周报/` 下。reason='empty' 表示本周没有数据。
   */
  recordWeeklyReport(weekOffset?: number): Promise<import("./store/record-types").WeeklyReportResult>;
  /** 监听便携记录变更（自己写的或 Agent 写的都会广播） */
  onRecordChanged(callback: () => void): () => void;

  // ---- ask_user 交互式提问 ----

  /** 监听 Agent 的交互式提问（ask_user 工具） */
  onAgentAsk(callback: (payload: import("./store/agent").AgentAskPayload) => void): () => void;
  /** 提交卡片作答；返回 false 表示这次提问已超时/失效 */
  agentAskAnswer(
    requestId: string,
    answers: Array<{ id: string; selected?: string[]; text?: string }>,
  ): Promise<boolean>;
  /** 监听提问被关闭（超时 / 窗口销毁 / 已在别处作答） */
  onAgentAskResolved(
    callback: (payload: { requestId: string; answered: boolean; reason?: string }) => void,
  ): () => void;
}

interface Window {
  udash: UDashAPI;
}