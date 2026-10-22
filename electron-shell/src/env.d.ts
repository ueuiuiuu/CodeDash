/// <reference types="vite/client" />

interface UDashAPI {
  agentRequest(method: string, params?: unknown): Promise<unknown>;
  onAgentNotification(callback: (method: string, params: unknown) => void): () => void;
  openFolder(): Promise<string | null>;
  /** 选择图片（可多选）；返回本地路径、文件名、大小、缩略图与预览图 dataURL */
  pickImages(): Promise<
    Array<{ path: string; name: string; size: number; dataUrl: string; previewUrl: string }>
  >;
  /** 把剪贴板图片落成临时文件，返回与 pickImages 一致的形状 */
  saveClipboardImage(
    data: Uint8Array | ArrayBuffer,
    mimeType: string,
  ): Promise<{ path: string; name: string; size: number; dataUrl: string; previewUrl: string }>;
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

  // ---- Langfuse 单例项目（评测集 / 评测器 / 评测规则 / 任务 / 评分 / 追踪） ----

  /** 初始化 Langfuse 目录与数据库（幂等），返回根目录与导出目录 */
  langfuseInit(): Promise<{ root: string; exportDir: string }>;
  /** 读取 Langfuse 根目录（不重复初始化） */
  langfuseRoot(): Promise<{ root: string; exportDir: string }>;
  /** 选择要导入的文件并返回其内容（CSV / TSV / JSON） */
  langfusePickImportFile(
    title?: string,
  ): Promise<{ path: string; name: string; content: string } | null>;

  langfuseDatasetsList(): Promise<import("./store/langfuse-types").DatasetWithCount[]>;
  langfuseDatasetsGet(id: string): Promise<import("./store/langfuse-types").Dataset | null>;
  langfuseDatasetsCreate(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").Dataset>;
  langfuseDatasetsUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").Dataset | null>;
  langfuseDatasetsDelete(id: string): Promise<boolean>;

  langfuseDatasetItemsList(
    opts?: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").DatasetItem[]>;
  langfuseDatasetItemsGet(id: string): Promise<import("./store/langfuse-types").DatasetItem | null>;
  langfuseDatasetItemsCreate(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").DatasetItem>;
  langfuseDatasetItemsCreateMany(
    datasetId: string,
    items: Record<string, unknown>[],
  ): Promise<import("./store/langfuse-types").DatasetItem[]>;
  langfuseDatasetItemsUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").DatasetItem | null>;
  langfuseDatasetItemsDelete(id: string): Promise<boolean>;
  /** 批量设置条目记忆模式（同步 / 异步）；单行改与批量改共用 */
  langfuseDatasetItemsSetCompressionMode(
    ids: string[],
    mode: string,
  ): Promise<{ updated: number }>;

  langfuseEvaluatorsList(): Promise<import("./store/langfuse-types").EvaluatorWithLatest[]>;
  langfuseEvaluatorsGet(id: string): Promise<import("./store/langfuse-types").Evaluator | null>;
  langfuseEvaluatorsCreate(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").Evaluator>;
  langfuseEvaluatorsUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").Evaluator | null>;
  langfuseEvaluatorsDelete(id: string): Promise<boolean>;
  langfuseEvaluatorsCreateVersion(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvaluatorVersion>;
  langfuseEvaluatorsVersions(
    evaluatorId: string,
  ): Promise<import("./store/langfuse-types").EvaluatorVersion[]>;
  langfuseEvaluatorsLatest(
    evaluatorId: string,
  ): Promise<import("./store/langfuse-types").EvaluatorVersion | null>;

  langfuseRulesList(): Promise<import("./store/langfuse-types").RuleWithEvaluators[]>;
  langfuseRulesCreate(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvaluationRule>;
  langfuseRulesUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvaluationRule | null>;
  langfuseRulesDelete(id: string): Promise<boolean>;
  langfuseRulesAssign(
    ruleId: string,
    evaluatorId: string,
    mapping?: import("./store/langfuse-types").VariableMapping[] | null,
  ): Promise<import("./store/langfuse-types").EvaluationRuleAssignment>;
  langfuseRulesUnassign(ruleId: string, evaluatorId: string): Promise<boolean>;

  langfuseRunsList(opts?: Record<string, unknown>): Promise<import("./store/langfuse-types").Run[]>;
  langfuseRunsGet(id: string): Promise<import("./store/langfuse-types").Run | null>;
  langfuseRunsCreate(input: Record<string, unknown>): Promise<import("./store/langfuse-types").Run>;
  langfuseRunsUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").Run | null>;
  langfuseRunsDelete(id: string): Promise<boolean>;
  /** 重跑：克隆一次执行，parent_run_id 指向原任务 */
  langfuseRunsRerun(id: string): Promise<import("./store/langfuse-types").Run | null>;
  /** 未归类的执行有多少条（会话集列表里「未归类」分组的计数） */
  langfuseRunsCountUnassigned(): Promise<number>;
  /** 执行一个任务：驱动 agent-core 跑一轮对话。立即返回，进度通过通知推送 */
  langfuseRunsExecute(payload: Record<string, unknown>): Promise<{ started: boolean; reason?: string }>;
  /** 串行执行会话集里待执行的会话。立即返回，实际执行在后台 */
  langfuseRunsExecuteQueue(payload: {
    sessionSetId: string;
    limit?: number;
  }): Promise<{
    started: boolean;
    reason?: string;
    processed: number;
    results: Array<{ runId: string; sessionId: string | null; status: string; error?: string }>;
  }>;
  /** 监听任务状态变化（执行过程中持续推送） */
  onLangfuseRunChanged(callback: (payload: { runId: string }) => void): () => void;

  // ---- 会话集（把数据集跑一遍的结果快照） ----
  langfuseSessionSetsList(): Promise<
    import("./store/langfuse-types").SessionSetWithCounts[]
  >;
  /** sessionSetId 可以是 UNASSIGNED_SET_ID（未归类这个虚拟分组） */
  langfuseSessionSetsGet(
    sessionSetId: string,
  ): Promise<import("./store/langfuse-types").SessionSetDetail | null>;
  langfuseSessionSetsCreate(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").SessionSet>;
  langfuseSessionSetsUpdate(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").SessionSet | null>;
  langfuseSessionSetsDelete(id: string): Promise<boolean>;
  /** 把若干条执行归入会话集；sessionSetId 传 null 表示移出（回到未归类） */
  langfuseSessionSetsAssign(payload: {
    runIds: string[];
    sessionSetId: string | null;
  }): Promise<{ moved: number }>;
  /** 从数据集跑出一个会话集：每个条目的 input 变成一个会话，然后立刻整集跑起来 */
  langfuseSessionSetsCreateFromDataset(payload: {
    datasetId: string;
    name: string;
    description?: string | null;
    workspaceRoot?: string | null;
    autoContinue?: import("./store/langfuse-types").AutoContinueOptions | null;
    /** 工具白名单（RBAC 角色的 toolNames）；不传 = 全量工具 */
    allowedTools?: string[] | null;
    limit?: number;
  }): Promise<import("./store/langfuse-types").CreateFromDatasetResult>;
  /** 重跑集里失败的会话（先重置状态再排队） */
  langfuseSessionSetsRerunFailed(payload: {
    sessionSetId: string;
    limit?: number;
  }): Promise<import("./store/langfuse-types").RerunFailedResult>;
  /** 每个数据集被跑成了多少组会话集 */
  langfuseSessionSetsCountsByDataset(): Promise<Record<string, number>>;

  // ---- 提示词版本库（槽位目录在渲染层的 PROMPT_DEFS 里） ----
  langfusePromptsList(slot?: string): Promise<import("./store/langfuse-types").PromptVersion[]>;
  langfusePromptsCreate(payload: {
    slot: string;
    name: string;
    content: string;
    note?: string | null;
  }): Promise<import("./store/langfuse-types").PromptVersion>;
  langfusePromptsUpdate(
    id: string,
    patch: { name?: string; content?: string; note?: string | null },
  ): Promise<import("./store/langfuse-types").PromptVersion | null>;
  langfusePromptsDelete(id: string): Promise<boolean>;
  /** target: console=控制台用哪版 / udash=推给 UDash 哪版（同槽位互斥） */
  langfusePromptsSetActive(
    id: string,
    target: "console" | "udash",
    active: boolean,
  ): Promise<import("./store/langfuse-types").PromptVersion | null>;
  /** 控制台当前激活的全部覆盖（slot → 文本） */
  langfusePromptsConsoleOverrides(): Promise<Record<string, string>>;
  /** 可导入的 UDash 会话（跨项目） */
  langfuseUdashSessionsList(): Promise<
    import("./store/langfuse-types").UdashSessionSummary[]
  >;
  /** 导入会话到会话集（不给 sessionSetId 就先新建一个集），同时重建追踪数据 */
  langfuseSessionSetsImport(payload: {
    sessionSetId?: string | null;
    name?: string | null;
    description?: string | null;
    workspaceRoot?: string | null;
    sessions: Array<{ sessionId: string; workspaceRoot?: string | null }>;
  }): Promise<import("./store/langfuse-types").ImportSessionsResult>;

  // ---- 评测记录 ----
  langfuseEvaluationsCreate(payload: {
    sessionSetId: string;
    name: string;
    evaluatorIds: string[];
    scope?: import("./store/langfuse-types").EvalScope;
    connectionOverride?: { baseUrl?: string; apiKey?: string; model?: string } | null;
    temperature?: number;
    maxTokens?: number;
  }): Promise<import("./store/langfuse-types").EvaluationRunResult>;
  langfuseEvaluationsList(opts?: {
    sessionSetId?: string | null;
    limit?: number;
  }): Promise<import("./store/langfuse-types").EvaluationRecord[]>;
  langfuseEvaluationsGet(payload: {
    evaluationId: string;
    evaluatorId?: string | null;
  }): Promise<import("./store/langfuse-types").EvaluationDetail>;
  langfuseEvaluationsDelete(id: string): Promise<boolean>;

  langfuseScoresList(opts?: Record<string, unknown>): Promise<import("./store/langfuse-types").Score[]>;
  langfuseScoresAggregate(
    opts?: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").ScoreAggregateRow[]>;
  langfuseScoresCategories(
    opts?: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").ScoreCategoryCount[]>;

  langfuseTraceSessions(
    opts?: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").TraceSessionSummary[]>;
  langfuseTracesList(opts?: Record<string, unknown>): Promise<import("./store/langfuse-types").Trace[]>;
  langfuseTracesGet(id: string): Promise<import("./store/langfuse-types").Trace | null>;
  langfuseTracesObservations(
    traceId: string,
  ): Promise<import("./store/langfuse-types").Observation[]>;
  langfuseTracesDeleteSession(sessionId: string): Promise<number>;
  /** 从 agent-core 的会话记录补建追踪数据（历史会话没有追踪数据时用） */
  langfuseTracesBackfill(sessionId: string): Promise<{
    turns: number;
    observations: number;
    skippedTurns: number;
    message: string;
  }>;

  langfuseTraceSettingsList(): Promise<import("./store/langfuse-types").TraceSetting[]>;
  langfuseTraceSettingsSet(
    workspaceRoot: string,
    enabled: boolean,
  ): Promise<import("./store/langfuse-types").TraceSetting>;
  langfuseTraceSettingsIsEnabled(workspaceRoot: string | null): Promise<boolean>;

  langfuseEvalModelGet(): Promise<import("./store/langfuse-types").EvalModelConfig | null>;
  langfuseEvalModelSet(
    input: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvalModelConfig>;

  // ---- 评测执行 ----

  /** 试跑一个评测器，只返回判定结果不写库 */
  langfuseEvalPreview(payload: Record<string, unknown>): Promise<import("./store/langfuse-types").EvalPreviewResult>;

  /** 查询评测实际会用的模型（含继承自 UDASH 对话模型的情形） */
  langfuseEvalResolvedConnection(): Promise<import("./store/langfuse-types").ResolvedEvalConnection>;

  /** 对已保存会话执行评测 */
  langfuseEvalRunOnSession(
    payload: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvalRunSummary>;

  /** 对单条 trace 执行评测 */
  langfuseEvalRunOnTrace(
    payload: Record<string, unknown>,
  ): Promise<import("./store/langfuse-types").EvalRunSummary>;

  /** 把内容写到 <langfuse 根>/exports 下，返回落盘路径 */
  langfuseWriteExport(
    fileName: string,
    content: string,
    subdir?: string,
  ): Promise<{ path: string; dir: string; bytes: number }>;
  /** 监听追踪数据更新（agent-core 每完成一轮会上报） */
  onLangfuseTraceChanged(callback: (payload: { traceId: string }) => void): () => void;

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